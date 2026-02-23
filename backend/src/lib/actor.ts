import { PoolClient } from 'pg';
import { query } from './db';
import { ActorContext, GlobalRole, TenantRole, UUID } from './types';
import { cacheGet, cacheSet } from './cache';
import { logger } from './logger';

// ─────────────────────────────────────────────────────────────────────────────
// Actor Context Resolution
//
// getActorContext() is the ONLY authoritative source of role and permission
// information. Called once per request. Never cached between requests.
// Never trust client-supplied role data.
// ─────────────────────────────────────────────────────────────────────────────

export async function getActorContext(
  userId: UUID,
  tenantId: UUID | null,
  client?: PoolClient
): Promise<ActorContext> {
  const exec = client
    ? (sql: string, params: unknown[]) => client.query(sql, params)
    : (sql: string, params: unknown[]) => query(sql, params);

  // Load user
  const userResult = await exec(
    `SELECT id, email FROM users WHERE id = $1 AND is_active = TRUE`,
    [userId]
  );

  if (userResult.rows.length === 0) {
    return buildEmptyContext(userId);
  }

  const user = userResult.rows[0];

  // Load global roles
  const globalRolesResult = await exec(
    `SELECT role FROM user_global_roles WHERE user_id = $1`,
    [userId]
  );
  const global_roles: GlobalRole[] = globalRolesResult.rows.map((r) => r.role as GlobalRole);
  const is_global_admin = global_roles.includes('global_admin');

  // Load tenant membership
  let tenant_role: TenantRole | null = null;
  let team_ids: UUID[] = [];

  if (tenantId) {
    if (!is_global_admin) {
      const memberResult = await exec(
        `SELECT role FROM tenant_memberships 
         WHERE user_id = $1 AND tenant_id = $2`,
        [userId, tenantId]
      );
      if (memberResult.rows.length > 0) {
        tenant_role = memberResult.rows[0].role as TenantRole;
      }
    } else {
      // Global admin acts as tenant_admin in any tenant
      tenant_role = 'tenant_admin';
    }

    // Load team memberships
    const teamsResult = await exec(
      `SELECT tm.team_id FROM team_memberships tm
       JOIN teams t ON t.id = tm.team_id
       WHERE tm.user_id = $1 AND t.tenant_id = $2`,
      [userId, tenantId]
    );
    team_ids = teamsResult.rows.map((r) => r.team_id as UUID);
  }

  // Load active delegations (where this actor is the delegate)
  let delegation_as: UUID[] = [];
  if (tenantId) {
    const delegResult = await exec(
      `SELECT delegator_id FROM delegations
       WHERE delegate_id = $1
         AND tenant_id = $2
         AND is_active = TRUE
         AND starts_at <= NOW()
         AND (ends_at IS NULL OR ends_at > NOW())`,
      [userId, tenantId]
    );
    delegation_as = delegResult.rows.map((r) => r.delegator_id as UUID);
  }

  return {
    user_id: userId,
    email: user.email as string,
    tenant_id: tenantId,
    tenant_role,
    global_roles,
    team_ids,
    is_global_admin,
    is_tenant_admin: is_global_admin || tenant_role === 'tenant_admin',
    delegation_as,
  };
}

// ── Role permission helpers ───────────────────────────────────────────────────

export function hasRole(actor: ActorContext, requiredRole: TenantRole): boolean {
  if (actor.is_global_admin) return true;
  if (!actor.tenant_role) return false;

  const hierarchy: Record<TenantRole, number> = {
    tenant_admin: 3,
    member: 2,
    viewer: 1,
  };

  return hierarchy[actor.tenant_role] >= hierarchy[requiredRole];
}

export function canExecuteTransition(
  actor: ActorContext,
  allowedRoles: TenantRole[],
  allowedTeams: UUID[]
): boolean {
  if (actor.is_global_admin) return true;

  // Role check
  const roleAllowed =
    allowedRoles.length === 0 ||
    (actor.tenant_role !== null && allowedRoles.includes(actor.tenant_role));

  if (!roleAllowed) return false;

  // Team check (intersect)
  if (allowedTeams.length > 0) {
    const inTeam = allowedTeams.some((tid) => actor.team_ids.includes(tid));
    if (!inTeam) return false;
  }

  return true;
}

function buildEmptyContext(userId: UUID): ActorContext {
  return {
    user_id: userId,
    email: '',
    tenant_id: null,
    tenant_role: null,
    global_roles: [],
    team_ids: [],
    is_global_admin: false,
    is_tenant_admin: false,
    delegation_as: [],
  };
}
