// ─────────────────────────────────────────────────────────────────────────────
// Blueprint Studio — Intent Spec Types
//
// The Intent Spec is the canonical intermediate artifact in the Blueprint
// pipeline. It is:
//   • Human-readable and directly editable
//   • Versioned (every edit produces a new row in blueprint_intents)
//   • The ONLY input to the deterministic compiler
//   • Independent from the LLM — LLM only proposes deltas to this structure
//
// Architectural law: LLM never writes dictionary tables.
// The compiler produces dictionary drafts; publish validator gates activation.
// ─────────────────────────────────────────────────────────────────────────────

import type { TenantRole, PayloadField, AssignmentPolicy, SlaConfig, EffectDefinition } from '../../lib/types';

export interface IntentSpec {
  narrative?: string;
  tenant_setup?: TenantSetupIntent;
  objects: ObjectIntent[];
}

export interface TenantSetupIntent {
  roles?: RoleIntent[];
  role_hierarchy?: RoleHierarchyEntry[];
  teams?: TeamIntent[];
  delegation_rules?: DelegationRuleIntent[];
  feature_flags?: Record<string, boolean>;
}

export interface RoleIntent {
  role: TenantRole;
  label: string;
  description?: string;
}

export interface RoleHierarchyEntry {
  superior: TenantRole;
  subordinate: TenantRole;
}

export interface TeamIntent {
  name: string;
  description?: string;
  initial_members?: string[];
}

export interface DelegationRuleIntent {
  role: TenantRole;
  can_delegate_to: TenantRole;
  max_duration_days?: number;
  object_type_codes?: string[];
}

export interface ObjectIntent {
  code: string;
  title: string;
  description?: string;
  icon?: string;
  color?: string;
  core_fields?: CoreFieldIntent[];
  lifecycle: LifecycleIntent;
  transitions: TransitionIntent[];
  worksteps: WorkstepIntent[];
  sla_config?: SlaConfig[];
  default_assignment?: AssignmentPolicy;
}

export interface CoreFieldIntent {
  key: string;
  label: string;
  widget: PayloadField['widget'];
  collected_in?: string[];
  is_pii?: boolean;
  pii_category?: string;
}

export interface LifecycleIntent {
  states: StateIntent[];
  terminal_states: string[];
}

export interface StateIntent {
  name: string;
  label: string;
  description?: string;
  sla_tracked?: boolean;
}

export interface TransitionIntent {
  key: string;
  name: string;
  from_states: string[];
  to_state: string;
  is_initiation: boolean;
  is_reopen?: boolean;
  allowed_roles: TenantRole[];
  allowed_teams?: string[];
  payload_fields?: PayloadField[];
  assignment_policy?: AssignmentPolicy;
  effects?: EffectDefinition[];
  confirmation_required?: boolean;
  confirmation_message?: string;
}

export interface WorkstepIntent {
  code: string;
  name: string;
  type: 'initiate' | 'operate' | 'review';
  transition_keys: string[];
  allowed_roles: TenantRole[];
  allowed_teams?: string[];
  description?: string;
  queue_states?: string[];
  display_fields?: string[];
}

export interface IntentProposalDelta {
  understanding: string;
  clarification_questions?: string[];
  tenant_setup_delta?: Partial<TenantSetupIntent>;
  objects_add?: ObjectIntent[];
  objects_update?: Array<{ code: string; updates: Partial<ObjectIntent> }>;
  transitions_add?: Array<{ object_code: string; transitions: TransitionIntent[] }>;
  states_add?: Array<{ object_code: string; states: StateIntent[] }>;
  narrative?: string;
}

export interface BlueprintSession {
  id: string;
  tenant_id: string | null;
  scope: 'global' | 'tenant';
  title: string;
  description: string | null;
  status: 'active' | 'committed' | 'archived';
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

export interface BlueprintIntent {
  id: string;
  session_id: string;
  version: number;
  intent_doc: IntentSpec;
  narrative_doc: string | null;
  change_summary: string | null;
  edited_by: string;
  created_at: Date;
}

export interface BlueprintGeneration {
  id: string;
  session_id: string;
  intent_version: number;
  grammar_version: string;
  model_id: string;
  prompt_summary: string | null;
  retrieved_fragments: unknown[];
  proposal_delta: IntentProposalDelta;
  proposal_narrative: string | null;
  clarification_questions: string[];
  proposal_hash: string;
  created_at: Date;
}

export interface BlueprintCommit {
  id: string;
  session_id: string;
  intent_version: number;
  generation_id: string | null;
  proposal_hash: string | null;
  dictionary_ids: {
    object_type_id: string;
    transition_ids: string[];
    workstep_ids: string[];
  };
  commit_fingerprint: string;
  published: boolean;
  publish_report: Record<string, unknown> | null;
  created_by: string;
  created_at: Date;
}
