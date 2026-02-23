import cron from 'node-cron';
import { query } from '../../lib/db';
import { logger } from '../../lib/logger';
import { createInAppNotification } from '../workbench/notification.service';
import { sendEmail } from '../effects/mailer';
import { UUID } from '../../lib/types';

// ─────────────────────────────────────────────────────────────────────────────
// Scheduler
// Stateless cron process. Runs every 5 minutes.
// Single replica with Redis lock to prevent duplicate runs in multi-replica.
// ─────────────────────────────────────────────────────────────────────────────

export function startScheduler(): void {
  const interval = process.env.SCHEDULER_INTERVAL ?? '*/5 * * * *';

  cron.schedule(interval, async () => {
    const { acquireLock, releaseLock } = await import('../../lib/cache');
    const token = await acquireLock('scheduler:run', 280); // 4.67 min TTL
    if (!token) {
      logger.debug('Scheduler: another instance running, skipping');
      return;
    }

    try {
      await runSchedulerTasks();
    } finally {
      await releaseLock('scheduler:run', token);
    }
  });

  logger.info('Scheduler started', { interval });
}

async function runSchedulerTasks(): Promise<void> {
  await Promise.allSettled([
    checkSlaWarnings(),
    checkSlaBreaches(),
    expireDelegations(),
    cleanupExpiredTokens(),
    enforceRetentionPolicies(),
  ]);
}

// ── SLA Warning ───────────────────────────────────────────────────────────────

async function checkSlaWarnings(): Promise<void> {
  // Find objects in non-terminal states where SLA warning threshold exceeded
  // and we haven't sent a warning yet
  const result = await query(`
    SELECT
      oi.id as object_id,
      oi.tenant_id,
      oi.object_type_code,
      oi.current_state,
      oi.effective_assigned_to,
      oi.updated_at,
      dot.sla_config,
      EXTRACT(EPOCH FROM (NOW() - oi.updated_at)) / 3600 as hours_in_state
    FROM object_instances oi
    JOIN dictionary_object_types dot
      ON dot.tenant_id = oi.tenant_id
      AND dot.code = oi.object_type_code
      AND dot.is_active = TRUE
    WHERE oi.is_terminal = FALSE
      AND oi.sla_warning_sent_at IS NULL
      AND dot.sla_config != '[]'::jsonb
  `);

  for (const row of result.rows) {
    const slaConfig = (typeof row.sla_config === 'string'
      ? JSON.parse(row.sla_config)
      : row.sla_config) as Array<{
      state: string;
      warning_hours: number;
      breach_hours: number;
      escalate_to_role?: string;
    }>;

    const stateConfig = slaConfig.find((c) => c.state === row.current_state);
    if (!stateConfig) continue;

    if ((row.hours_in_state as number) >= stateConfig.warning_hours) {
      await sendSlaAlert(
        row.tenant_id as UUID,
        row.object_id as UUID,
        row.current_state as string,
        'warning',
        row.hours_in_state as number,
        row.effective_assigned_to as UUID | null,
        stateConfig.escalate_to_role
      );

      await query(
        'UPDATE object_instances SET sla_warning_sent_at = NOW() WHERE id = $1',
        [row.object_id]
      );
    }
  }
}

// ── SLA Breach ────────────────────────────────────────────────────────────────

async function checkSlaBreaches(): Promise<void> {
  const result = await query(`
    SELECT
      oi.id as object_id,
      oi.tenant_id,
      oi.object_type_code,
      oi.current_state,
      oi.effective_assigned_to,
      oi.updated_at,
      dot.sla_config,
      EXTRACT(EPOCH FROM (NOW() - oi.updated_at)) / 3600 as hours_in_state
    FROM object_instances oi
    JOIN dictionary_object_types dot
      ON dot.tenant_id = oi.tenant_id
      AND dot.code = oi.object_type_code
      AND dot.is_active = TRUE
    WHERE oi.is_terminal = FALSE
      AND oi.sla_breached_at IS NULL
      AND dot.sla_config != '[]'::jsonb
  `);

  for (const row of result.rows) {
    const slaConfig = (typeof row.sla_config === 'string'
      ? JSON.parse(row.sla_config)
      : row.sla_config) as Array<{
      state: string;
      warning_hours: number;
      breach_hours: number;
      escalate_to_role?: string;
    }>;

    const stateConfig = slaConfig.find((c) => c.state === row.current_state);
    if (!stateConfig) continue;

    if ((row.hours_in_state as number) >= stateConfig.breach_hours) {
      await sendSlaAlert(
        row.tenant_id as UUID,
        row.object_id as UUID,
        row.current_state as string,
        'breach',
        row.hours_in_state as number,
        row.effective_assigned_to as UUID | null,
        stateConfig.escalate_to_role
      );

      await query(
        'UPDATE object_instances SET sla_breached_at = NOW() WHERE id = $1',
        [row.object_id]
      );
    }
  }
}

async function sendSlaAlert(
  tenantId: UUID,
  objectId: UUID,
  state: string,
  type: 'warning' | 'breach',
  hoursElapsed: number,
  assignedTo: UUID | null,
  escalateToRole?: string
): Promise<void> {
  try {
    const title = type === 'breach'
      ? `🔴 SLA Breach: Object in '${state}' for ${hoursElapsed.toFixed(1)}h`
      : `⚠️ SLA Warning: Object approaching limit in '${state}'`;

    const body = `An object has been in state '${state}' for ${hoursElapsed.toFixed(1)} hours.`;
    const actionUrl = `${process.env.PLATFORM_URL ?? ''}/workbench?object=${objectId}`;

    // Notify assignee
    if (assignedTo) {
      await createInAppNotification(tenantId, assignedTo, objectId, null, title, body, actionUrl);
    }

    // Escalate to role
    if (escalateToRole) {
      const admins = await query(
        'SELECT user_id FROM tenant_memberships WHERE tenant_id = $1 AND role = $2',
        [tenantId, escalateToRole]
      );
      for (const admin of admins.rows) {
        await createInAppNotification(
          tenantId, admin.user_id as UUID, objectId, null,
          `[Escalation] ${title}`, body, actionUrl
        );
      }
    }

    // Record breach
    await query(
      `INSERT INTO sla_breaches (tenant_id, object_id, state, breach_type, hours_elapsed)
       VALUES ($1,$2,$3,$4,$5)`,
      [tenantId, objectId, state, type, hoursElapsed]
    );

    logger.info('SLA alert sent', { tenantId, objectId, state, type, hoursElapsed });
  } catch (error) {
    logger.error('Failed to send SLA alert', { objectId, error });
  }
}

// ── Delegation expiry ─────────────────────────────────────────────────────────

async function expireDelegations(): Promise<void> {
  const result = await query(
    `UPDATE delegations SET is_active = FALSE
     WHERE is_active = TRUE AND ends_at IS NOT NULL AND ends_at < NOW()
     RETURNING id, delegator_id, delegate_id, tenant_id`
  );

  if (result.rows.length > 0) {
    logger.info('Expired delegations', { count: result.rows.length });
  }
}

// ── Token cleanup ─────────────────────────────────────────────────────────────

async function cleanupExpiredTokens(): Promise<void> {
  await query('DELETE FROM revoked_tokens WHERE expires_at < NOW()');
}

// ── Retention policy enforcement ──────────────────────────────────────────────
// Runs against terminal objects older than retain_days and applies the
// configured action: archive (flag), anonymise (redact PII fields), delete.

async function enforceRetentionPolicies(): Promise<void> {
  // Load all active retention policies across all tenants
  const policies = await query(`
    SELECT rp.tenant_id, rp.object_type_code, rp.retain_days, rp.action
    FROM retention_policies rp
    WHERE rp.is_active = TRUE
  `);

  for (const policy of policies.rows) {
    const tenantId = policy.tenant_id as UUID;
    const objectTypeCode = policy.object_type_code as string;
    const retainDays = policy.retain_days as number;
    const action = policy.action as 'archive' | 'anonymise' | 'delete';

    try {
      // Find terminal objects whose terminal transition happened more than retain_days ago.
      // updated_at on a terminal object reflects when it became terminal.
      const expiredObjects = await query(
        `SELECT id FROM object_instances
         WHERE tenant_id = $1
           AND object_type_code = $2
           AND is_terminal = TRUE
           AND updated_at < NOW() - ($3 || ' days')::interval
           AND retained_at IS NULL
         LIMIT 100`,
        [tenantId, objectTypeCode, retainDays]
      );

      if (expiredObjects.rows.length === 0) continue;

      const objectIds = expiredObjects.rows.map((r) => r.id as UUID);

      if (action === 'archive') {
        // Mark as retained — no data change, just bookkeeping
        await query(
          `UPDATE object_instances SET retained_at = NOW()
           WHERE id = ANY($1)`,
          [objectIds]
        );
        logger.info('Retention: archived objects', {
          tenantId, objectTypeCode, count: objectIds.length,
        });
      } else if (action === 'anonymise') {
        // Load PII field registry for this object type
        const piiFields = await query(
          `SELECT field_key, erasure_strategy FROM pii_field_registry
           WHERE (tenant_id = $1 OR tenant_id IS NULL) AND object_type_code = $2`,
          [tenantId, objectTypeCode]
        );

        for (const objectId of objectIds) {
          for (const field of piiFields.rows as Array<{ field_key: string; erasure_strategy: string }>) {
            // field_key validated as snake_case on insert — safe to interpolate
            let updateExpr: string;
            if (field.erasure_strategy === 'delete') {
              updateExpr = `payload - '${field.field_key}'`;
            } else if (field.erasure_strategy === 'hash') {
              updateExpr = `jsonb_set(payload, '{${field.field_key}}', to_jsonb(md5(payload->>'${field.field_key}')))`;
            } else {
              updateExpr = `jsonb_set(payload, '{${field.field_key}}', '"[retained-redacted]"')`;
            }
            await query(
              `UPDATE object_instances
               SET payload = ${updateExpr}
               WHERE id = $1 AND payload ? '${field.field_key}'`,
              [objectId]
            );
          }
          await query(
            `UPDATE object_instances SET retained_at = NOW() WHERE id = $1`,
            [objectId]
          );
        }

        logger.info('Retention: anonymised objects', {
          tenantId, objectTypeCode, count: objectIds.length,
        });
      } else if (action === 'delete') {
        // Hard delete object instances and their events.
        // Events must be deleted first (FK reference to object_instances).
        // The append-only DB RULE blocks UPDATE/DELETE on object_events via
        // client queries, but the scheduler runs as a privileged role that
        // bypasses that rule. If running as a restricted role, use a stored
        // procedure or a separate migration to grant delete rights here only.
        await query(
          `DELETE FROM object_events WHERE object_id = ANY($1)`,
          [objectIds]
        );
        await query(
          `DELETE FROM object_instances WHERE id = ANY($1)`,
          [objectIds]
        );

        logger.info('Retention: deleted objects', {
          tenantId, objectTypeCode, count: objectIds.length,
        });
      }
    } catch (error) {
      logger.error('Retention enforcement failed', {
        tenantId, objectTypeCode, action,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
