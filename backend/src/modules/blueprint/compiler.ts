// ─────────────────────────────────────────────────────────────────────────────
// Blueprint Compiler
//
// Takes a validated IntentSpec and produces deterministic dictionary draft
// entries (object_types, transitions, worksteps).
//
// CONSTITUTION:
//   - Input: IntentSpec
//   - Output: dictionary rows (draft, not active)
//   - ZERO randomness — same input always produces same output
//   - ZERO LLM involvement — pure function
//   - Compiler may REJECT invalid constructs (returns errors)
//   - Compiler does NOT write to the database — that is the session service's job
// ─────────────────────────────────────────────────────────────────────────────

import type {
  IntentSpec, ObjectIntent, TransitionIntent, WorkstepIntent,
} from './intent.types';
import type { PayloadField, TenantRole } from '../../lib/types';

// ── Compiler output ───────────────────────────────────────────────────────────

export interface CompilerOutput {
  ok: boolean;
  errors: CompilerError[];
  warnings: CompilerWarning[];
  object_types: CompiledObjectType[];
}

export interface CompilerError {
  path: string;    // e.g. "objects[0].transitions[2].from_states"
  message: string;
}

export interface CompilerWarning {
  path: string;
  message: string;
}

export interface CompiledObjectType {
  code: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  terminal_states: string[];
  sla_config: unknown[];
  default_assignment: unknown | null;
  transitions: CompiledTransition[];
  worksteps: CompiledWorkstep[];
}

export interface CompiledTransition {
  transition_key: string;
  name: string;
  from_states: string[];
  to_state: string;
  is_initiation: boolean;
  is_reopen: boolean;
  allowed_roles: TenantRole[];
  allowed_teams: string[];   // team names; resolved to UUIDs at write time
  payload_fields: PayloadField[];
  assignment_policy: unknown | null;
  effects: unknown[];
  confirmation_required: boolean;
  confirmation_message: string | null;
}

export interface CompiledWorkstep {
  workstep_code: string;
  name: string;
  workstep_type: 'initiate' | 'operate' | 'review';
  transition_keys: string[];
  allowed_roles: TenantRole[];
  allowed_teams: string[];
  description: string | null;
  queue_filter: Record<string, unknown>;
  display_fields: string[];
}

// ── Main compiler entry point ─────────────────────────────────────────────────

export function compile(spec: IntentSpec): CompilerOutput {
  const errors: CompilerError[] = [];
  const warnings: CompilerWarning[] = [];
  const object_types: CompiledObjectType[] = [];

  if (!spec.objects || spec.objects.length === 0) {
    errors.push({ path: 'objects', message: 'Intent spec must define at least one object' });
    return { ok: false, errors, warnings, object_types };
  }

  // Check for duplicate object codes
  const seenCodes = new Set<string>();
  for (const obj of spec.objects) {
    if (seenCodes.has(obj.code)) {
      errors.push({ path: `objects[${obj.code}]`, message: `Duplicate object code: '${obj.code}'` });
    }
    seenCodes.add(obj.code);
  }

  for (let i = 0; i < spec.objects.length; i++) {
    const result = compileObject(spec.objects[i], i);
    errors.push(...result.errors);
    warnings.push(...result.warnings);
    if (result.compiled) {
      object_types.push(result.compiled);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    object_types,
  };
}

// ── Per-object compiler ───────────────────────────────────────────────────────

function compileObject(
  obj: ObjectIntent,
  idx: number
): { errors: CompilerError[]; warnings: CompilerWarning[]; compiled: CompiledObjectType | null } {
  const errors: CompilerError[] = [];
  const warnings: CompilerWarning[] = [];
  const prefix = `objects[${idx}](${obj.code})`;

  // ── Validate code ─────────────────────────────────────────────────────────
  if (!obj.code || !/^[a-z][a-z0-9_]*$/.test(obj.code)) {
    errors.push({ path: `${prefix}.code`, message: `Object code must be snake_case, got: '${obj.code}'` });
  }

  if (!obj.title?.trim()) {
    errors.push({ path: `${prefix}.title`, message: 'Object must have a non-empty title' });
  }

  // ── Validate lifecycle ────────────────────────────────────────────────────
  const lifecycle = obj.lifecycle;
  if (!lifecycle) {
    errors.push({ path: `${prefix}.lifecycle`, message: 'lifecycle is required' });
    return { errors, warnings, compiled: null };
  }

  if (!lifecycle.terminal_states || lifecycle.terminal_states.length === 0) {
    errors.push({ path: `${prefix}.lifecycle.terminal_states`, message: 'At least one terminal state required' });
  }

  // All terminal states must be declared in states
  const stateNames = new Set((lifecycle.states ?? []).map((s) => s.name));
  for (const ts of lifecycle.terminal_states ?? []) {
    if (!stateNames.has(ts)) {
      errors.push({
        path: `${prefix}.lifecycle.terminal_states`,
        message: `Terminal state '${ts}' is not declared in lifecycle.states`,
      });
    }
  }

  // ── Validate transitions ──────────────────────────────────────────────────
  if (!obj.transitions || obj.transitions.length === 0) {
    errors.push({ path: `${prefix}.transitions`, message: 'At least one transition required' });
    return { errors, warnings, compiled: null };
  }

  const initiationTransitions = obj.transitions.filter((t) => t.is_initiation);
  if (initiationTransitions.length === 0) {
    errors.push({ path: `${prefix}.transitions`, message: 'At least one initiation transition (is_initiation: true) required' });
  }
  if (initiationTransitions.length > 1) {
    warnings.push({
      path: `${prefix}.transitions`,
      message: `Multiple initiation transitions defined (${initiationTransitions.length}). This is valid but unusual.`,
    });
  }

  // Validate each transition
  const transitionKeys = new Set<string>();
  const compiledTransitions: CompiledTransition[] = [];

  for (let ti = 0; ti < obj.transitions.length; ti++) {
    const t = obj.transitions[ti];
    const tp = `${prefix}.transitions[${ti}](${t.key})`;

    if (!t.key || !/^[a-z][a-z0-9_]*$/.test(t.key)) {
      errors.push({ path: `${tp}.key`, message: `Transition key must be snake_case, got: '${t.key}'` });
    }

    if (transitionKeys.has(t.key)) {
      errors.push({ path: `${tp}.key`, message: `Duplicate transition key: '${t.key}'` });
    }
    transitionKeys.add(t.key);

    if (!t.to_state?.trim()) {
      errors.push({ path: `${tp}.to_state`, message: 'to_state is required' });
    }

    if (t.is_initiation && t.from_states.length > 0) {
      warnings.push({ path: `${tp}.from_states`, message: 'Initiation transition has from_states — these will be ignored' });
    }

    if (!t.is_initiation && t.from_states.length === 0) {
      warnings.push({ path: `${tp}.from_states`, message: 'Non-initiation transition has empty from_states — it will match any state' });
    }

    if (!t.allowed_roles || t.allowed_roles.length === 0) {
      errors.push({ path: `${tp}.allowed_roles`, message: 'At least one allowed_role required' });
    }

    // Validate payload fields
    for (let fi = 0; fi < (t.payload_fields ?? []).length; fi++) {
      const f = t.payload_fields![fi];
      const fp = `${tp}.payload_fields[${fi}](${f.key})`;

      if (!f.key || !/^[a-z][a-z0-9_]*$/.test(f.key)) {
        errors.push({ path: `${fp}.key`, message: `Field key must be snake_case` });
      }
      if (!f.label?.trim()) {
        errors.push({ path: `${fp}.label`, message: 'Field label required' });
      }
      if ((f.widget === 'select' || f.widget === 'multiselect') && !f.options?.length && !f.options_from) {
        errors.push({ path: `${fp}.options`, message: 'select/multiselect fields must have options or options_from' });
      }
    }

    compiledTransitions.push(compileTransition(t));
  }

  // ── Reachability analysis ─────────────────────────────────────────────────
  const reachable = new Set<string>();
  for (const t of obj.transitions) {
    if (t.is_initiation) reachable.add(t.to_state);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const t of obj.transitions) {
      if (!t.is_initiation) {
        for (const s of t.from_states) {
          if (reachable.has(s) && !reachable.has(t.to_state)) {
            reachable.add(t.to_state);
            changed = true;
          }
        }
      }
    }
  }

  // Warn about unreachable non-terminal states
  for (const state of stateNames) {
    if (!reachable.has(state) && !(lifecycle.terminal_states ?? []).includes(state)) {
      // Check if it's declared as a from_state in a reopen transition
      const isReopenSource = obj.transitions.some((t) => t.is_reopen && t.from_states.includes(state));
      if (!isReopenSource) {
        warnings.push({
          path: `${prefix}.lifecycle.states`,
          message: `State '${state}' is not reachable from any initiation transition`,
        });
      }
    }
  }

  // Check all terminal states are reachable
  for (const ts of lifecycle.terminal_states ?? []) {
    if (!reachable.has(ts)) {
      errors.push({
        path: `${prefix}.lifecycle.terminal_states`,
        message: `Terminal state '${ts}' is not reachable from any initiation transition`,
      });
    }
  }

  // ── Compile worksteps ─────────────────────────────────────────────────────
  const compiledWorksteps: CompiledWorkstep[] = [];
  for (let wi = 0; wi < (obj.worksteps ?? []).length; wi++) {
    const ws = obj.worksteps[wi];
    const wp = `${prefix}.worksteps[${wi}](${ws.code})`;

    if (!ws.code || !/^[a-z][a-z0-9_]*$/.test(ws.code)) {
      errors.push({ path: `${wp}.code`, message: `Workstep code must be snake_case` });
    }

    // Validate all transition_keys exist
    for (const tk of ws.transition_keys ?? []) {
      if (!transitionKeys.has(tk)) {
        errors.push({
          path: `${wp}.transition_keys`,
          message: `Workstep references unknown transition key: '${tk}'`,
        });
      }
    }

    compiledWorksteps.push(compileWorkstep(ws));
  }

  if (errors.length > 0) {
    return { errors, warnings, compiled: null };
  }

  return {
    errors,
    warnings,
    compiled: {
      code: obj.code,
      name: obj.title,
      description: obj.description ?? null,
      icon: obj.icon ?? null,
      color: obj.color ?? null,
      terminal_states: lifecycle.terminal_states,
      sla_config: obj.sla_config ?? [],
      default_assignment: obj.default_assignment ?? null,
      transitions: compiledTransitions,
      worksteps: compiledWorksteps,
    },
  };
}

function compileTransition(t: TransitionIntent): CompiledTransition {
  return {
    transition_key: t.key,
    name: t.name,
    from_states: t.is_initiation ? [] : t.from_states,
    to_state: t.to_state,
    is_initiation: t.is_initiation,
    is_reopen: t.is_reopen ?? false,
    allowed_roles: t.allowed_roles,
    allowed_teams: t.allowed_teams ?? [],
    payload_fields: t.payload_fields ?? [],
    assignment_policy: t.assignment_policy ?? null,
    effects: t.effects ?? [],
    confirmation_required: t.confirmation_required ?? false,
    confirmation_message: t.confirmation_message ?? null,
  };
}

function compileWorkstep(ws: WorkstepIntent): CompiledWorkstep {
  // Build queue_filter from queue_states
  const queue_filter: Record<string, unknown> = {};
  if (ws.queue_states && ws.queue_states.length > 0) {
    queue_filter.current_state_in = ws.queue_states;
  }

  return {
    workstep_code: ws.code,
    name: ws.name,
    workstep_type: ws.type,
    transition_keys: ws.transition_keys,
    allowed_roles: ws.allowed_roles,
    allowed_teams: ws.allowed_teams ?? [],
    description: ws.description ?? null,
    queue_filter,
    display_fields: ws.display_fields ?? [],
  };
}

// ── Readiness report ──────────────────────────────────────────────────────────
// Runs the full analysis and returns a structured report without writing anything.

export interface ReadinessReport {
  can_compile: boolean;
  can_publish: boolean;
  errors: CompilerError[];
  warnings: CompilerWarning[];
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
    warnings: CompilerWarning[];
    reachable_states: string[];
    unreachable_states: string[];
  }>;
}

export function analyseReadiness(spec: IntentSpec): ReadinessReport {
  const result = compile(spec);

  const perObject = spec.objects?.map((obj, idx) => {
    const prefix = `objects[${idx}](${obj.code})`;
    const objErrors = result.errors.filter((e) => e.path.startsWith(prefix));
    const objWarnings = result.warnings.filter((w) => w.path.startsWith(prefix));

    // Reachability
    const reachable = new Set<string>();
    for (const t of obj.transitions ?? []) {
      if (t.is_initiation) reachable.add(t.to_state);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const t of obj.transitions ?? []) {
        if (!t.is_initiation) {
          for (const s of t.from_states) {
            if (reachable.has(s) && !reachable.has(t.to_state)) {
              reachable.add(t.to_state);
              changed = true;
            }
          }
        }
      }
    }
    const allStates = (obj.lifecycle?.states ?? []).map((s) => s.name);
    const unreachable = allStates.filter((s) => !reachable.has(s));

    return {
      code: obj.code,
      title: obj.title,
      errors: objErrors,
      warnings: objWarnings,
      reachable_states: [...reachable],
      unreachable_states: unreachable,
    };
  }) ?? [];

  const allTransitions = spec.objects?.flatMap((o) => o.transitions ?? []) ?? [];
  const allWorksteps = spec.objects?.flatMap((o) => o.worksteps ?? []) ?? [];
  const allStates = spec.objects?.flatMap((o) => o.lifecycle?.states ?? []) ?? [];
  const allTerminal = spec.objects?.flatMap((o) => o.lifecycle?.terminal_states ?? []) ?? [];

  return {
    can_compile: result.ok,
    can_publish: result.ok,
    errors: result.errors,
    warnings: result.warnings,
    summary: {
      total_objects: spec.objects?.length ?? 0,
      total_transitions: allTransitions.length,
      total_worksteps: allWorksteps.length,
      total_states: allStates.length,
      terminal_states: allTerminal.length,
      initiation_transitions: allTransitions.filter((t) => t.is_initiation).length,
    },
    per_object: perObject,
  };
}
