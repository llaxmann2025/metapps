import { useState } from 'react';
import AppLayout from '../components/layout/AppLayout';
import { useGet } from '../hooks/useApi';
import { api, extractError } from '../lib/api';
import toast from 'react-hot-toast';

type Tab = 'requests' | 'pii-registry' | 'retention' | 'consent-log' | 'erasure-log';

type Dsr = {
  id: string; subject_email: string; request_type: string; status: string;
  notes: string | null; created_at: string; completed_at: string | null; rejection_reason: string | null;
};
type PiiField = {
  id: string; object_type_code: string; field_key: string;
  pii_category: string; erasure_strategy: string; retention_days: number | null;
};
type RetentionPolicy = {
  id: string; object_type_code: string; retain_days: number; action: string; is_active: boolean;
};
type ConsentEntry = {
  id: string; subject_email: string; consent_type: string; granted: boolean; legal_basis: string;
  dpa_version: string | null; consented_at: string;
};
type ErasureEntry = {
  id: string; subject_email: string; records_affected: number; fields_redacted: string[];
  performed_by_name: string; performed_at: string;
};

const DSR_TYPES = ['access', 'erasure', 'portability', 'rectification', 'restriction', 'objection'];
const DSR_STATUS_COLORS: Record<string, string> = {
  open: 'badge-blue', in_progress: 'badge-yellow', completed: 'badge-green',
  rejected: 'badge-red', withdrawn: 'badge-gray',
};
const PII_CATEGORIES = ['name', 'email', 'phone', 'address', 'id_number', 'health', 'financial', 'biometric', 'location', 'other'];
const ERASURE_STRATEGIES = ['redact', 'hash', 'delete', 'pseudonymise'];
const LEGAL_BASES = ['consent', 'contract', 'legal_obligation', 'vital_interests', 'public_task', 'legitimate_interests'];

export default function GdprPage() {
  const [tab, setTab] = useState<Tab>('requests');

  return (
    <AppLayout>
      <div className="p-6 max-w-6xl mx-auto">
        <div className="mb-6">
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-200">🛡️ Privacy &amp; GDPR</h1>
          <p className="text-sm text-slate-500 dark:text-slate-500 mt-0.5">
            Data subject requests, PII field registry, retention policies, and consent management
          </p>
        </div>

        <div className="flex gap-0.5 mb-6 border-b border-slate-200 dark:border-gray-800 overflow-x-auto">
          {([
            ['requests',    '📋 Requests'],
            ['pii-registry','🔏 PII Registry'],
            ['retention',   '⏱ Retention'],
            ['consent-log', '✅ Consent Log'],
            ['erasure-log', '🗑 Erasure Log'],
          ] as [Tab, string][]).map(([t, label]) => (
            <button key={t} onClick={() => setTab(t)}
              className={`px-4 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px whitespace-nowrap ${
                tab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-500'
              }`}>
              {label}
            </button>
          ))}
        </div>

        {tab === 'requests'    && <RequestsTab />}
        {tab === 'pii-registry'&& <PiiRegistryTab />}
        {tab === 'retention'   && <RetentionTab />}
        {tab === 'consent-log' && <ConsentLogTab />}
        {tab === 'erasure-log' && <ErasureLogTab />}
      </div>
    </AppLayout>
  );
}

// ── Data Subject Requests Tab ────────────────────────────────────────────────

function RequestsTab() {
  const { data: requests, refetch, isLoading } = useGet<Dsr[]>(['gdpr-requests'], '/api/v1/gdpr/requests');
  const [showCreate, setShowCreate] = useState(false);
  const [actionDsr, setActionDsr] = useState<Dsr | null>(null);

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.post('/api/v1/gdpr/requests', {
        subject_email: fd.get('email'),
        request_type: fd.get('type'),
        notes: fd.get('notes') || undefined,
      });
      refetch();
      setShowCreate(false);
      toast.success('DSR created');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleStatusUpdate = async (dsr: Dsr, status: string, opts?: { rejection_reason?: string }) => {
    try {
      await api.patch(`/api/v1/gdpr/requests/${dsr.id}`, { status, ...opts });
      refetch();
      setActionDsr(null);
      toast.success(`DSR marked as ${status}`);
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleExport = async (dsr: Dsr) => {
    try {
      const r = await api.post(`/api/v1/gdpr/requests/${dsr.id}/export`, {}, { responseType: 'blob' });
      const url = URL.createObjectURL(r.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `data-export-${dsr.subject_email}-${dsr.id.slice(0, 8)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Export downloaded');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleErase = async (dsr: Dsr) => {
    if (!confirm(`⚠️ IRREVERSIBLE: This will permanently anonymise all personal data for ${dsr.subject_email}. Are you sure?`)) return;
    try {
      const r = await api.post(`/api/v1/gdpr/requests/${dsr.id}/erase`, {});
      refetch();
      toast.success(`Erasure complete — ${r.data.data.records_affected} records anonymised`);
    } catch (err) { toast.error(extractError(err)); }
  };

  const DEADLINE_DAYS = 30; // GDPR Art. 12: respond within 30 days

  return (
    <div>
      {/* Compliance banner */}
      <div className="bg-blue-950/30 border border-blue-900/40 rounded-lg p-3 mb-4 text-xs text-blue-300/70">
        <span className="font-medium text-blue-300">GDPR Art. 12</span> — Respond to data subject requests within{' '}
        <span className="text-blue-300">30 calendar days</span> of receipt. Complex requests may be extended by 2 months with notification.
      </div>

      <div className="flex justify-end mb-4">
        <button onClick={() => setShowCreate(!showCreate)} className="btn-primary">+ New Request</button>
      </div>

      {showCreate && (
        <form onSubmit={handleCreate} className="card p-4 mb-4">
          <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-3">Register Data Subject Request</h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Subject Email</label>
              <input name="email" type="email" className="input" placeholder="person@example.com" required />
            </div>
            <div>
              <label className="label">Request Type</label>
              <select name="type" className="input" required>
                {DSR_TYPES.map((t) => (
                  <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)} (Art. {dsrArticle(t)})</option>
                ))}
              </select>
            </div>
            <div className="col-span-2">
              <label className="label">Notes <span className="text-slate-500 dark:text-slate-500 font-normal text-xs">(optional)</span></label>
              <textarea name="notes" className="input resize-none h-16" placeholder="Channel of receipt, any special circumstances…" />
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Register</button>
            <button type="button" onClick={() => setShowCreate(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      {isLoading ? <Spinner /> : (
        <div className="space-y-2">
          {requests?.map((dsr) => {
            const daysSince = Math.floor((Date.now() - new Date(dsr.created_at).getTime()) / 86_400_000);
            const overdue = daysSince > DEADLINE_DAYS && !['completed', 'rejected', 'withdrawn'].includes(dsr.status);

            return (
              <div key={dsr.id} className={`card p-4 ${overdue ? 'border-red-200' : ''}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`badge ${DSR_STATUS_COLORS[dsr.status]}`}>{dsr.status.replace('_', ' ')}</span>
                      <span className="badge badge-gray capitalize">{dsr.request_type}</span>
                      {overdue && <span className="badge badge-red">⚠️ OVERDUE</span>}
                      <span className="font-medium text-slate-700 dark:text-slate-600">{dsr.subject_email}</span>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5">
                      {new Date(dsr.created_at).toLocaleDateString()} · Day {daysSince}/{DEADLINE_DAYS}
                      {dsr.notes && <span className="ml-2 italic">{dsr.notes}</span>}
                    </div>
                    {dsr.rejection_reason && (
                      <div className="text-xs text-red-600 dark:text-red-400 mt-1">Rejected: {dsr.rejection_reason}</div>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-2 shrink-0">
                    {/* Actions depending on type and status */}
                    {dsr.status !== 'completed' && dsr.status !== 'rejected' && dsr.status !== 'withdrawn' && (
                      <>
                        {dsr.request_type === 'access' || dsr.request_type === 'portability' ? (
                          <button onClick={() => handleExport(dsr)} className="btn-secondary text-xs px-3 py-1.5">
                            📤 Export Data
                          </button>
                        ) : null}
                        {dsr.request_type === 'erasure' && (
                          <button onClick={() => handleErase(dsr)} className="btn-danger text-xs px-3 py-1.5">
                            🗑 Execute Erasure
                          </button>
                        )}
                        {dsr.status === 'open' && (
                          <button onClick={() => handleStatusUpdate(dsr, 'in_progress')} className="btn-secondary text-xs px-3 py-1.5">
                            Start
                          </button>
                        )}
                        <button onClick={() => handleStatusUpdate(dsr, 'completed')} className="btn-primary text-xs px-3 py-1.5">
                          ✓ Complete
                        </button>
                        <button onClick={() => setActionDsr(dsr)} className="btn-secondary text-xs px-3 py-1.5">
                          Reject
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Rejection dialog */}
                {actionDsr?.id === dsr.id && (
                  <div className="mt-3 pt-3 border-t border-slate-200 dark:border-gray-800">
                    <label className="label">Rejection Reason (required)</label>
                    <RejectForm
                      onSubmit={(reason) => handleStatusUpdate(dsr, 'rejected', { rejection_reason: reason })}
                      onCancel={() => setActionDsr(null)}
                    />
                  </div>
                )}
              </div>
            );
          })}
          {!requests?.length && (
            <div className="text-center py-10 text-slate-400 dark:text-slate-600 text-sm">No data subject requests recorded</div>
          )}
        </div>
      )}
    </div>
  );
}

function RejectForm({ onSubmit, onCancel }: { onSubmit: (reason: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('');
  return (
    <div className="flex gap-2">
      <input value={reason} onChange={(e) => setReason(e.target.value)} className="input flex-1 text-sm" placeholder="E.g.: Request is manifestly unfounded (Art. 12.5)" />
      <button onClick={() => { if (reason.trim()) onSubmit(reason); }} disabled={!reason.trim()} className="btn-danger text-sm px-3">Reject</button>
      <button onClick={onCancel} className="btn-secondary text-sm px-3">Cancel</button>
    </div>
  );
}

// ── PII Field Registry Tab ────────────────────────────────────────────────────

function PiiRegistryTab() {
  const { data: fields, refetch, isLoading } = useGet<PiiField[]>(['pii-fields'], '/api/v1/gdpr/pii-fields');
  const [showAdd, setShowAdd] = useState(false);

  const handleAdd = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.put('/api/v1/gdpr/pii-fields', {
        object_type_code: fd.get('object_type_code'),
        field_key: fd.get('field_key'),
        pii_category: fd.get('pii_category'),
        erasure_strategy: fd.get('erasure_strategy'),
        retention_days: fd.get('retention_days') ? parseInt(fd.get('retention_days') as string) : undefined,
      });
      refetch();
      setShowAdd(false);
      (e.target as HTMLFormElement).reset();
      toast.success('PII field registered');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Remove this PII field entry?')) return;
    try {
      await api.delete(`/api/v1/gdpr/pii-fields/${id}`);
      refetch();
      toast.success('Removed');
    } catch (err) { toast.error(extractError(err)); }
  };

  // Group by object type
  const grouped: Record<string, PiiField[]> = {};
  fields?.forEach((f) => {
    (grouped[f.object_type_code] ??= []).push(f);
  });

  return (
    <div>
      <div className="bg-yellow-950/30 border border-yellow-900/40 rounded-lg p-3 mb-4 text-xs text-yellow-300/70">
        <span className="font-medium text-yellow-300">Data Mapping</span> — Register which payload fields across object types contain personal data.
        This registry drives automated erasure when processing right-to-erasure requests.
      </div>

      <div className="flex justify-end mb-4">
        <button onClick={() => setShowAdd(!showAdd)} className="btn-primary">+ Register PII Field</button>
      </div>

      {showAdd && (
        <form onSubmit={handleAdd} className="card p-4 mb-4">
          <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-3">Register Personal Data Field</h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Object Type Code</label>
              <input name="object_type_code" className="input font-mono text-sm" placeholder="leave_request" required />
            </div>
            <div>
              <label className="label">Field Key</label>
              <input name="field_key" className="input font-mono text-sm" placeholder="employee_name" required />
            </div>
            <div>
              <label className="label">PII Category</label>
              <select name="pii_category" className="input" required>
                {PII_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Erasure Strategy</label>
              <select name="erasure_strategy" className="input" required>
                <option value="redact">Redact (replace with [redacted])</option>
                <option value="hash">Hash (one-way MD5)</option>
                <option value="pseudonymise">Pseudonymise ([pseudonymised])</option>
                <option value="delete">Delete (remove field entirely)</option>
              </select>
            </div>
            <div>
              <label className="label">Retention Days <span className="text-slate-500 dark:text-slate-500 text-xs">(blank = indefinite)</span></label>
              <input name="retention_days" type="number" min="1" className="input" placeholder="365" />
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Register</button>
            <button type="button" onClick={() => setShowAdd(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      {isLoading ? <Spinner /> : (
        <div className="space-y-4">
          {Object.entries(grouped).map(([objectType, typeFields]) => (
            <div key={objectType} className="card overflow-hidden">
              <div className="px-4 py-2 bg-slate-50 dark:bg-gray-950 border-b border-slate-300 dark:border-gray-700">
                <span className="font-mono text-sm text-slate-600 dark:text-slate-600">{objectType}</span>
                <span className="text-xs text-slate-500 dark:text-slate-500 ml-2">{typeFields.length} field{typeFields.length !== 1 ? 's' : ''}</span>
              </div>
              <div className="divide-y divide-gray-800">
                {typeFields.map((f) => (
                  <div key={f.id} className="flex items-center justify-between px-4 py-2.5">
                    <div className="flex items-center gap-3">
                      <code className="text-sm text-blue-700 dark:text-blue-300">{f.field_key}</code>
                      <span className="badge badge-gray text-xs">{f.pii_category}</span>
                      <span className="text-xs text-slate-500 dark:text-slate-500">
                        {f.erasure_strategy}
                        {f.retention_days ? ` · ${f.retention_days}d retention` : ' · indefinite'}
                      </span>
                    </div>
                    <button onClick={() => handleDelete(f.id)} className="text-slate-500 dark:text-slate-500 hover:text-red-600 dark:text-red-400 transition-colors text-sm">✕</button>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {!Object.keys(grouped).length && (
            <div className="text-center py-10 text-slate-400 dark:text-slate-600 text-sm">
              No PII fields registered. Add fields to enable automated erasure.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Retention Policies Tab ────────────────────────────────────────────────────

function RetentionTab() {
  const { data: policies, refetch, isLoading } = useGet<RetentionPolicy[]>(['retention-policies'], '/api/v1/gdpr/retention-policies');
  const [showAdd, setShowAdd] = useState(false);

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.put('/api/v1/gdpr/retention-policies', {
        object_type_code: fd.get('object_type_code'),
        retain_days: parseInt(fd.get('retain_days') as string),
        action: fd.get('action'),
      });
      refetch();
      setShowAdd(false);
      (e.target as HTMLFormElement).reset();
      toast.success('Retention policy saved');
    } catch (err) { toast.error(extractError(err)); }
  };

  return (
    <div>
      <div className="bg-orange-950/30 border border-orange-900/40 rounded-lg p-3 mb-4 text-xs text-orange-300/70">
        <span className="font-medium text-orange-300">GDPR Art. 5(1)(e)</span> — Data should not be kept longer than necessary.
        Retention policies automatically schedule archival or anonymisation of completed objects after the specified period.
      </div>

      <div className="flex justify-end mb-4">
        <button onClick={() => setShowAdd(!showAdd)} className="btn-primary">+ Add Policy</button>
      </div>

      {showAdd && (
        <form onSubmit={handleSave} className="card p-4 mb-4">
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="label">Object Type Code</label>
              <input name="object_type_code" className="input font-mono text-sm" placeholder="leave_request" required />
            </div>
            <div>
              <label className="label">Retain for (days after completion)</label>
              <input name="retain_days" type="number" min="1" className="input" placeholder="2555" required />
              <p className="text-xs text-slate-400 dark:text-slate-600 mt-1">2555 = 7 years (common for HR/Finance)</p>
            </div>
            <div>
              <label className="label">Action after retention</label>
              <select name="action" className="input" required>
                <option value="archive">Archive (read-only, not deleted)</option>
                <option value="anonymise">Anonymise (remove PII)</option>
                <option value="delete">Delete (permanent)</option>
              </select>
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Save Policy</button>
            <button type="button" onClick={() => setShowAdd(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      {isLoading ? <Spinner /> : (
        <div className="space-y-2">
          {policies?.map((p) => (
            <div key={p.id} className="card p-4 flex items-center justify-between">
              <div>
                <code className="text-sm text-slate-600 dark:text-slate-600">{p.object_type_code}</code>
                <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5">
                  Retain {p.retain_days} days after completion → then{' '}
                  <span className={p.action === 'delete' ? 'text-red-600' : p.action === 'anonymise' ? 'text-amber-600' : 'text-slate-500'}>
                    {p.action}
                  </span>
                  {!p.is_active && <span className="ml-2 badge badge-gray">inactive</span>}
                </div>
              </div>
              <div className="flex gap-2">
                <span className="text-xs text-slate-400 dark:text-slate-600">
                  ~{Math.round(p.retain_days / 365 * 10) / 10} years
                </span>
              </div>
            </div>
          ))}
          {!policies?.length && (
            <div className="text-center py-10 text-slate-400 dark:text-slate-600 text-sm">No retention policies configured</div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Consent Log Tab ───────────────────────────────────────────────────────────

function ConsentLogTab() {
  const [emailFilter, setEmailFilter] = useState('');
  const { data: entries, isLoading } = useGet<ConsentEntry[]>(
    ['consent-log', emailFilter],
    emailFilter ? `/api/v1/gdpr/consent-log?subject_email=${encodeURIComponent(emailFilter)}` : '/api/v1/gdpr/consent-log'
  );

  return (
    <div>
      <div className="flex items-center gap-3 mb-4">
        <input
          value={emailFilter}
          onChange={(e) => setEmailFilter(e.target.value)}
          className="input max-w-xs"
          placeholder="Filter by email…"
        />
        <span className="text-xs text-slate-500 dark:text-slate-500">{entries?.length ?? 0} records</span>
      </div>

      {isLoading ? <Spinner /> : (
        <div className="space-y-2">
          {entries?.map((e) => (
            <div key={e.id} className="card p-3 flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className={`badge ${e.granted ? 'badge-green' : 'badge-red'}`}>
                    {e.granted ? '✓ Granted' : '✗ Withdrawn'}
                  </span>
                  <span className="text-sm text-slate-700 dark:text-slate-600">{e.consent_type}</span>
                  <span className="text-xs text-slate-500 dark:text-slate-500">{e.subject_email}</span>
                </div>
                <div className="text-xs text-slate-400 dark:text-slate-600 mt-0.5">
                  Legal basis: {e.legal_basis}
                  {e.dpa_version && ` · DPA v${e.dpa_version}`}
                  {' · '}{new Date(e.consented_at).toLocaleString()}
                </div>
              </div>
            </div>
          ))}
          {!entries?.length && (
            <div className="text-center py-10 text-slate-400 dark:text-slate-600 text-sm">No consent records{emailFilter ? ' for this email' : ''}</div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Erasure Log Tab ───────────────────────────────────────────────────────────

function ErasureLogTab() {
  const { data: entries, isLoading } = useGet<ErasureEntry[]>(['erasure-log'], '/api/v1/gdpr/erasure-log');

  return (
    <div>
      {isLoading ? <Spinner /> : (
        <div className="space-y-2">
          {entries?.map((e) => (
            <div key={e.id} className="card p-4">
              <div className="flex items-start justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="badge badge-red">🗑 Erasure</span>
                    <span className="text-sm font-medium text-slate-700 dark:text-slate-600">{e.subject_email}</span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5">
                    {e.records_affected} records affected · by {e.performed_by_name}
                    {' · '}{new Date(e.performed_at).toLocaleString()}
                  </div>
                  {e.fields_redacted.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {e.fields_redacted.map((f) => (
                        <span key={f} className="text-xs px-2 py-0.5 rounded bg-red-50 dark:bg-red-950 border border-red-900 text-red-600 dark:text-red-400 font-mono">
                          {f}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
          {!entries?.length && (
            <div className="text-center py-10 text-slate-400 dark:text-slate-600 text-sm">No erasure operations recorded</div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function dsrArticle(type: string): string {
  const map: Record<string, string> = {
    access: '15', erasure: '17', portability: '20',
    rectification: '16', restriction: '18', objection: '21',
  };
  return map[type] ?? '—';
}

function Spinner() {
  return (
    <div className="flex justify-center py-10">
      <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
    </div>
  );
}
