import { getPool, closePool } from '../src/lib/db';
import { hashPassword } from '../src/modules/auth/auth.service';
import { logger } from '../src/lib/logger';

// ─────────────────────────────────────────────────────────────────────────────
// Seed Runner — Idempotent, reversible seed packs
// S0: Platform foundation (global_admin, platform tenant)
// S1: Demo tenant with users and teams
// S2: Global library definitions
// S3: Demo objects for a tenant
// ─────────────────────────────────────────────────────────────────────────────

const PLATFORM_TENANT_ID = '00000000-0000-0000-0000-000000000001';
const DEMO_TENANT_ID     = '00000000-0000-0000-0000-000000000002';
const GLOBAL_ADMIN_ID    = '00000000-0000-0000-0000-000000000010';
const TENANT_ADMIN_ID    = '00000000-0000-0000-0000-000000000011';
const MEMBER_ID          = '00000000-0000-0000-0000-000000000012';
const REVIEWER_ID        = '00000000-0000-0000-0000-000000000013';

async function run() {
  const pack = process.argv[2] ?? 'all';
  const dryRun = process.argv.includes('--dry-run');

  if (dryRun) {
    logger.info('DRY RUN — no changes will be committed');
  }

  const pool = getPool();
  const client = await pool.connect();

  try {
    if (!dryRun) await client.query('BEGIN');

    if (pack === 'all' || pack === 'S0') await seedS0(client);
    if (pack === 'all' || pack === 'S1') await seedS1(client);
    if (pack === 'all' || pack === 'S2') await seedS2(client);
    if (pack === 'all' || pack === 'S3') await seedS3(client);

    if (!dryRun) {
      await client.query('COMMIT');
      logger.info('Seed completed successfully');
    } else {
      await client.query('ROLLBACK');
      logger.info('Dry run complete — rolled back');
    }
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error('Seed failed', { error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  } finally {
    client.release();
    await closePool();
  }
}

async function seedS0(client: import('pg').PoolClient) {
  logger.info('S0: Platform foundation');
  const adminHash = await hashPassword('Admin@Greenfield1');

  // Platform tenant
  await client.query(`
    INSERT INTO tenants (id, slug, name) VALUES ($1, 'platform', 'Greenfield Platform')
    ON CONFLICT (id) DO NOTHING`, [PLATFORM_TENANT_ID]);

  // Global admin user
  await client.query(`
    INSERT INTO users (id, email, display_name, password_hash)
    VALUES ($1, 'admin@greenfield.io', 'Platform Admin', $2)
    ON CONFLICT (id) DO NOTHING`, [GLOBAL_ADMIN_ID, adminHash]);

  await client.query(`
    INSERT INTO user_global_roles (user_id, role) VALUES ($1, 'global_admin')
    ON CONFLICT (user_id, role) DO NOTHING`, [GLOBAL_ADMIN_ID]);

  logger.info('S0: Done — global_admin: admin@greenfield.io / Admin@Greenfield1');
}

async function seedS1(client: import('pg').PoolClient) {
  logger.info('S1: Demo tenant with users and teams');
  const adminHash = await hashPassword('TenantAdmin@1');
  const memberHash = await hashPassword('Member@123');

  // Demo tenant
  await client.query(`
    INSERT INTO tenants (id, slug, name) VALUES ($1, 'acme', 'Acme Corporation')
    ON CONFLICT (id) DO NOTHING`, [DEMO_TENANT_ID]);

  // Tenant admin
  await client.query(`
    INSERT INTO users (id, email, display_name, password_hash)
    VALUES ($1, 'admin@acme.io', 'Alex Admin', $2)
    ON CONFLICT (id) DO NOTHING`, [TENANT_ADMIN_ID, adminHash]);

  await client.query(`
    INSERT INTO tenant_memberships (tenant_id, user_id, role)
    VALUES ($1, $2, 'tenant_admin') ON CONFLICT DO NOTHING`,
    [DEMO_TENANT_ID, TENANT_ADMIN_ID]);

  // Member
  await client.query(`
    INSERT INTO users (id, email, display_name, password_hash)
    VALUES ($1, 'morgan@acme.io', 'Morgan Member', $2)
    ON CONFLICT (id) DO NOTHING`, [MEMBER_ID, memberHash]);

  await client.query(`
    INSERT INTO tenant_memberships (tenant_id, user_id, role)
    VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING`,
    [DEMO_TENANT_ID, MEMBER_ID]);

  // Reviewer
  await client.query(`
    INSERT INTO users (id, email, display_name, password_hash)
    VALUES ($1, 'riley@acme.io', 'Riley Reviewer', $2)
    ON CONFLICT (id) DO NOTHING`, [REVIEWER_ID, memberHash]);

  await client.query(`
    INSERT INTO tenant_memberships (tenant_id, user_id, role)
    VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING`,
    [DEMO_TENANT_ID, REVIEWER_ID]);

  // Finance team
  const teamResult = await client.query(`
    INSERT INTO teams (tenant_id, name, description, created_by)
    VALUES ($1, 'Finance', 'Finance and accounting team', $2)
    ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
    RETURNING id`, [DEMO_TENANT_ID, TENANT_ADMIN_ID]);

  const teamId = teamResult.rows[0].id as string;

  await client.query(`
    INSERT INTO team_memberships (team_id, user_id, added_by)
    VALUES ($1, $2, $3), ($1, $4, $3) ON CONFLICT DO NOTHING`,
    [teamId, MEMBER_ID, TENANT_ADMIN_ID, REVIEWER_ID]);

  logger.info('S1: Demo tenant users created');
}

async function seedS2(client: import('pg').PoolClient) {
  logger.info('S2: Global library — Expense Claim workflow');

  // Object type
  const otResult = await client.query(`
    INSERT INTO dictionary_object_types
      (tenant_id, code, name, description, terminal_states, icon, color,
       sla_config, is_active, version, created_by)
    VALUES (NULL, 'expense_claim', 'Expense Claim',
            'Employee expense reimbursement request',
            ARRAY['approved','rejected'],
            'receipt', '#3B82F6',
            '[{"state":"pending_review","warning_hours":24,"breach_hours":48,"escalate_to_role":"tenant_admin"}]',
            TRUE, 1, $1)
    ON CONFLICT DO NOTHING
    RETURNING id`, [GLOBAL_ADMIN_ID]);

  if (otResult.rows.length === 0) {
    logger.info('S2: Expense Claim already seeded, skipping transitions');
    return;
  }

  const transitions = [
    {
      key: 'submit', name: 'Submit Expense Claim',
      from: [], to: 'pending_review', is_init: true,
      roles: ['member', 'tenant_admin'],
      fields: [
        { key: 'title', label: 'Claim Title', widget: 'text', required: true, max_length: 100 },
        { key: 'amount', label: 'Amount', widget: 'currency', required: true, currencies: ['USD','GBP','EUR','AED'], default_currency: 'USD' },
        { key: 'expense_date', label: 'Expense Date', widget: 'date', required: true },
        { key: 'category', label: 'Category', widget: 'select', required: true, options: ['Travel','Meals','Equipment','Software','Training','Other'] },
        { key: 'description', label: 'Description', widget: 'textarea', required: true, min_length: 20, max_length: 500 },
        { key: 'receipt_confirmed', label: 'I confirm I have receipts', widget: 'checkbox', required: true },
      ],
      assignment: { type: 'retain' },
    },
    {
      key: 'request_info', name: 'Request More Information',
      from: ['pending_review'], to: 'info_needed', is_init: false,
      roles: ['tenant_admin'],
      fields: [
        { key: 'info_request', label: 'What information is needed?', widget: 'textarea', required: true, min_length: 10 },
      ],
      assignment: { type: 'retain' },
    },
    {
      key: 'resubmit', name: 'Resubmit with Information',
      from: ['info_needed'], to: 'pending_review', is_init: false,
      roles: ['member', 'tenant_admin'],
      fields: [
        { key: 'additional_info', label: 'Additional Information', widget: 'textarea', required: true, min_length: 10 },
      ],
      assignment: { type: 'retain' },
    },
    {
      key: 'approve', name: 'Approve',
      from: ['pending_review'], to: 'approved', is_init: false,
      roles: ['tenant_admin'],
      fields: [
        { key: 'approval_note', label: 'Approval Note', widget: 'textarea', required: false },
      ],
      assignment: { type: 'retain' },
    },
    {
      key: 'reject', name: 'Reject',
      from: ['pending_review', 'info_needed'], to: 'rejected', is_init: false,
      roles: ['tenant_admin'],
      fields: [
        { key: 'rejection_reason', label: 'Rejection Reason', widget: 'textarea', required: true, min_length: 10 },
      ],
      assignment: { type: 'retain' },
    },
  ];

  for (const t of transitions) {
    await client.query(`
      INSERT INTO dictionary_transitions
        (tenant_id, object_type_code, transition_key, name, from_states, to_state,
         is_initiation, allowed_roles, payload_fields, assignment_policy,
         effects, is_active, created_by)
      VALUES (NULL, 'expense_claim', $1, $2, $3, $4, $5, $6, $7, $8,
        '[{"type":"notify_assignee","config":{"template_key":"transition_notification","channels":["in_app","email"]}}]',
        TRUE, $9)
      ON CONFLICT DO NOTHING`,
      [t.key, t.name, t.from, t.to, t.is_init,
       t.roles, JSON.stringify(t.fields), JSON.stringify(t.assignment), GLOBAL_ADMIN_ID]);
  }

  // Worksteps
  await client.query(`
    INSERT INTO dictionary_worksteps
      (tenant_id, object_type_code, workstep_code, name, workstep_type,
       transition_keys, allowed_roles, queue_filter, display_fields,
       sort_config, description, is_active, created_by)
    VALUES
      (NULL, 'expense_claim', 'submit_expense', 'Submit New Expense', 'initiate',
       ARRAY['submit'], ARRAY['member','tenant_admin'],
       '{}', ARRAY['title','amount','category'],
       '{"field":"created_at","direction":"desc"}',
       'Submit a new expense reimbursement claim', TRUE, $1),
      (NULL, 'expense_claim', 'review_expense', 'Review Expense Claims', 'operate',
       ARRAY['approve','reject','request_info'], ARRAY['tenant_admin'],
       '{"current_state_in":["pending_review","info_needed"]}',
       ARRAY['title','amount','category','current_state'],
       '{"field":"updated_at","direction":"asc"}',
       'Review and approve or reject expense claims', TRUE, $1),
      (NULL, 'expense_claim', 'respond_to_info', 'Respond to Info Requests', 'operate',
       ARRAY['resubmit'], ARRAY['member','tenant_admin'],
       '{"current_state_in":["info_needed"],"assigned_to_mine":true}',
       ARRAY['title','amount','info_request'],
       '{"field":"updated_at","direction":"asc"}',
       'Provide requested information for your expense claim', TRUE, $1)
    ON CONFLICT DO NOTHING`, [GLOBAL_ADMIN_ID]);

  // Default notification template
  await client.query(`
    INSERT INTO notification_templates (tenant_id, template_key, subject, body_html, body_text)
    VALUES (NULL, 'transition_notification',
      'Expense Claim Update: {{object.payload.title}}',
      '<p>Your expense claim <strong>{{object.payload.title}}</strong> has been updated to <strong>{{event.to_state}}</strong> by {{actor.display_name}}.</p><p><a href="{{platform_url}}/workbench?object={{object.id}}">View Claim</a></p>',
      'Your expense claim {{object.payload.title}} has been updated to {{event.to_state}} by {{actor.display_name}}. View: {{platform_url}}/workbench?object={{object.id}}'
    ) ON CONFLICT DO NOTHING`);

  logger.info('S2: Global library seeded');
}

async function seedS3(client: import('pg').PoolClient) {
  logger.info('S3: Adopt global definitions into demo tenant');

  // Check if global expense_claim exists
  const globalOt = await client.query(`
    SELECT id FROM dictionary_object_types
    WHERE tenant_id IS NULL AND code = 'expense_claim' AND is_active = TRUE`);

  if (globalOt.rows.length === 0) {
    logger.warn('S3: Global expense_claim not found, run S2 first');
    return;
  }

  // Check if already adopted
  const existing = await client.query(`
    SELECT id FROM dictionary_object_types
    WHERE tenant_id = $1 AND code = 'expense_claim'`, [DEMO_TENANT_ID]);

  if (existing.rows.length > 0) {
    logger.info('S3: Already adopted, skipping');
    return;
  }

  // Clone into tenant scope
  const otResult = await client.query(`
    INSERT INTO dictionary_object_types
      (tenant_id, code, name, description, terminal_states, icon, color,
       sla_config, is_active, version, lineage_root_id, lineage_parent_id, created_by)
    SELECT $1, code, name, description, terminal_states, icon, color,
           sla_config, TRUE, 1, id, id, $2
    FROM dictionary_object_types
    WHERE tenant_id IS NULL AND code = 'expense_claim' AND is_active = TRUE
    RETURNING id`, [DEMO_TENANT_ID, TENANT_ADMIN_ID]);

  const tenantOtId = otResult.rows[0].id as string;

  // Clone transitions
  await client.query(`
    INSERT INTO dictionary_transitions
      (tenant_id, object_type_code, transition_key, name, from_states, to_state,
       is_initiation, allowed_roles, payload_fields, assignment_policy,
       effects, is_active, created_by)
    SELECT $1, object_type_code, transition_key, name, from_states, to_state,
           is_initiation, allowed_roles, payload_fields, assignment_policy,
           effects, TRUE, $2
    FROM dictionary_transitions
    WHERE tenant_id IS NULL AND object_type_code = 'expense_claim' AND is_active = TRUE`,
    [DEMO_TENANT_ID, TENANT_ADMIN_ID]);

  // Clone worksteps
  await client.query(`
    INSERT INTO dictionary_worksteps
      (tenant_id, object_type_code, workstep_code, name, workstep_type,
       transition_keys, allowed_roles, queue_filter, display_fields,
       sort_config, description, is_active, created_by)
    SELECT $1, object_type_code, workstep_code, name, workstep_type,
           transition_keys, allowed_roles, queue_filter, display_fields,
           sort_config, description, TRUE, $2
    FROM dictionary_worksteps
    WHERE tenant_id IS NULL AND object_type_code = 'expense_claim' AND is_active = TRUE`,
    [DEMO_TENANT_ID, TENANT_ADMIN_ID]);

  // Record adoption
  await client.query(`
    INSERT INTO global_adoptions (tenant_id, global_object_id, tenant_object_id, global_version, adopted_by)
    SELECT $1, $2, $3, 1, $4 ON CONFLICT DO NOTHING`,
    [DEMO_TENANT_ID, globalOt.rows[0].id, tenantOtId, TENANT_ADMIN_ID]);

  logger.info('S3: Demo tenant expense_claim workflow active');
  logger.info(`
══════════════════════════════════════════════════════════════
  GREENFIELD DEMO READY

  Platform Admin:
    Email:    admin@greenfield.io
    Password: Admin@Greenfield1
    Role:     global_admin

  Tenant Admin (Acme Corp):
    Email:    admin@acme.io
    Password: TenantAdmin@1
    Role:     tenant_admin
    Tenant:   ${DEMO_TENANT_ID}

  Member:
    Email:    morgan@acme.io
    Password: Member@123
    Role:     member (can submit expense claims)

  Reviewer:
    Email:    riley@acme.io
    Password: Member@123
    Role:     member (can review — add tenant_admin role to approve)
══════════════════════════════════════════════════════════════`);
}

run();
