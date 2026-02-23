import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import AppLayout from '../components/layout/AppLayout';
import { api, extractError } from '../lib/api';
import {
  useBlueprintSessions, useBlueprintIntent, useBlueprintReadiness,
  useBlueprintGenerations, useBlueprintCommits,
} from '../hooks/useApi';
import type {
  BlueprintSession, BlueprintIntent, BlueprintGeneration,
  BlueprintCommit, ReadinessReport, IntentSpec, ObjectIntentSpec,
} from '../types';

// ─────────────────────────────────────────────────────────────────────────────
// Blueprint Studio — MVP2
// Guided intent-first workflow definition with deterministic compiler.
// ─────────────────────────────────────────────────────────────────────────────

export default function BlueprintPage() {
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  if (activeSessionId) {
    return (
      <AppLayout>
        <BlueprintStudio
          sessionId={activeSessionId}
          onBack={() => setActiveSessionId(null)}
        />
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <SessionList onOpen={setActiveSessionId} />
    </AppLayout>
  );
}

// ── Session list ──────────────────────────────────────────────────────────────

function SessionList({ onOpen }: { onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const { data: sessions, isLoading } = useBlueprintSessions();
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');

  const handleCreate = async () => {
    if (!newTitle.trim()) return;
    try {
      const r = await api.post('/api/v1/blueprint/sessions', { title: newTitle, description: newDesc || null });
      qc.invalidateQueries({ queryKey: ['blueprint-sessions'] });
      setCreating(false);
      setNewTitle(''); setNewDesc('');
      onOpen(r.data.data.id);
    } catch (e) { toast.error(extractError(e)); }
  };

  const handleArchive = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Archive this session? You can still view it but not edit it.')) return;
    try {
      await api.delete(`/api/v1/blueprint/sessions/${id}`);
      qc.invalidateQueries({ queryKey: ['blueprint-sessions'] });
      toast.success('Session archived');
    } catch (err) { toast.error(extractError(err)); }
  };

  const STATUS_STYLE: Record<string, string> = {
    active: 'badge-blue',
    committed: 'badge-green',
    archived: 'badge-gray',
  };

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-200">🏗️ Blueprint Studio</h1>
          <p className="text-sm text-slate-500 dark:text-slate-500 mt-0.5">
            Intent-first, AI-assisted workflow definition with deterministic compiler
          </p>
        </div>
        <button onClick={() => setCreating(true)} className="btn-primary">+ New Blueprint</button>
      </div>

      {creating && (
        <div className="card p-4 mb-6 border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/30">
          <h3 className="font-medium text-slate-700 dark:text-slate-300 mb-3">New Blueprint Session</h3>
          <div className="space-y-3">
            <div>
              <label className="label">Title</label>
              <input
                className="input" placeholder="e.g. HR Leave Management Workflows"
                value={newTitle} onChange={(e) => setNewTitle(e.target.value)}
                autoFocus
                onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
              />
            </div>
            <div>
              <label className="label">Description <span className="text-slate-400 dark:text-slate-600 font-normal">(optional)</span></label>
              <input
                className="input" placeholder="What are you designing?"
                value={newDesc} onChange={(e) => setNewDesc(e.target.value)}
              />
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            <button onClick={handleCreate} disabled={!newTitle.trim()} className="btn-primary">Create Session</button>
            <button onClick={() => setCreating(false)} className="btn-secondary">Cancel</button>
          </div>
        </div>
      )}

      {isLoading ? <Spinner /> : (
        <div className="space-y-3">
          {(!sessions || sessions.length === 0) && !creating && (
            <div className="card p-12 text-center">
              <div className="text-4xl mb-3">🏗️</div>
              <p className="text-slate-500 dark:text-slate-500 font-medium">No blueprints yet</p>
              <p className="text-sm text-slate-400 dark:text-slate-600 mt-1">
                Create a blueprint session to start defining workflow configurations with AI assistance.
              </p>
              <button onClick={() => setCreating(true)} className="btn-primary mt-4">Create first blueprint</button>
            </div>
          )}
          {sessions?.map((s) => (
            <div
              key={s.id}
              onClick={() => onOpen(s.id)}
              className="card p-4 cursor-pointer hover:border-blue-200 dark:hover:border-blue-900 transition-colors group"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    <span className={`badge ${STATUS_STYLE[s.status] ?? 'badge-gray'}`}>{s.status}</span>
                    <span className="font-medium text-slate-700 dark:text-slate-300 truncate">{s.title}</span>
                  </div>
                  {s.description && (
                    <p className="text-xs text-slate-500 dark:text-slate-500 truncate">{s.description}</p>
                  )}
                  <p className="text-xs text-slate-400 dark:text-slate-600 mt-1">
                    Updated {new Date(s.updated_at).toLocaleDateString()}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                  {s.status === 'active' && (
                    <button
                      onClick={(e) => handleArchive(s.id, e)}
                      className="text-xs text-slate-400 dark:text-slate-600 hover:text-red-600 transition-colors px-2 py-1 rounded border border-slate-200 dark:border-gray-700"
                    >
                      Archive
                    </button>
                  )}
                  <span className="text-slate-400 dark:text-slate-600">→</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Main Studio View ──────────────────────────────────────────────────────────

type StudioPanel = 'intent' | 'propose' | 'readiness' | 'commits';

function BlueprintStudio({ sessionId, onBack }: { sessionId: string; onBack: () => void }) {
  const qc = useQueryClient();
  const [panel, setPanel] = useState<StudioPanel>('intent');

  const { data: intentResult, refetch: refetchIntent } = useBlueprintIntent(sessionId);
  const { data: readiness, refetch: refetchReadiness } = useBlueprintReadiness(sessionId);
  const { data: generations, refetch: refetchGenerations } = useBlueprintGenerations(sessionId);
  const { data: commits, refetch: refetchCommits } = useBlueprintCommits(sessionId);

  const intent = intentResult?.data as BlueprintIntent | undefined;
  const report = readiness?.data as ReadinessReport | undefined;

  const refetchAll = () => {
    refetchIntent(); refetchReadiness(); refetchGenerations(); refetchCommits();
  };

  const handleSaveIntent = async (doc: IntentSpec, summary?: string) => {
    try {
      await api.put(`/api/v1/blueprint/sessions/${sessionId}/intent`, {
        intent_doc: doc,
        change_summary: summary,
      });
      refetchAll();
      toast.success('Intent saved');
    } catch (e) { toast.error(extractError(e)); }
  };

  const handleCommit = async () => {
    if (!report?.can_compile) {
      toast.error('Fix compiler errors before committing');
      return;
    }
    if (!confirm('Compile intent and write draft dictionary entries? This is reversible — entries will be drafts, not published.')) return;
    try {
      const r = await api.post(`/api/v1/blueprint/sessions/${sessionId}/commit`, {});
      refetchAll();
      qc.invalidateQueries({ queryKey: ['dictionary'] });
      const out = r.data.data;
      toast.success(`Committed! ${out.compiler_output.object_types.length} object type(s) written to dictionary drafts.`);
      setPanel('commits');
    } catch (e) { toast.error(extractError(e)); }
  };

  const TABS: Array<[StudioPanel, string, string]> = [
    ['intent', '📝', 'Intent Editor'],
    ['propose', '🤖', 'AI Propose'],
    ['readiness', '✅', 'Readiness'],
    ['commits', '📦', 'Commits'],
  ];

  const errorCount = report?.errors.length ?? 0;
  const warningCount = report?.warnings.length ?? 0;

  return (
    <div className="flex flex-col h-screen">
      {/* Header */}
      <div className="border-b border-slate-200 dark:border-gray-800 bg-white dark:bg-gray-900 px-4 py-3 flex items-center gap-3 shrink-0">
        <button onClick={onBack} className="btn-secondary text-xs px-3 py-1.5 shrink-0">← Sessions</button>
        <div className="flex-1 min-w-0">
          <span className="font-medium text-slate-700 dark:text-slate-300 text-sm">Blueprint Studio</span>
          {intent && (
            <span className="text-xs text-slate-400 dark:text-slate-600 ml-2">
              v{intent.version} · {intent.intent_doc.objects.length} object{intent.intent_doc.objects.length !== 1 ? 's' : ''}
            </span>
          )}
        </div>
        {/* Readiness pill */}
        {report && (
          <div className="flex items-center gap-2 shrink-0">
            {errorCount > 0 && (
              <span className="badge badge-red text-xs">{errorCount} error{errorCount !== 1 ? 's' : ''}</span>
            )}
            {warningCount > 0 && (
              <span className="badge badge-yellow text-xs">{warningCount} warning{warningCount !== 1 ? 's' : ''}</span>
            )}
            {errorCount === 0 && (
              <span className="badge badge-green text-xs">✓ Compilable</span>
            )}
          </div>
        )}
        <button
          onClick={handleCommit}
          disabled={!report?.can_compile}
          className="btn-primary text-xs px-3 py-1.5 shrink-0 disabled:opacity-40"
          title={!report?.can_compile ? 'Fix errors before committing' : 'Compile intent to dictionary drafts'}
        >
          📦 Commit
        </button>
      </div>

      {/* Tab bar */}
      <div className="flex border-b border-slate-200 dark:border-gray-800 bg-white dark:bg-gray-900 px-4 shrink-0">
        {TABS.map(([id, icon, label]) => (
          <button
            key={id}
            onClick={() => setPanel(id)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors flex items-center gap-1.5 ${
              panel === id
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400'
                : 'border-transparent text-slate-500 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            <span>{icon}</span>
            <span>{label}</span>
            {id === 'readiness' && errorCount > 0 && (
              <span className="ml-1 w-4 h-4 rounded-full bg-red-500 text-white text-[9px] flex items-center justify-center">{errorCount}</span>
            )}
          </button>
        ))}
      </div>

      {/* Panel content */}
      <div className="flex-1 overflow-auto bg-slate-50 dark:bg-gray-950">
        {panel === 'intent' && (
          <IntentEditorPanel
            intent={intent}
            onSave={handleSaveIntent}
          />
        )}
        {panel === 'propose' && (
          <ProposePanel
            sessionId={sessionId}
            intent={intent}
            generations={generations?.data as BlueprintGeneration[] | undefined}
            onProposed={() => { refetchAll(); setPanel('intent'); }}
          />
        )}
        {panel === 'readiness' && (
          <ReadinessPanel report={report} intent={intent} />
        )}
        {panel === 'commits' && (
          <CommitsPanel
            commits={commits?.data as BlueprintCommit[] | undefined}
            sessionId={sessionId}
          />
        )}
      </div>
    </div>
  );
}

// ── Intent Editor Panel ───────────────────────────────────────────────────────

function IntentEditorPanel({
  intent,
  onSave,
}: {
  intent: BlueprintIntent | undefined;
  onSave: (doc: IntentSpec, summary?: string) => void;
}) {
  const [editMode, setEditMode] = useState<'visual' | 'json'>('visual');
  const [rawJson, setRawJson] = useState('');
  const [jsonError, setJsonError] = useState('');

  if (!intent) return <div className="p-8 text-center"><Spinner /></div>;

  const spec = intent.intent_doc;

  const handleSwitchToJson = () => {
    setRawJson(JSON.stringify(spec, null, 2));
    setJsonError('');
    setEditMode('json');
  };

  const handleSaveJson = () => {
    try {
      const parsed = JSON.parse(rawJson) as IntentSpec;
      setJsonError('');
      onSave(parsed, 'Manual JSON edit');
      setEditMode('visual');
    } catch (e) {
      setJsonError((e as Error).message);
    }
  };

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-4">
      {/* Header + mode toggle */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-semibold text-slate-700 dark:text-slate-300">Intent Specification</h2>
          <p className="text-xs text-slate-500 dark:text-slate-500">
            Version {intent.version}
            {intent.change_summary && ` · ${intent.change_summary}`}
          </p>
        </div>
        <div className="flex gap-1 bg-slate-100 dark:bg-gray-800 rounded-lg p-0.5">
          {(['visual', 'json'] as const).map((m) => (
            <button
              key={m}
              onClick={() => m === 'json' ? handleSwitchToJson() : setEditMode('visual')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                editMode === m
                  ? 'bg-white dark:bg-gray-700 text-slate-700 dark:text-slate-300 shadow-sm'
                  : 'text-slate-500 dark:text-slate-500'
              }`}
            >
              {m === 'visual' ? '👁 Visual' : '{ } JSON'}
            </button>
          ))}
        </div>
      </div>

      {editMode === 'json' ? (
        <div className="card overflow-hidden">
          <div className="bg-slate-100 dark:bg-gray-800 px-4 py-2 flex items-center justify-between border-b border-slate-200 dark:border-gray-700">
            <span className="text-xs text-slate-500 dark:text-slate-500 font-mono">intent_doc.json</span>
            <div className="flex gap-2">
              <button onClick={handleSaveJson} className="btn-primary text-xs px-3 py-1.5">Save</button>
              <button onClick={() => setEditMode('visual')} className="btn-secondary text-xs px-3 py-1.5">Cancel</button>
            </div>
          </div>
          {jsonError && (
            <div className="bg-red-50 dark:bg-red-950 border-b border-red-200 dark:border-red-900 px-4 py-2 text-xs text-red-600 dark:text-red-400 font-mono">{jsonError}</div>
          )}
          <textarea
            value={rawJson}
            onChange={(e) => setRawJson(e.target.value)}
            className="w-full h-[600px] font-mono text-xs p-4 bg-slate-50 dark:bg-gray-950 text-slate-700 dark:text-slate-300 resize-none focus:outline-none"
            spellCheck={false}
          />
        </div>
      ) : (
        <VisualIntentEditor spec={spec} onSave={onSave} />
      )}
    </div>
  );
}

// ── Visual Intent Editor ──────────────────────────────────────────────────────

function VisualIntentEditor({ spec, onSave }: { spec: IntentSpec; onSave: (doc: IntentSpec, summary?: string) => void }) {
  const [expandedObjects, setExpandedObjects] = useState<Set<string>>(new Set());
  const [addingObject, setAddingObject] = useState(false);
  const [newObjCode, setNewObjCode] = useState('');
  const [newObjTitle, setNewObjTitle] = useState('');

  const toggleObj = (code: string) => {
    setExpandedObjects((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code); else next.add(code);
      return next;
    });
  };

  const handleAddObject = () => {
    if (!newObjCode.trim() || !newObjTitle.trim()) return;
    const newObj: ObjectIntentSpec = {
      code: newObjCode.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
      title: newObjTitle,
      lifecycle: { states: [], terminal_states: [] },
      transitions: [],
      worksteps: [],
    };
    const updated: IntentSpec = { ...spec, objects: [...spec.objects, newObj] };
    onSave(updated, `Added object: ${newObjTitle}`);
    setAddingObject(false);
    setNewObjCode(''); setNewObjTitle('');
    setExpandedObjects((prev) => new Set([...prev, newObj.code]));
  };

  const handleRemoveObject = (code: string) => {
    if (!confirm(`Remove object '${code}' and all its transitions/worksteps?`)) return;
    const updated: IntentSpec = { ...spec, objects: spec.objects.filter((o) => o.code !== code) };
    onSave(updated, `Removed object: ${code}`);
  };

  const handleUpdateObject = (updatedObj: ObjectIntentSpec) => {
    const updated: IntentSpec = {
      ...spec,
      objects: spec.objects.map((o) => o.code === updatedObj.code ? updatedObj : o),
    };
    onSave(updated, `Updated ${updatedObj.code}`);
  };

  return (
    <div className="space-y-3">
      {spec.objects.length === 0 && !addingObject && (
        <div className="card p-8 text-center">
          <div className="text-3xl mb-2">📦</div>
          <p className="text-slate-500 dark:text-slate-500 text-sm">No objects defined yet.</p>
          <p className="text-xs text-slate-400 dark:text-slate-600 mt-1">Add an object manually or use AI Propose to generate from a description.</p>
          <button onClick={() => setAddingObject(true)} className="btn-primary mt-4 text-sm">+ Add Object</button>
        </div>
      )}

      {spec.objects.map((obj) => (
        <div key={obj.code} className="card overflow-hidden">
          {/* Object header */}
          <div
            className="flex items-center gap-3 p-4 cursor-pointer hover:bg-slate-50 dark:hover:bg-gray-800/50 transition-colors"
            onClick={() => toggleObj(obj.code)}
          >
            <span className="text-lg">{obj.icon ?? '📦'}</span>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-medium text-slate-700 dark:text-slate-300">{obj.title}</span>
                <span className="text-xs font-mono text-slate-400 dark:text-slate-600 bg-slate-100 dark:bg-gray-800 px-1.5 py-0.5 rounded">{obj.code}</span>
              </div>
              <div className="flex gap-3 text-xs text-slate-500 dark:text-slate-500 mt-0.5">
                <span>{obj.lifecycle.states.length} states</span>
                <span>{obj.transitions.length} transitions</span>
                <span>{obj.worksteps.length} worksteps</span>
                {obj.lifecycle.terminal_states.length > 0 && (
                  <span>terminals: {obj.lifecycle.terminal_states.join(', ')}</span>
                )}
              </div>
            </div>
            <div className="flex gap-2 items-center" onClick={(e) => e.stopPropagation()}>
              <button
                onClick={() => handleRemoveObject(obj.code)}
                className="text-xs text-slate-400 dark:text-slate-600 hover:text-red-600 transition-colors"
              >✕</button>
              <span className="text-slate-300 dark:text-gray-700">{expandedObjects.has(obj.code) ? '▲' : '▼'}</span>
            </div>
          </div>

          {/* Expanded object editor */}
          {expandedObjects.has(obj.code) && (
            <div className="border-t border-slate-200 dark:border-gray-800 p-4 bg-slate-50/50 dark:bg-gray-900/50">
              <ObjectIntentEditor obj={obj} onUpdate={handleUpdateObject} />
            </div>
          )}
        </div>
      ))}

      {/* Add new object */}
      {addingObject ? (
        <div className="card p-4 border-blue-200 dark:border-blue-900 bg-blue-50/30 dark:bg-blue-950/20">
          <h4 className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-3">New Object</h4>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Code <span className="text-slate-400 dark:text-slate-600 font-normal">(snake_case)</span></label>
              <input className="input font-mono" placeholder="leave_request" value={newObjCode} onChange={(e) => setNewObjCode(e.target.value)} />
            </div>
            <div>
              <label className="label">Title</label>
              <input className="input" placeholder="Leave Request" value={newObjTitle} onChange={(e) => setNewObjTitle(e.target.value)} />
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            <button onClick={handleAddObject} disabled={!newObjCode || !newObjTitle} className="btn-primary text-sm">Add</button>
            <button onClick={() => setAddingObject(false)} className="btn-secondary text-sm">Cancel</button>
          </div>
        </div>
      ) : (
        <button onClick={() => setAddingObject(true)} className="w-full card p-3 text-sm text-slate-500 dark:text-slate-500 hover:text-blue-600 hover:border-blue-200 dark:hover:border-blue-900 transition-colors text-center">
          + Add Object
        </button>
      )}
    </div>
  );
}

// ── Per-object editor ─────────────────────────────────────────────────────────

function ObjectIntentEditor({ obj, onUpdate }: { obj: ObjectIntentSpec; onUpdate: (o: ObjectIntentSpec) => void }) {
  const [section, setSection] = useState<'lifecycle' | 'transitions' | 'worksteps' | 'sla'>('lifecycle');
  const [addingState, setAddingState] = useState(false);
  const [newStateName, setNewStateName] = useState('');
  const [newStateLabel, setNewStateLabel] = useState('');
  const [addingTransition, setAddingTransition] = useState(false);
  const [newTKey, setNewTKey] = useState('');
  const [newTName, setNewTName] = useState('');
  const [newTTo, setNewTTo] = useState('');
  const [newTInit, setNewTInit] = useState(false);

  const sections = [
    ['lifecycle', `States (${obj.lifecycle.states.length})`],
    ['transitions', `Transitions (${obj.transitions.length})`],
    ['worksteps', `Worksteps (${obj.worksteps.length})`],
    ['sla', 'SLA'],
  ] as const;

  const handleAddState = () => {
    if (!newStateName || !newStateLabel) return;
    const updated = {
      ...obj,
      lifecycle: {
        ...obj.lifecycle,
        states: [...obj.lifecycle.states, { name: newStateName, label: newStateLabel }],
      },
    };
    onUpdate(updated);
    setAddingState(false); setNewStateName(''); setNewStateLabel('');
  };

  const handleToggleTerminal = (stateName: string) => {
    const isTerminal = obj.lifecycle.terminal_states.includes(stateName);
    const updated = {
      ...obj,
      lifecycle: {
        ...obj.lifecycle,
        terminal_states: isTerminal
          ? obj.lifecycle.terminal_states.filter((s) => s !== stateName)
          : [...obj.lifecycle.terminal_states, stateName],
      },
    };
    onUpdate(updated);
  };

  const handleRemoveState = (stateName: string) => {
    const updated = {
      ...obj,
      lifecycle: {
        states: obj.lifecycle.states.filter((s) => s.name !== stateName),
        terminal_states: obj.lifecycle.terminal_states.filter((s) => s !== stateName),
      },
    };
    onUpdate(updated);
  };

  const handleAddTransition = () => {
    if (!newTKey || !newTName || !newTTo) return;
    const t: ObjectIntentSpec['transitions'][0] = {
      key: newTKey,
      name: newTName,
      from_states: newTInit ? [] : [],
      to_state: newTTo,
      is_initiation: newTInit,
      allowed_roles: ['member'],
    };
    onUpdate({ ...obj, transitions: [...obj.transitions, t] });
    setAddingTransition(false); setNewTKey(''); setNewTName(''); setNewTTo(''); setNewTInit(false);
  };

  const handleRemoveTransition = (key: string) => {
    onUpdate({ ...obj, transitions: obj.transitions.filter((t) => t.key !== key) });
  };

  const handleRemoveWorkstep = (code: string) => {
    onUpdate({ ...obj, worksteps: obj.worksteps.filter((w) => w.code !== code) });
  };

  return (
    <div>
      {/* Sub-section tabs */}
      <div className="flex gap-1 mb-4 border-b border-slate-200 dark:border-gray-800 -mx-4 px-4">
        {sections.map(([id, label]) => (
          <button
            key={id}
            onClick={() => setSection(id)}
            className={`px-3 py-1.5 text-xs font-medium border-b-2 -mb-px transition-colors ${
              section === id ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Lifecycle states */}
      {section === 'lifecycle' && (
        <div className="space-y-2">
          {obj.lifecycle.states.map((s) => (
            <div key={s.name} className="flex items-center gap-3 bg-white dark:bg-gray-900 rounded border border-slate-200 dark:border-gray-800 px-3 py-2">
              <span className="font-mono text-xs text-slate-600 dark:text-slate-400 w-36 shrink-0">{s.name}</span>
              <span className="text-sm text-slate-700 dark:text-slate-300 flex-1">{s.label}</span>
              <button
                onClick={() => handleToggleTerminal(s.name)}
                className={`text-xs px-2 py-0.5 rounded border transition-colors ${
                  obj.lifecycle.terminal_states.includes(s.name)
                    ? 'bg-slate-200 dark:bg-gray-700 border-slate-300 dark:border-gray-600 text-slate-600 dark:text-slate-400'
                    : 'border-slate-200 dark:border-gray-700 text-slate-400 dark:text-slate-600 hover:border-slate-300 dark:hover:border-gray-600'
                }`}
              >
                {obj.lifecycle.terminal_states.includes(s.name) ? '⏹ terminal' : '+ terminal'}
              </button>
              <button onClick={() => handleRemoveState(s.name)} className="text-slate-400 dark:text-slate-600 hover:text-red-600 transition-colors text-xs">✕</button>
            </div>
          ))}
          {addingState ? (
            <div className="bg-white dark:bg-gray-900 rounded border border-slate-200 dark:border-gray-800 p-3 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <input className="input font-mono text-xs" placeholder="state_name" value={newStateName} onChange={(e) => setNewStateName(e.target.value)} />
                <input className="input text-xs" placeholder="Human Label" value={newStateLabel} onChange={(e) => setNewStateLabel(e.target.value)} />
              </div>
              <div className="flex gap-2">
                <button onClick={handleAddState} disabled={!newStateName || !newStateLabel} className="btn-primary text-xs px-3 py-1.5">Add</button>
                <button onClick={() => setAddingState(false)} className="btn-secondary text-xs px-3 py-1.5">Cancel</button>
              </div>
            </div>
          ) : (
            <button onClick={() => setAddingState(true)} className="text-xs text-blue-600 hover:text-blue-700 transition-colors">+ Add State</button>
          )}
        </div>
      )}

      {/* Transitions */}
      {section === 'transitions' && (
        <div className="space-y-2">
          {obj.transitions.map((t) => (
            <div key={t.key} className="bg-white dark:bg-gray-900 rounded border border-slate-200 dark:border-gray-800 px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-slate-600 dark:text-slate-400">{t.key}</span>
                {t.is_initiation && <span className="badge badge-blue text-xs">initiation</span>}
                <span className="text-xs text-slate-500 dark:text-slate-500">
                  {t.from_states.length ? t.from_states.join(', ') : '(start)'} → {t.to_state}
                </span>
                <span className="text-xs text-slate-400 dark:text-slate-600 ml-auto">{t.allowed_roles.join(', ')}</span>
                <button onClick={() => handleRemoveTransition(t.key)} className="text-slate-400 dark:text-slate-600 hover:text-red-600 text-xs">✕</button>
              </div>
              {(t.payload_fields?.length ?? 0) > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {t.payload_fields!.map((f) => (
                    <span key={f.key} className="text-xs px-1.5 py-0.5 bg-slate-100 dark:bg-gray-800 rounded border border-slate-200 dark:border-gray-700 text-slate-500 dark:text-slate-500">
                      {f.label} <span className="text-slate-400 dark:text-slate-600">({f.widget})</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
          {addingTransition ? (
            <div className="bg-white dark:bg-gray-900 rounded border border-slate-200 dark:border-gray-800 p-3 space-y-2">
              <div className="grid grid-cols-3 gap-2">
                <input className="input font-mono text-xs" placeholder="transition_key" value={newTKey} onChange={(e) => setNewTKey(e.target.value)} />
                <input className="input text-xs" placeholder="Human Name" value={newTName} onChange={(e) => setNewTName(e.target.value)} />
                <input className="input text-xs" placeholder="to_state" value={newTTo} onChange={(e) => setNewTTo(e.target.value)} />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                <input type="checkbox" checked={newTInit} onChange={(e) => setNewTInit(e.target.checked)} />
                Initiation transition (creates new object)
              </label>
              <div className="flex gap-2">
                <button onClick={handleAddTransition} disabled={!newTKey || !newTName || !newTTo} className="btn-primary text-xs px-3 py-1.5">Add</button>
                <button onClick={() => setAddingTransition(false)} className="btn-secondary text-xs px-3 py-1.5">Cancel</button>
              </div>
            </div>
          ) : (
            <button onClick={() => setAddingTransition(true)} className="text-xs text-blue-600 hover:text-blue-700 transition-colors">+ Add Transition</button>
          )}
        </div>
      )}

      {/* Worksteps */}
      {section === 'worksteps' && (
        <div className="space-y-2">
          {obj.worksteps.map((ws) => (
            <div key={ws.code} className="bg-white dark:bg-gray-900 rounded border border-slate-200 dark:border-gray-800 px-3 py-2 flex items-center gap-3">
              <span className={`badge text-xs ${ws.type === 'initiate' ? 'badge-blue' : ws.type === 'review' ? 'badge-yellow' : 'badge-green'}`}>{ws.type}</span>
              <span className="font-mono text-xs text-slate-600 dark:text-slate-400">{ws.code}</span>
              <span className="text-sm text-slate-700 dark:text-slate-300">{ws.name}</span>
              <span className="text-xs text-slate-500 dark:text-slate-500 ml-auto">{ws.allowed_roles.join(', ')}</span>
              <button onClick={() => handleRemoveWorkstep(ws.code)} className="text-slate-400 dark:text-slate-600 hover:text-red-600 text-xs">✕</button>
            </div>
          ))}
          {obj.worksteps.length === 0 && (
            <p className="text-xs text-slate-400 dark:text-slate-600 py-2">No worksteps. Use AI Propose to generate them automatically.</p>
          )}
        </div>
      )}

      {/* SLA */}
      {section === 'sla' && (
        <div className="space-y-2">
          {(obj.sla_config ?? []).length === 0 && (
            <p className="text-xs text-slate-400 dark:text-slate-600 py-2">No SLA configs. Use AI Propose to add SLA definitions.</p>
          )}
          {(obj.sla_config ?? []).map((s) => (
            <div key={s.state} className="bg-white dark:bg-gray-900 rounded border border-slate-200 dark:border-gray-800 px-3 py-2 flex gap-4 text-sm">
              <span className="font-mono text-xs text-slate-600 dark:text-slate-400 w-32">{s.state}</span>
              <span className="text-amber-600 text-xs">⚠️ {s.warning_hours}h warning</span>
              <span className="text-red-600 text-xs">🔴 {s.breach_hours}h breach</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── AI Propose Panel ──────────────────────────────────────────────────────────

function ProposePanel({
  sessionId,
  intent,
  generations,
  onProposed,
}: {
  sessionId: string;
  intent: BlueprintIntent | undefined;
  generations: BlueprintGeneration[] | undefined;
  onProposed: () => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handlePropose = async () => {
    if (prompt.trim().length < 10) return;
    setSubmitting(true);
    try {
      await api.post(`/api/v1/blueprint/sessions/${sessionId}/propose`, { prompt });
      toast.success('AI is generating proposal — check Intent Editor in ~20s');
      setPrompt('');
      // Poll for completion
      let polls = 0;
      const interval = setInterval(async () => {
        polls++;
        if (polls > 20) { clearInterval(interval); return; }
        try {
          const r = await api.get(`/api/v1/blueprint/sessions/${sessionId}/intent`);
          const newVersion = r.data.data?.version;
          if (intent && newVersion > intent.version) {
            clearInterval(interval);
            onProposed();
          }
        } catch { /* ignore */ }
      }, 2500);
    } catch (e) { toast.error(extractError(e)); }
    finally { setSubmitting(false); }
  };

  const SUGGESTIONS = [
    'Design a leave request workflow with manager approval and HR oversight',
    'Add a rejection path with mandatory rejection reason field',
    'Create a two-tier approval: under £5,000 single manager, over £5,000 requires finance director',
    'Add SLA warnings at 24h and breach at 48h for pending states',
    'Add a file upload field for supporting documents on the initiation transition',
    'Create a customer complaint workflow with severity triage and resolution steps',
  ];

  return (
    <div className="p-6 max-w-3xl mx-auto space-y-6">
      {/* Compose */}
      <div className="card p-5 space-y-4">
        <div>
          <h2 className="font-semibold text-slate-700 dark:text-slate-300">🤖 AI Proposal</h2>
          <p className="text-xs text-slate-500 dark:text-slate-500 mt-0.5">
            Describe what you want to add or change. The AI will propose a structured delta to the Intent Spec.
            It never writes dictionary entries directly — the compiler handles that.
          </p>
        </div>

        {/* Current spec summary */}
        {intent && (
          <div className="bg-slate-50 dark:bg-gray-900 rounded-lg p-3 text-xs text-slate-500 dark:text-slate-500 border border-slate-200 dark:border-gray-800">
            <span className="font-medium text-slate-600 dark:text-slate-400">Current spec:</span>{' '}
            {intent.intent_doc.objects.length === 0
              ? 'Empty — no objects defined yet'
              : intent.intent_doc.objects.map((o) => `${o.title} (${o.transitions.length} transitions)`).join(', ')}
            {' · '}v{intent.version}
          </div>
        )}

        <div>
          <label className="label">What do you want to add or change?</label>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            className="input resize-none h-28"
            placeholder="E.g.: Design a leave request workflow where employees submit leave requests, their line manager approves or declines, and HR records the final outcome. Include SLA of 48h breach."
            disabled={submitting}
          />
          <div className="flex justify-between items-center mt-2">
            <span className="text-xs text-slate-400 dark:text-slate-600">
              {prompt.length} chars {prompt.length < 10 && prompt.length > 0 && '— add more detail'}
            </span>
            <button
              onClick={handlePropose}
              disabled={prompt.trim().length < 10 || submitting}
              className="btn-primary"
            >
              {submitting ? (
                <span className="flex items-center gap-2">
                  <span className="w-3 h-3 border border-white border-t-transparent rounded-full animate-spin" />
                  Generating…
                </span>
              ) : '✨ Propose Changes'}
            </button>
          </div>
        </div>

        {/* Quick suggestions */}
        <div>
          <p className="text-xs text-slate-400 dark:text-slate-600 mb-2">Quick suggestions:</p>
          <div className="flex flex-wrap gap-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                onClick={() => setPrompt(s)}
                className="text-xs px-2.5 py-1.5 rounded-full border border-slate-300 dark:border-gray-700 text-slate-500 dark:text-slate-500 hover:border-blue-300 dark:hover:border-blue-800 hover:text-blue-600 transition-colors"
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        {/* How it works */}
        <div className="bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 rounded-lg p-3 text-xs text-blue-700 dark:text-blue-300 space-y-1">
          <div className="font-medium mb-1">How this works:</div>
          <div>1. AI reads the current Intent Spec and your request</div>
          <div>2. AI proposes a structured <em>delta</em> (not a full spec replacement)</div>
          <div>3. Delta is applied to the Intent Spec to create a new version</div>
          <div>4. Compiler validates the new spec in real time</div>
          <div>5. You review, edit manually if needed, then Commit</div>
        </div>
      </div>

      {/* Generation history */}
      {generations && generations.length > 0 && (
        <div>
          <h3 className="text-xs font-medium text-slate-500 dark:text-slate-500 uppercase tracking-wide mb-3">Recent Proposals</h3>
          <div className="space-y-2">
            {generations.map((g) => (
              <div key={g.id} className="card p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="badge badge-gray text-xs">v{g.intent_version} → applied</span>
                      <span className="text-xs text-slate-400 dark:text-slate-600">{g.model_id}</span>
                    </div>
                    {g.prompt_summary && (
                      <p className="text-xs text-slate-600 dark:text-slate-400 mb-1">"{g.prompt_summary}"</p>
                    )}
                    {g.proposal_delta.understanding && (
                      <p className="text-xs text-slate-500 dark:text-slate-500">{g.proposal_delta.understanding}</p>
                    )}
                    {g.proposal_narrative && g.proposal_narrative.startsWith('ERROR:') && (
                      <p className="text-xs text-red-600 dark:text-red-400 mt-1">{g.proposal_narrative}</p>
                    )}
                    {g.clarification_questions && g.clarification_questions.length > 0 && (
                      <div className="mt-2 text-xs text-amber-600 dark:text-amber-400">
                        <span className="font-medium">AI questions: </span>
                        {g.clarification_questions.join(' · ')}
                      </div>
                    )}
                  </div>
                  <span className="text-xs text-slate-400 dark:text-slate-600 shrink-0">
                    {new Date(g.created_at).toLocaleTimeString()}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Readiness Panel ───────────────────────────────────────────────────────────

function ReadinessPanel({ report, intent }: { report: ReadinessReport | undefined; intent: BlueprintIntent | undefined }) {
  if (!report) return <div className="p-8 text-center"><Spinner /></div>;

  const { summary, errors, warnings, per_object, can_compile } = report;

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      {/* Summary banner */}
      <div className={`card p-4 border-2 ${can_compile ? 'border-green-200 dark:border-green-900 bg-green-50/50 dark:bg-green-950/20' : 'border-red-200 dark:border-red-900 bg-red-50/50 dark:bg-red-950/20'}`}>
        <div className="flex items-center gap-3">
          <span className="text-2xl">{can_compile ? '✅' : '❌'}</span>
          <div>
            <div className={`font-semibold ${can_compile ? 'text-green-700 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}>
              {can_compile ? 'Ready to compile' : `${errors.length} error${errors.length !== 1 ? 's' : ''} must be fixed`}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5">
              {warnings.length > 0 ? `${warnings.length} warning${warnings.length !== 1 ? 's' : ''}` : 'No warnings'}
              {' · '}Intent v{intent?.version}
            </div>
          </div>
        </div>
      </div>

      {/* Spec summary */}
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
        {[
          ['Objects', summary.total_objects],
          ['States', summary.total_states],
          ['Terminal', summary.terminal_states],
          ['Transitions', summary.total_transitions],
          ['Initiations', summary.initiation_transitions],
          ['Worksteps', summary.total_worksteps],
        ].map(([label, value]) => (
          <div key={label as string} className="card p-3 text-center">
            <div className="text-xl font-bold text-slate-700 dark:text-slate-300">{value}</div>
            <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5">{label}</div>
          </div>
        ))}
      </div>

      {/* Global errors */}
      {errors.filter((e) => !e.path.startsWith('objects[')).length > 0 && (
        <div className="card p-4">
          <h3 className="text-sm font-medium text-red-600 dark:text-red-400 mb-3">Global Errors</h3>
          <div className="space-y-2">
            {errors.filter((e) => !e.path.startsWith('objects[')).map((e, i) => (
              <div key={i} className="flex gap-2 text-xs">
                <span className="text-red-500 shrink-0">✕</span>
                <span className="text-slate-700 dark:text-slate-300">{e.message}</span>
                <span className="text-slate-400 dark:text-slate-600 font-mono ml-auto">{e.path}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Per-object analysis */}
      {per_object.map((obj) => (
        <div key={obj.code} className="card overflow-hidden">
          <div className={`px-4 py-3 flex items-center gap-3 border-b border-slate-200 dark:border-gray-800 ${obj.errors.length > 0 ? 'bg-red-50/50 dark:bg-red-950/20' : 'bg-green-50/30 dark:bg-green-950/10'}`}>
            <span className={`font-medium text-sm ${obj.errors.length > 0 ? 'text-red-700 dark:text-red-300' : 'text-green-700 dark:text-green-300'}`}>
              {obj.errors.length > 0 ? '✕' : '✓'} {obj.title}
            </span>
            <span className="text-xs font-mono text-slate-400 dark:text-slate-600">{obj.code}</span>
            <div className="ml-auto flex gap-2">
              {obj.errors.length > 0 && <span className="badge badge-red text-xs">{obj.errors.length} errors</span>}
              {obj.warnings.length > 0 && <span className="badge badge-yellow text-xs">{obj.warnings.length} warnings</span>}
            </div>
          </div>
          <div className="p-4 space-y-3">
            {/* Reachability */}
            <div className="flex gap-6 text-xs">
              <div>
                <span className="text-slate-500 dark:text-slate-500 font-medium">Reachable: </span>
                <span className="text-green-600">{obj.reachable_states.join(', ') || 'none'}</span>
              </div>
              {obj.unreachable_states.length > 0 && (
                <div>
                  <span className="text-slate-500 dark:text-slate-500 font-medium">Unreachable: </span>
                  <span className="text-amber-600">{obj.unreachable_states.join(', ')}</span>
                </div>
              )}
            </div>

            {/* Errors */}
            {obj.errors.map((e, i) => (
              <div key={i} className="flex gap-2 text-xs bg-red-50 dark:bg-red-950/30 rounded p-2">
                <span className="text-red-500 shrink-0">✕</span>
                <span className="text-red-700 dark:text-red-300">{e.message}</span>
                <span className="text-slate-400 dark:text-slate-600 font-mono ml-auto text-[10px]">{e.path}</span>
              </div>
            ))}

            {/* Warnings */}
            {obj.warnings.map((w, i) => (
              <div key={i} className="flex gap-2 text-xs bg-amber-50 dark:bg-amber-950/30 rounded p-2">
                <span className="text-amber-500 shrink-0">⚠</span>
                <span className="text-amber-700 dark:text-amber-300">{w.message}</span>
                <span className="text-slate-400 dark:text-slate-600 font-mono ml-auto text-[10px]">{w.path}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Commits Panel ─────────────────────────────────────────────────────────────

function CommitsPanel({ commits, sessionId }: { commits: BlueprintCommit[] | undefined; sessionId: string }) {
  return (
    <div className="p-6 max-w-4xl mx-auto space-y-4">
      <div>
        <h2 className="font-semibold text-slate-700 dark:text-slate-300">Commits</h2>
        <p className="text-xs text-slate-500 dark:text-slate-500 mt-0.5">
          Each commit compiles the intent spec and writes deterministic dictionary drafts.
          Commits are idempotent — same fingerprint will be rejected.
        </p>
      </div>

      {(!commits || commits.length === 0) && (
        <div className="card p-8 text-center">
          <div className="text-3xl mb-2">📦</div>
          <p className="text-slate-500 dark:text-slate-500 text-sm">No commits yet.</p>
          <p className="text-xs text-slate-400 dark:text-slate-600 mt-1">
            When the intent spec compiles cleanly, click Commit to write dictionary drafts.
          </p>
        </div>
      )}

      {commits?.map((c) => (
        <div key={c.id} className="card p-4">
          <div className="flex items-start gap-3">
            <div className="text-xl">📦</div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1 flex-wrap">
                <span className={`badge ${c.published ? 'badge-green' : 'badge-blue'}`}>
                  {c.published ? '✅ Published' : '📝 Draft'}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-500">Intent v{c.intent_version}</span>
                <span className="text-xs text-slate-400 dark:text-slate-600">{new Date(c.created_at).toLocaleString()}</span>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-500 dark:text-slate-500">Fingerprint:</span>
                <span className="font-mono text-slate-400 dark:text-slate-600 text-[10px]">{c.commit_fingerprint.slice(0, 16)}…</span>
              </div>
              {!c.published && (
                <p className="text-xs text-blue-600 dark:text-blue-400 mt-2">
                  Dictionary drafts written. Go to Dictionary Studio to review and publish.
                </p>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Shared ────────────────────────────────────────────────────────────────────

function Spinner() {
  return (
    <div className="flex justify-center py-8">
      <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
    </div>
  );
}
