import { useState } from 'react';
import AppLayout from '../components/layout/AppLayout';
import { useGet } from '../hooks/useApi';
import { api, extractError } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import type { Tenant, User } from '../types';

type Tab = 'tenants' | 'users' | 'setup';

export default function GlobalAdminPage() {
  const [tab, setTab] = useState<Tab>('tenants');

  return (
    <AppLayout>
      <div className="p-6 max-w-6xl mx-auto">
        <div className="mb-6">
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-200">🌐 Platform Administration</h1>
          <p className="text-sm text-slate-500 dark:text-slate-500 mt-0.5">Manage tenants, global users, and platform settings</p>
        </div>

        <div className="flex gap-1 mb-6 border-b border-slate-200 dark:border-gray-800">
          {([['tenants', '🏢 Tenants'], ['users', '👤 Global Users'], ['setup', '⚙️ Platform Settings']] as [Tab, string][]).map(([t, label]) => (
            <button key={t} onClick={() => setTab(t)}
              className={`px-4 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px ${tab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-500'}`}>
              {label}
            </button>
          ))}
        </div>

        {tab === 'tenants' && <TenantsTab />}
        {tab === 'users' && <GlobalUsersTab />}
        {tab === 'setup' && <PlatformSettingsTab />}
      </div>
    </AppLayout>
  );
}

// ── Tenants Tab ───────────────────────────────────────────────────────────────

function TenantsTab() {
  const { data: tenants, isLoading } = useGet<Tenant[]>(['tenants'], '/api/v1/tenants');
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [tenantUsers, setTenantUsers] = useState<Record<string, unknown[]>>({});

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.post('/api/v1/tenants', { slug: fd.get('slug'), name: fd.get('name') });
      qc.invalidateQueries({ queryKey: ['tenants'] });
      setShowCreate(false);
      (e.target as HTMLFormElement).reset();
      toast.success('Tenant created');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleEdit = async (id: string, e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.patch(`/api/v1/tenants/${id}`, { name: fd.get('name') });
      qc.invalidateQueries({ queryKey: ['tenants'] });
      setEditingId(null);
      toast.success('Tenant updated');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleSuspend = async (id: string, name: string) => {
    if (!confirm(`Toggle suspension for "${name}"?`)) return;
    try {
      const r = await api.post(`/api/v1/tenants/${id}/suspend`, {});
      qc.invalidateQueries({ queryKey: ['tenants'] });
      toast.success(r.data.data.message);
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleAddAdmin = async (tenantId: string, e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.post(`/api/v1/tenants/${tenantId}/admins`, {
        email: fd.get('email'), display_name: fd.get('name'), password: fd.get('password') || undefined,
      });
      toast.success('Tenant admin created');
      (e.target as HTMLFormElement).reset();
    } catch (err) { toast.error(extractError(err)); }
  };

  const loadUsers = async (tenantId: string) => {
    if (expandedId === tenantId) { setExpandedId(null); return; }
    try {
      const r = await api.get(`/api/v1/tenants/${tenantId}/users`);
      setTenantUsers((prev) => ({ ...prev, [tenantId]: r.data.data }));
      setExpandedId(tenantId);
    } catch (err) { toast.error(extractError(err)); }
  };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button onClick={() => setShowCreate(!showCreate)} className="btn-primary">+ New Tenant</button>
      </div>

      {showCreate && (
        <form onSubmit={handleCreate} className="card p-4 mb-4">
          <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-3">Create Tenant</h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Slug <span className="text-slate-500 dark:text-slate-500 text-xs">(lowercase, hyphens only)</span></label>
              <input name="slug" className="input font-mono" placeholder="acme-corp" pattern="[a-z0-9-]+" required />
            </div>
            <div>
              <label className="label">Display Name</label>
              <input name="name" className="input" placeholder="Acme Corporation" required />
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Create</button>
            <button type="button" onClick={() => setShowCreate(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      <div className="space-y-3">
        {tenants?.map((t) => (
          <div key={t.id} className="card">
            <div className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  {editingId === t.id ? (
                    <form onSubmit={(e) => handleEdit(t.id, e)} className="flex gap-2 items-center">
                      <input name="name" defaultValue={t.name} className="input flex-1" required autoFocus />
                      <button type="submit" className="btn-primary text-sm px-3 py-1.5">Save</button>
                      <button type="button" onClick={() => setEditingId(null)} className="btn-secondary text-sm px-3 py-1.5">Cancel</button>
                    </form>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-slate-700 dark:text-slate-600">{t.name}</span>
                        <span className="font-mono text-xs text-slate-500 dark:text-slate-500 bg-slate-100 dark:bg-gray-800 px-2 py-0.5 rounded">{t.slug}</span>
                        <span className={`badge ${t.is_active ? 'badge-green' : 'badge-red'}`}>
                          {t.is_active ? '● active' : '● suspended'}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 dark:text-slate-600 font-mono mt-0.5 flex items-center gap-2">
                        {t.id}
                        <button
                          onClick={() => { navigator.clipboard.writeText(t.id); toast.success('Tenant ID copied'); }}
                          className="text-slate-500 dark:text-slate-500 hover:text-blue-600 dark:text-blue-400 transition-colors text-xs"
                          title="Copy Tenant ID to clipboard"
                        >
                          📋
                        </button>
                      </div>
                    </>
                  )}
                </div>

                <div className="flex gap-2 shrink-0">
                  <button onClick={() => loadUsers(t.id)} className="btn-secondary text-xs px-3 py-1.5">
                    {expandedId === t.id ? '▲ Users' : '▼ Users'}
                  </button>
                  <button onClick={() => setEditingId(editingId === t.id ? null : t.id)} className="btn-secondary text-xs px-3 py-1.5">✏️ Edit</button>
                  <button onClick={() => handleSuspend(t.id, t.name)} className={`text-xs px-3 py-1.5 rounded border font-medium transition-colors ${t.is_active ? 'border-yellow-700 text-amber-600 bg-amber-50 hover:bg-amber-100' : 'border-green-300 text-green-600 bg-green-50 hover:bg-green-900/40'}`}>
                    {t.is_active ? '⏸ Suspend' : '▶ Activate'}
                  </button>
                </div>
              </div>

              {/* Expanded: users list + add admin */}
              {expandedId === t.id && (
                <div className="mt-4 pt-4 border-t border-slate-200 dark:border-gray-800 space-y-4">
                  <div>
                    <div className="text-xs font-medium text-slate-500 dark:text-slate-500 uppercase tracking-wide mb-2">Members ({tenantUsers[t.id]?.length ?? 0})</div>
                    <div className="space-y-1">
                      {(tenantUsers[t.id] as Array<{ id: string; display_name: string; email: string; role: string; is_active: boolean }> ?? []).map((u) => (
                        <div key={u.id} className="flex items-center justify-between py-1 px-2 rounded bg-slate-50 dark:bg-gray-950 text-sm">
                          <div>
                            <span className="text-slate-700 dark:text-slate-600">{u.display_name}</span>
                            <span className="text-slate-500 dark:text-slate-500 ml-2">{u.email}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className={`badge ${u.role === 'tenant_admin' ? 'badge-blue' : 'badge-gray'}`}>{u.role}</span>
                            {!u.is_active && <span className="badge badge-red">inactive</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="text-xs font-medium text-slate-500 dark:text-slate-500 uppercase tracking-wide mb-2">Add Tenant Admin</div>
                    <form onSubmit={(e) => handleAddAdmin(t.id, e)} className="grid grid-cols-3 gap-2">
                      <input name="email" type="email" className="input" placeholder="admin@company.com" required />
                      <input name="name" className="input" placeholder="Display Name" required />
                      <input name="password" type="password" className="input" placeholder="Temp password (optional)" />
                      <div className="col-span-3"><button type="submit" className="btn-primary text-sm">Assign Admin</button></div>
                    </form>
                  </div>
                </div>
              )}
            </div>
          </div>
        ))}

        {!tenants?.length && !isLoading && (
          <div className="text-center py-12 text-slate-400 dark:text-slate-600">No tenants yet. Create the first one above.</div>
        )}
      </div>
    </div>
  );
}

// ── Global Users Tab ──────────────────────────────────────────────────────────

function GlobalUsersTab() {
  type GlobalUser = { id: string; email: string; display_name: string; is_active: boolean; global_roles: string[]; tenant_count: number };
  const { data: users, isLoading, refetch } = useGet<GlobalUser[]>(['global-users'], '/api/v1/global/users');

  const handleToggle = async (id: string, field: 'is_active' | 'add_role' | 'remove_role', value: unknown) => {
    try {
      await api.patch(`/api/v1/global/users/${id}`, { [field]: value });
      refetch();
      toast.success('User updated');
    } catch (err) { toast.error(extractError(err)); }
  };

  if (isLoading) return <Spinner />;

  return (
    <div>
      <div className="text-xs text-slate-500 dark:text-slate-500 mb-4">{users?.length ?? 0} users on this platform</div>
      <div className="space-y-2">
        {users?.map((u) => (
          <div key={u.id} className="card p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-600">{u.display_name}</span>
                  {u.global_roles.includes('global_admin') && <span className="badge badge-blue">global admin</span>}
                  {!u.is_active && <span className="badge badge-red">inactive</span>}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-500">{u.email} · {u.tenant_count} tenant(s)</div>
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  onClick={() => handleToggle(u.id, 'is_active', !u.is_active)}
                  className={`text-xs px-3 py-1.5 rounded border font-medium transition-colors ${u.is_active ? 'border-slate-300 text-slate-500 hover:border-red-700 hover:text-red-600' : 'border-green-300 text-green-600 hover:bg-green-50'}`}>
                  {u.is_active ? 'Deactivate' : 'Activate'}
                </button>
                {u.global_roles.includes('global_admin') ? (
                  <button onClick={() => handleToggle(u.id, 'remove_role', 'global_admin')} className="btn-danger text-xs px-3 py-1.5">
                    Revoke Admin
                  </button>
                ) : (
                  <button onClick={() => handleToggle(u.id, 'add_role', 'global_admin')} className="btn-secondary text-xs px-3 py-1.5">
                    Make Admin
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Platform Settings Tab ─────────────────────────────────────────────────────

function PlatformSettingsTab() {
  return (
    <div className="space-y-6">
      <div className="card p-4">
        <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-1">Bootstrap</h3>
        <p className="text-sm text-slate-500 dark:text-slate-500 mb-3">
          The <code className="text-blue-700 dark:text-blue-300 bg-slate-100 dark:bg-gray-800 px-1 rounded">/api/v1/setup</code> endpoint creates the first global admin.
          It is only accessible when zero global admins exist, and requires no authentication.
        </p>
        <pre className="bg-slate-50 dark:bg-gray-950 p-3 rounded text-xs text-slate-500 dark:text-slate-500 overflow-auto">{`POST /api/v1/setup
Content-Type: application/json

{
  "email": "admin@company.com",
  "display_name": "Global Admin",
  "password": "StrongPassword123!"
}`}</pre>
      </div>

      <div className="card p-4">
        <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-1">Environment Variables</h3>
        <p className="text-sm text-slate-500 dark:text-slate-500 mb-3">Key platform configuration is managed through environment variables. See <code className="text-blue-700 dark:text-blue-300 bg-slate-100 dark:bg-gray-800 px-1 rounded">.env.example</code> for full documentation.</p>
        <div className="space-y-1">
          {[
            ['LLM_PROVIDER', 'anthropic | openai | azure_openai | openai_compatible'],
            ['MAILER_PROVIDER', 'console | smtp | ses | sendgrid'],
            ['JWT_SECRET', 'Min 32 chars — rotate periodically'],
            ['DATABASE_URL', 'PostgreSQL connection string with SSL'],
            ['REDIS_URL', 'Redis connection string'],
          ].map(([k, v]) => (
            <div key={k} className="flex gap-3 text-sm py-1">
              <code className="text-blue-700 dark:text-blue-300 w-40 shrink-0">{k}</code>
              <span className="text-slate-500 dark:text-slate-500">{v}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Spinner() {
  return <div className="flex justify-center py-10"><div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" /></div>;
}
