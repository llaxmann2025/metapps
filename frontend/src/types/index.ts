export type UUID = string;

export type TenantRole = 'tenant_admin' | 'member' | 'viewer';
export type WidgetType = 'text'|'textarea'|'number'|'date'|'datetime'|'select'|'multiselect'|'user_picker'|'file'|'checkbox'|'currency'|'computed';

export interface Tenant { id: UUID; slug: string; name: string; is_active: boolean; created_at: string; }
export interface User { id: UUID; email: string; display_name: string; is_active: boolean; role?: TenantRole; }
export interface Team { id: UUID; name: string; description: string | null; tenant_id: UUID; }

export interface PayloadField {
  key: string; label: string; widget: WidgetType; required: boolean;
  placeholder?: string; hint?: string; options?: string[];
  min?: number; max?: number; min_length?: number; max_length?: number;
  pattern?: string; rows?: number; accepted_types?: string[];
}

export interface ObjectType {
  id: UUID; code: string; name: string; description: string | null;
  terminal_states: string[]; is_active: boolean; version: number;
  icon: string | null; color: string | null; tenant_id: UUID | null;
  sla_config: SlaConfig[]; lineage_root_id: UUID | null;
  created_at: string; updated_at: string;
}

export interface Transition {
  id: UUID; object_type_code: string; transition_key: string; name: string;
  from_states: string[]; to_state: string; is_initiation: boolean; is_reopen: boolean;
  allowed_roles: TenantRole[]; allowed_teams: UUID[];
  payload_fields: PayloadField[]; effects: unknown[];
  confirmation_required: boolean; confirmation_message: string | null;
  is_active: boolean; tenant_id: UUID | null;
}

export interface Workstep {
  id: UUID; object_type_code: string; workstep_code: string; name: string;
  workstep_type: 'initiate' | 'operate' | 'review';
  transition_keys: string[]; allowed_roles: TenantRole[];
  allowed_teams: UUID[]; queue_filter: Record<string, unknown>;
  display_fields: string[]; description: string | null; is_active: boolean;
}

export interface ObjectInstance {
  id: UUID; tenant_id: UUID; object_type_code: string;
  current_state: string; seq: number;
  assigned_to: UUID | null; effective_assigned_to: UUID | null;
  payload: Record<string, unknown>; is_terminal: boolean;
  fingerprint: string; sla_warning_sent_at: string | null; sla_breached_at: string | null;
  created_at: string; updated_at: string;
  workstep_name?: string; available_actions?: string[];
}

// What GET /api/v1/objects/:id actually returns — enriched with transition definitions
export interface EnrichedObject extends ObjectInstance {
  // Field definitions from the initiation transition — used to label snapshot fields
  initiation_fields: Array<{ key: string; label: string; widget: string }>;
  // Full transition definitions for each available action, including their payload_fields
  available_transitions: Array<{
    transition_key: string;
    name: string;
    payload_fields: PayloadField[];
    confirmation_required: boolean;
    confirmation_message: string | null;
    to_state: string;
    from_states: string[];
  }>;
}

export interface ObjectEvent {
  id: UUID; seq: number; transition_key: string;
  actor_id: UUID; actor_name: string;
  from_state: string | null; to_state: string;
  payload: Record<string, unknown>; applied_at: string;
}

export interface Delegation {
  id: UUID; delegator_id: UUID; delegate_id: UUID;
  object_type_code: string | null; starts_at: string;
  ends_at: string | null; reason: string; is_active: boolean;
}

export interface Notification {
  id: UUID; title: string; body: string;
  action_url: string | null; is_read: boolean; created_at: string;
}

export interface LlmProposal {
  id: UUID; description: string; status: 'pending'|'completed'|'failed'|'loaded';
  result: unknown; error: string | null; created_at: string;
}

export interface SlaConfig {
  state: string; warning_hours: number; breach_hours: number;
  escalate_to_role?: TenantRole; business_hours_only?: boolean;
}

export interface PaginatedResult<T> {
  data: T[]; next_cursor: string | null; total: number;
}

// ── Blueprint Studio Types (MVP2) ─────────────────────────────────────────────

export interface BlueprintSession {
  id: string;
  tenant_id: string | null;
  scope: 'global' | 'tenant';
  title: string;
  description: string | null;
  status: 'active' | 'committed' | 'archived';
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface IntentSpec {
  narrative?: string;
  tenant_setup?: {
    roles?: Array<{ role: string; label: string; description?: string }>;
    teams?: Array<{ name: string; description?: string }>;
    delegation_rules?: unknown[];
    feature_flags?: Record<string, boolean>;
  };
  objects: ObjectIntentSpec[];
}

export interface ObjectIntentSpec {
  code: string;
  title: string;
  description?: string;
  icon?: string;
  color?: string;
  lifecycle: {
    states: Array<{ name: string; label: string; description?: string }>;
    terminal_states: string[];
  };
  transitions: TransitionIntentSpec[];
  worksteps: WorkstepIntentSpec[];
  sla_config?: Array<{ state: string; warning_hours: number; breach_hours: number }>;
}

export interface TransitionIntentSpec {
  key: string;
  name: string;
  from_states: string[];
  to_state: string;
  is_initiation: boolean;
  is_reopen?: boolean;
  allowed_roles: string[];
  payload_fields?: Array<{
    key: string; label: string; widget: string; required: boolean; options?: string[];
  }>;
  effects?: Array<{ type: string; config?: Record<string, unknown> }>;
  confirmation_required?: boolean;
}

export interface WorkstepIntentSpec {
  code: string;
  name: string;
  type: 'initiate' | 'operate' | 'review';
  transition_keys: string[];
  allowed_roles: string[];
  description?: string;
  queue_states?: string[];
}

export interface BlueprintIntent {
  id: string;
  session_id: string;
  version: number;
  intent_doc: IntentSpec;
  narrative_doc: string | null;
  change_summary: string | null;
  edited_by: string;
  created_at: string;
}

export interface BlueprintGeneration {
  id: string;
  session_id: string;
  intent_version: number;
  grammar_version: string;
  model_id: string;
  prompt_summary: string | null;
  proposal_delta: {
    understanding: string;
    narrative?: string;
    clarification_questions?: string[];
    objects_add?: ObjectIntentSpec[];
    objects_update?: Array<{ code: string; updates: Partial<ObjectIntentSpec> }>;
  };
  proposal_narrative: string | null;
  clarification_questions: string[];
  proposal_hash: string;
  created_at: string;
}

export interface BlueprintCommit {
  id: string;
  session_id: string;
  intent_version: number;
  generation_id: string | null;
  commit_fingerprint: string;
  published: boolean;
  publish_report: Record<string, unknown> | null;
  created_by: string;
  created_at: string;
}

export interface CompilerError {
  path: string;
  message: string;
}

export interface ReadinessReport {
  can_compile: boolean;
  can_publish: boolean;
  errors: CompilerError[];
  warnings: CompilerError[];
  summary: {
    total_objects: number;
    total_transitions: number;
    total_worksteps: number;
    total_states: number;
    terminal_states: number;
    initiation_transitions: number;
  };
  per_object: Array<{
    code: string;
    title: string;
    errors: CompilerError[];
    warnings: CompilerError[];
    reachable_states: string[];
    unreachable_states: string[];
  }>;
}
