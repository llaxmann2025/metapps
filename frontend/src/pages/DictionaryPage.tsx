import { useState } from 'react';
import AppLayout from '../components/layout/AppLayout';
import { useObjectTypes, useTransitions, useWorksteps } from '../hooks/useApi';
import { api, extractError } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import LlmDraftPanel from '../components/dictionary/LlmDraftPanel';
import type { ObjectType, Transition, Workstep } from '../types';

type SubTab = 'object-types' | 'transitions' | 'worksteps' | 'llm';

export default function DictionaryPage() {
  const [tab, setTab] = useState<SubTab>('object-types');
  const [selectedCode, setSelectedCode] = useState<string | null>(null);

  return (
    <AppLayout>
      <div className="p-6 max-w-6xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-xl font-bold text-slate-800 dark:text-slate-200">📖 Dictionary Studio</h1>
            <p className="text-sm text-slate-500 dark:text-slate-500 mt-0.5">Define object types, transitions, and worksteps</p>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex gap-1 mb-6 border-b border-slate-200 dark:border-gray-800">
          {([
            ['object-types', '📦 Object Types'],
            ['transitions', '↔️ Transitions'],
            ['worksteps', '🔧 Worksteps'],
            ['llm', '🤖 AI Draft'],
          ] as [SubTab, string][]).map(([t, label]) => (
            <button key={t} onClick={() => setTab(t)}
              className={`px-4 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px ${tab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-500'}`}>
              {label}
            </button>
          ))}
        </div>

        {tab === 'object-types' && <ObjectTypesTab onSelect={setSelectedCode} selected={selectedCode} />}
        {tab === 'transitions' && <TransitionsTab filterCode={selectedCode} />}
        {tab === 'worksteps' && <WorkstepsTab filterCode={selectedCode} />}
        {tab === 'llm' && <LlmDraftPanel />}
      </div>
    </AppLayout>
  );
}

function ObjectTypesTab({ onSelect, selected }: { onSelect: (c: string | null) => void; selected: string | null }) {
  const { data: types, isLoading } = useObjectTypes();
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newTerminal, setNewTerminal] = useState('completed,cancelled');

  const handleCreate = async () => {
    try {
      await api.post('/api/v1/dictionary/object-types', {
        code: newCode, name: newName,
        terminal_states: newTerminal.split(',').map((s) => s.trim()).filter(Boolean),
      });
      qc.invalidateQueries({ queryKey: ['dictionary'] });
      setShowCreate(false); setNewCode(''); setNewName('');
      toast.success('Object type created');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handlePublish = async (id: string) => {
    try {
      await api.post(`/api/v1/dictionary/object-types/${id}/publish`, {});
      qc.invalidateQueries({ queryKey: ['dictionary'] });
      toast.success('Published!');
    } catch (err) { toast.error(extractError(err)); }
  };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button onClick={() => setShowCreate(true)} className="btn-primary">+ New Object Type</button>
      </div>

      {showCreate && (
        <div className="card p-4 mb-4">
          <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-3">New Object Type</h3>
          <div className="grid grid-cols-3 gap-3">
            <div><label className="label">Code</label><input className="input font-mono" placeholder="leave_request" value={newCode} onChange={(e) => setNewCode(e.target.value)} /></div>
            <div><label className="label">Name</label><input className="input" placeholder="Leave Request" value={newName} onChange={(e) => setNewName(e.target.value)} /></div>
            <div><label className="label">Terminal States (comma-separated)</label><input className="input" placeholder="approved,rejected" value={newTerminal} onChange={(e) => setNewTerminal(e.target.value)} /></div>
          </div>
          <div className="flex gap-2 mt-3">
            <button onClick={handleCreate} className="btn-primary">Create</button>
            <button onClick={() => setShowCreate(false)} className="btn-secondary">Cancel</button>
          </div>
        </div>
      )}

      <div className="space-y-2">
        {types?.map((ot) => (
          <div key={ot.id} className={`card p-4 cursor-pointer transition-colors ${selected === ot.code ? 'border-blue-300' : 'hover:border-slate-300'}`} onClick={() => onSelect(selected === ot.code ? null : ot.code)}>
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-600">{ot.name}</span>
                  <span className="font-mono text-xs text-slate-500 dark:text-slate-500">{ot.code}</span>
                  {ot.is_active && <span className="badge badge-green text-xs">v{ot.version} active</span>}
                  {!ot.is_active && <span className="badge badge-yellow text-xs">draft</span>}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-500 mt-1">
                  Terminal: {ot.terminal_states.join(', ')}
                </div>
              </div>
              {!ot.is_active && (
                <button onClick={(e) => { e.stopPropagation(); handlePublish(ot.id); }} className="btn-primary text-xs px-3 py-1.5">
                  Publish
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function TransitionsTab({ filterCode }: { filterCode: string | null }) {
  const { data: transitions, isLoading } = useTransitions(filterCode ?? undefined);
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.post('/api/v1/dictionary/transitions', {
        object_type_code: fd.get('code'),
        transition_key: fd.get('key'),
        name: fd.get('name'),
        from_states: String(fd.get('from') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
        to_state: fd.get('to'),
        is_initiation: fd.get('is_initiation') === 'on',
        allowed_roles: String(fd.get('roles') ?? 'member').split(',').map((s) => s.trim()),
      });
      qc.invalidateQueries({ queryKey: ['dictionary'] });
      setShowCreate(false);
      toast.success('Transition created');
    } catch (err) { toast.error(extractError(err)); }
  };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button onClick={() => setShowCreate(true)} className="btn-primary">+ New Transition</button>
      </div>

      {showCreate && (
        <form onSubmit={handleCreate} className="card p-4 mb-4 grid grid-cols-3 gap-3">
          <div><label className="label">Object Type Code</label><input name="code" className="input font-mono" defaultValue={filterCode ?? ''} required /></div>
          <div><label className="label">Transition Key</label><input name="key" className="input font-mono" placeholder="submit_for_review" required /></div>
          <div><label className="label">Name</label><input name="name" className="input" placeholder="Submit for Review" required /></div>
          <div><label className="label">From States (comma)</label><input name="from" className="input" placeholder="draft,returned" /></div>
          <div><label className="label">To State</label><input name="to" className="input" placeholder="under_review" required /></div>
          <div><label className="label">Allowed Roles (comma)</label><input name="roles" className="input" placeholder="member,tenant_admin" defaultValue="member" /></div>
          <div className="flex items-center gap-2 pt-5">
            <input type="checkbox" name="is_initiation" id="is_init" />
            <label htmlFor="is_init" className="text-sm text-slate-500 dark:text-slate-500">Is Initiation</label>
          </div>
          <div className="col-span-3 flex gap-2 mt-1">
            <button type="submit" className="btn-primary">Create</button>
            <button type="button" onClick={() => setShowCreate(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      <div className="space-y-2">
        {transitions?.map((t) => (
          <TransitionRow key={t.id} transition={t} />
        ))}
      </div>
    </div>
  );
}

function TransitionRow({ transition: t }: { transition: Transition }) {
  return (
    <div className="card p-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className={`w-2 h-2 rounded-full ${t.is_active ? 'bg-green-500' : 'bg-yellow-500'}`} />
          <span className="font-mono text-sm text-slate-700 dark:text-slate-600">{t.transition_key}</span>
          <span className="text-slate-500 dark:text-slate-500 text-sm">{t.name}</span>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-500">
          {t.is_initiation && <span className="badge badge-blue">initiation</span>}
          {t.is_reopen && <span className="badge badge-yellow">reopen</span>}
        </div>
      </div>
      <div className="mt-1 text-xs text-slate-500 dark:text-slate-500 ml-5">
        {t.from_states.length > 0 ? t.from_states.join(', ') : '∅'} → <span className="text-green-600 dark:text-green-400">{t.to_state}</span>
        <span className="ml-3">Roles: {t.allowed_roles.join(', ') || 'any'}</span>
        <span className="ml-3">{t.payload_fields.length} field(s)</span>
      </div>
    </div>
  );
}

function WorkstepsTab({ filterCode }: { filterCode: string | null }) {
  const { data: worksteps, isLoading } = useWorksteps(filterCode ?? undefined);
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.post('/api/v1/dictionary/worksteps', {
        object_type_code: fd.get('code'),
        workstep_code: fd.get('key'),
        name: fd.get('name'),
        workstep_type: fd.get('type'),
        transition_keys: String(fd.get('transitions') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
        allowed_roles: String(fd.get('roles') ?? 'member').split(',').map((s) => s.trim()),
      });
      qc.invalidateQueries({ queryKey: ['dictionary'] });
      setShowCreate(false);
      toast.success('Workstep created');
    } catch (err) { toast.error(extractError(err)); }
  };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button onClick={() => setShowCreate(true)} className="btn-primary">+ New Workstep</button>
      </div>

      {showCreate && (
        <form onSubmit={handleCreate} className="card p-4 mb-4 grid grid-cols-3 gap-3">
          <div><label className="label">Object Type Code</label><input name="code" className="input font-mono" defaultValue={filterCode ?? ''} required /></div>
          <div><label className="label">Workstep Code</label><input name="key" className="input font-mono" placeholder="submit_request" required /></div>
          <div><label className="label">Name</label><input name="name" className="input" required /></div>
          <div><label className="label">Type</label>
            <select name="type" className="input">
              <option value="initiate">Initiate</option>
              <option value="operate">Operate</option>
              <option value="review">Review</option>
            </select>
          </div>
          <div><label className="label">Transitions (comma)</label><input name="transitions" className="input font-mono" /></div>
          <div><label className="label">Allowed Roles</label><input name="roles" className="input" defaultValue="member" /></div>
          <div className="col-span-3 flex gap-2">
            <button type="submit" className="btn-primary">Create</button>
            <button type="button" onClick={() => setShowCreate(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      <div className="space-y-2">
        {worksteps?.map((ws) => (
          <div key={ws.id} className="card p-3">
            <div className="flex items-center gap-3">
              <span className={`text-xs px-2 py-0.5 rounded border ${ws.workstep_type === 'initiate' ? 'border-blue-300 text-blue-600' : ws.workstep_type === 'operate' ? 'border-green-300 text-green-600' : 'border-slate-300 text-slate-400'}`}>{ws.workstep_type}</span>
              <span className="font-mono text-sm text-slate-700 dark:text-slate-600">{ws.workstep_code}</span>
              <span className="text-slate-400 dark:text-slate-600 text-sm">{ws.name}</span>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-500 mt-1 ml-1">
              Transitions: {ws.transition_keys.join(', ') || '—'} | Roles: {ws.allowed_roles.join(', ') || 'any'}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Spinner() {
  return <div className="flex justify-center py-10"><div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" /></div>;
}
