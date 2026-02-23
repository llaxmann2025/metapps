import { subscribe, getRedis } from '../../lib/cache';
import { query, withTransaction } from '../../lib/db';
import { logger } from '../../lib/logger';
import { computeEffectKey } from '../../lib/fingerprint';
import { effectsQueueDepth, deadLetterCount } from '../../lib/metrics';
import { EffectDefinition, UUID } from '../../lib/types';
import { sendEmail } from './mailer';
import { dispatchWebhook } from './webhook';
import { createInAppNotification } from '../workbench/notification.service';
import Handlebars from 'handlebars';

// ─────────────────────────────────────────────────────────────────────────────
// Effects Runner
// Subscribes to the greenfield:events Redis channel and processes effects
// declared on transitions. Idempotent via effects_applied table.
// Failures are retried with exponential backoff. Dead letter after 6 failures.
// ─────────────────────────────────────────────────────────────────────────────

const RETRY_DELAYS_MS = [1000, 5000, 30000, 300000, 1800000, 7200000];

export function startEffectsRunner(): void {
  logger.info('Effects runner started, subscribing to greenfield:events');

  subscribe('greenfield:events', async (message) => {
    const {
      event_id, object_id, tenant_id, object_type_code,
      transition_key, from_state, to_state, actor_id,
      payload, projection, effects, is_terminal,
    } = message as {
      event_id: UUID;
      object_id: UUID;
      tenant_id: UUID;
      object_type_code: string;
      transition_key: string;
      from_state: string | null;
      to_state: string;
      actor_id: UUID;
      payload: Record<string, unknown>;
      projection: Record<string, unknown>;
      effects: EffectDefinition[];
      is_terminal: boolean;
    };

    if (!effects || effects.length === 0) return;

    for (const effect of effects) {
      const effectKey = computeEffectKey(effect.type, effect.config as Record<string, unknown>);

      try {
        await applyEffect(
          effect, effectKey, event_id, object_id, tenant_id,
          object_type_code, transition_key, from_state, to_state,
          actor_id, payload, projection
        );
      } catch (error) {
        logger.error('Effect failed', {
          effect_type: effect.type,
          effect_key: effectKey,
          event_id,
          error: error instanceof Error ? error.message : String(error),
        });

        await scheduleRetry(
          event_id, effect.type, effect.config as Record<string, unknown>,
          effectKey, 0, error instanceof Error ? error.message : String(error)
        );
      }
    }
  });

  // Also process retry queue
  startRetryProcessor();
}

async function applyEffect(
  effect: EffectDefinition,
  effectKey: string,
  eventId: UUID,
  objectId: UUID,
  tenantId: UUID,
  objectTypeCode: string,
  transitionKey: string,
  fromState: string | null,
  toState: string,
  actorId: UUID,
  payload: Record<string, unknown>,
  projection: Record<string, unknown>
): Promise<void> {
  // Idempotency check
  const applied = await query(
    'SELECT id FROM effects_applied WHERE event_id = $1 AND effect_key = $2',
    [eventId, effectKey]
  );
  if (applied.rows.length > 0) {
    logger.debug('Effect already applied, skipping', { eventId, effectKey });
    return;
  }

  const ctx = {
    object: { id: objectId, type: objectTypeCode, payload: projection },
    event: { id: eventId, from_state: fromState, to_state: toState, transition_key: transitionKey },
    actor: await loadUserSummary(actorId),
    payload,
    platform_url: process.env.PLATFORM_URL ?? 'https://app.greenfield.io',
  };

  switch (effect.type) {
    case 'notify_actor':
      await notifyUsers([actorId], tenantId, ctx, effect.config as {
        template_key: string;
        channels: string[];
      }, objectId, eventId);
      break;

    case 'notify_assignee': {
      const obj = await query(
        'SELECT effective_assigned_to FROM object_instances WHERE id = $1',
        [objectId]
      );
      const assigneeId = obj.rows[0]?.effective_assigned_to as UUID | null;
      if (assigneeId) {
        await notifyUsers([assigneeId], tenantId, ctx, effect.config as {
          template_key: string;
          channels: string[];
        }, objectId, eventId);
      }
      break;
    }

    case 'notify_role': {
      const cfg = effect.config as { role: string; template_key: string; channels: string[] };
      const members = await query(
        `SELECT user_id FROM tenant_memberships WHERE tenant_id = $1 AND role = $2`,
        [tenantId, cfg.role]
      );
      const userIds = members.rows.map((r) => r.user_id as UUID);
      if (userIds.length > 0) {
        await notifyUsers(userIds, tenantId, ctx, cfg, objectId, eventId);
      }
      break;
    }

    case 'webhook': {
      const cfg = effect.config as {
        url: string;
        method?: string;
        headers?: Record<string, string>;
        retry_count?: number;
        timeout_ms?: number;
      };
      await dispatchWebhook({
        url: cfg.url,
        method: (cfg.method ?? 'POST') as 'POST' | 'PUT',
        headers: cfg.headers ?? {},
        body: {
          event_id: eventId,
          object_id: objectId,
          tenant_id: tenantId,
          object_type_code: objectTypeCode,
          transition_key: transitionKey,
          from_state: fromState,
          to_state: toState,
          actor_id: actorId,
          payload,
          projection,
          applied_at: new Date().toISOString(),
        },
        timeout_ms: cfg.timeout_ms ?? 10000,
      });
      break;
    }

    case 'slack_notify': {
      const cfg = effect.config as { webhook_url: string; message_template: string };
      const message = renderTemplate(cfg.message_template, ctx);
      await dispatchWebhook({
        url: cfg.webhook_url,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { text: message },
        timeout_ms: 5000,
      });
      break;
    }

    case 'teams_notify': {
      const cfg = effect.config as { webhook_url: string; message_template: string };
      const message = renderTemplate(cfg.message_template, ctx);
      await dispatchWebhook({
        url: cfg.webhook_url,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: {
          '@type': 'MessageCard',
          '@context': 'http://schema.org/extensions',
          text: message,
        },
        timeout_ms: 5000,
      });
      break;
    }

    case 'ledger_delta': {
      const cfg = effect.config as {
        account: string;
        delta_field: string;
        memo_field?: string;
      };
      const delta = Number(projection[cfg.delta_field] ?? 0);
      const memo = cfg.memo_field ? String(projection[cfg.memo_field] ?? '') : null;

      // Balance is computed atomically inside the INSERT via a correlated subquery.
      // This avoids the SELECT-then-INSERT race where two concurrent effects could
      // both read the same running total and produce an incorrect balance.
      await query(
        `INSERT INTO generic_ledger (tenant_id, object_id, event_id, account, delta, balance, memo)
         SELECT $1, $2, $3, $4, $5,
           COALESCE((SELECT SUM(delta) FROM generic_ledger WHERE tenant_id=$1 AND account=$4), 0) + $5,
           $6`,
        [tenantId, objectId, eventId, cfg.account, delta, memo]
      );
      break;
    }

    case 'set_payload_field': {
      // Mutates the current projection payload by setting one field to a value.
      // value_from: a dot-path into the event payload or projection
      // value_literal: a hard-coded JSON value
      // field: the key to set on the object_instances payload
      const cfg = effect.config as {
        field: string;
        value_from?: string;        // dot path like "payload.amount" or "projection.status"
        value_literal?: unknown;    // literal value to set
      };

      let newValue: unknown = cfg.value_literal ?? null;

      if (cfg.value_from) {
        const parts = cfg.value_from.split('.');
        const root = parts[0];
        const rest = parts.slice(1);
        const source = root === 'payload' ? payload : root === 'projection' ? projection : null;
        if (source) {
          newValue = rest.reduce<unknown>((acc, key) => {
            return acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined;
          }, source);
        }
      }

      // Validate field key is snake_case (must have been validated on dictionary creation,
      // but we double-check here to prevent injection if config was tampered)
      if (!cfg.field || !/^[a-z][a-z0-9_]*$/.test(cfg.field)) {
        throw new Error(`set_payload_field: invalid field key '${cfg.field}'`);
      }

      await query(
        `UPDATE object_instances
         SET payload = jsonb_set(payload, $1, $2::jsonb, true)
         WHERE id = $3`,
        [`{${cfg.field}}`, JSON.stringify(newValue), objectId]
      );

      logger.info('Effect set_payload_field applied', {
        objectId, field: cfg.field, value: newValue,
      });
      break;
    }

    case 'create_related_object': {
      // Creates a new object instance in the same tenant using an initiation transition.
      // Useful for spawning child tasks automatically on a transition.
      // idempotency_key is derived from the triggering event_id + effect config to ensure
      // exactly-once creation even if the effect is retried.
      const cfg = effect.config as {
        object_type_code: string;
        transition_key: string;
        payload_template: Record<string, string>; // field -> dot-path or literal
        assigned_to_from?: string; // dot-path to pull assignee from, e.g. "projection.assigned_to"
      };

      // Build payload from template — each value is a dot-path into event context
      const childPayload: Record<string, unknown> = {};
      for (const [field, valuePath] of Object.entries(cfg.payload_template)) {
        if (valuePath.startsWith('literal:')) {
          childPayload[field] = valuePath.slice('literal:'.length);
        } else {
          const parts = valuePath.split('.');
          const root = parts[0];
          const rest = parts.slice(1);
          const source = root === 'payload' ? payload : root === 'projection' ? projection : null;
          if (source) {
            childPayload[field] = rest.reduce<unknown>((acc, key) =>
              acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined,
              source
            );
          }
        }
      }

      // Resolve assignee
      let childAssignedTo: UUID | undefined;
      if (cfg.assigned_to_from) {
        const parts = cfg.assigned_to_from.split('.');
        const root = parts[0];
        const rest = parts.slice(1);
        const source = root === 'payload' ? payload : root === 'projection' ? projection : null;
        if (source) {
          const resolved = rest.reduce<unknown>((acc, key) =>
            acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined,
            source
          );
          if (typeof resolved === 'string') childAssignedTo = resolved as UUID;
        }
      }

      // Deterministic idempotency key: parent event + effect config hash
      const childIdempotencyKey = `related:${eventId}:${computeEffectKey(effect.type, effect.config as Record<string, unknown>)}`;

      // Import valve lazily to avoid circular dep
      const { appendEvent } = await import('../valve/valve.service');

      // Load a minimal actor context for the system actor
      const systemActor = await query(
        `SELECT id, email FROM users WHERE id = $1`,
        [actorId]
      );

      if (systemActor.rows.length > 0) {
        const { getActorContext } = await import('../../lib/actor');
        const childActor = await getActorContext(actorId, tenantId);

        await appendEvent({
          tenant_id: tenantId,
          object_type_code: cfg.object_type_code,
          transition_key: cfg.transition_key,
          actor: childActor,
          idempotency_key: childIdempotencyKey,
          payload: childPayload,
          assigned_to: childAssignedTo,
          metadata: {
            spawned_by_event: eventId,
            spawned_by_object: objectId,
          },
        });

        logger.info('Effect create_related_object: spawned child object', {
          parent: objectId,
          childType: cfg.object_type_code,
          childTransition: cfg.transition_key,
        });
      }
      break;
    }

    case 'notify_previous_assignee': {
      // Notify whoever was assigned before this transition
      if (fromState !== null) {
        const prevEvent = await query(
          `SELECT payload FROM object_events
           WHERE object_id = $1 AND to_state = $2
           ORDER BY seq DESC LIMIT 1`,
          [objectId, fromState]
        );
        // Look up who was assigned before by checking the previous projection state
        const prevAssignee = await query(
          `SELECT effective_assigned_to FROM object_instances WHERE id = $1`,
          [objectId]
        );
        const prevAssigneeId = prevAssignee.rows[0]?.effective_assigned_to as UUID | null;
        if (prevAssigneeId && prevAssigneeId !== actorId) {
          await notifyUsers([prevAssigneeId], tenantId, ctx, effect.config as {
            template_key: string;
            channels: string[];
          }, objectId, eventId);
        }
      }
      break;
    }
  } // end switch

  // Mark effect as applied (idempotency record)
  await query(
    'INSERT INTO effects_applied (event_id, effect_key) VALUES ($1,$2)',
    [eventId, effectKey]
  );
}

// ── Notifications ─────────────────────────────────────────────────────────────

async function notifyUsers(
  userIds: UUID[],
  tenantId: UUID,
  ctx: Record<string, unknown>,
  config: { template_key: string; channels: string[] },
  objectId: UUID,
  eventId: UUID
): Promise<void> {
  // Load template
  const templateResult = await query(
    `SELECT subject, body_html, body_text FROM notification_templates
     WHERE (tenant_id = $1 OR tenant_id IS NULL) AND template_key = $2
     ORDER BY tenant_id NULLS LAST LIMIT 1`,
    [tenantId, config.template_key]
  );

  const subject = templateResult.rows.length > 0
    ? renderTemplate(templateResult.rows[0].subject as string, ctx)
    : `Update: ${String((ctx.event as Record<string, unknown>).transition_key)}`;

  const bodyText = templateResult.rows.length > 0
    ? renderTemplate(templateResult.rows[0].body_text as string, ctx)
    : JSON.stringify(ctx);

  for (const userId of userIds) {
    if (config.channels.includes('in_app')) {
      await createInAppNotification(
        tenantId, userId, objectId, eventId, subject, bodyText
      );
    }

    if (config.channels.includes('email')) {
      const user = await loadUserSummary(userId);
      if (user.email) {
        await sendEmail(tenantId, {
          to: user.email,
          subject,
          text: bodyText,
          html: templateResult.rows.length > 0
            ? renderTemplate(templateResult.rows[0].body_html as string, ctx)
            : `<p>${bodyText}</p>`,
        });
      }
    }
  }
}

// ── Retry processor ───────────────────────────────────────────────────────────

function startRetryProcessor(): void {
  setInterval(async () => {
    try {
      const due = await query(
        `SELECT * FROM effects_retry_queue
         WHERE next_attempt_at <= NOW() AND attempt_count < 6
         ORDER BY next_attempt_at
         LIMIT 10
         FOR UPDATE SKIP LOCKED`
      );

      for (const row of due.rows) {
        try {
          // Re-load event context
          const evResult = await query(
            `SELECT oe.*, oi.object_type_code, oi.payload as projection
             FROM object_events oe
             JOIN object_instances oi ON oi.id = oe.object_id
             WHERE oe.id = $1`,
            [row.event_id]
          );

          if (evResult.rows.length > 0) {
            const ev = evResult.rows[0];
            await applyEffect(
              { type: row.effect_type as EffectDefinition['type'], config: row.effect_config as Record<string, unknown> },
              row.effect_key as string,
              row.event_id as UUID,
              ev.object_id as UUID,
              ev.tenant_id as UUID,
              ev.object_type_code as string,
              ev.transition_key as string,
              ev.from_state as string | null,
              ev.to_state as string,
              ev.actor_id as UUID,
              ev.payload as Record<string, unknown>,
              ev.projection as Record<string, unknown>
            );

            await query('DELETE FROM effects_retry_queue WHERE id = $1', [row.id]);
          }
        } catch (error) {
          const newAttempt = (row.attempt_count as number) + 1;
          const delay = RETRY_DELAYS_MS[Math.min(newAttempt, RETRY_DELAYS_MS.length - 1)];

          if (newAttempt >= 6) {
            // Move to dead letter
            await query(
              `INSERT INTO effects_dead_letter
                 (event_id, effect_type, effect_config, effect_key, attempts, last_error)
               VALUES ($1,$2,$3,$4,$5,$6)`,
              [
                row.event_id, row.effect_type, row.effect_config,
                row.effect_key, newAttempt,
                error instanceof Error ? error.message : String(error),
              ]
            );
            await query('DELETE FROM effects_retry_queue WHERE id = $1', [row.id]);
          } else {
            await query(
              `UPDATE effects_retry_queue
               SET attempt_count = $1, next_attempt_at = NOW() + ($2 || ' milliseconds')::interval,
                   last_error = $3
               WHERE id = $4`,
              [newAttempt, delay, error instanceof Error ? error.message : String(error), row.id]
            );
          }
        }
      }

      // Update metrics
      const queueDepth = await query('SELECT COUNT(*) FROM effects_retry_queue');
      effectsQueueDepth.set(Number(queueDepth.rows[0].count));

      const dlCount = await query('SELECT COUNT(*) FROM effects_dead_letter WHERE dismissed_at IS NULL');
      deadLetterCount.set(Number(dlCount.rows[0].count));

    } catch (error) {
      logger.error('Error in retry processor', { error });
    }
  }, 5000);
}

async function scheduleRetry(
  eventId: UUID,
  effectType: string,
  effectConfig: Record<string, unknown>,
  effectKey: string,
  attemptCount: number,
  lastError: string
): Promise<void> {
  const delay = RETRY_DELAYS_MS[Math.min(attemptCount, RETRY_DELAYS_MS.length - 1)];
  await query(
    `INSERT INTO effects_retry_queue
       (event_id, effect_type, effect_config, effect_key, attempt_count, next_attempt_at, last_error)
     VALUES ($1,$2,$3,$4,$5, NOW() + ($6 || ' milliseconds')::interval, $7)`,
    [eventId, effectType, JSON.stringify(effectConfig), effectKey, attemptCount, delay, lastError]
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function renderTemplate(template: string, ctx: Record<string, unknown>): string {
  try {
    return Handlebars.compile(template)(ctx);
  } catch {
    return template;
  }
}

async function loadUserSummary(userId: UUID): Promise<{ email: string; display_name: string }> {
  const result = await query(
    'SELECT email, display_name FROM users WHERE id = $1',
    [userId]
  );
  return result.rows.length > 0
    ? { email: result.rows[0].email as string, display_name: result.rows[0].display_name as string }
    : { email: '', display_name: 'Unknown' };
}
