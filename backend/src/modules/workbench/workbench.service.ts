import { query } from '../../lib/db';
import { logger } from '../../lib/logger';
import {
  ActorContext, UUID, Workstep, Transition,
  ObjectInstance, PaginatedResult, PaginationParams,
} from '../../lib/types';
import { listWorksteps, listTransitions, rowToWorkstep, rowToTransition } from '../dictionary/dictionary.service';
import { canExecuteTransition } from '../../lib/actor';

// ─────────────────────────────────────────────────────────────────────────────
// Workbench Service
// Resolves the dynamic Plan and Work queue for the logged-in actor.
// Everything here is actor-context-driven — no hardcoded menus.
// ─────────────────────────────────────────────────────────────────────────────

// ── Plan resolution ───────────────────────────────────────────────────────────

export interface PlanWorkstep {
  workstep: Workstep;
  initiation_transition: Transition;
  object_type_name: string;
}

export async function resolvePlan(actor: ActorContext): Promise<PlanWorkstep[]> {
  if (!actor.tenant_id) return [];

  // Load all active initiation worksteps
  const worksteps = await listWorksteps(actor.tenant_id, undefined, true);
  const initiationWorksteps = worksteps.filter((ws) => ws.workstep_type === 'initiate');

  const plan: PlanWorkstep[] = [];

  for (const ws of initiationWorksteps) {
    // Role/team check on workstep
    if (!actorCanAccessWorkstep(actor, ws)) continue;

    // Load initiation transition(s)
    for (const transKey of ws.transition_keys) {
      const trans = await loadActiveTransition(actor.tenant_id, ws.object_type_code, transKey);
      if (!trans || !trans.is_initiation) continue;
      if (!canExecuteTransition(actor, trans.allowed_roles, trans.allowed_teams)) continue;

      // Load object type name
      const otResult = await query(
        'SELECT name FROM dictionary_object_types WHERE tenant_id = $1 AND code = $2 AND is_active = TRUE',
        [actor.tenant_id, ws.object_type_code]
      );

      plan.push({
        workstep: ws,
        initiation_transition: trans,
        object_type_name: otResult.rows[0]?.name as string ?? ws.object_type_code,
      });
      break; // One initiation transition per workstep
    }
  }

  return plan;
}

// ── Work queue resolution ─────────────────────────────────────────────────────

export interface QueueItem {
  object: ObjectInstance;
  workstep: Workstep;
  available_transitions: Transition[];
}

export interface WorkQueueFilters {
  assignment?: 'mine' | 'unassigned' | 'all';
  object_type_code?: string;
  current_state?: string[];
  limit?: number;
  cursor?: string;
}

export async function resolveWorkQueue(
  actor: ActorContext,
  filters: WorkQueueFilters = {}
): Promise<PaginatedResult<ObjectInstance & { workstep_name: string; available_actions: string[] }>> {
  if (!actor.tenant_id) return { data: [], next_cursor: null, total: 0 };

  const { assignment = 'mine', object_type_code, current_state, limit = 50, cursor } = filters;

  const conditions: string[] = ['oi.tenant_id = $1', 'oi.is_terminal = FALSE'];
  const params: unknown[] = [actor.tenant_id];
  let i = 2;

  // Load actor's effective user IDs (own + delegators' work)
  const actorIds = [actor.user_id, ...actor.delegation_as];

  if (assignment === 'mine') {
    conditions.push(`oi.effective_assigned_to = ANY($${i++})`);
    params.push(actorIds);
  } else if (assignment === 'unassigned') {
    conditions.push('oi.effective_assigned_to IS NULL');
  }
  // 'all' = no filter

  if (object_type_code) {
    conditions.push(`oi.object_type_code = $${i++}`);
    params.push(object_type_code);
  }

  if (current_state && current_state.length > 0) {
    conditions.push(`oi.current_state = ANY($${i++})`);
    params.push(current_state);
  }

  if (cursor) {
    conditions.push(`oi.updated_at < $${i++}`);
    params.push(new Date(Buffer.from(cursor, 'base64').toString()));
  }

  // Only show objects the actor's worksteps cover
  const operateWorksteps = (await listWorksteps(actor.tenant_id, undefined, true))
    .filter((ws) => ws.workstep_type === 'operate' && actorCanAccessWorkstep(actor, ws));

  if (operateWorksteps.length === 0) {
    return { data: [], next_cursor: null, total: 0 };
  }

  // Build state filter from workstep queue filters
  const reachableStates = new Set<string>();
  const reachableTypes = new Set<string>();

  for (const ws of operateWorksteps) {
    reachableTypes.add(ws.object_type_code);
    if ((ws.queue_filter as Record<string, unknown>).current_state_in) {
      const statesIn = (ws.queue_filter as { current_state_in: string[] }).current_state_in;
      statesIn.forEach((s) => reachableStates.add(s));
    }
  }

  if (object_type_code) {
    if (!reachableTypes.has(object_type_code)) {
      return { data: [], next_cursor: null, total: 0 };
    }
  } else {
    conditions.push(`oi.object_type_code = ANY($${i++})`);
    params.push([...reachableTypes]);
  }

  if (reachableStates.size > 0 && !current_state) {
    conditions.push(`oi.current_state = ANY($${i++})`);
    params.push([...reachableStates]);
  }

  // Count query
  const countResult = await query(
    `SELECT COUNT(*) FROM object_instances oi WHERE ${conditions.join(' AND ')}`,
    params
  );
  const total = parseInt(countResult.rows[0].count as string);

  // Main query
  params.push(Math.min(limit, 200));
  const dataResult = await query(
    `SELECT oi.* FROM object_instances oi
     WHERE ${conditions.join(' AND ')}
     ORDER BY oi.updated_at DESC
     LIMIT $${i++}`,
    params
  );

  // Load available actions for each object (lightweight check)
  const activeTransitions = await loadAllActiveTransitions(actor.tenant_id);

  const data = dataResult.rows.map((row) => {
    const obj = rowToObjectInstance(row);
    const available = activeTransitions
      .filter(
        (t) =>
          !t.is_initiation &&
          t.object_type_code === obj.object_type_code &&
          (t.from_states.length === 0 || t.from_states.includes(obj.current_state)) &&
          canExecuteTransition(actor, t.allowed_roles, t.allowed_teams)
      )
      .map((t) => t.transition_key);

    return {
      ...obj,
      workstep_name: operateWorksteps.find(
        (ws) => ws.object_type_code === obj.object_type_code
      )?.name ?? '',
      available_actions: available,
    };
  });

  const lastItem = data[data.length - 1];
  const nextCursor =
    data.length === limit && lastItem
      ? Buffer.from(lastItem.updated_at.toISOString()).toString('base64')
      : null;

  return { data, next_cursor: nextCursor, total };
}

// ── Object queries ────────────────────────────────────────────────────────────

export async function getObject(
  tenantId: UUID,
  objectId: UUID
): Promise<ObjectInstance | null> {
  const result = await query(
    'SELECT * FROM object_instances WHERE id = $1 AND tenant_id = $2',
    [objectId, tenantId]
  );
  return result.rows.length > 0 ? rowToObjectInstance(result.rows[0]) : null;
}

export async function getObjectEvents(
  tenantId: UUID,
  objectId: UUID
): Promise<
  Array<{
    id: UUID;
    seq: number;
    transition_key: string;
    actor_id: UUID;
    actor_name: string;
    from_state: string | null;
    to_state: string;
    payload: Record<string, unknown>;
    applied_at: Date;
  }>
> {
  const result = await query(
    `SELECT oe.*, u.display_name as actor_name
     FROM object_events oe
     JOIN users u ON u.id = oe.actor_id
     WHERE oe.object_id = $1 AND oe.tenant_id = $2
     ORDER BY oe.seq ASC`,
    [objectId, tenantId]
  );

  return result.rows.map((r) => ({
    id: r.id as UUID,
    seq: r.seq as number,
    transition_key: r.transition_key as string,
    actor_id: r.actor_id as UUID,
    actor_name: r.actor_name as string,
    from_state: r.from_state as string | null,
    to_state: r.to_state as string,
    payload: (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as Record<string, unknown>,
    applied_at: r.applied_at as Date,
  }));
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function actorCanAccessWorkstep(actor: ActorContext, ws: Workstep): boolean {
  const roleAllowed =
    ws.allowed_roles.length === 0 ||
    (actor.tenant_role !== null && ws.allowed_roles.includes(actor.tenant_role));

  if (!roleAllowed) return false;

  if (ws.allowed_teams.length > 0) {
    return ws.allowed_teams.some((t) => actor.team_ids.includes(t));
  }

  return true;
}

async function loadActiveTransition(
  tenantId: UUID,
  code: string,
  key: string
): Promise<Transition | null> {
  const result = await query(
    `SELECT * FROM dictionary_transitions
     WHERE tenant_id = $1 AND object_type_code = $2
       AND transition_key = $3 AND is_active = TRUE`,
    [tenantId, code, key]
  );
  return result.rows.length > 0 ? rowToTransition(result.rows[0]) : null;
}

let transitionCache: Map<string, Transition[]> = new Map();
let transitionCacheTsMap: Map<string, number> = new Map();

async function loadAllActiveTransitions(tenantId: UUID): Promise<Transition[]> {
  const now = Date.now();
  const ts = transitionCacheTsMap.get(tenantId) ?? 0;
  if (transitionCache.has(tenantId) && now - ts < 30_000) {
    return transitionCache.get(tenantId)!;
  }

  const result = await query(
    `SELECT * FROM dictionary_transitions WHERE tenant_id = $1 AND is_active = TRUE`,
    [tenantId]
  );

  const transitions = result.rows.map(rowToTransition);
  transitionCache.set(tenantId, transitions);
  transitionCacheTsMap.set(tenantId, now);
  return transitions;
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
