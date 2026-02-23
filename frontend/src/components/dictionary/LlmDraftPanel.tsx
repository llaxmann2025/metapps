import { useState, useEffect, useRef } from 'react';
import { api, extractError } from '../../lib/api';
import { useGet } from '../../hooks/useApi';
import toast from 'react-hot-toast';
import type { LlmProposal } from '../../types';

type Preset = { key: string; label: string; description: string };

// ─────────────────────────────────────────────────────────────────────────────
// LLM Draft Panel — AI-powered workflow design with domain presets + refinement
// ─────────────────────────────────────────────────────────────────────────────

export default function LlmDraftPanel() {
  const [view, setView] = useState<'compose' | 'detail'>('compose');
  const [activeProposal, setActiveProposal] = useState<LlmProposal | null>(null);
  const { data: proposals, refetch, isLoading } = useGet<LlmProposal[]>(['llm-proposals'], '/api/v1/llm/proposals');
  const { data: allProposals, refetch: refetchAll } = useGet<LlmProposal[]>(['llm-proposals-all'], '/api/v1/llm/proposals/all');

  // Poll while any proposal is pending
  useEffect(() => {
    const hasPending = proposals?.some((p) => p.status === 'pending');
    if (!hasPending) return;
    const t = setInterval(() => { refetch(); refetchAll(); }, 3000);
    return () => clearInterval(t);
  }, [proposals, refetch, refetchAll]);

  // Keep active proposal in sync
  useEffect(() => {
    if (!activeProposal) return;
    const updated = allProposals?.find((p) => p.id === activeProposal.id);
    if (updated) setActiveProposal(updated);
  }, [allProposals]);

  const handleProposalCreated = (p: LlmProposal) => {
    refetch();
    refetchAll();
    setActiveProposal(p);
    setView('detail');
  };

  const handleLoad = async (proposalId: string) => {
    try {
      const r = await api.post(`/api/v1/llm/proposals/${proposalId}/load`, {});
      toast.success(`Loaded as draft! Object type ID: ${r.data.data.object_type_id.slice(0, 8)}…`);
      refetch();
      refetchAll();
    } catch (err) { toast.error(extractError(err)); }
  };

  if (view === 'detail' && activeProposal) {
    return (
      <ProposalDetailView
        proposal={activeProposal}
        onBack={() => setView('compose')}
        onLoad={() => handleLoad(activeProposal.id)}
        onProposalUpdated={(p) => setActiveProposal(p)}
      />
    );
  }

  return (
    <div className="space-y-6">
      <ComposePanel onCreated={handleProposalCreated} />

      {/* Team proposals (admin sees all) */}
      {(allProposals?.length ?? 0) > 0 && (
        <div>
          <h3 className="text-sm font-medium text-slate-400 dark:text-slate-600 mb-3">
            All Proposals <span className="text-slate-400 dark:text-slate-600">({allProposals?.length})</span>
          </h3>
          {isLoading ? (
            <Spinner />
          ) : (
            <div className="space-y-2">
              {allProposals?.map((p) => (
                <ProposalRow
                  key={p.id}
                  proposal={p}
                  onClick={() => { setActiveProposal(p); setView('detail'); }}
                  onLoad={() => handleLoad(p.id)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Compose Panel: describe + pick preset ────────────────────────────────────

function ComposePanel({ onCreated }: { onCreated: (p: LlmProposal) => void }) {
  const [description, setDescription] = useState('');
  const [selectedPreset, setSelectedPreset] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const { data: presets } = useGet<Preset[]>(['llm-presets'], '/api/v1/llm/presets');

  const handleSubmit = async () => {
    if (description.length < 20) return;
    setSubmitting(true);
    try {
      const r = await api.post('/api/v1/llm/proposals/with-preset', {
        description,
        domain_preset: selectedPreset || undefined,
      });
      setDescription('');
      setSelectedPreset('');
      onCreated(r.data.data);
      toast.success('Proposal queued — AI is generating…');
    } catch (err) { toast.error(extractError(err)); }
    finally { setSubmitting(false); }
  };

  return (
    <div className="card p-5 space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-slate-700 dark:text-slate-600 mb-0.5">🤖 AI Workflow Designer</h2>
        <p className="text-sm text-slate-500 dark:text-slate-500">
          Describe a workflow in plain English. The AI generates object types, states, transitions, worksteps, SLA configs, and form fields — ready to edit before publishing.
        </p>
      </div>

      {/* Domain presets */}
      {presets && presets.length > 0 && (
        <div>
          <label className="label mb-2">Domain Preset <span className="text-slate-400 dark:text-slate-600 font-normal">(optional — improves quality)</span></label>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setSelectedPreset('')}
              className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                selectedPreset === '' ? 'border-blue-600 text-blue-600 bg-blue-50' : 'border-slate-300 text-slate-500 hover:border-slate-400'
              }`}
            >
              General
            </button>
            {presets.map((p) => (
              <button
                key={p.key}
                onClick={() => setSelectedPreset(p.key)}
                title={p.description}
                className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                  selectedPreset === p.key ? 'border-blue-600 text-blue-600 bg-blue-50' : 'border-slate-300 text-slate-500 hover:border-slate-400'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Description textarea */}
      <div>
        <label className="label">Describe your workflow</label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="input resize-none h-28"
          placeholder={
            selectedPreset === 'hr'
              ? 'E.g.: An annual leave request workflow where employees submit leave, their line manager approves or declines, and HR records the outcome…'
              : selectedPreset === 'finance'
              ? 'E.g.: A purchase order workflow with multi-tier approval based on amount — under £1,000 single manager, over £1,000 requires finance director…'
              : 'E.g.: A complaint handling workflow where customers submit complaints, agents triage them by severity, managers review high-severity cases, and resolutions are recorded…'
          }
        />
        <div className="flex justify-between items-center mt-2">
          <span className="text-xs text-slate-400 dark:text-slate-600">{description.length}/2000 {description.length < 20 && description.length > 0 && <span className="text-yellow-600">— add more detail</span>}</span>
          <button
            onClick={handleSubmit}
            disabled={description.length < 20 || submitting}
            className="btn-primary"
          >
            {submitting ? (
              <span className="flex items-center gap-2"><span className="w-3 h-3 border border-white border-t-transparent rounded-full animate-spin" />Submitting…</span>
            ) : '✨ Generate Draft'}
          </button>
        </div>
      </div>

      {/* Tips */}
      <div className="bg-blue-950/30 border border-blue-900/40 rounded-lg p-3 text-xs text-blue-300/70 space-y-1">
        <div className="font-medium text-blue-300 mb-1.5">💡 Tips for better results</div>
        <div>• Name the roles involved: "line manager", "finance team", "HR admin"</div>
        <div>• Describe what information is collected at each step</div>
        <div>• Mention approval tiers, time limits, or escalation rules</div>
        <div>• Describe what happens on rejection or withdrawal</div>
      </div>
    </div>
  );
}

// ── Proposal row in list ──────────────────────────────────────────────────────

function ProposalRow({ proposal: p, onClick, onLoad }: {
  proposal: LlmProposal;
  onClick: () => void;
  onLoad: () => void;
}) {
  const cfg = STATUS_CONFIG[p.status];
  const result = p.result as ProposalResult | null;

  return (
    <div
      className="card p-3 cursor-pointer hover:border-slate-300 dark:border-gray-700 transition-colors"
      onClick={onClick}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={`badge ${cfg.color}`}>{cfg.icon} {cfg.label}</span>
            {result && <span className="text-xs text-slate-500 dark:text-slate-500">{result.name}</span>}
            {p.status === 'pending' && (
              <span className="flex items-center gap-1 text-xs text-yellow-500">
                <span className="w-2.5 h-2.5 border border-yellow-500 border-t-transparent rounded-full animate-spin" />
                Generating…
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 truncate">{p.description}</p>
        </div>
        <div className="flex gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
          {p.status === 'completed' && (
            <button onClick={onLoad} className="btn-primary text-xs px-3 py-1.5">📥 Load</button>
          )}
          <button onClick={onClick} className="btn-secondary text-xs px-3 py-1.5">Open →</button>
        </div>
      </div>
    </div>
  );
}

// ── Proposal Detail View: preview + chat refinement ──────────────────────────

type ProposalResult = {
  code: string; name: string; description: string;
  terminal_states: string[];
  sla_config?: Array<{ state: string; warning_hours: number; breach_hours: number }>;
  transitions: Array<{
    transition_key: string; name: string; from_states: string[]; to_state: string;
    is_initiation: boolean; allowed_roles: string[];
    payload_fields?: Array<{ key: string; label: string; widget: string; required: boolean }>;
    effects?: Array<{ type: string }>;
  }>;
  worksteps: Array<{ workstep_code: string; name: string; workstep_type: string; allowed_roles: string[] }>;
};

type ConversationMessage = { role: 'user' | 'assistant'; content: string; created_at: string };

function ProposalDetailView({ proposal: p, onBack, onLoad, onProposalUpdated }: {
  proposal: LlmProposal;
  onBack: () => void;
  onLoad: () => void;
  onProposalUpdated: (p: LlmProposal) => void;
}) {
  const [tab, setTab] = useState<'preview' | 'chat' | 'json'>('preview');
  const [refineMsg, setRefineMsg] = useState('');
  const [refining, setRefining] = useState(false);
  const [conversation, setConversation] = useState<ConversationMessage[]>([]);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const cfg = STATUS_CONFIG[p.status];
  const result = p.result as ProposalResult | null;

  // Load conversation on mount
  useEffect(() => {
    api.get(`/api/v1/llm/proposals/${p.id}/conversation`)
      .then((r) => setConversation(r.data.data))
      .catch(() => {});
  }, [p.id]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [conversation]);

  const handleRefine = async () => {
    if (refineMsg.trim().length < 5) return;
    setRefining(true);
    // Optimistic: add user message immediately
    setConversation((prev) => [...prev, { role: 'user', content: refineMsg, created_at: new Date().toISOString() }]);
    const msg = refineMsg;
    setRefineMsg('');
    try {
      const r = await api.post(`/api/v1/llm/proposals/${p.id}/refine`, { message: msg });
      onProposalUpdated(r.data.data);
      // Poll conversation until assistant replies
      const poll = setInterval(async () => {
        const cr = await api.get(`/api/v1/llm/proposals/${p.id}/conversation`);
        setConversation(cr.data.data);
        const updated = await api.get(`/api/v1/llm/proposals/${p.id}/conversation`);
        const msgs: ConversationMessage[] = updated.data.data;
        if (msgs[msgs.length - 1]?.role === 'assistant') {
          clearInterval(poll);
          // Re-fetch proposal
          const pr = await api.get(`/api/v1/llm/proposals/all`).catch(() => null);
          if (pr) {
            const found = pr.data.data.find((x: LlmProposal) => x.id === p.id);
            if (found) onProposalUpdated(found);
          }
          setRefining(false);
        }
      }, 2500);
    } catch (err) {
      toast.error(extractError(err));
      setRefining(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-start gap-3">
        <button onClick={onBack} className="btn-secondary text-xs px-3 py-1.5 shrink-0">← Back</button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`badge ${cfg.color}`}>{cfg.icon} {cfg.label}</span>
            {result && <span className="font-medium text-slate-700 dark:text-slate-600">{result.name}</span>}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 truncate">{p.description}</p>
        </div>
        {p.status === 'completed' && (
          <button onClick={onLoad} className="btn-primary text-sm shrink-0">📥 Load to Draft</button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-slate-200 dark:border-gray-800">
        {(['preview', 'chat', 'json'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors capitalize ${tab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-500'}`}>
            {t === 'preview' ? '🔍 Preview' : t === 'chat' ? '💬 Refine with AI' : '{ } JSON'}
          </button>
        ))}
      </div>

      {/* Preview tab */}
      {tab === 'preview' && result && (
        <div className="space-y-4">
          {/* State graph overview */}
          <div className="card p-4">
            <h4 className="text-xs font-medium text-slate-500 dark:text-slate-500 uppercase tracking-wide mb-3">State Flow</h4>
            <StateFlowDiagram transitions={result.transitions} terminalStates={result.terminal_states} />
          </div>

          {/* SLA configs */}
          {result.sla_config && result.sla_config.length > 0 && (
            <div className="card p-4">
              <h4 className="text-xs font-medium text-slate-500 dark:text-slate-500 uppercase tracking-wide mb-3">SLA Configuration</h4>
              <div className="space-y-1">
                {result.sla_config.map((s) => (
                  <div key={s.state} className="flex items-center gap-3 text-sm py-1">
                    <span className="font-mono text-xs bg-slate-100 dark:bg-gray-800 px-2 py-0.5 rounded text-slate-600 dark:text-slate-600 w-40 truncate">{s.state}</span>
                    <span className="text-amber-600 dark:text-amber-400 text-xs">⚠️ {s.warning_hours}h warning</span>
                    <span className="text-red-600 dark:text-red-400 text-xs">🔴 {s.breach_hours}h breach</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Transitions */}
          <div className="card p-4">
            <h4 className="text-xs font-medium text-slate-500 dark:text-slate-500 uppercase tracking-wide mb-3">Transitions ({result.transitions.length})</h4>
            <div className="space-y-2">
              {result.transitions.map((t) => (
                <div key={t.transition_key} className="bg-slate-50 dark:bg-gray-950 rounded p-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm text-slate-700 dark:text-slate-600">{t.name}</span>
                    {t.is_initiation && <span className="badge badge-blue text-xs">initiation</span>}
                    <span className="text-xs text-slate-500 dark:text-slate-500">
                      {t.from_states.length ? t.from_states.join(', ') : '(start)'} → <span className="text-slate-600 dark:text-slate-600">{t.to_state}</span>
                    </span>
                  </div>
                  <div className="flex gap-3 mt-1.5 text-xs text-slate-500 dark:text-slate-500">
                    <span>Roles: {t.allowed_roles.join(', ')}</span>
                    {t.payload_fields && t.payload_fields.length > 0 && (
                      <span>{t.payload_fields.length} form field{t.payload_fields.length !== 1 ? 's' : ''}</span>
                    )}
                    {t.effects && t.effects.length > 0 && (
                      <span>{t.effects.length} effect{t.effects.length !== 1 ? 's' : ''}</span>
                    )}
                  </div>
                  {t.payload_fields && t.payload_fields.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {t.payload_fields.map((f) => (
                        <span key={f.key} className={`text-xs px-2 py-0.5 rounded border ${f.required ? 'border-slate-300 text-slate-600' : 'border-slate-300 text-slate-500'}`}>
                          {f.label} <span className="text-slate-400 dark:text-slate-600">({f.widget})</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Worksteps */}
          <div className="card p-4">
            <h4 className="text-xs font-medium text-slate-500 dark:text-slate-500 uppercase tracking-wide mb-3">Worksteps ({result.worksteps.length})</h4>
            <div className="space-y-1">
              {result.worksteps.map((ws) => (
                <div key={ws.workstep_code} className="flex items-center gap-3 py-1 text-sm">
                  <span className={`badge text-xs ${ws.workstep_type === 'initiate' ? 'badge-blue' : ws.workstep_type === 'review' ? 'badge-yellow' : 'badge-green'}`}>
                    {ws.workstep_type}
                  </span>
                  <span className="text-slate-700 dark:text-slate-600">{ws.name}</span>
                  <span className="text-slate-500 dark:text-slate-500 text-xs">{ws.allowed_roles.join(', ')}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Status-specific messages when no result yet */}
      {tab === 'preview' && !result && (
        <div className="card p-8 text-center">
          {p.status === 'pending' && (
            <div className="space-y-3">
              <div className="w-8 h-8 border-2 border-blue-400 border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-slate-400 dark:text-slate-600">AI is designing your workflow…</p>
              <p className="text-xs text-slate-400 dark:text-slate-600">This usually takes 10–30 seconds</p>
            </div>
          )}
          {p.status === 'failed' && (
            <div className="space-y-2">
              <div className="text-3xl">❌</div>
              <p className="text-red-600 dark:text-red-400">{p.error ?? 'Generation failed'}</p>
              <p className="text-xs text-slate-500 dark:text-slate-500">Try the Refine tab to retry with a corrected prompt</p>
            </div>
          )}
        </div>
      )}

      {/* Chat / Refinement tab */}
      {tab === 'chat' && (
        <div className="card overflow-hidden flex flex-col" style={{ height: '460px' }}>
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {conversation.length === 0 && (
              <div className="text-center text-slate-400 dark:text-slate-600 text-sm py-6">
                No conversation yet. Use the box below to refine the proposal.
              </div>
            )}
            {conversation.map((msg, i) => (
              <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${
                  msg.role === 'user'
                    ? 'bg-blue-600/30 border border-blue-300 text-slate-700'
                    : 'bg-slate-100 border border-slate-300 text-slate-600'
                }`}>
                  {msg.role === 'assistant' ? (
                    <div className="text-xs text-slate-500 dark:text-slate-500 mb-1">🤖 AI updated the proposal</div>
                  ) : null}
                  <div className="whitespace-pre-wrap text-xs leading-relaxed max-h-32 overflow-y-auto">
                    {msg.role === 'assistant'
                      ? 'Proposal regenerated based on your feedback. Check the Preview tab.'
                      : msg.content}
                  </div>
                </div>
              </div>
            ))}
            {refining && (
              <div className="flex justify-start">
                <div className="bg-slate-100 dark:bg-gray-800 border border-slate-300 dark:border-gray-700 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-500">
                    <span className="w-3 h-3 border border-slate-400 dark:border-gray-600 border-t-transparent rounded-full animate-spin" />
                    AI is refining…
                  </div>
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>
          <div className="border-t border-slate-200 dark:border-gray-800 p-3">
            <div className="flex gap-2">
              <textarea
                value={refineMsg}
                onChange={(e) => setRefineMsg(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleRefine(); } }}
                className="input flex-1 resize-none h-10 py-2 text-sm"
                placeholder="E.g.: Add a counter-offer step, make amount a required currency field, restrict approval to tenant_admin…"
                disabled={refining}
              />
              <button
                onClick={handleRefine}
                disabled={refineMsg.trim().length < 5 || refining}
                className="btn-primary px-4 text-sm"
              >
                Send
              </button>
            </div>
            <div className="flex flex-wrap gap-2 mt-2">
              {[
                'Add an escalation path for urgent cases',
                'Make it two-tier approval for amounts over £5,000',
                'Add a file upload field for supporting documents',
                'Include SLA warnings at 24h and breach at 48h',
                'Add a rejection reason field',
              ].map((suggestion) => (
                <button
                  key={suggestion}
                  onClick={() => setRefineMsg(suggestion)}
                  className="text-xs px-2 py-1 rounded border border-slate-300 dark:border-gray-700 text-slate-500 dark:text-slate-500 hover:text-slate-500 hover:border-slate-400 dark:border-gray-600 transition-colors"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* JSON tab */}
      {tab === 'json' && (
        <div className="card p-4">
          {result ? (
            <>
              <div className="flex justify-between items-center mb-2">
                <span className="text-xs text-slate-500 dark:text-slate-500">Raw JSON proposal — edit before loading if needed</span>
                <button
                  onClick={() => { navigator.clipboard.writeText(JSON.stringify(result, null, 2)); toast.success('Copied'); }}
                  className="btn-secondary text-xs px-2 py-1"
                >
                  Copy
                </button>
              </div>
              <pre className="text-xs bg-slate-50 dark:bg-gray-950 rounded p-3 overflow-auto max-h-[500px] text-slate-500 dark:text-slate-500 leading-relaxed">
                {JSON.stringify(result, null, 2)}
              </pre>
            </>
          ) : (
            <div className="text-center py-8 text-slate-400 dark:text-slate-600 text-sm">No result yet</div>
          )}
        </div>
      )}
    </div>
  );
}

// ── State flow mini-diagram ───────────────────────────────────────────────────

function StateFlowDiagram({ transitions, terminalStates }: {
  transitions: ProposalResult['transitions'];
  terminalStates: string[];
}) {
  // Collect all unique states
  const states = new Set<string>();
  transitions.forEach((t) => {
    t.from_states.forEach((s) => states.add(s));
    states.add(t.to_state);
  });

  return (
    <div className="flex flex-wrap gap-2 items-center">
      {transitions.map((t) => (
        <div key={t.transition_key} className="flex items-center gap-1.5 text-xs">
          {t.is_initiation ? (
            <span className="w-2 h-2 rounded-full bg-blue-50 dark:bg-blue-9500" title="Start" />
          ) : (
            <span className="text-slate-500 dark:text-slate-500 font-mono bg-slate-100 dark:bg-gray-800 px-1.5 py-0.5 rounded truncate max-w-[80px]">
              {t.from_states[0] ?? '…'}
            </span>
          )}
          <span className="text-slate-400 dark:text-slate-600">→</span>
          <span className={`font-mono px-1.5 py-0.5 rounded text-xs ${
            terminalStates.includes(t.to_state)
              ? 'bg-slate-200 text-slate-400'
              : 'bg-blue-950 text-blue-300'
          }`}>
            {t.to_state}
          </span>
          <span className="text-slate-400 dark:text-slate-600 text-xs italic truncate max-w-[80px]">{t.name}</span>
        </div>
      ))}
    </div>
  );
}

// ── Shared helpers ────────────────────────────────────────────────────────────

const STATUS_CONFIG = {
  pending: { icon: '⏳', color: 'badge-yellow', label: 'Generating…' },
  completed: { icon: '✅', color: 'badge-green', label: 'Ready' },
  failed: { icon: '❌', color: 'badge-red', label: 'Failed' },
  loaded: { icon: '📥', color: 'badge-gray', label: 'Loaded to Draft' },
} as const;

function Spinner() {
  return <div className="flex justify-center py-4"><div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" /></div>;
}
