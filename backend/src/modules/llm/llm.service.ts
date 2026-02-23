import axios from 'axios';
import { query, withTransaction } from '../../lib/db';
import { logger } from '../../lib/logger';
import { llmLatency } from '../../lib/metrics';
import { AppResult, ok, err, UUID, LlmProposal, ProposedObjectType } from '../../lib/types';
import { createObjectType, createTransition, createWorkstep } from '../dictionary/dictionary.service';

// ─────────────────────────────────────────────────────────────────────────────
// LLM Service — Dictionary Drafting Accelerator
// LLM is ONLY used here. Never in the runtime path.
// Supports: initial generation, iterative refinement, domain presets.
// ─────────────────────────────────────────────────────────────────────────────

const BASE_SYSTEM_PROMPT = `You are a workflow design assistant for the Greenfield platform.
Given a natural language description of a business workflow, you output a STRUCTURED JSON definition
that matches the Greenfield dictionary schema.

CRITICAL RULES:
- Return ONLY valid JSON. No markdown. No explanation. No preamble. No backticks.
- The JSON must match this exact structure:
{
  "code": "snake_case_code",
  "name": "Human Readable Name",
  "description": "What this workflow does",
  "terminal_states": ["state1","state2"],
  "icon": "optional emoji",
  "color": "#hex optional",
  "sla_config": [
    { "state": "state_name", "warning_hours": 24, "breach_hours": 48 }
  ],
  "transitions": [
    {
      "transition_key": "snake_case_key",
      "name": "Human Name",
      "from_states": [],
      "to_state": "some_state",
      "is_initiation": true,
      "is_reopen": false,
      "allowed_roles": ["member","tenant_admin"],
      "confirmation_required": false,
      "payload_fields": [
        {
          "key": "field_key",
          "label": "Field Label",
          "widget": "text|textarea|number|date|datetime|select|multiselect|user_picker|file|checkbox|currency",
          "required": true,
          "hint": "Optional help text",
          "options": ["Only for select/multiselect"],
          "min": 0,
          "max": 100,
          "min_length": 0,
          "max_length": 500
        }
      ],
      "effects": [
        { "type": "notify_assignee", "template_key": "object_assigned" }
      ]
    }
  ],
  "worksteps": [
    {
      "workstep_code": "snake_case",
      "name": "Workstep Name",
      "workstep_type": "initiate|operate|review",
      "transition_keys": ["transition_key"],
      "allowed_roles": ["member"],
      "description": "What this step is for"
    }
  ]
}

INVARIANTS — always enforce:
- At least one transition with is_initiation:true and from_states:[]
- terminal_states must be non-empty
- Every transition must have at least one allowed_role
- All to_state values reachable from initiation state via graph traversal
- allowed_roles values only: tenant_admin, member, viewer
- workstep_type initiate → transition is_initiation:true, operate → regular, review → read-only

FIELD GUIDANCE:
- Use "text" for short strings, "textarea" for long text/descriptions
- Use "select" with options for fixed choices, "multiselect" for multiple selections
- Use "user_picker" for assigning people
- Use "date" for dates without time, "datetime" for appointments
- Use "currency" for money amounts
- Use "file" for document uploads
- Use "checkbox" for boolean acknowledgements
- Add SLA configs for states where time-sensitivity matters
- Add notification effects on key transitions (assignment, approval, rejection)
- Set confirmation_required:true for destructive or irreversible actions`;

// Domain-specific prompt additions
export const DOMAIN_PRESETS: Record<string, string> = {
  hr: `Domain context: Human Resources workflows. Common patterns:
  - Leave/absence management (annual, sick, parental, unpaid)
  - Performance reviews (self-assessment, manager review, calibration, sign-off)
  - Onboarding/offboarding checklists
  - Expense claims (submission → approval → payment)
  - Training requests and completions
  Use user_picker fields for manager assignments. Include SLA warnings for time-sensitive approvals.`,

  finance: `Domain context: Finance and procurement workflows. Common patterns:
  - Purchase orders (request → approval tiers → PO issue → goods receipt → payment)
  - Invoice processing (receipt → matching → approval → payment)
  - Budget requests and reallocations
  - Vendor onboarding with compliance checks
  Use currency fields for amounts. Add approval tier thresholds in descriptions. Include audit trail emphasis.`,

  legal: `Domain context: Legal and compliance workflows. Common patterns:
  - Contract review (draft → legal review → negotiation → execution)
  - NDA requests
  - Regulatory filings and renewals
  - Policy exception requests
  - Incident/breach reporting
  Set confirmation_required:true on key actions. Use file widgets for document uploads. Include compliance tracking fields.`,

  it: `Domain context: IT service management workflows. Common patterns:
  - Change requests (RFC) with CAB approval
  - Incident management (P1–P4 severity)
  - Problem management and root cause analysis
  - Access requests (provisioning/de-provisioning)
  - Asset management and lifecycle
  Include priority/severity selects. Add SLA configs per priority. Use assignment fields for technical owners.`,

  operations: `Domain context: General operations and quality workflows. Common patterns:
  - Corrective action requests (CAPA)
  - Audit findings and remediation
  - Customer complaints
  - Maintenance work orders
  - Health & safety incidents
  Include root cause fields, corrective/preventive action fields, and verification steps.`,

  sales: `Domain context: Sales and customer success workflows. Common patterns:
  - Deal/opportunity approval (discount requests, special pricing)
  - RFP/proposal management
  - Customer onboarding
  - Churn risk escalations
  - Refund/credit requests
  Use currency fields for deal values. Include customer and account fields. Add CRM-relevant status fields.`,
};

// ── Create proposal ────────────────────────────────────────────────────────────

export async function createProposal(
  tenantId: UUID,
  description: string,
  createdBy: UUID,
  domainPreset?: string
): Promise<AppResult<LlmProposal>> {
  const r = await query(
    `INSERT INTO llm_proposals (tenant_id, description, created_by)
     VALUES ($1,$2,$3) RETURNING *`,
    [tenantId, description, createdBy]
  );
  const proposal = rowToProposal(r.rows[0]);

  // Store initial user message in conversation
  await query(
    `INSERT INTO llm_proposal_messages (proposal_id, role, content)
     VALUES ($1,'user',$2)`,
    [proposal.id, description]
  );

  // Run async
  generateProposalAsync(proposal.id, description, domainPreset).catch((e) => {
    logger.error('LLM proposal generation failed', { proposal_id: proposal.id, error: e });
  });

  return ok(proposal);
}

// ── Iterative refinement: send a follow-up message ────────────────────────────

export async function refineProposal(
  tenantId: UUID,
  proposalId: UUID,
  refinementMessage: string,
  userId: UUID
): Promise<AppResult<LlmProposal>> {
  const propR = await query(
    'SELECT * FROM llm_proposals WHERE id=$1 AND tenant_id=$2',
    [proposalId, tenantId]
  );
  if (!propR.rows.length) return err('NOT_FOUND', 'Proposal not found');
  const proposal = rowToProposal(propR.rows[0]);

  if (!['completed', 'failed'].includes(proposal.status)) {
    return err('VALIDATION_ERROR', 'Can only refine completed or failed proposals');
  }

  // Add refinement message to conversation
  await query(
    `INSERT INTO llm_proposal_messages (proposal_id, role, content) VALUES ($1,'user',$2)`,
    [proposalId, refinementMessage]
  );

  // Reset status to pending
  await query(
    `UPDATE llm_proposals SET status='pending', error=NULL WHERE id=$1`,
    [proposalId]
  );

  // Re-generate with full conversation history
  refineProposalAsync(proposalId).catch((e) => {
    logger.error('LLM refinement failed', { proposalId, error: e });
  });

  const updated = await query('SELECT * FROM llm_proposals WHERE id=$1', [proposalId]);
  return ok(rowToProposal(updated.rows[0]));
}

async function refineProposalAsync(proposalId: UUID): Promise<void> {
  const timer = llmLatency.startTimer();
  try {
    // Load full conversation history
    const messages = await query(
      `SELECT role, content FROM llm_proposal_messages WHERE proposal_id=$1 ORDER BY created_at`,
      [proposalId]
    );

    const response = await callLlmWithHistory(
      messages.rows as Array<{ role: string; content: string }>
    );
    timer({});

    const parsed = parseProposalJson(response);

    await query(
      `INSERT INTO llm_proposal_messages (proposal_id, role, content) VALUES ($1,'assistant',$2)`,
      [proposalId, response]
    );

    await query(
      `UPDATE llm_proposals SET status='completed', result=$1, completed_at=NOW() WHERE id=$2`,
      [JSON.stringify(parsed), proposalId]
    );
  } catch (error) {
    timer({});
    await query(
      `UPDATE llm_proposals SET status='failed', error=$1 WHERE id=$2`,
      [error instanceof Error ? error.message : String(error), proposalId]
    );
  }
}

async function generateProposalAsync(proposalId: UUID, description: string, domainPreset?: string): Promise<void> {
  const timer = llmLatency.startTimer();
  try {
    const systemPrompt = domainPreset && DOMAIN_PRESETS[domainPreset]
      ? `${BASE_SYSTEM_PROMPT}\n\n${DOMAIN_PRESETS[domainPreset]}`
      : BASE_SYSTEM_PROMPT;

    const response = await callLlm(description, systemPrompt);
    timer({});

    const parsed = parseProposalJson(response);

    // Store assistant reply in conversation
    await query(
      `INSERT INTO llm_proposal_messages (proposal_id, role, content) VALUES ($1,'assistant',$2)`,
      [proposalId, response]
    );

    await query(
      `UPDATE llm_proposals SET status='completed', result=$1, completed_at=NOW() WHERE id=$2`,
      [JSON.stringify(parsed), proposalId]
    );

    logger.info('LLM proposal completed', { proposalId });
  } catch (error) {
    timer({});
    await query(
      `UPDATE llm_proposals SET status='failed', error=$1 WHERE id=$2`,
      [error instanceof Error ? error.message : String(error), proposalId]
    );
    logger.error('LLM proposal failed', { proposalId, error });
  }
}

function parseProposalJson(response: string): ProposedObjectType {
  const cleaned = response
    .replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
  let parsed: ProposedObjectType;
  try {
    parsed = JSON.parse(cleaned) as ProposedObjectType;
  } catch {
    throw new Error(`LLM returned invalid JSON: ${cleaned.slice(0, 200)}`);
  }
  if (!parsed.code || !parsed.transitions?.length) {
    throw new Error('LLM proposal missing required fields (code, transitions)');
  }
  if (!parsed.terminal_states?.length) {
    throw new Error('LLM proposal must have at least one terminal_state');
  }
  if (!parsed.transitions.some((t) => t.is_initiation)) {
    throw new Error('LLM proposal must have at least one initiation transition');
  }
  return parsed;
}

// ── Get conversation history ──────────────────────────────────────────────────

export async function getProposalConversation(
  tenantId: UUID,
  proposalId: UUID
): Promise<AppResult<Array<{ role: string; content: string; created_at: Date }>>> {
  const propR = await query('SELECT id FROM llm_proposals WHERE id=$1 AND tenant_id=$2', [proposalId, tenantId]);
  if (!propR.rows.length) return err('NOT_FOUND', 'Proposal not found');

  const r = await query(
    `SELECT role, content, created_at FROM llm_proposal_messages
     WHERE proposal_id=$1 ORDER BY created_at`,
    [proposalId]
  );
  return ok(r.rows as Array<{ role: string; content: string; created_at: Date }>);
}

// ── LLM API calls ─────────────────────────────────────────────────────────────

async function callLlm(userMessage: string, systemPrompt: string): Promise<string> {
  return callLlmWithHistory([{ role: 'user', content: userMessage }], systemPrompt);
}

async function callLlmWithHistory(
  messages: Array<{ role: string; content: string }>,
  systemPrompt = BASE_SYSTEM_PROMPT
): Promise<string> {
  const provider = process.env.LLM_PROVIDER ?? 'anthropic';

  if (provider === 'anthropic') {
    const response = await axios.post(
      'https://api.anthropic.com/v1/messages',
      {
        model: process.env.LLM_MODEL ?? 'claude-sonnet-4-6',
        max_tokens: 8192,
        system: systemPrompt,
        messages: messages.map((m) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content,
        })),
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

  if (['openai', 'azure_openai', 'openai_compatible'].includes(provider)) {
    const baseUrl = provider === 'azure_openai'
      ? process.env.LLM_ENDPOINT
      : provider === 'openai_compatible'
      ? process.env.LLM_BASE_URL
      : 'https://api.openai.com/v1';

    const response = await axios.post(
      `${baseUrl}/chat/completions`,
      {
        model: process.env.LLM_MODEL ?? 'gpt-4o',
        messages: [{ role: 'system', content: systemPrompt }, ...messages],
        max_tokens: 8192,
        temperature: 0.3,
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.LLM_API_KEY}`,
          'Content-Type': 'application/json',
        },
        timeout: 90_000,
      }
    );
    return (response.data.choices[0].message as { content: string }).content;
  }

  throw new Error(`Unsupported LLM provider: ${provider}`);
}

// ── Load proposal as dictionary drafts ────────────────────────────────────────

export async function loadProposalAsDraft(
  tenantId: UUID,
  proposalId: UUID,
  loadedBy: UUID
): Promise<AppResult<{ object_type_id: UUID }>> {
  const propR = await query(
    'SELECT * FROM llm_proposals WHERE id=$1 AND tenant_id=$2',
    [proposalId, tenantId]
  );
  if (!propR.rows.length) return err('NOT_FOUND', 'Proposal not found');
  const proposal = rowToProposal(propR.rows[0]);

  if (proposal.status !== 'completed' || !proposal.result) {
    return err('VALIDATION_ERROR', 'Proposal is not in completed status');
  }

  const p = proposal.result;

  return withTransaction(async () => {
    const otResult = await createObjectType(
      tenantId, p.code, p.name, p.description ?? null,
      p.terminal_states, loadedBy,
      { icon: p.icon, color: p.color, sla_config: p.sla_config }
    );
    if (!otResult.ok) return err(otResult.code, otResult.message);

    for (const t of p.transitions) {
      const tResult = await createTransition(
        tenantId, p.code,
        {
          transition_key: t.transition_key,
          name: t.name,
          from_states: t.from_states,
          to_state: t.to_state,
          is_initiation: t.is_initiation,
          is_reopen: t.is_reopen ?? false,
          allowed_roles: t.allowed_roles,
          payload_fields: t.payload_fields ?? [],
          effects: t.effects ?? [],
          confirmation_required: t.confirmation_required ?? false,
          confirmation_message: t.confirmation_message ?? null,
        },
        loadedBy
      );
      if (!tResult.ok) logger.warn('Skipped transition from proposal', { key: t.transition_key, error: (tResult as { ok: false; message: string }).message });
    }

    for (const ws of p.worksteps) {
      await createWorkstep(
        tenantId, p.code,
        {
          workstep_code: ws.workstep_code,
          name: ws.name,
          workstep_type: ws.workstep_type,
          transition_keys: ws.transition_keys,
          allowed_roles: ws.allowed_roles,
          description: ws.description,
        },
        loadedBy
      );
    }

    await query(`UPDATE llm_proposals SET status='loaded' WHERE id=$1`, [proposalId]);
    return ok({ object_type_id: otResult.data.id });
  });
}

export async function listProposals(tenantId: UUID, requestedBy: UUID, adminView = false): Promise<LlmProposal[]> {
  const r = await query(
    `SELECT * FROM llm_proposals WHERE tenant_id=$1 ${adminView ? '' : 'AND created_by=$2'}
     ORDER BY created_at DESC LIMIT 50`,
    adminView ? [tenantId] : [tenantId, requestedBy]
  );
  return r.rows.map(rowToProposal);
}

function rowToProposal(r: Record<string, unknown>): LlmProposal {
  return {
    id: r.id as UUID,
    tenant_id: r.tenant_id as UUID,
    description: r.description as string,
    status: r.status as LlmProposal['status'],
    result: r.result
      ? (typeof r.result === 'string' ? JSON.parse(r.result) : r.result) as ProposedObjectType
      : null,
    error: r.error as string | null,
    created_by: r.created_by as UUID,
    created_at: r.created_at as Date,
    completed_at: r.completed_at as Date | null,
  };
}
