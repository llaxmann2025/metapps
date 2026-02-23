import { PoolClient } from 'pg';
import { query, withTransaction } from '../../lib/db';
import { logger } from '../../lib/logger';
import { cacheGet, cacheSet, cacheDel, cacheDelPattern } from '../../lib/cache';
import {
  AppResult, ok, err, UUID,
  ObjectType, Transition, Workstep,
  PayloadField, WidgetType, TenantRole,
  AssignmentPolicy, EffectDefinition, SlaConfig,
} from '../../lib/types';

// ─────────────────────────────────────────────────────────────────────────────
// Dictionary Service
// Manages object types, transitions, worksteps and the publish pipeline.
// ─────────────────────────────────────────────────────────────────────────────

const CACHE_TTL = 300; // 5 minutes
const SUPPORTED_WIDGETS: WidgetType[] = [
  'text','textarea','number','date','datetime',
  'select','multiselect','user_picker','file',
  'checkbox','currency','computed',
];

// ── Object Types ──────────────────────────────────────────────────────────────

export async function createObjectType(
  tenantId: UUID | null,
  code: string,
  name: string,
  description: string | null,
  terminalStates: string[],
  createdBy: UUID,
  opts: {
    icon?: string;
    color?: string;
    sla_config?: SlaConfig[];
    default_assignment?: AssignmentPolicy;
    lineage_root_id?: UUID;
    lineage_parent_id?: UUID;
  } = {}
): Promise<AppResult<ObjectType>> {
  if (!/^[a-z][a-z0-9_]*$/.test(code)) {
    return err('VALIDATION_ERROR', 'code must be snake_case starting with a letter');
  }
  if (terminalStates.length === 0) {
    return err('VALIDATION_ERROR', 'At least one terminal state is required');
  }

  const result = await query(
    `INSERT INTO dictionary_object_types
       (tenant_id, code, name, description, terminal_states, icon, color,
        sla_config, default_assignment, lineage_root_id, lineage_parent_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     RETURNING *`,
    [
      tenantId,
      code, name, description,
      terminalStates,
      opts.icon ?? null,
      opts.color ?? null,
      JSON.stringify(opts.sla_config ?? []),
      opts.default_assignment ? JSON.stringify(opts.default_assignment) : null,
      opts.lineage_root_id ?? null,
      opts.lineage_parent_id ?? null,
      createdBy,
    ]
  );

  await invalidateDictionaryCache(tenantId, code);
  return ok(rowToObjectType(result.rows[0]));
}

export async function getActiveObjectType(
  tenantId: UUID,
  code: string
): Promise<ObjectType | null> {
  const cacheKey = `dict:ot:${tenantId}:${code}`;
  const cached = await cacheGet<ObjectType>(cacheKey);
  if (cached) return cached;

  const result = await query(
    `SELECT * FROM dictionary_object_types
     WHERE tenant_id = $1 AND code = $2 AND is_active = TRUE`,
    [tenantId, code]
  );

  if (result.rows.length === 0) return null;
  const ot = rowToObjectType(result.rows[0]);
  await cacheSet(cacheKey, ot, CACHE_TTL);
  return ot;
}

export async function listObjectTypes(
  tenantId: UUID,
  activeOnly = false
): Promise<ObjectType[]> {
  const conditions = activeOnly
    ? 'WHERE tenant_id = $1 AND is_active = TRUE'
    : 'WHERE tenant_id = $1';
  const result = await query(
    `SELECT * FROM dictionary_object_types ${conditions} ORDER BY name`,
    [tenantId]
  );
  return result.rows.map(rowToObjectType);
}

// ── Transitions ───────────────────────────────────────────────────────────────

export async function createTransition(
  tenantId: UUID | null,
  objectTypeCode: string,
  data: {
    transition_key: string;
    name: string;
    from_states: string[];
    to_state: string;
    is_initiation: boolean;
    is_reopen?: boolean;
    allowed_roles: TenantRole[];
    allowed_teams?: UUID[];
    payload_fields?: PayloadField[];
    assignment_policy?: AssignmentPolicy;
    effects?: EffectDefinition[];
    confirmation_required?: boolean;
    confirmation_message?: string;
    visibility_condition?: Record<string, unknown>;
  },
  createdBy: UUID
): Promise<AppResult<Transition>> {
  // Validate payload fields
  if (data.payload_fields) {
    const fieldErr = validatePayloadFields(data.payload_fields);
    if (fieldErr) return err('VALIDATION_ERROR', fieldErr);
  }

  if (!/^[a-z][a-z0-9_]*$/.test(data.transition_key)) {
    return err('VALIDATION_ERROR', 'transition_key must be snake_case');
  }

  if (data.is_initiation && data.from_states.length > 0) {
    return err('VALIDATION_ERROR', 'Initiation transitions must have empty from_states');
  }

  const result = await query(
    `INSERT INTO dictionary_transitions
       (tenant_id, object_type_code, transition_key, name, from_states, to_state,
        is_initiation, is_reopen, allowed_roles, allowed_teams, payload_fields,
        assignment_policy, effects, confirmation_required, confirmation_message,
        visibility_condition, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING *`,
    [
      tenantId, objectTypeCode, data.transition_key, data.name,
      data.from_states, data.to_state, data.is_initiation,
      data.is_reopen ?? false,
      data.allowed_roles, data.allowed_teams ?? [],
      JSON.stringify(data.payload_fields ?? []),
      data.assignment_policy ? JSON.stringify(data.assignment_policy) : null,
      JSON.stringify(data.effects ?? []),
      data.confirmation_required ?? false,
      data.confirmation_message ?? null,
      data.visibility_condition ? JSON.stringify(data.visibility_condition) : null,
      createdBy,
    ]
  );

  await invalidateDictionaryCache(tenantId, objectTypeCode);
  return ok(rowToTransition(result.rows[0]));
}

export async function getActiveTransition(
  tenantId: UUID,
  objectTypeCode: string,
  transitionKey: string,
  client?: PoolClient
): Promise<Transition | null> {
  const cacheKey = `dict:tr:${tenantId}:${objectTypeCode}:${transitionKey}`;
  if (!client) {
    const cached = await cacheGet<Transition>(cacheKey);
    if (cached) return cached;
  }

  const exec = client
    ? (sql: string, p: unknown[]) => client.query(sql, p)
    : (sql: string, p: unknown[]) => query(sql, p);

  const result = await exec(
    `SELECT * FROM dictionary_transitions
     WHERE tenant_id = $1 AND object_type_code = $2
       AND transition_key = $3 AND is_active = TRUE`,
    [tenantId, objectTypeCode, transitionKey]
  );

  if (result.rows.length === 0) return null;
  const t = rowToTransition(result.rows[0]);
  if (!client) await cacheSet(cacheKey, t, CACHE_TTL);
  return t;
}

export async function listTransitions(
  tenantId: UUID,
  objectTypeCode?: string,
  activeOnly = false
): Promise<Transition[]> {
  const conditions: string[] = ['tenant_id = $1'];
  const params: unknown[] = [tenantId];
  let i = 2;

  if (objectTypeCode) { conditions.push(`object_type_code = $${i++}`); params.push(objectTypeCode); }
  if (activeOnly) { conditions.push('is_active = TRUE'); }

  const result = await query(
    `SELECT * FROM dictionary_transitions WHERE ${conditions.join(' AND ')} ORDER BY object_type_code, transition_key`,
    params
  );
  return result.rows.map(rowToTransition);
}

// ── Worksteps ─────────────────────────────────────────────────────────────────

export async function createWorkstep(
  tenantId: UUID | null,
  objectTypeCode: string,
  data: {
    workstep_code: string;
    name: string;
    workstep_type: 'initiate' | 'operate' | 'review';
    transition_keys: string[];
    allowed_roles: TenantRole[];
    allowed_teams?: UUID[];
    queue_filter?: Record<string, unknown>;
    display_fields?: string[];
    sort_config?: { field: string; direction: 'asc' | 'desc' };
    description?: string;
  },
  createdBy: UUID
): Promise<AppResult<Workstep>> {
  const result = await query(
    `INSERT INTO dictionary_worksteps
       (tenant_id, object_type_code, workstep_code, name, workstep_type,
        transition_keys, allowed_roles, allowed_teams, queue_filter,
        display_fields, sort_config, description, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      tenantId, objectTypeCode, data.workstep_code, data.name, data.workstep_type,
      data.transition_keys, data.allowed_roles, data.allowed_teams ?? [],
      JSON.stringify(data.queue_filter ?? {}),
      data.display_fields ?? [],
      JSON.stringify(data.sort_config ?? { field: 'updated_at', direction: 'desc' }),
      data.description ?? null,
      createdBy,
    ]
  );

  await invalidateDictionaryCache(tenantId, objectTypeCode);
  return ok(rowToWorkstep(result.rows[0]));
}

export async function listWorksteps(
  tenantId: UUID,
  objectTypeCode?: string,
  activeOnly = false
): Promise<Workstep[]> {
  const conditions: string[] = ['tenant_id = $1'];
  const params: unknown[] = [tenantId];
  let i = 2;

  if (objectTypeCode) { conditions.push(`object_type_code = $${i++}`); params.push(objectTypeCode); }
  if (activeOnly) { conditions.push('is_active = TRUE'); }

  const result = await query(
    `SELECT * FROM dictionary_worksteps WHERE ${conditions.join(' AND ')} ORDER BY workstep_type, name`,
    params
  );
  return result.rows.map(rowToWorkstep);
}

// ── Publish Pipeline ──────────────────────────────────────────────────────────

export async function publishObjectType(
  tenantId: UUID,
  objectTypeId: UUID,
  publishedBy: UUID
): Promise<AppResult<{ validation_result: Record<string, unknown>; version: number }>> {
  return withTransaction(async (client) => {
    // Load draft
    const draft = await client.query(
      'SELECT * FROM dictionary_object_types WHERE id = $1 AND tenant_id = $2',
      [objectTypeId, tenantId]
    );
    if (draft.rows.length === 0) return err('NOT_FOUND', 'Object type not found');
    const ot = rowToObjectType(draft.rows[0]);

    if (ot.is_active) return err('VALIDATION_ERROR', 'This version is already published');

    // Load transitions
    const transResult = await client.query(
      `SELECT * FROM dictionary_transitions
       WHERE tenant_id = $1 AND object_type_code = $2`,
      [tenantId, ot.code]
    );
    const transitions = transResult.rows.map(rowToTransition);

    // Load worksteps
    const wsResult = await client.query(
      `SELECT * FROM dictionary_worksteps
       WHERE tenant_id = $1 AND object_type_code = $2`,
      [tenantId, ot.code]
    );
    const worksteps = wsResult.rows.map(rowToWorkstep);

    // Validate
    const validation = validateForPublish(ot, transitions, worksteps);
    if (!validation.valid) {
      return err('PUBLISH_VALIDATION_FAIL', validation.errors.join('; '));
    }

    // Compute next version
    const versionResult = await client.query(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
       FROM dictionary_object_types
       WHERE tenant_id = $1 AND code = $2`,
      [tenantId, ot.code]
    );
    const nextVersion = versionResult.rows[0].next_version as number;

    // Deactivate old active version
    await client.query(
      `UPDATE dictionary_object_types SET is_active = FALSE
       WHERE tenant_id = $1 AND code = $2 AND is_active = TRUE AND id != $3`,
      [tenantId, ot.code, objectTypeId]
    );

    // Deactivate old transitions
    await client.query(
      `UPDATE dictionary_transitions SET is_active = FALSE
       WHERE tenant_id = $1 AND object_type_code = $2 AND is_active = TRUE`,
      [tenantId, ot.code]
    );

    // Deactivate old worksteps
    await client.query(
      `UPDATE dictionary_worksteps SET is_active = FALSE
       WHERE tenant_id = $1 AND object_type_code = $2 AND is_active = TRUE`,
      [tenantId, ot.code]
    );

    // Activate new version
    await client.query(
      `UPDATE dictionary_object_types
       SET is_active = TRUE, version = $1 WHERE id = $2`,
      [nextVersion, objectTypeId]
    );

    // Activate all transitions in this draft set
    const transIds = transitions.map((t) => t.id);
    if (transIds.length > 0) {
      await client.query(
        `UPDATE dictionary_transitions SET is_active = TRUE WHERE id = ANY($1)`,
        [transIds]
      );
    }

    // Activate all worksteps
    const wsIds = worksteps.map((w) => w.id);
    if (wsIds.length > 0) {
      await client.query(
        `UPDATE dictionary_worksteps SET is_active = TRUE WHERE id = ANY($1)`,
        [wsIds]
      );
    }

    // Audit record
    await client.query(
      `INSERT INTO publish_audit (tenant_id, object_type_code, object_type_version, published_by, validation_result)
       VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, ot.code, nextVersion, publishedBy, JSON.stringify(validation)]
    );

    // Notify global_admin if this is a native tenant definition
    if (!ot.lineage_root_id) {
      await notifyGlobalAdminNewLocalDefinition(client, tenantId, ot.code, ot.name);
    }

    await invalidateDictionaryCache(tenantId, ot.code);

    logger.info('Object type published', {
      tenantId, code: ot.code, version: nextVersion, publishedBy,
    });

    return ok({ validation_result: validation, version: nextVersion });
  });
}

// ── Publish validation ────────────────────────────────────────────────────────

function validateForPublish(
  ot: ObjectType,
  transitions: Transition[],
  worksteps: Workstep[]
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  // Must have terminal states
  if (ot.terminal_states.length === 0) {
    errors.push('Object type must have at least one terminal state');
  }

  // Must have at least one initiation transition
  const initTransitions = transitions.filter((t) => t.is_initiation);
  if (initTransitions.length === 0) {
    errors.push('Object type must have at least one initiation transition');
  }

  // Build state graph
  const allStates = new Set<string>();
  const reachable = new Set<string>();

  for (const t of transitions) {
    allStates.add(t.to_state);
    for (const s of t.from_states) allStates.add(s);
    if (t.is_initiation) reachable.add(t.to_state);
  }

  // BFS from initiation states
  const queue = [...reachable];
  while (queue.length > 0) {
    const state = queue.shift()!;
    for (const t of transitions) {
      if (t.from_states.includes(state) && !reachable.has(t.to_state)) {
        reachable.add(t.to_state);
        queue.push(t.to_state);
      }
    }
  }

  // Check all from_states are reachable (except terminal states used in is_reopen)
  for (const t of transitions) {
    if (!t.is_initiation) {
      for (const s of t.from_states) {
        if (!reachable.has(s) && !ot.terminal_states.includes(s)) {
          errors.push(`State '${s}' in transition '${t.transition_key}' is not reachable from initiation`);
        }
      }
    }
  }

  // Validate payload fields
  for (const t of transitions) {
    const fieldErr = validatePayloadFields(t.payload_fields);
    if (fieldErr) {
      errors.push(`Transition '${t.transition_key}': ${fieldErr}`);
    }
  }

  // Validate workstep transition references
  for (const ws of worksteps) {
    for (const tk of ws.transition_keys) {
      if (!transitions.find((t) => t.transition_key === tk)) {
        errors.push(`Workstep '${ws.workstep_code}' references unknown transition '${tk}'`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function validatePayloadFields(fields: PayloadField[]): string | null {
  for (const f of fields) {
    if (!SUPPORTED_WIDGETS.includes(f.widget)) {
      return `Field '${f.key}': unsupported widget type '${f.widget}'`;
    }
    if (!f.key || !/^[a-z][a-z0-9_]*$/.test(f.key)) {
      return `Field key '${f.key}' must be snake_case`;
    }
    if ((f.widget === 'select' || f.widget === 'multiselect') && !f.options && !f.options_from) {
      return `Field '${f.key}': select/multiselect must have options or options_from`;
    }
  }
  return null;
}

// ── Global Library ────────────────────────────────────────────────────────────

export async function listGlobalObjectTypes(): Promise<ObjectType[]> {
  const result = await query(
    `SELECT * FROM dictionary_object_types
     WHERE tenant_id IS NULL AND is_active = TRUE
     ORDER BY name`
  );
  return result.rows.map(rowToObjectType);
}

export async function adoptGlobalDefinition(
  globalObjectTypeId: UUID,
  tenantId: UUID,
  adoptedBy: UUID
): Promise<AppResult<{ tenant_object_id: UUID }>> {
  return withTransaction(async (client) => {
    // Load global object type
    const globalResult = await client.query(
      `SELECT * FROM dictionary_object_types WHERE id = $1 AND tenant_id IS NULL`,
      [globalObjectTypeId]
    );
    if (globalResult.rows.length === 0) {
      return err('NOT_FOUND', 'Global definition not found');
    }
    const globalOT = rowToObjectType(globalResult.rows[0]);

    // Clone object type into tenant scope
    const clonedOT = await client.query(
      `INSERT INTO dictionary_object_types
         (tenant_id, code, name, description, terminal_states, icon, color,
          default_assignment, sla_config, is_active, version,
          lineage_root_id, lineage_parent_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,FALSE,1,$10,$11,$12)
       RETURNING id`,
      [
        tenantId, globalOT.code, globalOT.name, globalOT.description,
        globalOT.terminal_states, globalOT.icon, globalOT.color,
        globalOT.default_assignment ? JSON.stringify(globalOT.default_assignment) : null,
        JSON.stringify(globalOT.sla_config),
        globalOT.lineage_root_id ?? globalObjectTypeId,
        globalObjectTypeId,
        adoptedBy,
      ]
    );
    const tenantObjectId = clonedOT.rows[0].id as UUID;

    // Clone transitions
    const globalTransitions = await client.query(
      `SELECT * FROM dictionary_transitions
       WHERE tenant_id IS NULL AND object_type_code = $1 AND is_active = TRUE`,
      [globalOT.code]
    );

    for (const row of globalTransitions.rows) {
      await client.query(
        `INSERT INTO dictionary_transitions
           (tenant_id, object_type_code, transition_key, name, from_states, to_state,
            is_initiation, is_reopen, allowed_roles, allowed_teams, payload_fields,
            assignment_policy, effects, is_active, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,FALSE,$14)`,
        [
          tenantId, row.object_type_code, row.transition_key, row.name,
          row.from_states, row.to_state, row.is_initiation, row.is_reopen,
          row.allowed_roles, row.allowed_teams, row.payload_fields,
          row.assignment_policy, row.effects, adoptedBy,
        ]
      );
    }

    // Clone worksteps
    const globalWorksteps = await client.query(
      `SELECT * FROM dictionary_worksteps
       WHERE tenant_id IS NULL AND object_type_code = $1 AND is_active = TRUE`,
      [globalOT.code]
    );

    for (const row of globalWorksteps.rows) {
      await client.query(
        `INSERT INTO dictionary_worksteps
           (tenant_id, object_type_code, workstep_code, name, workstep_type,
            transition_keys, allowed_roles, allowed_teams, queue_filter,
            display_fields, sort_config, description, is_active, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,FALSE,$13)`,
        [
          tenantId, row.object_type_code, row.workstep_code, row.name,
          row.workstep_type, row.transition_keys, row.allowed_roles,
          row.allowed_teams, row.queue_filter, row.display_fields,
          row.sort_config, row.description, adoptedBy,
        ]
      );
    }

    // Record adoption
    await client.query(
      `INSERT INTO global_adoptions
         (tenant_id, global_object_id, tenant_object_id, global_version, adopted_by)
       VALUES ($1,$2,$3,$4,$5)`,
      [tenantId, globalObjectTypeId, tenantObjectId, globalOT.version, adoptedBy]
    );

    logger.info('Global definition adopted', {
      tenantId, code: globalOT.code, globalObjectTypeId, tenantObjectId,
    });

    return ok({ tenant_object_id: tenantObjectId });
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function invalidateDictionaryCache(
  tenantId: UUID | null,
  code: string
): Promise<void> {
  if (tenantId) {
    await cacheDel(`dict:ot:${tenantId}:${code}`);
    await cacheDelPattern(`dict:tr:${tenantId}:${code}:*`);
    await cacheDelPattern(`dict:ws:${tenantId}:${code}:*`);
  }
}

async function notifyGlobalAdminNewLocalDefinition(
  client: PoolClient,
  tenantId: UUID,
  code: string,
  name: string
): Promise<void> {
  try {
    const admins = await client.query(
      `SELECT u.id FROM users u
       JOIN user_global_roles r ON r.user_id = u.id
       WHERE r.role = 'global_admin' AND u.is_active = TRUE`
    );

    for (const admin of admins.rows) {
      await client.query(
        `INSERT INTO notifications
           (tenant_id, recipient_id, title, body)
         SELECT t.id, $1,
           'New local definition: ' || $2,
           'Tenant ' || t.name || ' published a new native definition: ' || $3
         FROM tenants t WHERE t.id = $4`,
        [admin.id, name, name, tenantId]
      );
    }
  } catch (e) {
    logger.warn('Failed to notify global admins of new local definition', { error: e });
  }
}

// ── Row mappers ───────────────────────────────────────────────────────────────

export function rowToObjectType(r: Record<string, unknown>): ObjectType {
  return {
    id: r.id as UUID,
    tenant_id: r.tenant_id as UUID | null,
    code: r.code as string,
    name: r.name as string,
    description: r.description as string | null,
    terminal_states: r.terminal_states as string[],
    icon: r.icon as string | null,
    color: r.color as string | null,
    default_assignment: r.default_assignment
      ? (typeof r.default_assignment === 'string'
          ? JSON.parse(r.default_assignment)
          : r.default_assignment) as AssignmentPolicy
      : null,
    sla_config: r.sla_config
      ? (typeof r.sla_config === 'string'
          ? JSON.parse(r.sla_config)
          : r.sla_config) as SlaConfig[]
      : [],
    is_active: r.is_active as boolean,
    version: r.version as number,
    lineage_root_id: r.lineage_root_id as UUID | null,
    lineage_parent_id: r.lineage_parent_id as UUID | null,
    created_by: r.created_by as UUID,
    created_at: r.created_at as Date,
    updated_at: r.updated_at as Date,
  };
}

export function rowToTransition(r: Record<string, unknown>): Transition {
  const parseJson = (val: unknown) =>
    val ? (typeof val === 'string' ? JSON.parse(val) : val) : null;

  return {
    id: r.id as UUID,
    tenant_id: r.tenant_id as UUID | null,
    object_type_code: r.object_type_code as string,
    transition_key: r.transition_key as string,
    name: r.name as string,
    from_states: (r.from_states as string[]) ?? [],
    to_state: r.to_state as string,
    is_initiation: r.is_initiation as boolean,
    is_reopen: r.is_reopen as boolean,
    allowed_roles: (r.allowed_roles as TenantRole[]) ?? [],
    allowed_teams: (r.allowed_teams as UUID[]) ?? [],
    payload_fields: (parseJson(r.payload_fields) ?? []) as PayloadField[],
    assignment_policy: parseJson(r.assignment_policy) as AssignmentPolicy | null,
    effects: (parseJson(r.effects) ?? []) as EffectDefinition[],
    sla_override: parseJson(r.sla_override) as SlaConfig | null,
    confirmation_required: r.confirmation_required as boolean,
    confirmation_message: r.confirmation_message as string | null,
    visibility_condition: parseJson(r.visibility_condition) as Record<string, unknown> | null,
    is_active: r.is_active as boolean,
    created_by: r.created_by as UUID,
    created_at: r.created_at as Date,
    updated_at: r.updated_at as Date,
  };
}

export function rowToWorkstep(r: Record<string, unknown>): Workstep {
  const parseJson = (val: unknown) =>
    val ? (typeof val === 'string' ? JSON.parse(val) : val) : null;

  return {
    id: r.id as UUID,
    tenant_id: r.tenant_id as UUID | null,
    object_type_code: r.object_type_code as string,
    workstep_code: r.workstep_code as string,
    name: r.name as string,
    workstep_type: r.workstep_type as 'initiate' | 'operate' | 'review',
    transition_keys: (r.transition_keys as string[]) ?? [],
    allowed_roles: (r.allowed_roles as TenantRole[]) ?? [],
    allowed_teams: (r.allowed_teams as UUID[]) ?? [],
    queue_filter: (parseJson(r.queue_filter) ?? {}) as Record<string, unknown>,
    display_fields: (r.display_fields as string[]) ?? [],
    sort_config: (parseJson(r.sort_config) ?? { field: 'updated_at', direction: 'desc' }) as { field: string; direction: 'asc' | 'desc' },
    description: r.description as string | null,
    is_active: r.is_active as boolean,
    created_by: r.created_by as UUID,
  };
}
