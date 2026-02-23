import { Router, Request, Response } from 'express';
import { z } from 'zod';
import {
  requireAuth,
  requireTenantAdmin,
  requireGlobalAdmin,
  requireTenantMembership,
} from '../middleware/auth.middleware';
import { strictRateLimit } from '../middleware/request.middleware';

// Services
import * as authService from '../../modules/auth/auth.service';
import * as tenancyService from '../../modules/tenancy/tenancy.service';
import * as dictService from '../../modules/dictionary/dictionary.service';
import { appendEvent } from '../../modules/valve/valve.service';
import * as workbenchService from '../../modules/workbench/workbench.service';
import * as assignmentService from '../../modules/assignment/assignment.service';
import * as notificationService from '../../modules/workbench/notification.service';
import * as llmService from '../../modules/llm/llm.service';
import * as gdprService from '../../modules/gdpr/gdpr.service';
import { DOMAIN_PRESETS, refineProposal, getProposalConversation } from '../../modules/llm/llm.service';
import * as blueprintService from '../../modules/blueprint/blueprint.service';
import { analyseReadiness } from '../../modules/blueprint/compiler';
import { registry as metricsRegistry } from '../../lib/metrics';
import { checkDbHealth } from '../../lib/db';
import { checkRedisHealth } from '../../lib/cache';
import { query } from '../../lib/db';
import { canExecuteTransition } from '../../lib/actor';

const router = Router();

// ═══════════════════════════════════════════════════════════════════════════════
// HEALTH & METRICS
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/health', async (_req, res) => {
  const [db, cache] = await Promise.all([checkDbHealth(), checkRedisHealth()]);
  const healthy = db && cache;
  res.status(healthy ? 200 : 503).json({
    ok: healthy, db, cache, timestamp: new Date().toISOString(),
  });
});

router.get('/metrics', async (_req, res) => {
  res.set('Content-Type', metricsRegistry.contentType);
  res.end(await metricsRegistry.metrics());
});

// ═══════════════════════════════════════════════════════════════════════════════
// AUTH
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/api/v1/auth/login', strictRateLimit, async (req: Request, res: Response) => {
  const schema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
    tenant_id: z.string().uuid().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }

  const result = await authService.loginLocal(body.data.email, body.data.password, body.data.tenant_id);
  res.status(result.ok ? 200 : 401).json(result.ok ? { ok: true, data: result.data } : result);
});

router.post('/api/v1/auth/refresh', async (req: Request, res: Response) => {
  const { refresh_token } = req.body as { refresh_token?: string };
  if (!refresh_token) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'refresh_token required' }); return; }
  const result = await authService.refreshTokens(refresh_token);
  res.status(result.ok ? 200 : 401).json(result.ok ? { ok: true, data: result.data } : result);
});

router.post('/api/v1/auth/logout', requireAuth, async (req: Request, res: Response) => {
  const token = req.headers.authorization!.slice(7);
  const decoded = await authService.verifyToken(token);
  if (decoded) await authService.revokeToken(decoded.jti, req.actor.user_id);
  res.json({ ok: true, data: { message: 'Logged out' } });
});

router.get('/api/v1/me', requireAuth, (req: Request, res: Response) => {
  res.json({ ok: true, data: req.actor });
});

// ═══════════════════════════════════════════════════════════════════════════════
// TENANTS (global_admin only)
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/tenants', requireAuth, requireGlobalAdmin, async (_req, res) => {
  res.json({ ok: true, data: await tenancyService.listTenants() });
});

router.post('/api/v1/tenants', requireAuth, requireGlobalAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    slug: z.string().min(2).max(50).regex(/^[a-z0-9-]+$/),
    name: z.string().min(2).max(100),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await tenancyService.createTenant(body.data.slug, body.data.name);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.patch('/api/v1/tenants/:id', requireAuth, requireGlobalAdmin, async (req: Request, res: Response) => {
  const result = await tenancyService.updateTenant(req.params.id, req.body as Record<string, unknown>);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.post('/api/v1/tenants/:id/admins', requireAuth, requireGlobalAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    email: z.string().email(),
    display_name: z.string().min(2),
    password: z.string().min(8).optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await tenancyService.createTenantAdmin(req.params.id, body.data.email, body.data.display_name, body.data.password);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

// ═══════════════════════════════════════════════════════════════════════════════
// USERS
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/users', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  res.json({ ok: true, data: await tenancyService.listTenantUsers(req.tenantId!) });
});

router.post('/api/v1/users', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    email: z.string().email(),
    display_name: z.string().min(2),
    role: z.enum(['tenant_admin', 'member', 'viewer']),
    password: z.string().min(8).optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await tenancyService.addUserToTenant(req.tenantId!, body.data.email, body.data.display_name, body.data.role, body.data.password, req.actor.is_global_admin);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.patch('/api/v1/users/:id/role', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({ role: z.enum(['tenant_admin', 'member', 'viewer']) });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await tenancyService.updateUserRole(req.tenantId!, req.params.id, body.data.role);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: { message: 'Role updated' } } : result);
});

router.get('/api/v1/users/search', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const { q, role, team_id } = req.query as { q?: string; role?: string; team_id?: string };
  const conditions = ['tm.tenant_id = $1', 'u.is_active = TRUE'];
  const params: unknown[] = [req.tenantId];
  let i = 2;
  if (q) { conditions.push(`(u.display_name ILIKE $${i} OR u.email ILIKE $${i})`); params.push(`%${q}%`); i++; }
  if (role) { conditions.push(`tm.role = $${i++}`); params.push(role); }
  let sql = `SELECT u.id, u.display_name, u.email, tm.role FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id WHERE ${conditions.join(' AND ')}`;
  if (team_id) { sql += ` AND u.id IN (SELECT user_id FROM team_memberships WHERE team_id = $${i++})`; params.push(team_id); }
  sql += ' ORDER BY u.display_name LIMIT 20';
  res.json({ ok: true, data: (await query(sql, params)).rows });
});

// ═══════════════════════════════════════════════════════════════════════════════
// TEAMS
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/teams', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  res.json({ ok: true, data: await tenancyService.listTeams(req.tenantId!) });
});

router.post('/api/v1/teams', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({ name: z.string().min(2), description: z.string().optional() });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await tenancyService.createTeam(req.tenantId!, body.data.name, body.data.description ?? null, req.actor.user_id);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.post('/api/v1/teams/:id/members', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await tenancyService.addTeamMember(req.params.id, (req.body as { user_id: string }).user_id, req.actor.user_id, req.tenantId!);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: { message: 'Member added' } } : result);
});

router.delete('/api/v1/teams/:id/members/:userId', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await tenancyService.removeTeamMember(req.params.id, req.params.userId);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: { message: 'Member removed' } } : result);
});

// ═══════════════════════════════════════════════════════════════════════════════
// DICTIONARY — Object Types
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/dictionary/object-types', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const activeOnly = req.query.active_only === 'true';
  res.json({ ok: true, data: await dictService.listObjectTypes(req.tenantId!, activeOnly) });
});

router.post('/api/v1/dictionary/object-types', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    code: z.string().regex(/^[a-z][a-z0-9_]*$/),
    name: z.string().min(2),
    description: z.string().optional(),
    terminal_states: z.array(z.string()).min(1),
    icon: z.string().optional(),
    color: z.string().optional(),
    sla_config: z.array(z.unknown()).optional(),
    default_assignment: z.unknown().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }

  const result = await dictService.createObjectType(
    req.tenantId!, body.data.code, body.data.name, body.data.description ?? null,
    body.data.terminal_states, req.actor.user_id,
    {
      icon: body.data.icon,
      color: body.data.color,
      sla_config: body.data.sla_config as import('../../lib/types').SlaConfig[],
      default_assignment: body.data.default_assignment as import('../../lib/types').AssignmentPolicy,
    }
  );
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.post('/api/v1/dictionary/object-types/:id/publish', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await dictService.publishObjectType(req.tenantId!, req.params.id, req.actor.user_id);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.patch('/api/v1/dictionary/object-types/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const b = req.body as Record<string, unknown>;
  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;
  if (b.name) { sets.push(`name=$${i++}`); params.push(b.name); }
  if (b.description !== undefined) { sets.push(`description=$${i++}`); params.push(b.description); }
  if (b.terminal_states) { sets.push(`terminal_states=$${i++}`); params.push(b.terminal_states); }
  if (b.icon !== undefined) { sets.push(`icon=$${i++}`); params.push(b.icon); }
  if (b.color !== undefined) { sets.push(`color=$${i++}`); params.push(b.color); }
  if (b.sla_config) { sets.push(`sla_config=$${i++}`); params.push(JSON.stringify(b.sla_config)); }
  if (sets.length === 0) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'No fields to update' }); return; }
  params.push(req.params.id); params.push(req.tenantId);
  const r = await query(`UPDATE dictionary_object_types SET ${sets.join(',')} WHERE id=$${i++} AND tenant_id=$${i} RETURNING *`, params);
  if (r.rows.length === 0) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Object type not found' }); return; }
  res.json({ ok: true, data: dictService.rowToObjectType(r.rows[0]) });
});

// ── Transitions ───────────────────────────────────────────────────────────────

router.get('/api/v1/dictionary/transitions', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const code = req.query.object_type_code as string | undefined;
  const activeOnly = req.query.active_only === 'true';
  res.json({ ok: true, data: await dictService.listTransitions(req.tenantId!, code, activeOnly) });
});

router.post('/api/v1/dictionary/transitions', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    object_type_code: z.string(),
    transition_key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    name: z.string().min(2),
    from_states: z.array(z.string()),
    to_state: z.string().min(1),
    is_initiation: z.boolean().default(false),
    is_reopen: z.boolean().default(false),
    allowed_roles: z.array(z.enum(['tenant_admin', 'member', 'viewer'])),
    allowed_teams: z.array(z.string().uuid()).optional(),
    payload_fields: z.array(z.unknown()).optional(),
    assignment_policy: z.unknown().optional(),
    effects: z.array(z.unknown()).optional(),
    confirmation_required: z.boolean().default(false),
    confirmation_message: z.string().optional(),
    visibility_condition: z.unknown().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }

  const result = await dictService.createTransition(
    req.tenantId!, body.data.object_type_code,
    {
      transition_key: body.data.transition_key,
      name: body.data.name,
      from_states: body.data.from_states,
      to_state: body.data.to_state,
      is_initiation: body.data.is_initiation,
      is_reopen: body.data.is_reopen,
      allowed_roles: body.data.allowed_roles,
      allowed_teams: body.data.allowed_teams,
      payload_fields: body.data.payload_fields as import('../../lib/types').PayloadField[],
      assignment_policy: body.data.assignment_policy as import('../../lib/types').AssignmentPolicy,
      effects: body.data.effects as import('../../lib/types').EffectDefinition[],
      confirmation_required: body.data.confirmation_required,
      confirmation_message: body.data.confirmation_message,
      visibility_condition: body.data.visibility_condition as Record<string, unknown>,
    },
    req.actor.user_id
  );
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.patch('/api/v1/dictionary/transitions/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const b = req.body as Record<string, unknown>;
  const allowed = ['name','from_states','to_state','allowed_roles','allowed_teams','payload_fields','assignment_policy','effects','confirmation_required','confirmation_message','visibility_condition'];
  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;
  for (const key of allowed) {
    if (b[key] !== undefined) {
      sets.push(`${key}=$${i++}`);
      params.push(typeof b[key] === 'object' ? JSON.stringify(b[key]) : b[key]);
    }
  }
  if (sets.length === 0) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'No fields' }); return; }
  params.push(req.params.id); params.push(req.tenantId);
  const r = await query(`UPDATE dictionary_transitions SET ${sets.join(',')} WHERE id=$${i++} AND tenant_id=$${i} RETURNING *`, params);
  if (r.rows.length === 0) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Transition not found' }); return; }
  res.json({ ok: true, data: dictService.rowToTransition(r.rows[0]) });
});

router.delete('/api/v1/dictionary/transitions/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const r = await query('DELETE FROM dictionary_transitions WHERE id=$1 AND tenant_id=$2 AND is_active=FALSE RETURNING id', [req.params.id, req.tenantId]);
  if (r.rows.length === 0) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Transition not found or is published (unpublish first)' }); return; }
  res.json({ ok: true, data: { message: 'Deleted' } });
});

// ── Worksteps ─────────────────────────────────────────────────────────────────

router.get('/api/v1/dictionary/worksteps', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const code = req.query.object_type_code as string | undefined;
  const activeOnly = req.query.active_only === 'true';
  res.json({ ok: true, data: await dictService.listWorksteps(req.tenantId!, code, activeOnly) });
});

router.post('/api/v1/dictionary/worksteps', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    object_type_code: z.string(),
    workstep_code: z.string().regex(/^[a-z][a-z0-9_]*$/),
    name: z.string().min(2),
    workstep_type: z.enum(['initiate','operate','review']),
    transition_keys: z.array(z.string()),
    allowed_roles: z.array(z.enum(['tenant_admin','member','viewer'])),
    allowed_teams: z.array(z.string().uuid()).optional(),
    queue_filter: z.unknown().optional(),
    display_fields: z.array(z.string()).optional(),
    sort_config: z.object({ field: z.string(), direction: z.enum(['asc','desc']) }).optional(),
    description: z.string().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await dictService.createWorkstep(req.tenantId!, body.data.object_type_code, body.data as Parameters<typeof dictService.createWorkstep>[2], req.actor.user_id);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.delete('/api/v1/dictionary/worksteps/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const r = await query('DELETE FROM dictionary_worksteps WHERE id=$1 AND tenant_id=$2 AND is_active=FALSE RETURNING id', [req.params.id, req.tenantId]);
  if (r.rows.length === 0) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Not found or published' }); return; }
  res.json({ ok: true, data: { message: 'Deleted' } });
});

// ═══════════════════════════════════════════════════════════════════════════════
// GLOBAL LIBRARY
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/library', requireAuth, async (_req, res) => {
  res.json({ ok: true, data: await dictService.listGlobalObjectTypes() });
});

router.post('/api/v1/library/adopt', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({ global_object_type_id: z.string().uuid() });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await dictService.adoptGlobalDefinition(body.data.global_object_type_id, req.tenantId!, req.actor.user_id);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

// Global library management (global_admin)
router.post('/api/v1/library/object-types', requireAuth, requireGlobalAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    code: z.string().regex(/^[a-z][a-z0-9_]*$/),
    name: z.string().min(2),
    description: z.string().optional(),
    terminal_states: z.array(z.string()).min(1),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await dictService.createObjectType(null, body.data.code, body.data.name, body.data.description ?? null, body.data.terminal_states, req.actor.user_id);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.post('/api/v1/library/object-types/:id/publish', requireAuth, requireGlobalAdmin, async (req: Request, res: Response) => {
  // Global publish — use a sentinel tenant context that allows null tenant
  const r = await query('SELECT * FROM dictionary_object_types WHERE id=$1 AND tenant_id IS NULL', [req.params.id]);
  if (r.rows.length === 0) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Not found' }); return; }

  // Simplified global publish: activate the record
  await query('UPDATE dictionary_object_types SET is_active=TRUE WHERE id=$1', [req.params.id]);
  await query('UPDATE dictionary_transitions SET is_active=TRUE WHERE object_type_code=$1 AND tenant_id IS NULL', [r.rows[0].code]);
  await query('UPDATE dictionary_worksteps SET is_active=TRUE WHERE object_type_code=$1 AND tenant_id IS NULL', [r.rows[0].code]);
  res.json({ ok: true, data: { message: 'Published to global library' } });
});

// ═══════════════════════════════════════════════════════════════════════════════
// THE VALVE — POST /api/v1/objects/events
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/api/v1/objects/events', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const schema = z.object({
    object_type_code: z.string(),
    transition_key: z.string(),
    idempotency_key: z.string().min(1).max(200),
    payload: z.record(z.unknown()).default({}),
    object_id: z.string().uuid().optional(),
    assigned_to: z.string().uuid().optional(),
  });

  const body = schema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message });
    return;
  }

  const result = await appendEvent({
    tenant_id: req.tenantId!,
    object_type_code: body.data.object_type_code,
    transition_key: body.data.transition_key,
    actor: req.actor,
    idempotency_key: body.data.idempotency_key,
    payload: body.data.payload,
    object_id: body.data.object_id,
    assigned_to: body.data.assigned_to,
    metadata: {
      ip_address: req.ip,
      user_agent: req.headers['user-agent'],
      request_id: req.requestId,
    },
  });

  if (!result.ok) {
    const statusMap: Record<string, number> = {
      UNAUTHORIZED: 401, FORBIDDEN: 403, ROLE_DENIED: 403,
      NOT_FOUND: 404, INVALID_TRANSITION: 422, TERMINAL_STATE: 422,
      VALIDATION_ERROR: 422, ASSIGNMENT_POLICY_FAIL: 422,
      IDEMPOTENT_REPLAY: 200, CONFLICT: 409, INTERNAL_ERROR: 500,
    };
    const errResult = result as { ok: false; code: string };
    res.status(statusMap[errResult.code] ?? 500).json(result);
    return;
  }

  res.status(result.data.replayed ? 200 : 201).json({ ok: true, data: result.data });
});

// ═══════════════════════════════════════════════════════════════════════════════
// OBJECTS — Queries
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/objects', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const q = req.query as Record<string, string>;
  const result = await workbenchService.resolveWorkQueue(req.actor, {
    assignment: (q.assignment as 'mine'|'unassigned'|'all') ?? 'mine',
    object_type_code: q.object_type_code,
    current_state: q.state ? q.state.split(',') : undefined,
    limit: q.limit ? parseInt(q.limit) : 50,
    cursor: q.cursor,
  });
  res.json({ ok: true, data: result });
});

router.get('/api/v1/objects/:id', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const obj = await workbenchService.getObject(req.tenantId!, req.params.id);
  if (!obj) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Object not found' }); return; }

  // Fetch ALL active non-initiation transitions for this object type, then filter
  // by current state and actor permissions. getObject() alone never computes these —
  // that's only in resolveWorkQueue which is queue-context — so we do it here properly.
  const allTransR = await query(
    `SELECT transition_key, name, payload_fields, confirmation_required, confirmation_message,
            to_state, from_states, allowed_roles, allowed_teams, is_reopen
     FROM dictionary_transitions
     WHERE (tenant_id=$1 OR tenant_id IS NULL)
       AND object_type_code=$2
       AND is_initiation=FALSE
       AND is_active=TRUE
     ORDER BY tenant_id NULLS LAST`,
    [req.tenantId, obj.object_type_code]
  );

  const availableTransitions = allTransR.rows
    .filter((r) => {
      const fromStates = r.from_states as string[];
      const isReopen = r.is_reopen as boolean;
      if (obj.is_terminal && !isReopen) return false;
      if (fromStates.length > 0 && !fromStates.includes(obj.current_state)) return false;
      return canExecuteTransition(
        req.actor,
        r.allowed_roles as import('../../lib/types').TenantRole[],
        r.allowed_teams as import('../../lib/types').UUID[]
      );
    })
    .map((r) => ({
      transition_key: r.transition_key as string,
      name: r.name as string,
      payload_fields: typeof r.payload_fields === 'string' ? JSON.parse(r.payload_fields) : (r.payload_fields ?? []),
      confirmation_required: r.confirmation_required as boolean,
      confirmation_message: r.confirmation_message as string | null,
      to_state: r.to_state as string,
      from_states: r.from_states as string[],
    }));

  // Initiation transition payload_fields = the "birth certificate" field definitions.
  // We use these labels when rendering the snapshot so the agent sees "Claimant Name"
  // not "claimant_name", "Amount (£)" not "amount", etc.
  const initiationTransR = await query(
    `SELECT payload_fields FROM dictionary_transitions
     WHERE (tenant_id=$1 OR tenant_id IS NULL)
       AND object_type_code=$2 AND is_initiation=TRUE AND is_active=TRUE
     ORDER BY tenant_id NULLS LAST LIMIT 1`,
    [req.tenantId, obj.object_type_code]
  );
  const initiationFields: Array<{ key: string; label: string; widget: string }> =
    initiationTransR.rows.length > 0
      ? ((typeof initiationTransR.rows[0].payload_fields === 'string'
          ? JSON.parse(initiationTransR.rows[0].payload_fields)
          : initiationTransR.rows[0].payload_fields) ?? [])
      : [];

  res.json({
    ok: true,
    data: {
      ...obj,
      initiation_fields: initiationFields,
      available_transitions: availableTransitions,
    },
  });
});

router.get('/api/v1/objects/:id/events', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  res.json({ ok: true, data: await workbenchService.getObjectEvents(req.tenantId!, req.params.id) });
});

// Review queue (all non-terminal objects — read-only)
router.get('/api/v1/objects/review', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const q = req.query as Record<string, string>;
  const conditions = ['oi.tenant_id = $1'];
  const params: unknown[] = [req.tenantId];
  let i = 2;
  if (q.object_type_code) { conditions.push(`oi.object_type_code=$${i++}`); params.push(q.object_type_code); }
  if (q.state) { conditions.push(`oi.current_state=ANY($${i++})`); params.push(q.state.split(',')); }
  if (q.is_terminal !== undefined) { conditions.push(`oi.is_terminal=$${i++}`); params.push(q.is_terminal === 'true'); }

  params.push(Math.min(parseInt(q.limit ?? '50'), 200));
  const r = await query(
    `SELECT * FROM object_instances oi WHERE ${conditions.join(' AND ')} ORDER BY oi.updated_at DESC LIMIT $${i}`,
    params
  );
  res.json({ ok: true, data: r.rows });
});

// ═══════════════════════════════════════════════════════════════════════════════
// WORKBENCH
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/workbench/plan', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  res.json({ ok: true, data: await workbenchService.resolvePlan(req.actor) });
});

// ═══════════════════════════════════════════════════════════════════════════════
// DELEGATIONS
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/delegations', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const userId = req.actor.is_tenant_admin ? undefined : req.actor.user_id;
  res.json({ ok: true, data: await assignmentService.listDelegations(req.tenantId!, userId) });
});

router.post('/api/v1/delegations', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const schema = z.object({
    delegate_id: z.string().uuid(),
    reason: z.string().min(5),
    object_type_code: z.string().optional(),
    starts_at: z.string().datetime().optional(),
    ends_at: z.string().datetime().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }

  const result = await assignmentService.createDelegation(
    req.tenantId!, req.actor.user_id, body.data.delegate_id,
    body.data.reason,
    {
      object_type_code: body.data.object_type_code,
      starts_at: body.data.starts_at ? new Date(body.data.starts_at) : undefined,
      ends_at: body.data.ends_at ? new Date(body.data.ends_at) : undefined,
    }
  );
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.delete('/api/v1/delegations/:id', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const result = await assignmentService.revokeDelegation(req.tenantId!, req.params.id, req.actor.user_id, req.actor.is_tenant_admin);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: { message: 'Delegation revoked' } } : result);
});

// ═══════════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/notifications', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const unreadOnly = req.query.unread_only === 'true';
  const limit = parseInt((req.query.limit as string) ?? '50');
  res.json({ ok: true, data: await notificationService.listNotifications(req.tenantId!, req.actor.user_id, unreadOnly, limit) });
});

router.patch('/api/v1/notifications/:id/read', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  await notificationService.markNotificationRead(req.tenantId!, req.params.id, req.actor.user_id);
  res.json({ ok: true, data: { message: 'Marked as read' } });
});

router.post('/api/v1/notifications/read-all', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  await notificationService.markAllNotificationsRead(req.tenantId!, req.actor.user_id);
  res.json({ ok: true, data: { message: 'All marked as read' } });
});

// ═══════════════════════════════════════════════════════════════════════════════
// LLM
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/llm/proposals', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  res.json({ ok: true, data: await llmService.listProposals(req.tenantId!, req.actor.user_id) });
});

// Static sub-paths MUST come before :id parameterized routes
router.get('/api/v1/llm/presets', requireAuth, requireTenantMembership, (_req, res) => {
  res.json({ ok: true, data: Object.keys(DOMAIN_PRESETS).map((key) => ({
    key,
    label: key.charAt(0).toUpperCase() + key.slice(1),
    description: DOMAIN_PRESETS[key].split('\n')[0].replace('Domain context: ', ''),
  })) });
});

router.get('/api/v1/llm/proposals/all', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const r = await query(
    `SELECT lp.*, u.display_name as created_by_name
     FROM llm_proposals lp LEFT JOIN users u ON u.id=lp.created_by
     WHERE lp.tenant_id=$1 ORDER BY lp.created_at DESC LIMIT 50`,
    [req.tenantId]
  );
  res.json({ ok: true, data: r.rows });
});

router.post('/api/v1/llm/proposals/with-preset', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    description: z.string().min(20).max(2000),
    domain_preset: z.string().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await llmService.createProposal(req.tenantId!, body.data.description, req.actor.user_id, body.data.domain_preset);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.post('/api/v1/llm/proposals', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({ description: z.string().min(20).max(2000) });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await llmService.createProposal(req.tenantId!, body.data.description, req.actor.user_id);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

// :id parameterized routes AFTER all static sub-paths
router.get('/api/v1/llm/proposals/:id/conversation', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await getProposalConversation(req.tenantId!, req.params.id);
  res.status(result.ok ? 200 : 404).json(result.ok ? { ok: true, data: result.data } : result);
});

router.post('/api/v1/llm/proposals/:id/refine', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({ message: z.string().min(5).max(2000) });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await refineProposal(req.tenantId!, req.params.id, body.data.message, req.actor.user_id);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.post('/api/v1/llm/proposals/:id/load', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await llmService.loadProposalAsDraft(req.tenantId!, req.params.id, req.actor.user_id);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

// ═══════════════════════════════════════════════════════════════════════════════
// REPORTS
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/api/v1/reports/objects-by-state', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const r = await query(
    `SELECT object_type_code, current_state, COUNT(*) as count
     FROM object_instances WHERE tenant_id=$1
     GROUP BY object_type_code, current_state ORDER BY object_type_code, count DESC`,
    [req.tenantId]
  );
  res.json({ ok: true, data: r.rows });
});

router.get('/api/v1/reports/transition-volume', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const days = parseInt((req.query.days as string) ?? '30');
  const r = await query(
    `SELECT transition_key, COUNT(*) as count, DATE_TRUNC('day', applied_at) as day
     FROM object_events WHERE tenant_id=$1 AND applied_at > NOW() - ($2 || ' days')::interval
     GROUP BY transition_key, day ORDER BY day DESC, count DESC`,
    [req.tenantId, days]
  );
  res.json({ ok: true, data: r.rows });
});

router.get('/api/v1/reports/actor-activity', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const days = parseInt((req.query.days as string) ?? '30');
  const r = await query(
    `SELECT oe.actor_id, u.display_name, COUNT(*) as event_count
     FROM object_events oe JOIN users u ON u.id=oe.actor_id
     WHERE oe.tenant_id=$1 AND oe.applied_at > NOW() - ($2 || ' days')::interval
     GROUP BY oe.actor_id, u.display_name ORDER BY event_count DESC`,
    [req.tenantId, days]
  );
  res.json({ ok: true, data: r.rows });
});

router.get('/api/v1/reports/sla-compliance', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const r = await query(
    `SELECT object_type_code,
       COUNT(*) FILTER (WHERE sla_breached_at IS NULL) as compliant,
       COUNT(*) FILTER (WHERE sla_breached_at IS NOT NULL) as breached
     FROM object_instances WHERE tenant_id=$1 AND is_terminal=FALSE
     GROUP BY object_type_code`,
    [req.tenantId]
  );
  res.json({ ok: true, data: r.rows });
});

router.get('/api/v1/reports/audit-export', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const q = req.query as Record<string, string>;
  const conditions = ['oe.tenant_id=$1'];
  const params: unknown[] = [req.tenantId];
  let i = 2;
  if (q.from) { conditions.push(`oe.applied_at >= $${i++}`); params.push(q.from); }
  if (q.to) { conditions.push(`oe.applied_at <= $${i++}`); params.push(q.to); }
  if (q.object_type_code) { conditions.push(`oi.object_type_code=$${i++}`); params.push(q.object_type_code); }

  const limit = Math.min(parseInt(q.limit ?? '10000'), 10000);
  const offset = parseInt(q.offset ?? '0');

  const countResult = await query(
    `SELECT COUNT(*) FROM object_events oe
     JOIN object_instances oi ON oi.id=oe.object_id
     WHERE ${conditions.join(' AND ')}`,
    params
  );
  const total = parseInt(countResult.rows[0].count as string);

  const r = await query(
    `SELECT oe.id, oe.object_id, oi.object_type_code, oe.transition_key,
            oe.actor_id, u.display_name as actor_name,
            oe.from_state, oe.to_state, oe.fingerprint, oe.applied_at
     FROM object_events oe
     JOIN object_instances oi ON oi.id=oe.object_id
     JOIN users u ON u.id=oe.actor_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY oe.applied_at DESC LIMIT $${i++} OFFSET $${i}`,
    [...params, limit, offset]
  );
  res.json({
    ok: true,
    data: r.rows,
    meta: {
      total,
      limit,
      offset,
      has_more: offset + r.rows.length < total,
    },
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// ADMIN
// ═══════════════════════════════════════════════════════════════════════════════

// Dead letter queue
router.get('/api/v1/admin/dead-letters', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const r = await query(
    `SELECT dl.*, oe.object_id, oi.object_type_code
     FROM effects_dead_letter dl
     JOIN object_events oe ON oe.id=dl.event_id
     JOIN object_instances oi ON oi.id=oe.object_id
     WHERE oe.tenant_id=$1 AND dl.dismissed_at IS NULL
     ORDER BY dl.created_at DESC`,
    [req.tenantId]
  );
  res.json({ ok: true, data: r.rows });
});

router.post('/api/v1/admin/dead-letters/:id/dismiss', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  await query('UPDATE effects_dead_letter SET dismissed_at=NOW(), dismissed_by=$1 WHERE id=$2', [req.actor.user_id, req.params.id]);
  res.json({ ok: true, data: { message: 'Dismissed' } });
});

router.post('/api/v1/admin/dead-letters/:id/retry', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const dl = await query('SELECT * FROM effects_dead_letter WHERE id=$1', [req.params.id]);
  if (dl.rows.length === 0) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Not found' }); return; }
  const row = dl.rows[0];
  await query(
    `INSERT INTO effects_retry_queue (event_id, effect_type, effect_config, effect_key, attempt_count, next_attempt_at)
     VALUES ($1,$2,$3,$4,0,NOW())`,
    [row.event_id, row.effect_type, row.effect_config, row.effect_key]
  );
  await query('UPDATE effects_dead_letter SET dismissed_at=NOW(), dismissed_by=$1 WHERE id=$2', [req.actor.user_id, req.params.id]);
  res.json({ ok: true, data: { message: 'Queued for retry' } });
});

// Webhook registrations
router.get('/api/v1/webhooks', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const r = await query('SELECT id, url, event_filter, retry_count, is_active, created_at FROM webhook_registrations WHERE tenant_id=$1', [req.tenantId]);
  res.json({ ok: true, data: r.rows });
});

router.post('/api/v1/webhooks', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    url: z.string().url().startsWith('https://'),
    secret: z.string().min(16),
    event_filter: z.unknown().optional(),
    retry_count: z.number().int().min(1).max(10).default(5),
    timeout_ms: z.number().int().min(1000).max(30000).default(10000),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const r = await query(
    'INSERT INTO webhook_registrations (tenant_id, url, secret, event_filter, retry_count, timeout_ms) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, url',
    [req.tenantId, body.data.url, body.data.secret, body.data.event_filter ? JSON.stringify(body.data.event_filter) : null, body.data.retry_count, body.data.timeout_ms]
  );
  res.status(201).json({ ok: true, data: r.rows[0] });
});

router.delete('/api/v1/webhooks/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  await query('DELETE FROM webhook_registrations WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
  res.json({ ok: true, data: { message: 'Deleted' } });
});

export default router;

// ═══════════════════════════════════════════════════════════════════════════════
// ── ADDITIONS: Previously missing routes ────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════

// ── SETUP: Bootstrap first global admin (no auth required) ───────────────────
router.post('/api/v1/setup', async (req: Request, res: Response) => {
  // Only works when zero global admins exist — bootstrap endpoint
  const existing = await query('SELECT COUNT(*) FROM user_global_roles WHERE role=$1', ['global_admin']);
  if (parseInt((existing.rows[0] as { count: string }).count) > 0) {
    res.status(403).json({ ok: false, code: 'FORBIDDEN', message: 'Platform already initialised. Use normal admin login.' });
    return;
  }
  const schema = z.object({
    email: z.string().email(),
    display_name: z.string().min(2),
    password: z.string().min(12),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }

  const result = await authService.createUser(body.data.email, body.data.display_name, body.data.password);
  if (!result.ok) { res.status(422).json(result); return; }

  await query('INSERT INTO user_global_roles (user_id, role) VALUES ($1, $2)', [result.data.id, 'global_admin']);
  // issueTokens needs email - use body.data.email since createUser only returns id
  const tokens = await authService.issueTokens(result.data.id, body.data.email, null);
  res.status(201).json({
    ok: true,
    data: {
      user: { id: result.data.id, email: body.data.email, display_name: body.data.display_name },
      tokens,
      message: 'Platform initialised. You are the global admin. Login at /login with no Tenant ID.',
    },
  });
});

// ── TENANTS: GET single, suspend, delete ────────────────────────────────────
router.get('/api/v1/tenants/:id', requireAuth, requireGlobalAdmin, async (req: Request, res: Response) => {
  const t = await tenancyService.getTenant(req.params.id);
  if (!t) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Tenant not found' }); return; }
  res.json({ ok: true, data: t });
});

router.post('/api/v1/tenants/:id/suspend', requireAuth, requireGlobalAdmin, async (req: Request, res: Response) => {
  const t = await tenancyService.getTenant(req.params.id);
  if (!t) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Tenant not found' }); return; }
  const r = await query('UPDATE tenants SET is_active = NOT is_active WHERE id=$1 RETURNING is_active', [req.params.id]);
  res.json({ ok: true, data: { is_active: r.rows[0].is_active, message: r.rows[0].is_active ? 'Tenant activated' : 'Tenant suspended' } });
});

router.delete('/api/v1/tenants/:id', requireAuth, requireGlobalAdmin, async (req: Request, res: Response) => {
  // Soft delete: deactivate tenant. Hard deletes are dangerous; expose only deactivation.
  await query('UPDATE tenants SET is_active=FALSE WHERE id=$1', [req.params.id]);
  res.json({ ok: true, data: { message: 'Tenant deactivated' } });
});

router.get('/api/v1/tenants/:id/users', requireAuth, requireGlobalAdmin, async (req: Request, res: Response) => {
  const r = await query(
    `SELECT u.id, u.email, u.display_name, u.is_active, tm.role, tm.joined_at
     FROM users u JOIN tenant_memberships tm ON tm.user_id=u.id
     WHERE tm.tenant_id=$1 ORDER BY tm.role, u.display_name`,
    [req.params.id]
  );
  res.json({ ok: true, data: r.rows });
});

// ── GLOBAL USER MANAGEMENT ───────────────────────────────────────────────────
router.get('/api/v1/global/users', requireAuth, requireGlobalAdmin, async (_req, res) => {
  const r = await query(
    `SELECT u.id, u.email, u.display_name, u.is_active, u.created_at,
       COALESCE(array_agg(ugr.role) FILTER (WHERE ugr.role IS NOT NULL), '{}') as global_roles,
       COUNT(DISTINCT tm.tenant_id) as tenant_count
     FROM users u
     LEFT JOIN user_global_roles ugr ON ugr.user_id=u.id
     LEFT JOIN tenant_memberships tm ON tm.user_id=u.id
     GROUP BY u.id ORDER BY u.created_at DESC LIMIT 200`
  );
  res.json({ ok: true, data: r.rows });
});

router.patch('/api/v1/global/users/:id', requireAuth, requireGlobalAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    is_active: z.boolean().optional(),
    add_role: z.enum(['global_admin', 'global_viewer']).optional(),
    remove_role: z.enum(['global_admin', 'global_viewer']).optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }

  if (body.data.is_active !== undefined) {
    await query('UPDATE users SET is_active=$1 WHERE id=$2', [body.data.is_active, req.params.id]);
  }
  if (body.data.add_role) {
    await query('INSERT INTO user_global_roles (user_id, role) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.params.id, body.data.add_role]);
  }
  if (body.data.remove_role) {
    await query('DELETE FROM user_global_roles WHERE user_id=$1 AND role=$2', [req.params.id, body.data.remove_role]);
  }
  res.json({ ok: true, data: { message: 'User updated' } });
});

// ── USERS: GET single, edit profile, deactivate, remove from tenant ──────────
router.get('/api/v1/users/:id', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const r = await query(
    `SELECT u.id, u.email, u.display_name, u.is_active, u.created_at, tm.role
     FROM users u JOIN tenant_memberships tm ON tm.user_id=u.id AND tm.tenant_id=$1
     WHERE u.id=$2`,
    [req.tenantId, req.params.id]
  );
  if (!r.rows.length) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'User not found' }); return; }
  res.json({ ok: true, data: r.rows[0] });
});

router.patch('/api/v1/users/:id', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  // Users can edit themselves; admins can edit anyone in tenant
  const isSelf = req.actor.user_id === req.params.id;
  if (!isSelf && !req.actor.is_tenant_admin) {
    res.status(403).json({ ok: false, code: 'FORBIDDEN', message: 'Can only edit your own profile' }); return;
  }
  const schema = z.object({
    display_name: z.string().min(2).optional(),
    email: z.string().email().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }

  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;
  if (body.data.display_name) { sets.push(`display_name=$${i++}`); params.push(body.data.display_name); }
  if (body.data.email) { sets.push(`email=$${i++}`); params.push(body.data.email); }
  if (!sets.length) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'No fields to update' }); return; }
  params.push(req.params.id);
  const r = await query(`UPDATE users SET ${sets.join(',')} WHERE id=$${i} RETURNING id, email, display_name`, params);
  res.json({ ok: true, data: r.rows[0] });
});

// ── Manager relationship ───────────────────────────────────────────────────────
router.put('/api/v1/users/:id/manager', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({ manager_id: z.string().uuid().nullable() });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  if (body.data.manager_id === req.params.id) {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'A user cannot be their own manager' }); return;
  }
  if (body.data.manager_id) {
    const managerCheck = await query(
      'SELECT user_id FROM tenant_memberships WHERE tenant_id=$1 AND user_id=$2',
      [req.tenantId, body.data.manager_id]
    );
    if (!managerCheck.rows.length) {
      res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'Manager must be a member of this tenant' }); return;
    }
  }
  const r = await query(
    'UPDATE tenant_memberships SET manager_id=$1 WHERE tenant_id=$2 AND user_id=$3 RETURNING user_id, manager_id',
    [body.data.manager_id, req.tenantId, req.params.id]
  );
  if (!r.rows.length) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'User not found in tenant' }); return; }
  res.json({ ok: true, data: r.rows[0] });
});

router.post('/api/v1/users/:id/deactivate', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  if (req.params.id === req.actor.user_id) {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'Cannot deactivate your own account' }); return;
  }
  await query('UPDATE users SET is_active=NOT is_active WHERE id=$1', [req.params.id]);
  res.json({ ok: true, data: { message: 'User status toggled' } });
});

router.delete('/api/v1/users/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  if (req.params.id === req.actor.user_id) {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'Cannot remove yourself from tenant' }); return;
  }
  await query('DELETE FROM tenant_memberships WHERE tenant_id=$1 AND user_id=$2', [req.tenantId, req.params.id]);
  res.json({ ok: true, data: { message: 'User removed from tenant' } });
});

// ── TEAMS: GET single, edit, delete, list members ────────────────────────────
router.get('/api/v1/teams/:id', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const team = await query('SELECT * FROM teams WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
  if (!team.rows.length) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Team not found' }); return; }
  const members = await query(
    `SELECT u.id, u.display_name, u.email, tm.role FROM team_memberships tmbr
     JOIN users u ON u.id=tmbr.user_id
     JOIN tenant_memberships tm ON tm.user_id=u.id AND tm.tenant_id=$2
     WHERE tmbr.team_id=$1 ORDER BY u.display_name`,
    [req.params.id, req.tenantId]
  );
  res.json({ ok: true, data: { ...team.rows[0], members: members.rows } });
});

router.patch('/api/v1/teams/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({ name: z.string().min(2).optional(), description: z.string().nullable().optional() });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;
  if (body.data.name !== undefined) { sets.push(`name=$${i++}`); params.push(body.data.name); }
  if (body.data.description !== undefined) { sets.push(`description=$${i++}`); params.push(body.data.description); }
  if (!sets.length) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'No fields' }); return; }
  params.push(req.params.id); params.push(req.tenantId);
  const r = await query(`UPDATE teams SET ${sets.join(',')} WHERE id=$${i++} AND tenant_id=$${i} RETURNING *`, params);
  if (!r.rows.length) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Team not found' }); return; }
  res.json({ ok: true, data: r.rows[0] });
});

router.delete('/api/v1/teams/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  await query('DELETE FROM team_memberships WHERE team_id=$1', [req.params.id]);
  await query('DELETE FROM teams WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
  res.json({ ok: true, data: { message: 'Team deleted' } });
});

// ── AUTH: Change password ─────────────────────────────────────────────────────
router.post('/api/v1/auth/change-password', requireAuth, async (req: Request, res: Response) => {
  const schema = z.object({
    current_password: z.string().min(1),
    new_password: z.string().min(8),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }

  const userR = await query('SELECT password_hash FROM users WHERE id=$1', [req.actor.user_id]);
  if (!userR.rows.length) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'User not found' }); return; }

  // Use authService.loginLocal to validate current password safely
  const loginCheck = await authService.loginLocal(req.actor.email, body.data.current_password);
  const valid = loginCheck.ok;
  if (!valid) { res.status(401).json({ ok: false, code: 'UNAUTHORIZED', message: 'Current password is incorrect' }); return; }

  const newHash = await authService.hashPassword(body.data.new_password);
  await query('UPDATE users SET password_hash=$1 WHERE id=$2', [newHash, req.actor.user_id]);
  await authService.logSecurityEvent(req.actor.user_id, req.actor.tenant_id, 'password_changed', { ip: req.ip });
  res.json({ ok: true, data: { message: 'Password changed successfully' } });
});

// ── OIDC CONFIG: CRUD ─────────────────────────────────────────────────────────
router.get('/api/v1/oidc', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const r = await query('SELECT id, issuer, client_id, jwks_uri, audience, tenant_claim FROM tenant_oidc_config WHERE tenant_id=$1', [req.tenantId]);
  res.json({ ok: true, data: r.rows[0] ?? null });
});

router.put('/api/v1/oidc', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    issuer: z.string().url(),
    client_id: z.string().min(1),
    jwks_uri: z.string().url(),
    audience: z.string().optional(),
    tenant_claim: z.string().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const r = await query(
    `INSERT INTO tenant_oidc_config (tenant_id, issuer, client_id, jwks_uri, audience, tenant_claim)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (tenant_id) DO UPDATE SET issuer=$2, client_id=$3, jwks_uri=$4, audience=$5, tenant_claim=$6
     RETURNING id, issuer, client_id, jwks_uri, audience, tenant_claim`,
    [req.tenantId, body.data.issuer, body.data.client_id, body.data.jwks_uri, body.data.audience ?? null, body.data.tenant_claim ?? null]
  );
  res.json({ ok: true, data: r.rows[0] });
});

router.delete('/api/v1/oidc', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  await query('DELETE FROM tenant_oidc_config WHERE tenant_id=$1', [req.tenantId]);
  res.json({ ok: true, data: { message: 'OIDC configuration removed' } });
});

// ── NOTIFICATION TEMPLATES: CRUD ─────────────────────────────────────────────
router.get('/api/v1/notification-templates', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const r = await query('SELECT * FROM notification_templates WHERE tenant_id=$1 ORDER BY template_key', [req.tenantId]);
  res.json({ ok: true, data: r.rows });
});

router.put('/api/v1/notification-templates/:key', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    subject: z.string().min(2),
    body_html: z.string().min(1),
    body_text: z.string().min(1),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const r = await query(
    `INSERT INTO notification_templates (tenant_id, template_key, subject, body_html, body_text)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id, template_key) DO UPDATE SET subject=$3, body_html=$4, body_text=$5
     RETURNING *`,
    [req.tenantId, req.params.key, body.data.subject, body.data.body_html, body.data.body_text]
  );
  res.json({ ok: true, data: r.rows[0] });
});

router.delete('/api/v1/notification-templates/:key', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  await query('DELETE FROM notification_templates WHERE tenant_id=$1 AND template_key=$2', [req.tenantId, req.params.key]);
  res.json({ ok: true, data: { message: 'Template deleted' } });
});

// ── TENANT INTEGRATIONS: Slack, Teams, Email ──────────────────────────────────
router.get('/api/v1/integrations', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const r = await query('SELECT id, type, is_active, config - \'token\' - \'webhook_url\' as safe_config, created_at FROM tenant_integrations WHERE tenant_id=$1', [req.tenantId]);
  res.json({ ok: true, data: r.rows });
});

router.put('/api/v1/integrations/:type', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const validTypes = ['slack', 'teams', 'email', 'custom_webhook'];
  if (!validTypes.includes(req.params.type)) {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: `Type must be one of: ${validTypes.join(', ')}` }); return;
  }
  const schema = z.object({ config: z.record(z.unknown()), is_active: z.boolean().default(true) });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const r = await query(
    `INSERT INTO tenant_integrations (tenant_id, type, config, is_active)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (tenant_id, type) DO UPDATE SET config=$3, is_active=$4
     RETURNING id, type, is_active`,
    [req.tenantId, req.params.type, JSON.stringify(body.data.config), body.data.is_active]
  );
  res.json({ ok: true, data: r.rows[0] });
});

router.delete('/api/v1/integrations/:type', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  await query('DELETE FROM tenant_integrations WHERE tenant_id=$1 AND type=$2', [req.tenantId, req.params.type]);
  res.json({ ok: true, data: { message: 'Integration removed' } });
});

// ── SLA BREACHES: list ────────────────────────────────────────────────────────
router.get('/api/v1/sla-breaches', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const q = req.query as Record<string, string>;
  const conditions = ['sb.tenant_id=$1'];
  const params: unknown[] = [req.tenantId];
  let i = 2;
  if (q.object_type_code) { conditions.push(`oi.object_type_code=$${i++}`); params.push(q.object_type_code); }
  if (q.breach_type) { conditions.push(`sb.breach_type=$${i++}`); params.push(q.breach_type); }
  const r = await query(
    `SELECT sb.*, oi.object_type_code, oi.current_state as object_state
     FROM sla_breaches sb JOIN object_instances oi ON oi.id=sb.object_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY sb.breached_at DESC LIMIT 200`,
    params
  );
  res.json({ ok: true, data: r.rows });
});

// ── WEBHOOKS: update ──────────────────────────────────────────────────────────
router.patch('/api/v1/webhooks/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    url: z.string().url().optional(),
    is_active: z.boolean().optional(),
    retry_count: z.number().int().min(1).max(10).optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;
  if (body.data.url !== undefined) { sets.push(`url=$${i++}`); params.push(body.data.url); }
  if (body.data.is_active !== undefined) { sets.push(`is_active=$${i++}`); params.push(body.data.is_active); }
  if (body.data.retry_count !== undefined) { sets.push(`retry_count=$${i++}`); params.push(body.data.retry_count); }
  if (!sets.length) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'No fields' }); return; }
  params.push(req.params.id); params.push(req.tenantId);
  const r = await query(`UPDATE webhook_registrations SET ${sets.join(',')} WHERE id=$${i++} AND tenant_id=$${i} RETURNING id, url, is_active`, params);
  if (!r.rows.length) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Webhook not found' }); return; }
  res.json({ ok: true, data: r.rows[0] });
});

// ── SMTP CONFIG: per-tenant email settings ────────────────────────────────────
router.get('/api/v1/smtp-config', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const r = await query('SELECT smtp_config FROM tenants WHERE id=$1', [req.tenantId]);
  const cfg = (r.rows[0]?.smtp_config ?? null) as Record<string, string> | null;
  // Mask password
  if (cfg?.pass) cfg.pass = '••••••••';
  res.json({ ok: true, data: cfg });
});

router.put('/api/v1/smtp-config', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535),
    secure: z.boolean(),
    user: z.string().min(1),
    pass: z.string().min(1),
    from: z.string().email(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  await query('UPDATE tenants SET smtp_config=$1 WHERE id=$2', [JSON.stringify(body.data), req.tenantId]);
  res.json({ ok: true, data: { message: 'SMTP configuration saved' } });
});

router.delete('/api/v1/smtp-config', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  await query('UPDATE tenants SET smtp_config=NULL WHERE id=$1', [req.tenantId]);
  res.json({ ok: true, data: { message: 'SMTP configuration removed (reverting to platform default)' } });
});

// ═══════════════════════════════════════════════════════════════════════════════
// GDPR / Privacy Routes
// ═══════════════════════════════════════════════════════════════════════════════

// ── Data Subject Requests ─────────────────────────────────────────────────────
router.get('/api/v1/gdpr/requests', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const { status, request_type } = req.query as Record<string, string>;
  res.json({ ok: true, data: await gdprService.listDsrs(req.tenantId!, { status: status as gdprService.DsrStatus, request_type: request_type as gdprService.DsrType }) });
});

router.post('/api/v1/gdpr/requests', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const schema = z.object({
    subject_email: z.string().email(),
    request_type: z.enum(['access', 'erasure', 'portability', 'rectification', 'restriction', 'objection']),
    notes: z.string().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await gdprService.createDsr(req.tenantId!, req.actor.user_id, body.data.subject_email, body.data.request_type, body.data.notes);
  res.status(result.ok ? 201 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.patch('/api/v1/gdpr/requests/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    status: z.enum(['open', 'in_progress', 'completed', 'rejected', 'withdrawn']),
    rejection_reason: z.string().optional(),
    notes: z.string().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await gdprService.updateDsrStatus(req.tenantId!, req.params.id, body.data.status, req.actor.user_id, body.data);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

// ── Right to Access: Data export ──────────────────────────────────────────────
router.post('/api/v1/gdpr/requests/:id/export', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const dsrR = await query('SELECT * FROM data_subject_requests WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
  if (!dsrR.rows.length) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'DSR not found' }); return; }
  const dsr = dsrR.rows[0] as { request_type: string; subject_email: string };

  if (!['access', 'portability'].includes(dsr.request_type)) {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'Export only available for access/portability requests' }); return;
  }

  const result = await gdprService.generateDataExport(req.tenantId!, dsr.subject_email);
  if (!result.ok) { res.status(422).json(result); return; }

  // Return as downloadable JSON
  res.setHeader('Content-Disposition', `attachment; filename="data-export-${req.params.id}.json"`);
  res.setHeader('Content-Type', 'application/json');
  res.send(JSON.stringify(result.data, null, 2));
});

// ── Right to Erasure ──────────────────────────────────────────────────────────
router.post('/api/v1/gdpr/requests/:id/erase', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const dsrR = await query('SELECT * FROM data_subject_requests WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
  if (!dsrR.rows.length) { res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'DSR not found' }); return; }
  const dsr = dsrR.rows[0] as { request_type: string; subject_email: string; status: string };

  if (dsr.request_type !== 'erasure') {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'Erasure only available for erasure requests' }); return;
  }
  if (dsr.status === 'completed') {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'DSR already completed' }); return;
  }

  const result = await gdprService.executeErasure(req.tenantId!, req.params.id, dsr.subject_email, req.actor.user_id);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

// ── PII Field Registry ────────────────────────────────────────────────────────
router.get('/api/v1/gdpr/pii-fields', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  res.json({ ok: true, data: await gdprService.listPiiFields(req.tenantId!) });
});

router.put('/api/v1/gdpr/pii-fields', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    object_type_code: z.string(),
    field_key: z.string().regex(/^[a-z][a-z0-9_]*$/, 'field_key must be snake_case'),
    pii_category: z.string(),
    erasure_strategy: z.string(),
    retention_days: z.number().int().positive().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await gdprService.upsertPiiField(req.tenantId!, body.data.object_type_code, body.data.field_key, body.data.pii_category, body.data.erasure_strategy, body.data.retention_days);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

router.delete('/api/v1/gdpr/pii-fields/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await gdprService.deletePiiField(req.tenantId!, req.params.id);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: { message: 'Deleted' } } : result);
});

// ── Retention Policies ────────────────────────────────────────────────────────
router.get('/api/v1/gdpr/retention-policies', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  res.json({ ok: true, data: await gdprService.listRetentionPolicies(req.tenantId!) });
});

router.put('/api/v1/gdpr/retention-policies', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const schema = z.object({
    object_type_code: z.string(),
    retain_days: z.number().int().positive(),
    action: z.enum(['archive', 'anonymise', 'delete']),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  const result = await gdprService.upsertRetentionPolicy(req.tenantId!, body.data.object_type_code, body.data.retain_days, body.data.action, req.actor.user_id);
  res.status(result.ok ? 200 : 422).json(result.ok ? { ok: true, data: result.data } : result);
});

// ── Consent Log ───────────────────────────────────────────────────────────────
router.get('/api/v1/gdpr/consent-log', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const email = req.query.subject_email as string | undefined;
  res.json({ ok: true, data: await gdprService.listConsentLog(req.tenantId!, email) });
});

router.post('/api/v1/gdpr/consent', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const schema = z.object({
    consent_type: z.string().min(1),
    granted: z.boolean(),
    legal_basis: z.string().min(1),
    subject_email: z.string().email().optional(),
    dpa_version: z.string().optional(),
  });
  const body = schema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: body.error.message }); return; }
  await gdprService.recordConsent(
    req.tenantId!, req.actor.user_id, body.data.subject_email ?? req.actor.email,
    body.data.consent_type, body.data.granted, body.data.legal_basis,
    { ip_address: req.ip, user_agent: req.headers['user-agent'], dpa_version: body.data.dpa_version }
  );
  res.json({ ok: true, data: { message: 'Consent recorded' } });
});

// ── Erasure Log ───────────────────────────────────────────────────────────────
router.get('/api/v1/gdpr/erasure-log', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  res.json({ ok: true, data: await gdprService.listErasureLog(req.tenantId!) });
});

// ═══════════════════════════════════════════════════════════════════════════════
// LLM Enhanced Routes — Refinement, Domain Presets, Team Proposals
// ═══════════════════════════════════════════════════════════════════════════════
// (All LLM routes are defined earlier in the file in the correct order)

// ═══════════════════════════════════════════════════════════════════════════════
// Blueprint Studio Routes (MVP2)
// Intent-first, LLM-assisted, deterministic compiler for workflow definitions.
// ═══════════════════════════════════════════════════════════════════════════════


// ── Sessions ──────────────────────────────────────────────────────────────────

router.get('/api/v1/blueprint/sessions', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  res.json({ ok: true, data: await blueprintService.listSessions(req.tenantId!) });
});

router.post('/api/v1/blueprint/sessions', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const { title, description } = req.body;
  if (!title?.trim()) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'title required' }); return; }
  const result = await blueprintService.createSession(req.tenantId!, title, description ?? null, req.actor.user_id);
  if (!result.ok) { res.status(400).json(result); return; }
  res.status(201).json(result);
});

router.get('/api/v1/blueprint/sessions/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await blueprintService.getSession(req.tenantId!, req.params.id);
  if (!result.ok) { res.status(result.code === 'NOT_FOUND' ? 404 : 400).json(result); return; }
  res.json(result);
});

router.patch('/api/v1/blueprint/sessions/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await blueprintService.updateSessionTitle(req.tenantId!, req.params.id, req.body.title ?? '');
  if (!result.ok) { res.status(400).json(result); return; }
  res.json(result);
});

router.delete('/api/v1/blueprint/sessions/:id', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await blueprintService.archiveSession(req.tenantId!, req.params.id);
  if (!result.ok) { res.status(404).json(result); return; }
  res.json({ ok: true });
});

// ── Intent management ─────────────────────────────────────────────────────────

router.get('/api/v1/blueprint/sessions/:id/intent', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await blueprintService.getLatestIntent(req.tenantId!, req.params.id);
  if (!result.ok) { res.status(404).json(result); return; }
  res.json(result);
});

router.get('/api/v1/blueprint/sessions/:id/intent/history', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await blueprintService.getIntentHistory(req.tenantId!, req.params.id);
  if (!result.ok) { res.status(404).json(result); return; }
  res.json(result);
});

router.put('/api/v1/blueprint/sessions/:id/intent', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const { intent_doc, change_summary } = req.body;
  if (!intent_doc) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'intent_doc required' }); return; }
  const result = await blueprintService.saveIntent(req.tenantId!, req.params.id, intent_doc, req.actor.user_id, change_summary);
  if (!result.ok) { res.status(400).json(result); return; }
  res.json(result);
});

// ── Readiness analysis ────────────────────────────────────────────────────────

router.get('/api/v1/blueprint/sessions/:id/readiness', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await blueprintService.getReadiness(req.tenantId!, req.params.id);
  if (!result.ok) { res.status(404).json(result); return; }
  res.json(result);
});

// Inline readiness check — POST intent_doc directly for live validation
router.post('/api/v1/blueprint/readiness/check', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const { intent_doc } = req.body;
  if (!intent_doc) { res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'intent_doc required' }); return; }
  res.json({ ok: true, data: analyseReadiness(intent_doc) });
});

// ── LLM proposals ─────────────────────────────────────────────────────────────

router.post('/api/v1/blueprint/sessions/:id/propose', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const { prompt } = req.body;
  if (!prompt?.trim() || prompt.trim().length < 10) {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'prompt must be at least 10 characters' });
    return;
  }
  const result = await blueprintService.generateProposal(req.tenantId!, req.params.id, prompt, req.actor.user_id);
  if (!result.ok) { res.status(400).json(result); return; }
  res.status(202).json(result); // 202 Accepted — async
});

router.get('/api/v1/blueprint/sessions/:id/generations', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await blueprintService.listGenerations(req.tenantId!, req.params.id);
  if (!result.ok) { res.status(404).json(result); return; }
  res.json(result);
});

// ── Commit & compile ──────────────────────────────────────────────────────────

router.post('/api/v1/blueprint/sessions/:id/commit', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const { generation_id } = req.body;
  const result = await blueprintService.commitIntent(req.tenantId!, req.params.id, req.actor.user_id, generation_id);
  if (!result.ok) {
    const status = result.code === 'CONFLICT' ? 409 : result.code === 'NOT_FOUND' ? 404 : 400;
    res.status(status).json(result);
    return;
  }
  res.status(201).json(result);
});

router.get('/api/v1/blueprint/sessions/:id/commits', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await blueprintService.listCommits(req.tenantId!, req.params.id);
  if (!result.ok) { res.status(404).json(result); return; }
  res.json(result);
});

// ── Blueprint publish: compile committed drafts through the dictionary publish pipeline ─
router.post('/api/v1/blueprint/sessions/:id/publish', requireAuth, requireTenantMembership, requireTenantAdmin, async (req: Request, res: Response) => {
  const result = await blueprintService.publishSession(req.tenantId!, req.params.id, req.actor.user_id);
  if (!result.ok) {
    const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'CONFLICT' ? 409 : 422;
    res.status(status).json(result);
    return;
  }
  res.json(result);
});

// ── options_from: dynamic field options sourced from another object type's payload values ──
// Format: ?source=object_type_code.field_key
// Returns distinct values of that field from non-terminal instances in this tenant.
router.get('/api/v1/fields/options', requireAuth, requireTenantMembership, async (req: Request, res: Response) => {
  const source = req.query.source as string;
  if (!source || !source.includes('.')) {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'source must be object_type_code.field_key' });
    return;
  }
  const [objectTypeCode, fieldKey] = source.split('.', 2);
  // Validate both parts are snake_case to prevent injection
  if (!/^[a-z][a-z0-9_]*$/.test(objectTypeCode) || !/^[a-z][a-z0-9_]*$/.test(fieldKey)) {
    res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', message: 'source parts must be snake_case identifiers' });
    return;
  }
  const r = await query(
    `SELECT DISTINCT payload->>'${fieldKey}' as value
     FROM object_instances
     WHERE tenant_id = $1 AND object_type_code = $2
       AND payload ? '${fieldKey}'
       AND payload->>'${fieldKey}' IS NOT NULL
     ORDER BY value
     LIMIT 200`,
    [req.tenantId, objectTypeCode]
  );
  res.json({ ok: true, data: r.rows.map((row) => row.value as string).filter(Boolean) });
});
