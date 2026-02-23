// ─────────────────────────────────────────────────────────────────────────────
// Greenfield Platform – Core Types
// Single source of truth for all domain types used across modules.
// ─────────────────────────────────────────────────────────────────────────────

export type UUID = string;

// ── Error Contract ────────────────────────────────────────────────────────────

export type ErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'ROLE_DENIED'
  | 'NOT_FOUND'
  | 'INVALID_TRANSITION'
  | 'TERMINAL_STATE'
  | 'VALIDATION_ERROR'
  | 'ASSIGNMENT_POLICY_FAIL'
  | 'IDEMPOTENT_REPLAY'
  | 'CONFLICT'
  | 'DELEGATION_CHAIN_VIOLATION'
  | 'PUBLISH_VALIDATION_FAIL'
  | 'INTERNAL_ERROR';

export interface FieldError {
  field: string;
  message: string;
}

export interface AppError {
  ok: false;
  code: ErrorCode;
  message: string;
  field_errors?: FieldError[];
}

export interface AppSuccess<T> {
  ok: true;
  data: T;
}

export type AppResult<T> = AppSuccess<T> | AppError;

export function ok<T>(data: T): AppSuccess<T> {
  return { ok: true, data };
}

export function err(code: ErrorCode, message: string, field_errors?: FieldError[]): AppError {
  return { ok: false, code, message, field_errors };
}

// ── Roles ─────────────────────────────────────────────────────────────────────

export type GlobalRole = 'global_admin' | 'global_viewer';
export type TenantRole = 'tenant_admin' | 'member' | 'viewer';
export type AnyRole = GlobalRole | TenantRole;

// ── Actor Context ─────────────────────────────────────────────────────────────
// Authoritative result of getActorContext(). Never trust client-supplied role data.

export interface ActorContext {
  user_id: UUID;
  email: string;
  tenant_id: UUID | null;
  tenant_role: TenantRole | null;
  global_roles: GlobalRole[];
  team_ids: UUID[];
  is_global_admin: boolean;
  is_tenant_admin: boolean;
  delegation_as: UUID[]; // user_ids whose work this actor is currently covering
}

// ── Tenants & Users ───────────────────────────────────────────────────────────

export interface Tenant {
  id: UUID;
  slug: string;
  name: string;
  is_active: boolean;
  smtp_config: SmtpConfig | null;
  created_at: Date;
  updated_at: Date;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from_address: string;
  from_name: string;
}

export interface User {
  id: UUID;
  email: string;
  display_name: string;
  password_hash: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface TenantMembership {
  id: UUID;
  tenant_id: UUID;
  user_id: UUID;
  role: TenantRole;
  joined_at: Date;
}

export interface Team {
  id: UUID;
  tenant_id: UUID;
  name: string;
  description: string | null;
  created_by: UUID;
  created_at: Date;
}

export interface TeamMembership {
  id: UUID;
  team_id: UUID;
  user_id: UUID;
  added_by: UUID;
  added_at: Date;
}

// ── Dictionary ────────────────────────────────────────────────────────────────

export type WidgetType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'date'
  | 'datetime'
  | 'select'
  | 'multiselect'
  | 'user_picker'
  | 'file'
  | 'checkbox'
  | 'currency'
  | 'computed';

export interface PayloadField {
  key: string;
  label: string;
  widget: WidgetType;
  required: boolean;
  placeholder?: string;
  hint?: string;
  // text / textarea
  min_length?: number;
  max_length?: number;
  pattern?: string;
  // number
  min?: number;
  max?: number;
  step?: number;
  prefix?: string;
  suffix?: string;
  // date / datetime
  min_date?: string;
  max_date?: string;
  // select / multiselect
  options?: string[];
  options_from?: string;
  min_selections?: number;
  max_selections?: number;
  // user_picker
  role_filter?: TenantRole;
  team_filter?: UUID;
  // file
  accepted_types?: string[];
  max_size_mb?: number;
  max_files?: number;
  // currency
  currencies?: string[];
  default_currency?: string;
  // computed
  expression?: Record<string, unknown>;
  // number rows for textarea
  rows?: number;
}

export interface AssignmentPolicy {
  type: 'initiator' | 'explicit' | 'role_any' | 'team_any' | 'retain' | 'unassign' | 'manager_of';
  role?: TenantRole;
  team_id?: UUID;
}

export interface SlaConfig {
  state: string;
  warning_hours: number;
  breach_hours: number;
  escalate_to_role?: TenantRole;
  escalate_to_user_field?: string;
  business_hours_only?: boolean;
  timezone?: string;
  exclude_states?: string[];
}

export interface EffectDefinition {
  type:
    | 'notify_actor'
    | 'notify_assignee'
    | 'notify_role'
    | 'notify_previous_assignee'
    | 'webhook'
    | 'ledger_delta'
    | 'set_payload_field'
    | 'create_related_object'
    | 'slack_notify'
    | 'teams_notify';
  config: Record<string, unknown>;
}

export interface ObjectType {
  id: UUID;
  tenant_id: UUID | null; // null = global library
  code: string;
  name: string;
  description: string | null;
  terminal_states: string[];
  icon: string | null;
  color: string | null;
  default_assignment: AssignmentPolicy | null;
  sla_config: SlaConfig[];
  is_active: boolean;
  version: number;
  lineage_root_id: UUID | null;
  lineage_parent_id: UUID | null;
  created_by: UUID;
  created_at: Date;
  updated_at: Date;
}

export interface Transition {
  id: UUID;
  tenant_id: UUID | null;
  object_type_code: string;
  transition_key: string;
  name: string;
  from_states: string[];
  to_state: string;
  is_initiation: boolean;
  is_reopen: boolean;
  allowed_roles: TenantRole[];
  allowed_teams: UUID[];
  payload_fields: PayloadField[];
  assignment_policy: AssignmentPolicy | null;
  effects: EffectDefinition[];
  sla_override: SlaConfig | null;
  confirmation_required: boolean;
  confirmation_message: string | null;
  visibility_condition: Record<string, unknown> | null;
  is_active: boolean;
  created_by: UUID;
  created_at: Date;
  updated_at: Date;
}

export interface Workstep {
  id: UUID;
  tenant_id: UUID | null;
  object_type_code: string;
  workstep_code: string;
  name: string;
  workstep_type: 'initiate' | 'operate' | 'review';
  transition_keys: string[];
  allowed_roles: TenantRole[];
  allowed_teams: UUID[];
  queue_filter: QueueFilter;
  display_fields: string[];
  sort_config: SortConfig;
  description: string | null;
  is_active: boolean;
  created_by: UUID;
}

export interface QueueFilter {
  current_state_in?: string[];
  assigned_to_mine?: boolean;
  unassigned?: boolean;
}

export interface SortConfig {
  field: string;
  direction: 'asc' | 'desc';
}

// ── Runtime ───────────────────────────────────────────────────────────────────

export interface ObjectInstance {
  id: UUID;
  tenant_id: UUID;
  object_type_code: string;
  current_state: string;
  seq: number;
  assigned_to: UUID | null;
  effective_assigned_to: UUID | null;
  payload: Record<string, unknown>;
  is_terminal: boolean;
  fingerprint: string;
  sla_warning_sent_at: Date | null;
  sla_breached_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ObjectEvent {
  id: UUID;
  object_id: UUID;
  tenant_id: UUID;
  seq: number;
  transition_key: string;
  actor_id: UUID;
  from_state: string | null;
  to_state: string;
  payload: Record<string, unknown>;
  fingerprint: string;
  idempotency_key: string;
  metadata: EventMetadata;
  applied_at: Date;
}

export interface EventMetadata {
  ip_address?: string;
  user_agent?: string;
  request_id?: string;
  session_id?: string;
  [key: string]: unknown;
}

// ── Valve I/O ─────────────────────────────────────────────────────────────────

export interface AppendEventInput {
  tenant_id: UUID;
  object_type_code: string;
  transition_key: string;
  actor: ActorContext;
  idempotency_key: string;
  payload: Record<string, unknown>;
  object_id?: UUID;
  assigned_to?: UUID;
  metadata?: EventMetadata;
}

export interface AppendEventOutput {
  ok: true;
  object_id: UUID;
  event_id: UUID;
  seq: number;
  from_state: string | null;
  to_state: string;
  is_terminal: boolean;
  replayed: boolean;
}

// ── Delegation ────────────────────────────────────────────────────────────────

export interface Delegation {
  id: UUID;
  tenant_id: UUID;
  delegator_id: UUID;
  delegate_id: UUID;
  object_type_code: string | null;
  starts_at: Date;
  ends_at: Date | null;
  reason: string;
  is_active: boolean;
  created_at: Date;
}

// ── Notifications ─────────────────────────────────────────────────────────────

export interface Notification {
  id: UUID;
  tenant_id: UUID;
  recipient_id: UUID;
  object_id: UUID | null;
  event_id: UUID | null;
  title: string;
  body: string;
  action_url: string | null;
  is_read: boolean;
  created_at: Date;
}

// ── LLM ───────────────────────────────────────────────────────────────────────

export interface LlmProposal {
  id: UUID;
  tenant_id: UUID;
  description: string;
  status: 'pending' | 'completed' | 'failed' | 'loaded';
  result: ProposedObjectType | null;
  error: string | null;
  created_by: UUID;
  created_at: Date;
  completed_at: Date | null;
}

export interface ProposedObjectType {
  code: string;
  name: string;
  description: string;
  terminal_states: string[];
  icon?: string;
  color?: string;
  sla_config?: SlaConfig[];
  transitions: ProposedTransition[];
  worksteps: ProposedWorkstep[];
}

export interface ProposedTransition {
  transition_key: string;
  name: string;
  from_states: string[];
  to_state: string;
  is_initiation: boolean;
  is_reopen?: boolean;
  allowed_roles: TenantRole[];
  payload_fields: PayloadField[];
  effects?: EffectDefinition[];
  confirmation_required?: boolean;
  confirmation_message?: string | null;
}

export interface ProposedWorkstep {
  workstep_code: string;
  name: string;
  workstep_type: 'initiate' | 'operate' | 'review';
  transition_keys: string[];
  allowed_roles: TenantRole[];
  description?: string;
}

// ── Pagination ────────────────────────────────────────────────────────────────

export interface PaginatedResult<T> {
  data: T[];
  next_cursor: string | null;
  total: number;
}

export interface PaginationParams {
  limit?: number;
  cursor?: string;
}
