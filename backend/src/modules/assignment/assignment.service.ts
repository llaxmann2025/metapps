import { PoolClient } from 'pg';
import { query } from '../../lib/db';
import {
  AppResult, ok, err,
  UUID, Delegation, ActorContext, Transition, ObjectInstance,
} from '../../lib/types';

// ─────────────────────────────────────────────────────────────────────────────
// Assignment Service
// Resolves effective_assigned_to for each transition, applying delegation
// rules. One-hop delegation enforced at creation time.
// ─────────────────────────────────────────────────────────────────────────────

export async function resolveEffectiveAssignedTo(
  client: PoolClient,
  tenantId: UUID,
  transition: Pick<Transition, 'assignment_policy'>,
  actor: ActorContext,
  obj: ObjectInstance,
  explicitAssignedTo: UUID | undefined
): Promise<UUID | null> {
  const policy = transition.assignment_policy;

  let assignedTo: UUID | null = obj.assigned_to;

  if (policy) {
    switch (policy.type) {
      case 'initiator':
        assignedTo = actor.user_id;
        break;

      case 'explicit':
        assignedTo = explicitAssignedTo ?? obj.assigned_to;
        break;

      case 'role_any': {
        if (policy.role) {
          const result = await client.query(
            `SELECT tm.user_id FROM tenant_memberships tm
             WHERE tm.tenant_id = $1 AND tm.role = $2 AND tm.user_id != $3
             ORDER BY RANDOM() LIMIT 1`,
            [tenantId, policy.role, actor.user_id]
          );
          if (result.rows.length > 0) assignedTo = result.rows[0].user_id as UUID;
        }
        break;
      }

      case 'team_any': {
        if (policy.team_id) {
          const result = await client.query(
            `SELECT tm.user_id FROM team_memberships tm
             WHERE tm.team_id = $1 AND tm.user_id != $2
             ORDER BY RANDOM() LIMIT 1`,
            [policy.team_id, actor.user_id]
          );
          if (result.rows.length > 0) assignedTo = result.rows[0].user_id as UUID;
        }
        break;
      }

      case 'retain':
        assignedTo = obj.assigned_to;
        break;

      case 'unassign':
        assignedTo = null;
        break;

      case 'manager_of': {
        // Resolve the current assignee's direct manager via tenant_memberships.manager_id.
        // Falls back to current assignee if no manager is configured.
        const subjectId = obj.assigned_to ?? actor.user_id;
        const managerResult = await client.query(
          `SELECT manager_id FROM tenant_memberships
           WHERE user_id = $1 AND tenant_id = $2 AND manager_id IS NOT NULL`,
          [subjectId, tenantId]
        );
        if (managerResult.rows.length > 0) {
          assignedTo = managerResult.rows[0].manager_id as UUID;
        }
        // If no manager found, retain current assignment silently
        break;
      }
    }
  }

  if (!assignedTo) return null;

  // Apply one-hop delegation
  const delegResult = await client.query(
    `SELECT delegate_id FROM delegations
     WHERE delegator_id = $1
       AND tenant_id = $2
       AND is_active = TRUE
       AND starts_at <= NOW()
       AND (ends_at IS NULL OR ends_at > NOW())
       AND (object_type_code IS NULL OR object_type_code = $3)
     LIMIT 1`,
    [assignedTo, tenantId, obj.object_type_code]
  );

  if (delegResult.rows.length > 0) {
    return delegResult.rows[0].delegate_id as UUID;
  }

  return assignedTo;
}

// ── Delegation CRUD ───────────────────────────────────────────────────────────

export async function createDelegation(
  tenantId: UUID,
  delegatorId: UUID,
  delegateId: UUID,
  reason: string,
  opts: {
    object_type_code?: string;
    starts_at?: Date;
    ends_at?: Date;
  } = {}
): Promise<AppResult<Delegation>> {
  // Cannot delegate to self
  if (delegatorId === delegateId) {
    return err('DELEGATION_CHAIN_VIOLATION', 'Cannot delegate to yourself');
  }

  // One-hop enforcement: check if delegate already has active delegations
  const delegateHasDelegation = await query(
    `SELECT id FROM delegations
     WHERE delegator_id = $1 AND tenant_id = $2
       AND is_active = TRUE
       AND (ends_at IS NULL OR ends_at > NOW())
     LIMIT 1`,
    [delegateId, tenantId]
  );

  if (delegateHasDelegation.rows.length > 0) {
    return err(
      'DELEGATION_CHAIN_VIOLATION',
      'Delegate already has an active delegation. One-hop limit enforced.'
    );
  }

  const result = await query(
    `INSERT INTO delegations
       (tenant_id, delegator_id, delegate_id, object_type_code,
        starts_at, ends_at, reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING *`,
    [
      tenantId, delegatorId, delegateId,
      opts.object_type_code ?? null,
      opts.starts_at ?? new Date(),
      opts.ends_at ?? null,
      reason,
    ]
  );

  return ok(rowToDelegation(result.rows[0]));
}

export async function revokeDelegation(
  tenantId: UUID,
  delegationId: UUID,
  revokedBy: UUID,
  isAdmin: boolean
): Promise<AppResult<void>> {
  const delegation = await query(
    'SELECT * FROM delegations WHERE id = $1 AND tenant_id = $2',
    [delegationId, tenantId]
  );

  if (delegation.rows.length === 0) {
    return err('NOT_FOUND', 'Delegation not found');
  }

  const d = delegation.rows[0];
  if (!isAdmin && d.delegator_id !== revokedBy) {
    return err('ROLE_DENIED', 'Only the delegator or an admin can revoke a delegation');
  }

  await query(
    'UPDATE delegations SET is_active = FALSE WHERE id = $1',
    [delegationId]
  );

  return ok(undefined);
}

export async function listDelegations(
  tenantId: UUID,
  userId?: UUID,
  activeOnly = true
): Promise<Delegation[]> {
  const conditions: string[] = ['tenant_id = $1'];
  const params: unknown[] = [tenantId];
  let i = 2;

  if (userId) {
    conditions.push(`(delegator_id = $${i} OR delegate_id = $${i})`);
    params.push(userId);
    i++;
  }
  if (activeOnly) {
    conditions.push('is_active = TRUE');
    conditions.push('(ends_at IS NULL OR ends_at > NOW())');
  }

  const result = await query(
    `SELECT * FROM delegations WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`,
    params
  );

  return result.rows.map(rowToDelegation);
}

function rowToDelegation(r: Record<string, unknown>): Delegation {
  return {
    id: r.id as UUID,
    tenant_id: r.tenant_id as UUID,
    delegator_id: r.delegator_id as UUID,
    delegate_id: r.delegate_id as UUID,
    object_type_code: r.object_type_code as string | null,
    starts_at: r.starts_at as Date,
    ends_at: r.ends_at as Date | null,
    reason: r.reason as string,
    is_active: r.is_active as boolean,
    created_at: r.created_at as Date,
  };
}
