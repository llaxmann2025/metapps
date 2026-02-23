import { createHash } from 'crypto';
import axios from 'axios';
import { query, withTransaction } from '../../lib/db';
import { logger } from '../../lib/logger';
import { ok, err, AppResult, UUID } from '../../lib/types';
import { compile, analyseReadiness, CompilerOutput, ReadinessReport } from './compiler';
import {
  IntentSpec, IntentProposalDelta,
  BlueprintSession, BlueprintIntent, BlueprintGeneration, BlueprintCommit,
} from './intent.types';
import {
  createObjectType, createTransition, createWorkstep, publishObjectType,
} from '../dictionary/dictionary.service';

// ─────────────────────────────────────────────────────────────────────────────
// Blueprint Service
//
// Orchestrates the full intent → compile → commit → publish pipeline.
//
// Architecture invariants:
//   1. LLM only proposes deltas to intent_doc — never writes dictionary tables
//   2. Compiler is deterministic — same input, same output, always
//   3. Commits are idempotent — fingerprint deduplication prevents duplicates
//   4. All DB writes are tenant-isolated
// ─────────────────────────────────────────────────────────────────────────────

const GRAMMAR_VERSION = '1.0';
const EMPTY_INTENT: IntentSpec = { objects: [] };

// ── Session management ────────────────────────────────────────────────────────

export async function createSession(
  tenantId: UUID,
  title: string,
  description: string | null,
  createdBy: UUID,
  scope: 'tenant' | 'global' = 'tenant'
): Promise<AppResult<BlueprintSession>> {
  const r = await query(
    `INSERT INTO blueprint_sessions (tenant_id, scope, title, description, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [tenantId, scope, title, description, createdBy]
  );
  const session = rowToSession(r.rows[0]);

  // Seed with empty intent v1
  await query(
    `INSERT INTO blueprint_intents (session_id, version, intent_doc, edited_by)
     VALUES ($1, 1, $2, $3)`,
    [session.id, JSON.stringify(EMPTY_INTENT), createdBy]
  );

  logger.info('Blueprint session created', { sessionId: session.id, tenantId });
  return ok(session);
}

export async function listSessions(tenantId: UUID): Promise<BlueprintSession[]> {
  const r = await query(
    `SELECT * FROM blueprint_sessions
     WHERE tenant_id = $1 AND status != 'archived'
     ORDER BY updated_at DESC LIMIT 50`,
    [tenantId]
  );
  return r.rows.map(rowToSession);
}

export async function getSession(tenantId: UUID, sessionId: UUID): Promise<AppResult<BlueprintSession>> {
  const r = await query(
    `SELECT * FROM blueprint_sessions WHERE id = $1 AND tenant_id = $2`,
    [sessionId, tenantId]
  );
  if (!r.rows.length) return err('NOT_FOUND', 'Blueprint session not found');
  return ok(rowToSession(r.rows[0]));
}

export async function updateSessionTitle(
  tenantId: UUID,
  sessionId: UUID,
  title: string
): Promise<AppResult<BlueprintSession>> {
  const r = await query(
    `UPDATE blueprint_sessions SET title = $1 WHERE id = $2 AND tenant_id = $3 RETURNING *`,
    [title, sessionId, tenantId]
  );
  if (!r.rows.length) return err('NOT_FOUND', 'Session not found');
  return ok(rowToSession(r.rows[0]));
}

export async function archiveSession(tenantId: UUID, sessionId: UUID): Promise<AppResult<void>> {
  const r = await query(
    `UPDATE blueprint_sessions SET status = 'archived' WHERE id = $1 AND tenant_id = $2`,
    [sessionId, tenantId]
  );
  if (r.rowCount === 0) return err('NOT_FOUND', 'Session not found');
  return ok(undefined);
}

// ── Intent management ─────────────────────────────────────────────────────────

export async function getLatestIntent(
  tenantId: UUID,
  sessionId: UUID
): Promise<AppResult<BlueprintIntent>> {
  // Verify session ownership
  const sess = await getSession(tenantId, sessionId);
  if (!sess.ok) return sess;

  const r = await query(
    `SELECT * FROM blueprint_intents
     WHERE session_id = $1 ORDER BY version DESC LIMIT 1`,
    [sessionId]
  );
  if (!r.rows.length) return err('NOT_FOUND', 'No intent found for this session');
  return ok(rowToIntent(r.rows[0]));
}

export async function getIntentHistory(
  tenantId: UUID,
  sessionId: UUID
): Promise<AppResult<BlueprintIntent[]>> {
  const sess = await getSession(tenantId, sessionId);
  if (!sess.ok) return sess;

  const r = await query(
    `SELECT id, session_id, version, narrative_doc, change_summary, edited_by, created_at
     FROM blueprint_intents WHERE session_id = $1 ORDER BY version DESC`,
    [sessionId]
  );
  return ok(r.rows.map(rowToIntent));
}

export async function saveIntent(
  tenantId: UUID,
  sessionId: UUID,
  intentDoc: IntentSpec,
  editedBy: UUID,
  changeSummary?: string
): Promise<AppResult<{ intent: BlueprintIntent; readiness: ReadinessReport }>> {
  const sess = await getSession(tenantId, sessionId);
  if (!sess.ok) return sess;
  if (sess.data.status === 'archived') {
    return err('VALIDATION_ERROR', 'Cannot edit an archived session');
  }

  // Get next version
  const vr = await query(
    `SELECT COALESCE(MAX(version), 0) + 1 AS next_v FROM blueprint_intents WHERE session_id = $1`,
    [sessionId]
  );
  const nextVersion = vr.rows[0].next_v as number;

  const r = await query(
    `INSERT INTO blueprint_intents (session_id, version, intent_doc, change_summary, edited_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [sessionId, nextVersion, JSON.stringify(intentDoc), changeSummary ?? null, editedBy]
  );

  // Touch session updated_at
  await query(`UPDATE blueprint_sessions SET updated_at = NOW() WHERE id = $1`, [sessionId]);

  const intent = rowToIntent(r.rows[0]);
  const readiness = analyseReadiness(intentDoc);

  return ok({ intent, readiness });
}

// ── Readiness analysis ────────────────────────────────────────────────────────

export async function getReadiness(
  tenantId: UUID,
  sessionId: UUID
): Promise<AppResult<ReadinessReport>> {
  const intentResult = await getLatestIntent(tenantId, sessionId);
  if (!intentResult.ok) return intentResult;
  return ok(analyseReadiness(intentResult.data.intent_doc));
}

// ── LLM proposal generation ───────────────────────────────────────────────────

export async function generateProposal(
  tenantId: UUID,
  sessionId: UUID,
  userPrompt: string,
  requestedBy: UUID
): Promise<AppResult<BlueprintGeneration>> {
  const intentResult = await getLatestIntent(tenantId, sessionId);
  if (!intentResult.ok) return intentResult;

  const currentIntent = intentResult.data;
  const modelId = process.env.LLM_MODEL ?? 'claude-sonnet-4-6';

  // Generate proposal asynchronously — return immediately with pending row
  const hash = computeProposalHash(currentIntent.version, '');
  const r = await query(
    `INSERT INTO blueprint_generations
       (session_id, intent_version, grammar_version, model_id, prompt_summary, proposal_delta, proposal_hash)
     VALUES ($1, $2, $3, $4, $5, '{}', $6) RETURNING *`,
    [sessionId, currentIntent.version, GRAMMAR_VERSION, modelId, userPrompt.slice(0, 200), hash]
  );
  const generation = rowToGeneration(r.rows[0]);

  // Fire async
  runProposalGeneration(tenantId, sessionId, generation.id, currentIntent, userPrompt, modelId)
    .catch((e) => logger.error('Blueprint proposal generation failed', { generationId: generation.id, error: e }));

  return ok(generation);
}

async function runProposalGeneration(
  tenantId: UUID,
  sessionId: UUID,
  generationId: UUID,
  currentIntent: BlueprintIntent,
  userPrompt: string,
  modelId: string
): Promise<void> {
  try {
    const systemPrompt = buildSystemPrompt();
    const userMessage = buildUserMessage(currentIntent.intent_doc, userPrompt);

    const rawResponse = await callLlm(userMessage, systemPrompt, modelId);
    const delta = parseProposalDelta(rawResponse);

    // Apply delta to current intent to produce new intent
    const newIntentDoc = applyDelta(currentIntent.intent_doc, delta);
    const proposalHash = computeProposalHash(currentIntent.version, rawResponse);

    await withTransaction(async () => {
      // Update generation record with full response
      await query(
        `UPDATE blueprint_generations
         SET proposal_delta = $1, proposal_narrative = $2, clarification_questions = $3, proposal_hash = $4
         WHERE id = $5`,
        [
          JSON.stringify(delta),
          delta.narrative ?? null,
          JSON.stringify(delta.clarification_questions ?? []),
          proposalHash,
          generationId,
        ]
      );

      // Auto-save a new intent version incorporating the proposal
      const vr = await query(
        `SELECT COALESCE(MAX(version), 0) + 1 AS next_v FROM blueprint_intents WHERE session_id = $1`,
        [sessionId]
      );
      const nextVersion = vr.rows[0].next_v as number;

      await query(
        `INSERT INTO blueprint_intents (session_id, version, intent_doc, change_summary, edited_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          sessionId,
          nextVersion,
          JSON.stringify(newIntentDoc),
          `AI proposal: ${delta.understanding?.slice(0, 100) ?? 'generated'}`,
          (await query('SELECT created_by FROM blueprint_sessions WHERE id = $1', [sessionId])).rows[0]?.created_by,
        ]
      );

      await query(`UPDATE blueprint_sessions SET updated_at = NOW() WHERE id = $1`, [sessionId]);
    });

    logger.info('Blueprint proposal generated', { generationId, sessionId });
  } catch (error) {
    logger.error('Blueprint proposal failed', { generationId, error });
    // Mark generation as failed by storing error in narrative
    await query(
      `UPDATE blueprint_generations SET proposal_narrative = $1 WHERE id = $2`,
      [`ERROR: ${error instanceof Error ? error.message : String(error)}`, generationId]
    );
  }
}

// ── Delta application ─────────────────────────────────────────────────────────

export function applyDelta(base: IntentSpec, delta: IntentProposalDelta): IntentSpec {
  const result: IntentSpec = { ...base, objects: [...(base.objects ?? [])] };

  // Apply tenant_setup_delta
  if (delta.tenant_setup_delta) {
    result.tenant_setup = { ...(base.tenant_setup ?? {}), ...delta.tenant_setup_delta };
  }

  // Add new objects
  if (delta.objects_add) {
    for (const obj of delta.objects_add) {
      const existingIdx = result.objects.findIndex((o) => o.code === obj.code);
      if (existingIdx >= 0) {
        result.objects[existingIdx] = obj; // Replace if same code
      } else {
        result.objects.push(obj);
      }
    }
  }

  // Update existing objects
  if (delta.objects_update) {
    for (const update of delta.objects_update) {
      const idx = result.objects.findIndex((o) => o.code === update.code);
      if (idx >= 0) {
        result.objects[idx] = mergeObjectIntent(result.objects[idx], update.updates);
      }
    }
  }

  // Add transitions to existing objects
  if (delta.transitions_add) {
    for (const addition of delta.transitions_add) {
      const obj = result.objects.find((o) => o.code === addition.object_code);
      if (obj) {
        const existingKeys = new Set(obj.transitions.map((t) => t.key));
        for (const t of addition.transitions) {
          if (!existingKeys.has(t.key)) {
            obj.transitions.push(t);
          }
        }
      }
    }
  }

  // Add states to existing objects
  if (delta.states_add) {
    for (const addition of delta.states_add) {
      const obj = result.objects.find((o) => o.code === addition.object_code);
      if (obj) {
        const existingNames = new Set(obj.lifecycle.states.map((s) => s.name));
        for (const s of addition.states) {
          if (!existingNames.has(s.name)) {
            obj.lifecycle.states.push(s);
          }
        }
      }
    }
  }

  // Update narrative
  if (delta.narrative) {
    result.narrative = delta.narrative;
  }

  return result;
}

function mergeObjectIntent(base: IntentSpec['objects'][0], updates: Partial<IntentSpec['objects'][0]>): IntentSpec['objects'][0] {
  return {
    ...base,
    ...updates,
    lifecycle: updates.lifecycle ?? base.lifecycle,
    transitions: updates.transitions ?? base.transitions,
    worksteps: updates.worksteps ?? base.worksteps,
  };
}

// ── Commit & compile ──────────────────────────────────────────────────────────

export async function commitIntent(
  tenantId: UUID,
  sessionId: UUID,
  committedBy: UUID,
  generationId?: UUID
): Promise<AppResult<{ commit: BlueprintCommit; compiler_output: CompilerOutput }>> {
  const intentResult = await getLatestIntent(tenantId, sessionId);
  if (!intentResult.ok) return intentResult;
  const intent = intentResult.data;

  // Run compiler
  const compilerOutput = compile(intent.intent_doc);
  if (!compilerOutput.ok) {
    return err('VALIDATION_ERROR',
      `Compiler rejected intent: ${compilerOutput.errors.map((e) => e.message).join('; ')}`
    );
  }

  // Compute commit fingerprint — idempotent
  const intentHash = computeIntentHash(intent.intent_doc);
  const generationHash = generationId ? await getGenerationHash(generationId) : '';
  const commitFingerprint = computeCommitFingerprint(intentHash, generationHash);

  // Check for duplicate commit
  const existing = await query(
    `SELECT id FROM blueprint_commits WHERE commit_fingerprint = $1`,
    [commitFingerprint]
  );
  if (existing.rows.length > 0) {
    return err('CONFLICT', 'This exact intent has already been committed (idempotency guard)');
  }

  // Write dictionary drafts + commit row in one transaction.
  //
  // IDEMPOTENCY OF RERUNS:
  // The commit_fingerprint check above blocks exact reruns (same intent hash).
  // But a user can legitimately commit multiple times as they refine the intent
  // (each produces a different fingerprint). Those successive commits reuse the
  // same object codes, which would accumulate stale inactive draft rows.
  //
  // Strategy: within the transaction, DELETE any existing inactive drafts for
  // each object code before writing fresh ones. Active (published) rows are
  // never touched — the WHERE is_active = FALSE guard is the safety boundary.
  // This makes the compile+commit cycle safe to repeat any number of times.
  return withTransaction(async () => {
    const allDictionaryIds: {
      object_type_id: string;
      transition_ids: string[];
      workstep_ids: string[];
    }[] = [];

    for (const compiledOT of compilerOutput.object_types) {
      // ── Purge existing inactive drafts for this object code ───────────────
      // Order: worksteps → transitions → object_type (FK dependency order)
      await query(
        `DELETE FROM dictionary_worksteps
         WHERE tenant_id = $1 AND object_type_code = $2 AND is_active = FALSE`,
        [tenantId, compiledOT.code]
      );
      await query(
        `DELETE FROM dictionary_transitions
         WHERE tenant_id = $1 AND object_type_code = $2 AND is_active = FALSE`,
        [tenantId, compiledOT.code]
      );
      await query(
        `DELETE FROM dictionary_object_types
         WHERE tenant_id = $1 AND code = $2 AND is_active = FALSE`,
        [tenantId, compiledOT.code]
      );

      // ── Write fresh draft ─────────────────────────────────────────────────
      const otResult = await createObjectType(
        tenantId,
        compiledOT.code,
        compiledOT.name,
        compiledOT.description,
        compiledOT.terminal_states,
        committedBy,
        {
          icon: compiledOT.icon ?? undefined,
          color: compiledOT.color ?? undefined,
          sla_config: compiledOT.sla_config as never,
          default_assignment: compiledOT.default_assignment as never,
        }
      );
      if (!otResult.ok) {
        throw new Error(`Failed to create object type '${compiledOT.code}': ${otResult.message}`);
      }

      const transitionIds: string[] = [];
      for (const t of compiledOT.transitions) {
        const tResult = await createTransition(tenantId, compiledOT.code, {
          transition_key: t.transition_key,
          name: t.name,
          from_states: t.from_states,
          to_state: t.to_state,
          is_initiation: t.is_initiation,
          is_reopen: t.is_reopen,
          allowed_roles: t.allowed_roles,
          payload_fields: t.payload_fields,
          effects: t.effects as never,
          confirmation_required: t.confirmation_required,
          confirmation_message: t.confirmation_message ?? undefined,
        }, committedBy);
        if (tResult.ok) transitionIds.push(tResult.data.id);
      }

      const workstepIds: string[] = [];
      for (const ws of compiledOT.worksteps) {
        const wsResult = await createWorkstep(tenantId, compiledOT.code, {
          workstep_code: ws.workstep_code,
          name: ws.name,
          workstep_type: ws.workstep_type,
          transition_keys: ws.transition_keys,
          allowed_roles: ws.allowed_roles,
          description: ws.description ?? undefined,
        }, committedBy);
        if (wsResult.ok) workstepIds.push(wsResult.data.id);
      }

      allDictionaryIds.push({
        object_type_id: otResult.data.id,
        transition_ids: transitionIds,
        workstep_ids: workstepIds,
      });
    }

    // Write commit record
    const cr = await query(
      `INSERT INTO blueprint_commits
         (session_id, intent_version, generation_id, commit_fingerprint, dictionary_ids, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        sessionId,
        intent.version,
        generationId ?? null,
        commitFingerprint,
        JSON.stringify(allDictionaryIds),
        committedBy,
      ]
    );

    await query(
      `UPDATE blueprint_sessions SET status = 'committed', updated_at = NOW() WHERE id = $1`,
      [sessionId]
    );

    logger.info('Blueprint committed', {
      sessionId,
      tenantId,
      objects: compilerOutput.object_types.length,
      fingerprint: commitFingerprint,
    });

    return ok({ commit: rowToCommit(cr.rows[0]), compiler_output: compilerOutput });
  });
}

export async function listCommits(tenantId: UUID, sessionId: UUID): Promise<AppResult<BlueprintCommit[]>> {
  const sess = await getSession(tenantId, sessionId);
  if (!sess.ok) return sess;

  const r = await query(
    `SELECT * FROM blueprint_commits WHERE session_id = $1 ORDER BY created_at DESC`,
    [sessionId]
  );
  return ok(r.rows.map(rowToCommit));
}

export async function listGenerations(tenantId: UUID, sessionId: UUID): Promise<AppResult<BlueprintGeneration[]>> {
  const sess = await getSession(tenantId, sessionId);
  if (!sess.ok) return sess;

  const r = await query(
    `SELECT * FROM blueprint_generations WHERE session_id = $1 ORDER BY created_at DESC LIMIT 20`,
    [sessionId]
  );
  return ok(r.rows.map(rowToGeneration));
}

// ── Hashing utilities ─────────────────────────────────────────────────────────

function computeIntentHash(spec: IntentSpec): string {
  return createHash('sha256')
    .update(JSON.stringify(sortKeys(spec as unknown as Record<string, unknown>)))
    .digest('hex');
}

function computeProposalHash(intentVersion: number, rawLlmResponse: string): string {
  return createHash('sha256')
    .update(`${intentVersion}:${rawLlmResponse}`)
    .digest('hex')
    .slice(0, 16);
}

function computeCommitFingerprint(intentHash: string, generationHash: string): string {
  return createHash('sha256')
    .update(`${intentHash}:${generationHash}`)
    .digest('hex');
}

async function getGenerationHash(generationId: UUID): Promise<string> {
  const r = await query('SELECT proposal_hash FROM blueprint_generations WHERE id = $1', [generationId]);
  return r.rows[0]?.proposal_hash ?? '';
}

function sortKeys(obj: Record<string, unknown>): Record<string, unknown> {
  if (typeof obj !== 'object' || obj === null) return obj;
  if (Array.isArray(obj)) return obj.map((v) => typeof v === 'object' ? sortKeys(v as Record<string, unknown>) : v) as unknown as Record<string, unknown>;
  return Object.keys(obj).sort().reduce<Record<string, unknown>>((acc, k) => {
    const v = obj[k];
    acc[k] = typeof v === 'object' && v !== null ? sortKeys(v as Record<string, unknown>) : v;
    return acc;
  }, {});
}

// ── LLM integration ───────────────────────────────────────────────────────────

function buildSystemPrompt(): string {
  return `You are the Blueprint Studio AI for the Greenfield workflow platform.
Your role is to help users design workflow configurations by proposing structured changes to an Intent Spec.

CRITICAL RULES:
- Return ONLY valid JSON. No markdown. No explanation. No backticks.
- You ONLY propose changes to the Intent Spec structure — you never create dictionary entries directly.
- Your output is a structured delta that will be applied deterministically by the compiler.

Output this exact JSON structure:
{
  "understanding": "one sentence: what you understood the user wants",
  "clarification_questions": ["optional", "questions", "if unclear"],
  "narrative": "2-3 sentences explaining the proposed changes",
  "objects_add": [],
  "objects_update": [{ "code": "existing_code", "updates": {} }],
  "transitions_add": [{ "object_code": "code", "transitions": [] }],
  "states_add": [{ "object_code": "code", "states": [] }],
  "tenant_setup_delta": null
}

Intent Spec structure for objects:
{
  "code": "snake_case",
  "title": "Human Name",
  "description": "...",
  "lifecycle": {
    "states": [{ "name": "state_name", "label": "State Label", "description": "..." }],
    "terminal_states": ["completed", "rejected"]
  },
  "transitions": [
    {
      "key": "initiate_request",
      "name": "Submit Request",
      "from_states": [],
      "to_state": "pending",
      "is_initiation": true,
      "allowed_roles": ["member", "tenant_admin"],
      "payload_fields": [
        {
          "key": "field_name",
          "label": "Field Label",
          "widget": "text|textarea|number|date|datetime|select|multiselect|currency|file|checkbox|user_picker",
          "required": true,
          "options": ["only for select/multiselect"]
        }
      ],
      "effects": [{ "type": "notify_assignee", "config": {} }]
    }
  ],
  "worksteps": [
    {
      "code": "submit_request",
      "name": "Submit Request",
      "type": "initiate|operate|review",
      "transition_keys": ["initiate_request"],
      "allowed_roles": ["member"],
      "queue_states": ["pending"]
    }
  ],
  "sla_config": [{ "state": "pending", "warning_hours": 24, "breach_hours": 48 }]
}

INVARIANTS (always enforce):
- Every transition must have is_initiation: true OR non-empty from_states
- terminal_states must be reachable from initiation
- allowed_roles values: tenant_admin | member | viewer
- Transition keys and field keys: snake_case starting with a letter
- select/multiselect fields must have options array`;
}

function buildUserMessage(currentSpec: IntentSpec, userPrompt: string): string {
  const specSummary = currentSpec.objects.length === 0
    ? 'The intent spec is currently empty — no objects defined yet.'
    : `Current intent spec has ${currentSpec.objects.length} object(s): ${currentSpec.objects.map((o) => `${o.code} (${o.transitions?.length ?? 0} transitions)`).join(', ')}.`;

  return `Current Intent Spec state: ${specSummary}

Current full spec:
${JSON.stringify(currentSpec, null, 2)}

User request: ${userPrompt}

Propose a structured delta to the Intent Spec that fulfills the user's request.`;
}

function parseProposalDelta(raw: string): IntentProposalDelta {
  const cleaned = raw.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
  let parsed: IntentProposalDelta;
  try {
    parsed = JSON.parse(cleaned) as IntentProposalDelta;
  } catch {
    throw new Error(`LLM returned invalid JSON: ${cleaned.slice(0, 300)}`);
  }
  if (!parsed.understanding) {
    throw new Error('LLM response missing required "understanding" field');
  }
  return parsed;
}

async function callLlm(userMessage: string, systemPrompt: string, modelId: string): Promise<string> {
  const provider = process.env.LLM_PROVIDER ?? 'anthropic';

  if (provider === 'anthropic') {
    const response = await axios.post(
      'https://api.anthropic.com/v1/messages',
      {
        model: modelId,
        max_tokens: 8192,
        system: systemPrompt,
        messages: [{ role: 'user', content: userMessage }],
      },
      {
        headers: {
          'x-api-key': process.env.LLM_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        timeout: 90_000,
      }
    );
    return (response.data.content[0] as { text: string }).text;
  }

  if (['openai', 'openai_compatible'].includes(provider)) {
    const baseUrl = provider === 'openai_compatible' ? process.env.LLM_BASE_URL : 'https://api.openai.com/v1';
    const response = await axios.post(
      `${baseUrl}/chat/completions`,
      {
        model: modelId,
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userMessage }],
        max_tokens: 8192,
        temperature: 0.2,
      },
      {
        headers: { Authorization: `Bearer ${process.env.LLM_API_KEY}`, 'Content-Type': 'application/json' },
        timeout: 90_000,
      }
    );
    return (response.data.choices[0].message as { content: string }).content;
  }

  throw new Error(`Unsupported LLM provider: ${provider}`);
}

// ── Row mappers ───────────────────────────────────────────────────────────────

function rowToSession(r: Record<string, unknown>): BlueprintSession {
  return {
    id: r.id as string,
    tenant_id: r.tenant_id as string | null,
    scope: r.scope as 'global' | 'tenant',
    title: r.title as string,
    description: r.description as string | null,
    status: r.status as BlueprintSession['status'],
    created_by: r.created_by as string,
    created_at: r.created_at as Date,
    updated_at: r.updated_at as Date,
  };
}

function rowToIntent(r: Record<string, unknown>): BlueprintIntent {
  return {
    id: r.id as string,
    session_id: r.session_id as string,
    version: r.version as number,
    intent_doc: (typeof r.intent_doc === 'string' ? JSON.parse(r.intent_doc) : r.intent_doc) as IntentSpec,
    narrative_doc: r.narrative_doc as string | null,
    change_summary: r.change_summary as string | null,
    edited_by: r.edited_by as string,
    created_at: r.created_at as Date,
  };
}

function rowToGeneration(r: Record<string, unknown>): BlueprintGeneration {
  return {
    id: r.id as string,
    session_id: r.session_id as string,
    intent_version: r.intent_version as number,
    grammar_version: r.grammar_version as string,
    model_id: r.model_id as string,
    prompt_summary: r.prompt_summary as string | null,
    retrieved_fragments: (r.retrieved_fragments as unknown[]) ?? [],
    proposal_delta: (typeof r.proposal_delta === 'string' ? JSON.parse(r.proposal_delta) : r.proposal_delta ?? {}) as IntentProposalDelta,
    proposal_narrative: r.proposal_narrative as string | null,
    clarification_questions: (r.clarification_questions as string[]) ?? [],
    proposal_hash: r.proposal_hash as string,
    created_at: r.created_at as Date,
  };
}

function rowToCommit(r: Record<string, unknown>): BlueprintCommit {
  return {
    id: r.id as string,
    session_id: r.session_id as string,
    intent_version: r.intent_version as number,
    generation_id: r.generation_id as string | null,
    proposal_hash: r.proposal_hash as string | null,
    dictionary_ids: (typeof r.dictionary_ids === 'string' ? JSON.parse(r.dictionary_ids) : r.dictionary_ids) as BlueprintCommit['dictionary_ids'],
    commit_fingerprint: r.commit_fingerprint as string,
    published: r.published as boolean,
    publish_report: r.publish_report as Record<string, unknown> | null,
    created_by: r.created_by as string,
    created_at: r.created_at as Date,
  };
}

// ── Publish ───────────────────────────────────────────────────────────────────
// Takes the most recent commit for a session and runs each compiled object type
// through the dictionary publish pipeline (validation + activation).

export async function publishSession(
  tenantId: UUID,
  sessionId: UUID,
  publishedBy: UUID
): Promise<AppResult<{ published: string[]; errors: string[] }>> {
  const sessResult = await getSession(tenantId, sessionId);
  if (!sessResult.ok) return sessResult;

  // Find the most recent commit
  const commitResult = await query(
    `SELECT * FROM blueprint_commits
     WHERE session_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [sessionId]
  );
  if (!commitResult.rows.length) {
    return err('NOT_FOUND', 'No commit found for this session. Commit the intent first.');
  }

  const commit = rowToCommit(commitResult.rows[0]);

  if (commit.published) {
    return err('CONFLICT', 'This session has already been published.');
  }

  // dictionary_ids is an array of { object_type_id, transition_ids, workstep_ids }
  const dictionaryIds = Array.isArray(commit.dictionary_ids)
    ? commit.dictionary_ids as Array<{ object_type_id: string }>
    : [commit.dictionary_ids as { object_type_id: string }];

  const published: string[] = [];
  const errors: string[] = [];

  for (const entry of dictionaryIds) {
    const objectTypeId = entry.object_type_id;
    const publishResult = await publishObjectType(tenantId, objectTypeId, publishedBy);
    if (publishResult.ok) {
      published.push(objectTypeId);
    } else {
      errors.push(`${objectTypeId}: ${publishResult.message}`);
    }
  }

  // Mark commit as published if at least one object type succeeded
  if (published.length > 0) {
    await query(
      `UPDATE blueprint_commits
       SET published = TRUE, publish_report = $1
       WHERE id = $2`,
      [JSON.stringify({ published, errors }), commit.id]
    );

    await query(
      `UPDATE blueprint_sessions SET updated_at = NOW() WHERE id = $1`,
      [sessionId]
    );
  }

  logger.info('Blueprint session published', { sessionId, tenantId, published: published.length, errors: errors.length });

  if (errors.length > 0 && published.length === 0) {
    return err('VALIDATION_ERROR', `Publish failed: ${errors.join('; ')}`);
  }

  return ok({ published, errors });
}
