import { query, withTransaction } from '../../lib/db';
import { logger } from '../../lib/logger';
import { AppResult, ok, err, UUID, Tenant, User, TenantRole, Team, SmtpConfig } from '../../lib/types';
import { createUser, hashPassword } from '../auth/auth.service';
import { cacheDelPattern } from '../../lib/cache';

// ─────────────────────────────────────────────────────────────────────────────
// Tenancy Service
// Manages tenants, users, memberships, and teams.
// Only global_admin can create tenants and tenant_admins.
// ─────────────────────────────────────────────────────────────────────────────

// ── Tenant CRUD ───────────────────────────────────────────────────────────────

// Reserved slugs that cannot be used by regular tenants
const RESERVED_SLUGS = new Set(['platform', 'root', 'system', 'admin', 'global', 'internal', 'greenfield']);

export async function createTenant(
  slug: string,
  name: string
): Promise<AppResult<Tenant>> {
  if (RESERVED_SLUGS.has(slug.toLowerCase())) {
    return err('VALIDATION_ERROR', `Slug '${slug}' is reserved and cannot be used`);
  }

  const existing = await query('SELECT id FROM tenants WHERE slug = $1', [slug]);
  if (existing.rows.length > 0) {
    return err('VALIDATION_ERROR', `Tenant slug '${slug}' already exists`);
  }

  const result = await query(
    `INSERT INTO tenants (slug, name) VALUES ($1, $2) RETURNING *`,
    [slug, name]
  );

  return ok(rowToTenant(result.rows[0]));
}

export async function getTenant(tenantId: UUID): Promise<Tenant | null> {
  const result = await query('SELECT * FROM tenants WHERE id = $1', [tenantId]);
  return result.rows.length > 0 ? rowToTenant(result.rows[0]) : null;
}

export async function listTenants(): Promise<Tenant[]> {
  const result = await query('SELECT * FROM tenants ORDER BY name');
  return result.rows.map(rowToTenant);
}

export async function updateTenant(
  tenantId: UUID,
  updates: { name?: string; is_active?: boolean; smtp_config?: Record<string, unknown> | null }
): Promise<AppResult<Tenant>> {
  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;

  if (updates.name !== undefined) { sets.push(`name = $${i++}`); params.push(updates.name); }
  if (updates.is_active !== undefined) { sets.push(`is_active = $${i++}`); params.push(updates.is_active); }
  if (updates.smtp_config !== undefined) { sets.push(`smtp_config = $${i++}`); params.push(JSON.stringify(updates.smtp_config)); }

  if (sets.length === 0) return err('VALIDATION_ERROR', 'No fields to update');

  params.push(tenantId);
  const result = await query(
    `UPDATE tenants SET ${sets.join(', ')} WHERE id = $${i} RETURNING *`,
    params
  );

  if (result.rows.length === 0) return err('NOT_FOUND', 'Tenant not found');
  return ok(rowToTenant(result.rows[0]));
}

// ── User management ───────────────────────────────────────────────────────────

export async function createTenantAdmin(
  tenantId: UUID,
  email: string,
  displayName: string,
  password?: string
): Promise<AppResult<{ user_id: UUID }>> {
  return withTransaction(async (client) => {
    // Create user if not exists
    const existing = await client.query(
      'SELECT id FROM users WHERE email = $1',
      [email.toLowerCase()]
    );

    let userId: UUID;
    if (existing.rows.length > 0) {
      userId = existing.rows[0].id as UUID;
    } else {
      const hash = password ? await hashPassword(password) : null;
      const newUser = await client.query(
        `INSERT INTO users (email, display_name, password_hash)
         VALUES ($1, $2, $3) RETURNING id`,
        [email.toLowerCase(), displayName, hash]
      );
      userId = newUser.rows[0].id as UUID;
    }

    // Add to tenant as admin
    await client.query(
      `INSERT INTO tenant_memberships (tenant_id, user_id, role)
       VALUES ($1, $2, 'tenant_admin')
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = 'tenant_admin'`,
      [tenantId, userId]
    );

    logger.info('Tenant admin created', { tenantId, userId, email });
    return ok({ user_id: userId });
  });
}

export async function addUserToTenant(
  tenantId: UUID,
  email: string,
  displayName: string,
  role: TenantRole,
  password?: string,
  requestorIsGlobalAdmin = false
): Promise<AppResult<{ user_id: UUID }>> {
  // Guard: the platform/root tenant is for global admins only
  const tenantRow = await query('SELECT slug FROM tenants WHERE id = $1', [tenantId]);
  if (tenantRow.rows.length > 0) {
    const slug = (tenantRow.rows[0] as { slug: string }).slug;
    if (RESERVED_SLUGS.has(slug) && !requestorIsGlobalAdmin) {
      return err('FORBIDDEN', `Cannot assign users to the '${slug}' tenant. This is a system-reserved tenant.`);
    }
  }

  return withTransaction(async (client) => {
    const existing = await client.query(
      'SELECT id FROM users WHERE email = $1',
      [email.toLowerCase()]
    );

    let userId: UUID;
    if (existing.rows.length > 0) {
      userId = existing.rows[0].id as UUID;
    } else {
      const hash = password ? await hashPassword(password) : null;
      const newUser = await client.query(
        `INSERT INTO users (email, display_name, password_hash)
         VALUES ($1, $2, $3) RETURNING id`,
        [email.toLowerCase(), displayName, hash]
      );
      userId = newUser.rows[0].id as UUID;
    }

    await client.query(
      `INSERT INTO tenant_memberships (tenant_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = $3`,
      [tenantId, userId, role]
    );

    return ok({ user_id: userId });
  });
}

export async function updateUserRole(
  tenantId: UUID,
  userId: UUID,
  role: TenantRole
): Promise<AppResult<void>> {
  const result = await query(
    `UPDATE tenant_memberships SET role = $1
     WHERE tenant_id = $2 AND user_id = $3`,
    [role, tenantId, userId]
  );

  if (result.rowCount === 0) return err('NOT_FOUND', 'User not found in tenant');
  await cacheDelPattern(`actor:${userId}:*`);
  return ok(undefined);
}

export async function listTenantUsers(tenantId: UUID): Promise<
  Array<User & { role: TenantRole }>
> {
  const result = await query(
    `SELECT u.*, tm.role
     FROM users u
     JOIN tenant_memberships tm ON tm.user_id = u.id
     WHERE tm.tenant_id = $1
     ORDER BY u.display_name`,
    [tenantId]
  );
  return result.rows.map((r) => ({
    ...rowToUser(r),
    role: r.role as TenantRole,
  }));
}

// ── Teams ─────────────────────────────────────────────────────────────────────

export async function createTeam(
  tenantId: UUID,
  name: string,
  description: string | null,
  createdBy: UUID
): Promise<AppResult<Team>> {
  const result = await query(
    `INSERT INTO teams (tenant_id, name, description, created_by)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [tenantId, name, description, createdBy]
  );
  return ok(rowToTeam(result.rows[0]));
}

export async function addTeamMember(
  teamId: UUID,
  userId: UUID,
  addedBy: UUID,
  tenantId: UUID
): Promise<AppResult<void>> {
  // Verify user belongs to tenant
  const member = await query(
    'SELECT id FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2',
    [tenantId, userId]
  );
  if (member.rows.length === 0) {
    return err('NOT_FOUND', 'User is not a member of this tenant');
  }

  await query(
    `INSERT INTO team_memberships (team_id, user_id, added_by)
     VALUES ($1, $2, $3)
     ON CONFLICT (team_id, user_id) DO NOTHING`,
    [teamId, userId, addedBy]
  );

  await cacheDelPattern(`actor:${userId}:*`);
  return ok(undefined);
}

export async function removeTeamMember(
  teamId: UUID,
  userId: UUID
): Promise<AppResult<void>> {
  await query(
    'DELETE FROM team_memberships WHERE team_id = $1 AND user_id = $2',
    [teamId, userId]
  );
  await cacheDelPattern(`actor:${userId}:*`);
  return ok(undefined);
}

export async function listTeams(tenantId: UUID): Promise<Team[]> {
  const result = await query(
    'SELECT * FROM teams WHERE tenant_id = $1 ORDER BY name',
    [tenantId]
  );
  return result.rows.map(rowToTeam);
}

// ── Row mappers ───────────────────────────────────────────────────────────────

function rowToTenant(r: Record<string, unknown>): Tenant {
  return {
    id: r.id as UUID,
    slug: r.slug as string,
    name: r.name as string,
    is_active: r.is_active as boolean,
    smtp_config: r.smtp_config as unknown as SmtpConfig | null,
    created_at: r.created_at as Date,
    updated_at: r.updated_at as Date,
  };
}

function rowToUser(r: Record<string, unknown>): User {
  return {
    id: r.id as UUID,
    email: r.email as string,
    display_name: r.display_name as string,
    password_hash: null,
    is_active: r.is_active as boolean,
    created_at: r.created_at as Date,
    updated_at: r.updated_at as Date,
  };
}

function rowToTeam(r: Record<string, unknown>): Team {
  return {
    id: r.id as UUID,
    tenant_id: r.tenant_id as UUID,
    name: r.name as string,
    description: r.description as string | null,
    created_by: r.created_by as UUID,
    created_at: r.created_at as Date,
  };
}
