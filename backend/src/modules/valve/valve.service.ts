import { PoolClient } from 'pg';
import { withTransaction } from '../../lib/db';
import { logger } from '../../lib/logger';
import { publish } from '../../lib/cache';
import { computeEventFingerprint, computeProjectionFingerprint } from '../../lib/fingerprint';
import { canExecuteTransition } from '../../lib/actor';
import { validatePayloadAgainstFields } from './payload.validator';
import { resolveEffectiveAssignedTo } from '../assignment/assignment.service';
import {
  AppResult, ok, err,
  AppendEventInput, AppendEventOutput,
  ObjectInstance, ObjectEvent, Transition,
  FieldError, UUID, TenantRole,
} from '../../lib/types';
import {
  valveLatency, valveCounter, eventThroughput,
} from '../../lib/metrics';

// ─────────────────────────────────────────────────────────────────────────────
// THE VALVE — append_event()
//
// CONSTITUTION:
//  - This is the ONLY function that may write to object_instances or object_events.
//  - Every call must provide an idempotency_key.
//  - All role checks, state checks, and payload validation happen here.
//  - The transaction is SERIALIZABLE on the object row.
//  - Effects are published post-commit, asynchronously.
//  - A failed effect NEVER rolls back the committed event.
// ─────────────────────────────────────────────────────────────────────────────

export async function appendEvent(
  input: AppendEventInput
): Promise<AppResult<AppendEventOutput>> {
  const timer = valveLatency.startTimer({
    tenant_id: input.tenant_id,
    object_type_code: input.object_type_code,
    transition_key: input.transition_key,
  });

  let result: AppResult<AppendEventOutput>;

  try {
    result = await executeValve(input);
  } catch (error) {
    timer({ ok: 'false' });
    valveCounter.inc({
      tenant_id: input.tenant_id,
      object_type_code: input.object_type_code,
      transition_key: input.transition_key,
      result: 'error',
    });
    logger.error('Valve unexpected error', {
      error: error instanceof Error ? error.message : String(error),
      input: { ...input, actor: { user_id: input.actor.user_id } },
    });
    return err('INTERNAL_ERROR', 'Unexpected error during event processing');
  }

  timer({ ok: result.ok ? 'true' : 'false' });
  valveCounter.inc({
    tenant_id: input.tenant_id,
    object_type_code: input.object_type_code,
    transition_key: input.transition_key,
    result: result.ok ? 'ok' : (result as { ok: false; code: string }).code,
  });

  return result;
}

async function executeValve(
  input: AppendEventInput
): Promise<AppResult<AppendEventOutput>> {
  const {
    tenant_id, object_type_code, transition_key,
    actor, idempotency_key, payload, object_id,
    assigned_to, metadata,
  } = input;

  // ── STEP 1: Idempotency pre-check (outside transaction — fast path) ───────

  const precheck = await checkIdempotencyPrecheck(tenant_id, idempotency_key);
  if (precheck) {
    logger.debug('Valve: idempotent replay', { tenant_id, idempotency_key });
    return ok({
      ok: true,
      object_id: precheck.object_id,
      event_id: precheck.id,
      seq: precheck.seq,
      from_state: precheck.from_state,
      to_state: precheck.to_state,
      is_terminal: false,
      replayed: true,
    });
  }

  return withTransaction(async (client) => {
    await client.query(`SET LOCAL app.tenant_id = '${tenant_id}'`);

    // ── STEP 2: Load transition definition ─────────────────────────────────

    const transResult = await client.query(
      `SELECT * FROM dictionary_transitions
       WHERE tenant_id = $1 AND object_type_code = $2
         AND transition_key = $3 AND is_active = TRUE`,
      [tenant_id, object_type_code, transition_key]
    );

    if (transResult.rows.length === 0) {
      return err(
        'INVALID_TRANSITION',
        `Transition '${transition_key}' not found or not active for '${object_type_code}'`
      );
    }

    const transition = rowToTransition(transResult.rows[0]);

    // ── STEP 3: Role check ─────────────────────────────────────────────────

    if (!canExecuteTransition(actor, transition.allowed_roles as TenantRole[], transition.allowed_teams)) {
      logger.warn('Valve: role denied', {
        tenant_id, transition_key,
        actor_role: actor.tenant_role,
        allowed_roles: transition.allowed_roles,
      });
      return err(
        'ROLE_DENIED',
        `Role '${actor.tenant_role ?? 'none'}' cannot execute '${transition_key}'`
      );
    }

    // ── STEP 4: Payload validation ─────────────────────────────────────────

    const fieldErrors: FieldError[] = validatePayloadAgainstFields(
      payload,
      transition.payload_fields
    );

    if (fieldErrors.length > 0) {
      return err('VALIDATION_ERROR', 'Payload validation failed', fieldErrors);
    }

    // ── STEP 5: Load object type ───────────────────────────────────────────

    const otResult = await client.query(
      `SELECT terminal_states, sla_config, default_assignment
       FROM dictionary_object_types
       WHERE tenant_id = $1 AND code = $2 AND is_active = TRUE`,
      [tenant_id, object_type_code]
    );

    const terminalStates: string[] = otResult.rows.length > 0
      ? (otResult.rows[0].terminal_states as string[])
      : [];

    // ── STEP 6: Initiation path ────────────────────────────────────────────

    if (transition.is_initiation) {
      return await handleInitiation(
        client, tenant_id, object_type_code, transition,
        actor, idempotency_key, payload, assigned_to,
        terminalStates, metadata ?? {}
      );
    }

    // ── STEP 7: Operate path — require object_id ───────────────────────────

    if (!object_id) {
      return err('VALIDATION_ERROR', 'object_id required for non-initiation transitions');
    }

    // ── STEP 8: Load object FOR UPDATE (serializable) ──────────────────────

    const objResult = await client.query(
      `SELECT * FROM object_instances
       WHERE id = $1 AND tenant_id = $2
       FOR UPDATE`,
      [object_id, tenant_id]
    );

    if (objResult.rows.length === 0) {
      return err('NOT_FOUND', 'Object not found');
    }

    const obj = rowToObjectInstance(objResult.rows[0]);

    // ── STEP 9: Terminal state check ───────────────────────────────────────

    if (obj.is_terminal && !transition.is_reopen) {
      return err(
        'TERMINAL_STATE',
        `Object is in terminal state '${obj.current_state}' and this transition is not marked as reopen`
      );
    }

    // ── STEP 10: From-state check ──────────────────────────────────────────

    if (
      !transition.is_reopen &&
      transition.from_states.length > 0 &&
      !transition.from_states.includes(obj.current_state)
    ) {
      return err(
        'INVALID_TRANSITION',
        `Cannot '${transition.name}' from state '${obj.current_state}'. ` +
        `Valid from: ${transition.from_states.join(', ')}`
      );
    }

    // ── STEP 11: Advisory lock (prevent concurrent writes to same object) ──

    const lockKey = hashLockKey(object_id);
    await client.query(`SELECT pg_advisory_xact_lock($1)`, [lockKey]);

    // ── STEP 12: Idempotency check inside transaction ──────────────────────

    const idempResult = await client.query(
      `SELECT id, object_id, seq, from_state, to_state
       FROM object_events
       WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenant_id, idempotency_key]
    );

    if (idempResult.rows.length > 0) {
      const ev = idempResult.rows[0];
      return ok({
        ok: true,
        object_id: ev.object_id as UUID,
        event_id: ev.id as UUID,
        seq: ev.seq as number,
        from_state: ev.from_state as string | null,
        to_state: ev.to_state as string,
        is_terminal: terminalStates.includes(ev.to_state as string),
        replayed: true,
      });
    }

    // ── STEP 13: Assignment resolution ────────────────────────────────────

    const effectiveAssignedTo = await resolveEffectiveAssignedTo(
      client, tenant_id, transition, actor, obj, assigned_to
    );

    // ── STEP 14: Compute new state & payload ───────────────────────────────

    const nextSeq = obj.seq + 1;
    const toState = transition.to_state;
    const isTerminal = terminalStates.includes(toState);
    const newPayload = { ...obj.payload, ...payload };

    const eventFingerprint = computeEventFingerprint(object_id, nextSeq, payload);
    const projectionFingerprint = computeProjectionFingerprint(
      object_id, nextSeq, toState, newPayload
    );

    // ── STEP 15: Write event (append-only) ────────────────────────────────

    const eventResult = await client.query(
      `INSERT INTO object_events
         (object_id, tenant_id, seq, transition_key, actor_id,
          from_state, to_state, payload, fingerprint, idempotency_key, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id`,
      [
        object_id, tenant_id, nextSeq, transition_key, actor.user_id,
        obj.current_state, toState,
        JSON.stringify(payload),
        eventFingerprint, idempotency_key,
        JSON.stringify(metadata ?? {}),
      ]
    );

    const eventId = eventResult.rows[0].id as UUID;

    // ── STEP 16: Update projection ─────────────────────────────────────────

    await client.query(
      `UPDATE object_instances SET
         current_state = $1,
         seq = $2,
         payload = $3,
         is_terminal = $4,
         fingerprint = $5,
         assigned_to = COALESCE($6, assigned_to),
         effective_assigned_to = $7,
         sla_warning_sent_at = CASE WHEN $1 != current_state THEN NULL ELSE sla_warning_sent_at END,
         updated_at = NOW()
       WHERE id = $8`,
      [
        toState, nextSeq, JSON.stringify(newPayload),
        isTerminal, projectionFingerprint,
        assigned_to ?? null, effectiveAssignedTo,
        object_id,
      ]
    );

    // ── POST-COMMIT: publish domain event ─────────────────────────────────
    // This happens synchronously here but effects runner processes it async.

    setImmediate(async () => {
      try {
        await publish('greenfield:events', {
          event_type: 'TRANSITION_APPLIED',
          event_id: eventId,
          object_id,
          tenant_id,
          object_type_code,
          transition_key,
          from_state: obj.current_state,
          to_state: toState,
          actor_id: actor.user_id,
          payload,
          projection: newPayload,
          effects: transition.effects,
          is_terminal: isTerminal,
          applied_at: new Date().toISOString(),
        });
      } catch (e) {
        logger.error('Failed to publish domain event', { eventId, error: e });
      }
    });

    eventThroughput.inc({ tenant_id, object_type_code });

    logger.info('Valve: event committed', {
      tenant_id, object_type_code, transition_key,
      object_id, event_id: eventId, seq: nextSeq,
      from: obj.current_state, to: toState,
    });

    return ok({
      ok: true,
      object_id,
      event_id: eventId,
      seq: nextSeq,
      from_state: obj.current_state,
      to_state: toState,
      is_terminal: isTerminal,
      replayed: false,
    });

  }, tenant_id);
}

// ── Initiation path ───────────────────────────────────────────────────────────

async function handleInitiation(
  client: PoolClient,
  tenant_id: UUID,
  object_type_code: string,
  transition: ReturnType<typeof rowToTransition>,
  actor: AppendEventInput['actor'],
  idempotency_key: string,
  payload: Record<string, unknown>,
  assigned_to: UUID | undefined,
  terminalStates: string[],
  metadata: Record<string, unknown>
): Promise<AppResult<AppendEventOutput>> {
  // Lock for this initiation
  const lockKey = hashLockKey(`${tenant_id}:${object_type_code}:${idempotency_key}`);
  await client.query(`SELECT pg_advisory_xact_lock($1)`, [lockKey]);

  // Idempotency check for initiation
  const iKeyResult = await client.query(
    `SELECT object_id FROM initiation_keys
     WHERE tenant_id = $1 AND object_type_code = $2 AND idempotency_key = $3`,
    [tenant_id, object_type_code, idempotency_key]
  );

  if (iKeyResult.rows.length > 0) {
    const existingObjectId = iKeyResult.rows[0].object_id as UUID;
    const evResult = await client.query(
      `SELECT id, seq, from_state, to_state FROM object_events
       WHERE object_id = $1 AND seq = 0`,
      [existingObjectId]
    );
    const ev = evResult.rows[0];
    return ok({
      ok: true,
      object_id: existingObjectId,
      event_id: ev.id as UUID,
      seq: 0,
      from_state: null,
      to_state: ev.to_state as string,
      is_terminal: terminalStates.includes(ev.to_state as string),
      replayed: true,
    });
  }

  const toState = transition.to_state;
  const isTerminal = terminalStates.includes(toState);
  const effectiveAssignedTo = assigned_to ?? actor.user_id;

  const fingerprint = computeProjectionFingerprint(
    'new', 0, toState, payload
  );

  // Create object instance
  const objResult = await client.query(
    `INSERT INTO object_instances
       (tenant_id, object_type_code, current_state, seq,
        assigned_to, effective_assigned_to, payload, is_terminal, fingerprint)
     VALUES ($1,$2,$3,0,$4,$5,$6,$7,$8)
     RETURNING id`,
    [
      tenant_id, object_type_code, toState,
      assigned_to ?? actor.user_id,
      effectiveAssignedTo,
      JSON.stringify(payload),
      isTerminal,
      fingerprint,
    ]
  );

  const objectId = objResult.rows[0].id as UUID;

  const eventFingerprint = computeEventFingerprint(objectId, 0, payload);

  // Append initiation event
  const eventResult = await client.query(
    `INSERT INTO object_events
       (object_id, tenant_id, seq, transition_key, actor_id,
        from_state, to_state, payload, fingerprint, idempotency_key, metadata)
     VALUES ($1,$2,0,$3,$4,NULL,$5,$6,$7,$8,$9)
     RETURNING id`,
    [
      objectId, tenant_id, transition.transition_key, actor.user_id,
      toState, JSON.stringify(payload), eventFingerprint,
      idempotency_key, JSON.stringify(metadata),
    ]
  );

  const eventId = eventResult.rows[0].id as UUID;

  // Record initiation key
  await client.query(
    `INSERT INTO initiation_keys (tenant_id, object_type_code, idempotency_key, object_id)
     VALUES ($1,$2,$3,$4)`,
    [tenant_id, object_type_code, idempotency_key, objectId]
  );

  // Publish domain event post-commit
  setImmediate(async () => {
    try {
      await publish('greenfield:events', {
        event_type: 'TRANSITION_APPLIED',
        event_id: eventId,
        object_id: objectId,
        tenant_id,
        object_type_code,
        transition_key: transition.transition_key,
        from_state: null,
        to_state: toState,
        actor_id: actor.user_id,
        payload,
        projection: payload,
        effects: transition.effects,
        is_terminal: isTerminal,
        applied_at: new Date().toISOString(),
      });
    } catch (e) {
      logger.error('Failed to publish initiation domain event', { eventId, error: e });
    }
  });

  eventThroughput.inc({ tenant_id, object_type_code });

  logger.info('Valve: initiation committed', {
    tenant_id, object_type_code, object_id: objectId, event_id: eventId,
  });

  return ok({
    ok: true,
    object_id: objectId,
    event_id: eventId,
    seq: 0,
    from_state: null,
    to_state: toState,
    is_terminal: isTerminal,
    replayed: false,
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function checkIdempotencyPrecheck(
  tenantId: UUID,
  idempotencyKey: string
): Promise<ObjectEvent | null> {
  const { query: dbQuery } = await import('../../lib/db');
  const result = await dbQuery(
    `SELECT id, object_id, seq, from_state, to_state
     FROM object_events
     WHERE tenant_id = $1 AND idempotency_key = $2`,
    [tenantId, idempotencyKey]
  );
  return result.rows.length > 0 ? (result.rows[0] as unknown as ObjectEvent) : null;
}

function hashLockKey(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    const char = key.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash;
  }
  return Math.abs(hash);
}

function rowToTransition(r: Record<string, unknown>) {
  const parseJson = (val: unknown) =>
    val ? (typeof val === 'string' ? JSON.parse(val) : val) : null;

  return {
    transition_key: r.transition_key as string,
    name: r.name as string,
    from_states: (r.from_states as string[]) ?? [],
    to_state: r.to_state as string,
    is_initiation: r.is_initiation as boolean,
    is_reopen: r.is_reopen as boolean,
    allowed_roles: (r.allowed_roles as string[]) ?? [],
    allowed_teams: (r.allowed_teams as UUID[]) ?? [],
    payload_fields: (parseJson(r.payload_fields) ?? []) as import('../../lib/types').PayloadField[],
    assignment_policy: parseJson(r.assignment_policy) as import('../../lib/types').AssignmentPolicy | null,
    effects: (parseJson(r.effects) ?? []) as import('../../lib/types').EffectDefinition[],
  };
}

function rowToObjectInstance(r: Record<string, unknown>): ObjectInstance {
  return {
    id: r.id as UUID,
    tenant_id: r.tenant_id as UUID,
    object_type_code: r.object_type_code as string,
    current_state: r.current_state as string,
    seq: r.seq as number,
    assigned_to: r.assigned_to as UUID | null,
    effective_assigned_to: r.effective_assigned_to as UUID | null,
    payload: (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as Record<string, unknown>,
    is_terminal: r.is_terminal as boolean,
    fingerprint: r.fingerprint as string,
    sla_warning_sent_at: r.sla_warning_sent_at as Date | null,
    sla_breached_at: r.sla_breached_at as Date | null,
    created_at: r.created_at as Date,
    updated_at: r.updated_at as Date,
  };
}
