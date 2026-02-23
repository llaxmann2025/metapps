-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 001: Greenfield Platform — Complete Schema
-- ─────────────────────────────────────────────────────────────────────────────

-- Extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- ── Identity & Tenancy ────────────────────────────────────────────────────────

CREATE TABLE tenants (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug         TEXT UNIQUE NOT NULL,
  name         TEXT NOT NULL,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  smtp_config  JSONB,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE NOT NULL,
  display_name  TEXT NOT NULL,
  password_hash TEXT,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE user_global_roles (
  id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role     TEXT NOT NULL CHECK (role IN ('global_admin','global_viewer')),
  UNIQUE (user_id, role)
);

CREATE TABLE tenant_memberships (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('tenant_admin','member','viewer')),
  joined_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, user_id)
);

CREATE TABLE tenant_oidc_config (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  issuer          TEXT NOT NULL,
  client_id       TEXT NOT NULL,
  client_secret   TEXT,
  jwks_uri        TEXT NOT NULL,
  audience        TEXT,
  tenant_claim    TEXT DEFAULT 'tenant_id',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE teams (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  created_by  UUID NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE team_memberships (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id   UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by  UUID NOT NULL REFERENCES users(id),
  added_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (team_id, user_id)
);

CREATE TABLE revoked_tokens (
  jti        TEXT PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id),
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE security_audit_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID REFERENCES users(id),
  tenant_id   UUID REFERENCES tenants(id),
  event_type  TEXT NOT NULL,
  ip_address  TEXT,
  user_agent  TEXT,
  metadata    JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Dictionary ─────────────────────────────────────────────────────────────────

CREATE TABLE dictionary_object_types (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID REFERENCES tenants(id) ON DELETE CASCADE,
  code                TEXT NOT NULL,
  name                TEXT NOT NULL,
  description         TEXT,
  terminal_states     TEXT[] NOT NULL DEFAULT '{}',
  icon                TEXT,
  color               TEXT,
  default_assignment  JSONB,
  sla_config          JSONB NOT NULL DEFAULT '[]',
  is_active           BOOLEAN NOT NULL DEFAULT FALSE,
  version             INTEGER NOT NULL DEFAULT 1,
  lineage_root_id     UUID,
  lineage_parent_id   UUID,
  created_by          UUID NOT NULL REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Constitution rule: only one active version per scope+code
CREATE UNIQUE INDEX idx_dot_single_active_tenant
  ON dictionary_object_types (tenant_id, code)
  WHERE is_active = TRUE AND tenant_id IS NOT NULL;

CREATE UNIQUE INDEX idx_dot_single_active_global
  ON dictionary_object_types (code)
  WHERE is_active = TRUE AND tenant_id IS NULL;

CREATE TABLE dictionary_transitions (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             UUID REFERENCES tenants(id) ON DELETE CASCADE,
  object_type_code      TEXT NOT NULL,
  transition_key        TEXT NOT NULL,
  name                  TEXT NOT NULL,
  from_states           TEXT[] NOT NULL DEFAULT '{}',
  to_state              TEXT NOT NULL,
  is_initiation         BOOLEAN NOT NULL DEFAULT FALSE,
  is_reopen             BOOLEAN NOT NULL DEFAULT FALSE,
  allowed_roles         TEXT[] NOT NULL DEFAULT '{}',
  allowed_teams         UUID[] NOT NULL DEFAULT '{}',
  payload_fields        JSONB NOT NULL DEFAULT '[]',
  assignment_policy     JSONB,
  effects               JSONB NOT NULL DEFAULT '[]',
  sla_override          JSONB,
  confirmation_required BOOLEAN NOT NULL DEFAULT FALSE,
  confirmation_message  TEXT,
  visibility_condition  JSONB,
  is_active             BOOLEAN NOT NULL DEFAULT FALSE,
  created_by            UUID NOT NULL REFERENCES users(id),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_dt_single_active_tenant
  ON dictionary_transitions (tenant_id, object_type_code, transition_key)
  WHERE is_active = TRUE AND tenant_id IS NOT NULL;

CREATE UNIQUE INDEX idx_dt_single_active_global
  ON dictionary_transitions (object_type_code, transition_key)
  WHERE is_active = TRUE AND tenant_id IS NULL;

CREATE TABLE dictionary_worksteps (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID REFERENCES tenants(id) ON DELETE CASCADE,
  object_type_code TEXT NOT NULL,
  workstep_code    TEXT NOT NULL,
  name             TEXT NOT NULL,
  workstep_type    TEXT NOT NULL CHECK (workstep_type IN ('initiate','operate','review')),
  transition_keys  TEXT[] NOT NULL DEFAULT '{}',
  allowed_roles    TEXT[] NOT NULL DEFAULT '{}',
  allowed_teams    UUID[] NOT NULL DEFAULT '{}',
  queue_filter     JSONB NOT NULL DEFAULT '{}',
  display_fields   TEXT[] NOT NULL DEFAULT '{}',
  sort_config      JSONB NOT NULL DEFAULT '{"field":"updated_at","direction":"desc"}',
  description      TEXT,
  is_active        BOOLEAN NOT NULL DEFAULT FALSE,
  created_by       UUID NOT NULL REFERENCES users(id)
);

CREATE UNIQUE INDEX idx_dw_single_active_tenant
  ON dictionary_worksteps (tenant_id, object_type_code, workstep_code)
  WHERE is_active = TRUE AND tenant_id IS NOT NULL;

CREATE TABLE publish_audit (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID REFERENCES tenants(id),
  object_type_code    TEXT NOT NULL,
  object_type_version INTEGER NOT NULL,
  published_by        UUID NOT NULL REFERENCES users(id),
  validation_result   JSONB NOT NULL,
  published_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Global Library ────────────────────────────────────────────────────────────

-- Global definitions reuse dictionary_object_types / transitions / worksteps
-- with tenant_id = NULL. The global_adoptions table tracks which tenants adopted what.

CREATE TABLE global_adoptions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id),
  global_object_id    UUID NOT NULL REFERENCES dictionary_object_types(id),
  tenant_object_id    UUID NOT NULL REFERENCES dictionary_object_types(id),
  global_version      INTEGER NOT NULL,
  adopted_by          UUID NOT NULL REFERENCES users(id),
  adopted_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Runtime (Valve) ───────────────────────────────────────────────────────────

CREATE TABLE object_instances (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               UUID NOT NULL REFERENCES tenants(id),
  object_type_code        TEXT NOT NULL,
  current_state           TEXT NOT NULL,
  seq                     INTEGER NOT NULL DEFAULT 0,
  assigned_to             UUID REFERENCES users(id),
  effective_assigned_to   UUID REFERENCES users(id),
  payload                 JSONB NOT NULL DEFAULT '{}',
  is_terminal             BOOLEAN NOT NULL DEFAULT FALSE,
  fingerprint             TEXT NOT NULL,
  sla_warning_sent_at     TIMESTAMPTZ,
  sla_breached_at         TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_oi_tenant         ON object_instances (tenant_id);
CREATE INDEX idx_oi_state          ON object_instances (tenant_id, object_type_code, current_state);
CREATE INDEX idx_oi_assign         ON object_instances (tenant_id, effective_assigned_to) WHERE is_terminal = FALSE;
CREATE INDEX idx_oi_updated        ON object_instances (tenant_id, updated_at DESC);
CREATE INDEX idx_oi_not_terminal   ON object_instances (tenant_id, is_terminal) WHERE is_terminal = FALSE;

-- Append-only event log — the audit trail
CREATE TABLE object_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  object_id        UUID NOT NULL REFERENCES object_instances(id),
  tenant_id        UUID NOT NULL REFERENCES tenants(id),
  seq              INTEGER NOT NULL,
  transition_key   TEXT NOT NULL,
  actor_id         UUID NOT NULL REFERENCES users(id),
  from_state       TEXT,
  to_state         TEXT NOT NULL,
  payload          JSONB NOT NULL DEFAULT '{}',
  fingerprint      TEXT NOT NULL,
  idempotency_key  TEXT NOT NULL,
  metadata         JSONB NOT NULL DEFAULT '{}',
  applied_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (object_id, seq),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX idx_oe_object    ON object_events (object_id, seq);
CREATE INDEX idx_oe_tenant    ON object_events (tenant_id, applied_at DESC);
CREATE INDEX idx_oe_actor     ON object_events (actor_id, tenant_id);

-- Prevent UPDATE/DELETE on object_events at DB level
CREATE RULE no_update_events AS ON UPDATE TO object_events DO INSTEAD NOTHING;
CREATE RULE no_delete_events AS ON DELETE TO object_events DO INSTEAD NOTHING;

-- Idempotency key store for initiations (separate from events for faster lookup)
CREATE TABLE initiation_keys (
  tenant_id        UUID NOT NULL REFERENCES tenants(id),
  object_type_code TEXT NOT NULL,
  idempotency_key  TEXT NOT NULL,
  object_id        UUID NOT NULL REFERENCES object_instances(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, object_type_code, idempotency_key)
);

-- ── Assignment & Delegation ───────────────────────────────────────────────────

CREATE TABLE delegations (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES tenants(id),
  delegator_id     UUID NOT NULL REFERENCES users(id),
  delegate_id      UUID NOT NULL REFERENCES users(id),
  object_type_code TEXT,
  starts_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ends_at          TIMESTAMPTZ,
  reason           TEXT NOT NULL,
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT no_self_delegation CHECK (delegator_id != delegate_id)
);

CREATE INDEX idx_delegations_delegate ON delegations (delegate_id, tenant_id) WHERE is_active = TRUE;
CREATE INDEX idx_delegations_delegator ON delegations (delegator_id, tenant_id) WHERE is_active = TRUE;

-- ── Effects ───────────────────────────────────────────────────────────────────

CREATE TABLE effects_applied (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   UUID NOT NULL REFERENCES object_events(id),
  effect_key TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, effect_key)
);

CREATE TABLE effects_retry_queue (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        UUID NOT NULL REFERENCES object_events(id),
  effect_type     TEXT NOT NULL,
  effect_config   JSONB NOT NULL,
  effect_key      TEXT NOT NULL,
  attempt_count   INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_retry_next ON effects_retry_queue (next_attempt_at) WHERE attempt_count < 6;

CREATE TABLE effects_dead_letter (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      UUID NOT NULL REFERENCES object_events(id),
  effect_type   TEXT NOT NULL,
  effect_config JSONB NOT NULL,
  effect_key    TEXT NOT NULL,
  attempts      INTEGER NOT NULL,
  last_error    TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dismissed_at  TIMESTAMPTZ,
  dismissed_by  UUID REFERENCES users(id)
);

CREATE TABLE generic_ledger (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  object_id   UUID NOT NULL REFERENCES object_instances(id),
  event_id    UUID NOT NULL REFERENCES object_events(id),
  account     TEXT NOT NULL,
  delta       NUMERIC(20,4) NOT NULL,
  balance     NUMERIC(20,4) NOT NULL,
  memo        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Notifications ─────────────────────────────────────────────────────────────

CREATE TABLE notifications (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  recipient_id UUID NOT NULL REFERENCES users(id),
  object_id   UUID REFERENCES object_instances(id),
  event_id    UUID REFERENCES object_events(id),
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  action_url  TEXT,
  is_read     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_notif_recipient ON notifications (recipient_id, is_read, created_at DESC);

CREATE TABLE notification_templates (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID REFERENCES tenants(id),
  template_key TEXT NOT NULL,
  subject      TEXT NOT NULL,
  body_html    TEXT NOT NULL,
  body_text    TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, template_key)
);

CREATE TABLE tenant_integrations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  type        TEXT NOT NULL,
  config      JSONB NOT NULL,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, type)
);

CREATE TABLE webhook_registrations (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id),
  url           TEXT NOT NULL,
  secret        TEXT NOT NULL,
  event_filter  JSONB,
  retry_count   INTEGER NOT NULL DEFAULT 5,
  timeout_ms    INTEGER NOT NULL DEFAULT 10000,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── SLA & Scheduler ───────────────────────────────────────────────────────────

CREATE TABLE sla_breaches (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  object_id       UUID NOT NULL REFERENCES object_instances(id),
  state           TEXT NOT NULL,
  breach_type     TEXT NOT NULL CHECK (breach_type IN ('warning','breach')),
  breached_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  hours_elapsed   NUMERIC(10,2) NOT NULL,
  escalated_to    UUID REFERENCES users(id)
);

-- ── LLM Proposals ─────────────────────────────────────────────────────────────

CREATE TABLE llm_proposals (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES tenants(id),
  description  TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','failed','loaded')),
  result       JSONB,
  error        TEXT,
  created_by   UUID NOT NULL REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

-- ── Row Level Security ────────────────────────────────────────────────────────

ALTER TABLE tenants               ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_memberships    ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_memberships      ENABLE ROW LEVEL SECURITY;
ALTER TABLE dictionary_object_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE dictionary_transitions  ENABLE ROW LEVEL SECURITY;
ALTER TABLE dictionary_worksteps    ENABLE ROW LEVEL SECURITY;
ALTER TABLE object_instances       ENABLE ROW LEVEL SECURITY;
ALTER TABLE object_events          ENABLE ROW LEVEL SECURITY;
ALTER TABLE delegations            ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications          ENABLE ROW LEVEL SECURITY;
ALTER TABLE llm_proposals          ENABLE ROW LEVEL SECURITY;

-- Helper function: get current tenant from session variable
CREATE OR REPLACE FUNCTION current_tenant_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID;
$$ LANGUAGE sql STABLE;

-- Tenant isolation policy (applied to all tenant-scoped tables)
CREATE POLICY tenant_isolation ON tenant_memberships
  FOR ALL USING (tenant_id = current_tenant_id());

CREATE POLICY tenant_isolation ON teams
  FOR ALL USING (tenant_id = current_tenant_id());

CREATE POLICY tenant_isolation ON team_memberships
  FOR ALL USING (
    team_id IN (SELECT id FROM teams WHERE tenant_id = current_tenant_id())
  );

CREATE POLICY tenant_isolation ON dictionary_object_types
  FOR ALL USING (tenant_id = current_tenant_id() OR tenant_id IS NULL);

CREATE POLICY tenant_isolation ON dictionary_transitions
  FOR ALL USING (tenant_id = current_tenant_id() OR tenant_id IS NULL);

CREATE POLICY tenant_isolation ON dictionary_worksteps
  FOR ALL USING (tenant_id = current_tenant_id() OR tenant_id IS NULL);

CREATE POLICY tenant_isolation ON object_instances
  FOR ALL USING (tenant_id = current_tenant_id());

CREATE POLICY tenant_isolation ON object_events
  FOR SELECT USING (tenant_id = current_tenant_id());

CREATE POLICY append_only_events ON object_events
  FOR INSERT WITH CHECK (tenant_id = current_tenant_id());

CREATE POLICY no_update_oi ON object_events
  FOR UPDATE USING (FALSE);  -- Never

CREATE POLICY no_delete_oi ON object_events
  FOR DELETE USING (FALSE);  -- Never

CREATE POLICY tenant_isolation ON delegations
  FOR ALL USING (tenant_id = current_tenant_id());

CREATE POLICY tenant_isolation ON notifications
  FOR ALL USING (tenant_id = current_tenant_id());

CREATE POLICY tenant_isolation ON llm_proposals
  FOR ALL USING (tenant_id = current_tenant_id());

-- ── Triggers ──────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$;

CREATE TRIGGER trg_tenants_updated
  BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_users_updated
  BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_dot_updated
  BEFORE UPDATE ON dictionary_object_types FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_dt_updated
  BEFORE UPDATE ON dictionary_transitions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_oi_updated
  BEFORE UPDATE ON object_instances FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Auto-clean expired revoked tokens
CREATE OR REPLACE FUNCTION cleanup_expired_tokens()
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM revoked_tokens WHERE expires_at < NOW();
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════════
-- GDPR / Privacy Module (migration addendum)
-- ═══════════════════════════════════════════════════════════════════════════

-- Data Subject Requests (SAR = Subject Access Request, erasure, portability)
CREATE TABLE IF NOT EXISTS data_subject_requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  requester_id    UUID REFERENCES users(id),      -- NULL if unauthenticated submission
  subject_email   TEXT NOT NULL,                  -- The person whose data is requested
  request_type    TEXT NOT NULL CHECK (request_type IN ('access','erasure','portability','rectification','restriction','objection')),
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','completed','rejected','withdrawn')),
  notes           TEXT,
  completed_at    TIMESTAMPTZ,
  completed_by    UUID REFERENCES users(id),
  rejection_reason TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Personal Data Registry (which payload fields contain PII per object type)
CREATE TABLE IF NOT EXISTS pii_field_registry (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID REFERENCES tenants(id),    -- NULL = global
  object_type_code TEXT NOT NULL,
  field_key       TEXT NOT NULL,
  pii_category    TEXT NOT NULL CHECK (pii_category IN ('name','email','phone','address','id_number','health','financial','biometric','location','other')),
  retention_days  INTEGER,                         -- NULL = indefinite
  erasure_strategy TEXT NOT NULL DEFAULT 'redact' CHECK (erasure_strategy IN ('redact','hash','delete','pseudonymise')),
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (tenant_id, object_type_code, field_key)
);

-- Consent Log (record that a user consented to processing)
CREATE TABLE IF NOT EXISTS consent_log (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  user_id         UUID REFERENCES users(id),
  subject_email   TEXT,
  consent_type    TEXT NOT NULL,                   -- e.g. 'data_processing', 'marketing', 'analytics'
  granted         BOOLEAN NOT NULL,
  ip_address      INET,
  user_agent      TEXT,
  legal_basis     TEXT,                            -- GDPR Art 6 basis: consent|contract|legal_obligation|vital_interests|public_task|legitimate_interests
  consented_at    TIMESTAMPTZ DEFAULT NOW(),
  withdrawn_at    TIMESTAMPTZ,
  dpa_version     TEXT                             -- Which DPA version was accepted
);

-- Data Retention Policies (per object type, states trigger archival)
CREATE TABLE IF NOT EXISTS retention_policies (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  object_type_code TEXT NOT NULL,
  retain_days     INTEGER NOT NULL,               -- days after terminal state reached
  action          TEXT NOT NULL DEFAULT 'archive' CHECK (action IN ('archive','anonymise','delete')),
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      UUID REFERENCES users(id),
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (tenant_id, object_type_code)
);

-- Erasure Log (record of what was anonymised)
CREATE TABLE IF NOT EXISTS erasure_log (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  dsr_id          UUID REFERENCES data_subject_requests(id),
  subject_email   TEXT NOT NULL,
  records_affected INTEGER NOT NULL DEFAULT 0,
  fields_redacted  TEXT[],
  performed_by    UUID REFERENCES users(id),
  performed_at    TIMESTAMPTZ DEFAULT NOW(),
  notes           TEXT
);

-- LLM Proposal Conversations (iterative refinement messages)
CREATE TABLE IF NOT EXISTS llm_proposal_messages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id     UUID NOT NULL REFERENCES llm_proposals(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content         TEXT NOT NULL,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Triggers
CREATE TRIGGER set_dsr_updated_at
  BEFORE UPDATE ON data_subject_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- RLS
ALTER TABLE data_subject_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON data_subject_requests USING (tenant_id = current_tenant_id());

ALTER TABLE pii_field_registry ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pii_field_registry USING (tenant_id IS NULL OR tenant_id = current_tenant_id());

ALTER TABLE consent_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON consent_log USING (tenant_id = current_tenant_id());

ALTER TABLE retention_policies ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON retention_policies USING (tenant_id = current_tenant_id());

ALTER TABLE erasure_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON erasure_log USING (tenant_id = current_tenant_id());

-- ═══════════════════════════════════════════════════════════════════════════
-- Blueprint Studio (MVP2)
-- Intent-first, LLM-assisted, deterministic compiler for tenant configuration
-- and object lifecycle definitions.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── Blueprint Sessions ────────────────────────────────────────────────────────
-- A structured workspace for iterative definition. Tenant-scoped or global.

CREATE TABLE IF NOT EXISTS blueprint_sessions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID REFERENCES tenants(id) ON DELETE CASCADE,  -- NULL = global scope
  scope       TEXT NOT NULL DEFAULT 'tenant' CHECK (scope IN ('global','tenant')),
  title       TEXT NOT NULL DEFAULT 'Untitled Blueprint',
  description TEXT,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','committed','archived')),
  created_by  UUID NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_bp_sessions_tenant ON blueprint_sessions (tenant_id, status, created_at DESC);

-- ── Blueprint Intents ─────────────────────────────────────────────────────────
-- The canonical Intent Spec document. Every edit creates a new version.
-- LLM only proposes changes to this document — it never writes dictionary tables.

CREATE TABLE IF NOT EXISTS blueprint_intents (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   UUID NOT NULL REFERENCES blueprint_sessions(id) ON DELETE CASCADE,
  version      INTEGER NOT NULL DEFAULT 1,
  intent_doc   JSONB NOT NULL DEFAULT '{}',     -- The structured Intent Spec
  narrative_doc TEXT,                            -- Human-readable summary
  change_summary TEXT,                           -- What changed in this version
  edited_by    UUID NOT NULL REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (session_id, version)
);

CREATE INDEX idx_bp_intents_session ON blueprint_intents (session_id, version DESC);

-- ── Blueprint Generations ─────────────────────────────────────────────────────
-- Records each LLM cycle: input, output, model used, grammar version.
-- Enables full auditability of LLM drift over time.

CREATE TABLE IF NOT EXISTS blueprint_generations (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id          UUID NOT NULL REFERENCES blueprint_sessions(id) ON DELETE CASCADE,
  intent_version      INTEGER NOT NULL,
  grammar_version     TEXT NOT NULL DEFAULT '1.0',
  model_id            TEXT NOT NULL,
  prompt_summary      TEXT,                        -- What the user asked for
  retrieved_fragments JSONB NOT NULL DEFAULT '[]', -- Grammar fragments used (RAG)
  proposal_delta      JSONB NOT NULL DEFAULT '{}', -- Structured delta to intent_doc
  proposal_narrative  TEXT,                        -- LLM narrative / explanation
  clarification_questions JSONB DEFAULT '[]',      -- Questions LLM wants answered
  proposal_hash       TEXT NOT NULL,               -- hash(intent_version + proposal_delta)
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_bp_generations_session ON blueprint_generations (session_id, created_at DESC);

-- ── Blueprint Commits ─────────────────────────────────────────────────────────
-- A committed blueprint: intent + proposal compiled into dictionary draft IDs.
-- Commit fingerprint prevents duplicate compilation from same input.

CREATE TABLE IF NOT EXISTS blueprint_commits (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id          UUID NOT NULL REFERENCES blueprint_sessions(id) ON DELETE CASCADE,
  intent_version      INTEGER NOT NULL,
  generation_id       UUID REFERENCES blueprint_generations(id),
  proposal_hash       TEXT,
  dictionary_ids      JSONB NOT NULL DEFAULT '{}', -- { object_type_id, transition_ids[], workstep_ids[] }
  commit_fingerprint  TEXT NOT NULL UNIQUE,        -- hash(intent_doc + proposal_hash)
  published           BOOLEAN NOT NULL DEFAULT FALSE,
  publish_report      JSONB,
  created_by          UUID NOT NULL REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_bp_commits_session ON blueprint_commits (session_id, created_at DESC);

-- ── Triggers ──────────────────────────────────────────────────────────────────

CREATE TRIGGER trg_bp_sessions_updated
  BEFORE UPDATE ON blueprint_sessions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ── RLS ───────────────────────────────────────────────────────────────────────

ALTER TABLE blueprint_sessions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE blueprint_intents    ENABLE ROW LEVEL SECURITY;
ALTER TABLE blueprint_generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE blueprint_commits    ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON blueprint_sessions
  FOR ALL USING (tenant_id = current_tenant_id() OR tenant_id IS NULL);

CREATE POLICY tenant_isolation ON blueprint_intents
  FOR ALL USING (
    session_id IN (
      SELECT id FROM blueprint_sessions
      WHERE tenant_id = current_tenant_id() OR tenant_id IS NULL
    )
  );

CREATE POLICY tenant_isolation ON blueprint_generations
  FOR ALL USING (
    session_id IN (
      SELECT id FROM blueprint_sessions
      WHERE tenant_id = current_tenant_id() OR tenant_id IS NULL
    )
  );

CREATE POLICY tenant_isolation ON blueprint_commits
  FOR ALL USING (
    session_id IN (
      SELECT id FROM blueprint_sessions
      WHERE tenant_id = current_tenant_id() OR tenant_id IS NULL
    )
  );

-- ── Manager hierarchy (for manager_of assignment policy) ───────────────────────
-- Simple one-level manager relationship within a tenant.
-- manager_id references the user's direct manager (must be a tenant member).
ALTER TABLE tenant_memberships ADD COLUMN IF NOT EXISTS manager_id UUID REFERENCES users(id);

-- ── Retention tracking ────────────────────────────────────────────────────────
-- retained_at marks when the scheduler applied the retention policy to a
-- terminal object. NULL = not yet processed.
ALTER TABLE object_instances ADD COLUMN IF NOT EXISTS retained_at TIMESTAMPTZ;
