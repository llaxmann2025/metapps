import { useState } from 'react';
import AppLayout from '../components/layout/AppLayout';
import { useUsers, useTeams, useDelegations, useGet } from '../hooks/useApi';
import { api, extractError } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import type { User, Team } from '../types';

type Tab = 'users' | 'teams' | 'delegations' | 'integrations' | 'oidc' | 'templates' | 'sla-log' | 'dead-letters' | 'webhooks';

const TABS: [Tab, string][] = [
  ['users', '👤 Users'],
  ['teams', '👥 Teams'],
  ['delegations', '🔀 Delegations'],
  ['integrations', '🔌 Integrations'],
  ['oidc', '🔐 OIDC / SSO'],
  ['templates', '✉️ Email Templates'],
  ['sla-log', '⏰ SLA Breaches'],
  ['dead-letters', '⚰️ Dead Letters'],
  ['webhooks', '🪝 Webhooks'],
];

export default function AdminPage() {
  const [tab, setTab] = useState<Tab>('users');

  return (
    <AppLayout>
      <div className="p-6 max-w-6xl mx-auto">
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-200 mb-6">⚙️ Tenant Administration</h1>

        {/* Tab bar — scrollable on small screens */}
        <div className="flex gap-0.5 mb-6 border-b border-slate-200 dark:border-gray-800 overflow-x-auto">
          {TABS.map(([t, label]) => (
            <button key={t} onClick={() => setTab(t)}
              className={`px-3 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px whitespace-nowrap ${tab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-500'}`}>
              {label}
            </button>
          ))}
        </div>

        {tab === 'users' && <UsersTab />}
        {tab === 'teams' && <TeamsTab />}
        {tab === 'delegations' && <DelegationsTab />}
        {tab === 'integrations' && <IntegrationsTab />}
        {tab === 'oidc' && <OidcTab />}
        {tab === 'templates' && <TemplatesTab />}
        {tab === 'sla-log' && <SlaBreachesTab />}
        {tab === 'dead-letters' && <DeadLettersTab />}
        {tab === 'webhooks' && <WebhooksTab />}
      </div>
    </AppLayout>
  );
}

// ── Users Tab ─────────────────────────────────────────────────────────────────

function UsersTab() {
  const { data: users, refetch } = useUsers();
  const [showAdd, setShowAdd] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const qc = useQueryClient();

  const handleAdd = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.post('/api/v1/users', {
        email: fd.get('email'), display_name: fd.get('name'),
        role: fd.get('role'), password: fd.get('password') || undefined,
      });
      qc.invalidateQueries({ queryKey: ['users'] });
      setShowAdd(false);
      (e.target as HTMLFormElement).reset();
      toast.success('User added to tenant');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleEdit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingUser) return;
    const fd = new FormData(e.currentTarget);
    try {
      await api.patch(`/api/v1/users/${editingUser.id}`, {
        display_name: fd.get('name'), email: fd.get('email'),
      });
      // Also update role if changed
      const newRole = fd.get('role') as string;
      if (newRole !== editingUser.role) {
        await api.patch(`/api/v1/users/${editingUser.id}/role`, { role: newRole });
      }
      qc.invalidateQueries({ queryKey: ['users'] });
      setEditingUser(null);
      toast.success('User updated');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleToggleActive = async (u: User) => {
    try {
      await api.post(`/api/v1/users/${u.id}/deactivate`, {});
      qc.invalidateQueries({ queryKey: ['users'] });
      toast.success(`User ${u.is_active ? 'deactivated' : 'activated'}`);
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleRemove = async (u: User) => {
    if (!confirm(`Remove ${u.display_name} from this tenant?`)) return;
    try {
      await api.delete(`/api/v1/users/${u.id}`);
      qc.invalidateQueries({ queryKey: ['users'] });
      toast.success('User removed from tenant');
    } catch (err) { toast.error(extractError(err)); }
  };

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <span className="text-sm text-slate-500 dark:text-slate-500">{users?.length ?? 0} members</span>
        <button onClick={() => setShowAdd(!showAdd)} className="btn-primary">+ Add User</button>
      </div>

      {showAdd && (
        <form onSubmit={handleAdd} className="card p-4 mb-4">
          <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-3">Add User to Tenant</h3>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Email</label><input name="email" type="email" className="input" required /></div>
            <div><label className="label">Display Name</label><input name="name" className="input" required /></div>
            <div>
              <label className="label">Role</label>
              <select name="role" className="input">
                <option value="viewer">Viewer (read-only)</option>
                <option value="member">Member</option>
                <option value="tenant_admin">Tenant Admin</option>
              </select>
            </div>
            <div><label className="label">Temp Password <span className="text-slate-500 dark:text-slate-500 text-xs">(optional)</span></label><input name="password" type="password" className="input" /></div>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Add User</button>
            <button type="button" onClick={() => setShowAdd(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      {editingUser && (
        <form onSubmit={handleEdit} className="card p-4 mb-4 border-blue-300 dark:border-blue-800">
          <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-3">Edit {editingUser.display_name}</h3>
          <div className="grid grid-cols-3 gap-3">
            <div><label className="label">Display Name</label><input name="name" defaultValue={editingUser.display_name} className="input" required /></div>
            <div><label className="label">Email</label><input name="email" type="email" defaultValue={editingUser.email} className="input" required /></div>
            <div>
              <label className="label">Role</label>
              <select name="role" defaultValue={editingUser.role} className="input">
                <option value="viewer">Viewer</option>
                <option value="member">Member</option>
                <option value="tenant_admin">Tenant Admin</option>
              </select>
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Save Changes</button>
            <button type="button" onClick={() => setEditingUser(null)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      <div className="space-y-2">
        {users?.map((u) => (
          <div key={u.id} className={`card p-3 ${!u.is_active ? 'opacity-60' : ''}`}>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-slate-700 dark:text-slate-600">{u.display_name}</span>
                  <span className={`badge ${u.role === 'tenant_admin' ? 'badge-blue' : u.role === 'member' ? 'badge-green' : 'badge-gray'}`}>{u.role}</span>
                  {!u.is_active && <span className="badge badge-red">inactive</span>}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5">{u.email}</div>
              </div>
              <div className="flex gap-2 shrink-0">
                <button onClick={() => setEditingUser(editingUser?.id === u.id ? null : u)} className="btn-secondary text-xs px-2 py-1">✏️</button>
                <button onClick={() => handleToggleActive(u)} className={`text-xs px-2 py-1 rounded border font-medium transition-colors ${u.is_active ? 'border-slate-300 text-slate-500 hover:border-yellow-700 hover:text-amber-600' : 'border-green-300 text-green-600'}`}>
                  {u.is_active ? '⏸' : '▶'}
                </button>
                <button onClick={() => handleRemove(u)} className="text-xs px-2 py-1 rounded border border-slate-300 dark:border-gray-700 text-slate-500 dark:text-slate-500 hover:border-red-700 hover:text-red-600 dark:text-red-400 transition-colors">✕</button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Teams Tab ─────────────────────────────────────────────────────────────────

function TeamsTab() {
  const { data: teams } = useTeams();
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [editingTeam, setEditingTeam] = useState<Team | null>(null);
  const [expandedTeam, setExpandedTeam] = useState<string | null>(null);
  const [teamDetails, setTeamDetails] = useState<Record<string, unknown>>({});
  const [addMemberTeam, setAddMemberTeam] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.post('/api/v1/teams', { name: fd.get('name'), description: fd.get('description') || null });
      qc.invalidateQueries({ queryKey: ['teams'] });
      setShowCreate(false);
      toast.success('Team created');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleEdit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingTeam) return;
    const fd = new FormData(e.currentTarget);
    try {
      await api.patch(`/api/v1/teams/${editingTeam.id}`, { name: fd.get('name'), description: fd.get('description') || null });
      qc.invalidateQueries({ queryKey: ['teams'] });
      setEditingTeam(null);
      toast.success('Team updated');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleDelete = async (team: Team) => {
    if (!confirm(`Delete team "${team.name}"? Members will be removed.`)) return;
    try {
      await api.delete(`/api/v1/teams/${team.id}`);
      qc.invalidateQueries({ queryKey: ['teams'] });
      toast.success('Team deleted');
    } catch (err) { toast.error(extractError(err)); }
  };

  const loadTeam = async (id: string) => {
    if (expandedTeam === id) { setExpandedTeam(null); return; }
    try {
      const r = await api.get(`/api/v1/teams/${id}`);
      setTeamDetails((prev) => ({ ...prev, [id]: r.data.data }));
      setExpandedTeam(id);
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleAddMember = async (teamId: string, e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.post(`/api/v1/teams/${teamId}/members`, { user_id: fd.get('user_id') });
      const r = await api.get(`/api/v1/teams/${teamId}`);
      setTeamDetails((prev) => ({ ...prev, [teamId]: r.data.data }));
      setAddMemberTeam(null);
      toast.success('Member added');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleRemoveMember = async (teamId: string, userId: string) => {
    try {
      await api.delete(`/api/v1/teams/${teamId}/members/${userId}`);
      const r = await api.get(`/api/v1/teams/${teamId}`);
      setTeamDetails((prev) => ({ ...prev, [teamId]: r.data.data }));
      toast.success('Member removed');
    } catch (err) { toast.error(extractError(err)); }
  };

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button onClick={() => setShowCreate(!showCreate)} className="btn-primary">+ Create Team</button>
      </div>

      {showCreate && (
        <form onSubmit={handleCreate} className="card p-4 mb-4">
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Team Name</label><input name="name" className="input" required /></div>
            <div><label className="label">Description</label><input name="description" className="input" /></div>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Create</button>
            <button type="button" onClick={() => setShowCreate(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      {editingTeam && (
        <form onSubmit={handleEdit} className="card p-4 mb-4 border-blue-300 dark:border-blue-800">
          <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-3">Edit Team</h3>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Name</label><input name="name" defaultValue={editingTeam.name} className="input" required autoFocus /></div>
            <div><label className="label">Description</label><input name="description" defaultValue={editingTeam.description ?? ''} className="input" /></div>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Save</button>
            <button type="button" onClick={() => setEditingTeam(null)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      <div className="space-y-2">
        {teams?.map((t) => {
          const detail = teamDetails[t.id] as { members?: Array<{ id: string; display_name: string; role: string }> } | undefined;
          return (
            <div key={t.id} className="card">
              <div className="p-3 flex items-center justify-between">
                <div>
                  <span className="font-medium text-slate-700 dark:text-slate-600">{t.name}</span>
                  {t.description && <span className="text-slate-500 dark:text-slate-500 text-sm ml-2">{t.description}</span>}
                </div>
                <div className="flex gap-2">
                  <button onClick={() => loadTeam(t.id)} className="btn-secondary text-xs px-2 py-1">
                    {expandedTeam === t.id ? '▲' : '▼'} Members
                  </button>
                  <button onClick={() => setEditingTeam(editingTeam?.id === t.id ? null : t)} className="btn-secondary text-xs px-2 py-1">✏️</button>
                  <button onClick={() => handleDelete(t)} className="btn-danger text-xs px-2 py-1">🗑</button>
                </div>
              </div>

              {expandedTeam === t.id && detail && (
                <div className="px-3 pb-3 pt-0 border-t border-slate-200 dark:border-gray-800">
                  <div className="space-y-1 mt-2">
                    {detail.members?.map((m) => (
                      <div key={m.id} className="flex items-center justify-between py-1 px-2 bg-slate-50 dark:bg-gray-950 rounded text-sm">
                        <span className="text-slate-600 dark:text-slate-600">{m.display_name}</span>
                        <div className="flex items-center gap-2">
                          <span className="badge badge-gray text-xs">{m.role}</span>
                          <button onClick={() => handleRemoveMember(t.id, m.id)} className="text-slate-500 dark:text-slate-500 hover:text-red-600 dark:text-red-400 transition-colors text-xs">✕</button>
                        </div>
                      </div>
                    ))}
                    {!detail.members?.length && <div className="text-xs text-slate-400 dark:text-slate-600 py-1">No members yet</div>}
                  </div>

                  {addMemberTeam === t.id ? (
                    <form onSubmit={(e) => handleAddMember(t.id, e)} className="flex gap-2 mt-2">
                      <input name="user_id" className="input flex-1 text-xs font-mono" placeholder="User UUID" required />
                      <button type="submit" className="btn-primary text-xs px-3">Add</button>
                      <button type="button" onClick={() => setAddMemberTeam(null)} className="btn-secondary text-xs px-3">Cancel</button>
                    </form>
                  ) : (
                    <button onClick={() => setAddMemberTeam(t.id)} className="mt-2 text-xs text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:text-blue-300">+ Add member</button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Delegations Tab ───────────────────────────────────────────────────────────

function DelegationsTab() {
  const { data: delegations, refetch } = useDelegations();
  const [showCreate, setShowCreate] = useState(false);
  const qc = useQueryClient();

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.post('/api/v1/delegations', {
        delegate_id: fd.get('delegate_id'),
        reason: fd.get('reason'),
        ends_at: fd.get('ends_at') ? new Date(fd.get('ends_at') as string).toISOString() : undefined,
      });
      qc.invalidateQueries({ queryKey: ['delegations'] });
      setShowCreate(false);
      toast.success('Delegation created');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleRevoke = async (id: string) => {
    try {
      await api.delete(`/api/v1/delegations/${id}`);
      qc.invalidateQueries({ queryKey: ['delegations'] });
      toast.success('Delegation revoked');
    } catch (err) { toast.error(extractError(err)); }
  };

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button onClick={() => setShowCreate(!showCreate)} className="btn-primary">+ Create Delegation</button>
      </div>

      {showCreate && (
        <form onSubmit={handleCreate} className="card p-4 mb-4">
          <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-3">Delegate Your Tasks</h3>
          <div className="grid grid-cols-3 gap-3">
            <div><label className="label">Delegate (User UUID)</label><input name="delegate_id" className="input font-mono text-xs" placeholder="UUID" required /></div>
            <div><label className="label">Reason</label><input name="reason" className="input" required /></div>
            <div><label className="label">Ends At <span className="text-slate-500 dark:text-slate-500 text-xs">(optional)</span></label><input name="ends_at" type="datetime-local" className="input" /></div>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Create</button>
            <button type="button" onClick={() => setShowCreate(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      {!delegations?.length ? (
        <div className="text-center py-10 text-slate-400 dark:text-slate-600">No active delegations</div>
      ) : (
        <div className="space-y-2">
          {delegations.map((d) => (
            <div key={d.id} className="card p-3 flex items-center justify-between">
              <div>
                <div className="text-sm text-slate-700 dark:text-slate-600">{d.reason}</div>
                <div className="text-xs text-slate-500 dark:text-slate-500 font-mono">{d.delegator_id.slice(0,8)}… → {d.delegate_id.slice(0,8)}…</div>
                {d.ends_at && <div className="text-xs text-slate-400 dark:text-slate-600">Expires: {new Date(d.ends_at).toLocaleString()}</div>}
              </div>
              <button onClick={() => handleRevoke(d.id)} className="btn-danger text-xs px-3 py-1.5">Revoke</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Integrations Tab ──────────────────────────────────────────────────────────

function IntegrationsTab() {
  type Integration = { id: string; type: string; is_active: boolean };
  const { data: integrations, refetch } = useGet<Integration[]>(['integrations'], '/api/v1/integrations');
  const [editing, setEditing] = useState<string | null>(null);

  const intTypes = ['slack', 'teams', 'email'];

  const handleSave = async (type: string, e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const config: Record<string, unknown> = {};
    fd.forEach((v, k) => { if (k !== 'is_active') config[k] = v; });
    try {
      await api.put(`/api/v1/integrations/${type}`, { config, is_active: fd.get('is_active') === 'on' });
      refetch();
      setEditing(null);
      toast.success(`${type} integration saved`);
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleDelete = async (type: string) => {
    try {
      await api.delete(`/api/v1/integrations/${type}`);
      refetch();
      toast.success('Integration removed');
    } catch (err) { toast.error(extractError(err)); }
  };

  const configuredTypes = new Set(integrations?.map((i) => i.type));

  return (
    <div className="space-y-4">
      {/* SMTP Config */}
      <SmtpConfigSection />

      {/* Slack / Teams / Email */}
      {intTypes.map((type) => {
        const existing = integrations?.find((i) => i.type === type);
        return (
          <div key={type} className="card p-4">
            <div className="flex items-center justify-between mb-3">
              <div>
                <span className="font-medium text-slate-700 dark:text-slate-600 capitalize">{type}</span>
                {existing && <span className={`badge ml-2 ${existing.is_active ? 'badge-green' : 'badge-gray'}`}>{existing.is_active ? 'active' : 'inactive'}</span>}
              </div>
              <div className="flex gap-2">
                {existing && <button onClick={() => handleDelete(type)} className="btn-danger text-xs px-3 py-1.5">Remove</button>}
                <button onClick={() => setEditing(editing === type ? null : type)} className="btn-secondary text-xs px-3 py-1.5">
                  {existing ? 'Edit' : 'Configure'}
                </button>
              </div>
            </div>

            {editing === type && (
              <form onSubmit={(e) => handleSave(type, e)} className="space-y-3">
                {type === 'slack' && (
                  <>
                    <div><label className="label">Webhook URL</label><input name="webhook_url" type="url" className="input" placeholder="https://hooks.slack.com/services/..." required /></div>
                    <div><label className="label">Default Channel</label><input name="channel" className="input" placeholder="#notifications" /></div>
                  </>
                )}
                {type === 'teams' && (
                  <div><label className="label">Incoming Webhook URL</label><input name="webhook_url" type="url" className="input" placeholder="https://company.webhook.office.com/..." required /></div>
                )}
                {type === 'email' && (
                  <div><label className="label">Notification Email</label><input name="notification_email" type="email" className="input" placeholder="workflow-alerts@company.com" required /></div>
                )}
                <label className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-500">
                  <input type="checkbox" name="is_active" defaultChecked /> Enable this integration
                </label>
                <div className="flex gap-2">
                  <button type="submit" className="btn-primary">Save</button>
                  <button type="button" onClick={() => setEditing(null)} className="btn-secondary">Cancel</button>
                </div>
              </form>
            )}
          </div>
        );
      })}
    </div>
  );
}

function SmtpConfigSection() {
  const { data: smtp, refetch } = useGet<Record<string, unknown> | null>(['smtp-config'], '/api/v1/smtp-config');
  const [editing, setEditing] = useState(false);

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.put('/api/v1/smtp-config', {
        host: fd.get('host'), port: parseInt(fd.get('port') as string),
        secure: fd.get('secure') === 'on',
        user: fd.get('user'), pass: fd.get('pass'), from: fd.get('from'),
      });
      refetch();
      setEditing(false);
      toast.success('SMTP configuration saved');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleDelete = async () => {
    try {
      await api.delete('/api/v1/smtp-config');
      refetch();
      toast.success('Reverted to platform SMTP');
    } catch (err) { toast.error(extractError(err)); }
  };

  return (
    <div className="card p-4">
      <div className="flex items-center justify-between mb-3">
        <div>
          <span className="font-medium text-slate-700 dark:text-slate-600">Custom SMTP</span>
          {smtp ? <span className="badge badge-green ml-2">configured</span> : <span className="text-xs text-slate-500 dark:text-slate-500 ml-2">(using platform default)</span>}
        </div>
        <div className="flex gap-2">
          {smtp && <button onClick={handleDelete} className="btn-danger text-xs px-3 py-1.5">Remove</button>}
          <button onClick={() => setEditing(!editing)} className="btn-secondary text-xs px-3 py-1.5">{smtp ? 'Edit' : 'Configure'}</button>
        </div>
      </div>
      {smtp && !editing && (
        <div className="text-xs text-slate-500 dark:text-slate-500 space-y-0.5">
          <div>Host: {smtp.host as string}:{smtp.port as number}</div>
          <div>From: {smtp.from as string}</div>
        </div>
      )}
      {editing && (
        <form onSubmit={handleSave} className="grid grid-cols-3 gap-3">
          <div><label className="label">SMTP Host</label><input name="host" defaultValue={smtp?.host as string} className="input" placeholder="smtp.gmail.com" required /></div>
          <div><label className="label">Port</label><input name="port" type="number" defaultValue={smtp?.port as number ?? 587} className="input" required /></div>
          <div><label className="label">From Address</label><input name="from" type="email" defaultValue={smtp?.from as string} className="input" required /></div>
          <div><label className="label">Username</label><input name="user" defaultValue={smtp?.user as string} className="input" required /></div>
          <div><label className="label">Password</label><input name="pass" type="password" className="input" placeholder="Leave blank to keep current" /></div>
          <div className="flex items-end">
            <label className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-500 mb-2">
              <input type="checkbox" name="secure" defaultChecked={smtp?.secure as boolean} /> TLS/SSL
            </label>
          </div>
          <div className="col-span-3 flex gap-2">
            <button type="submit" className="btn-primary">Save SMTP</button>
            <button type="button" onClick={() => setEditing(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}

// ── OIDC Tab ──────────────────────────────────────────────────────────────────

function OidcTab() {
  const { data: oidc, refetch } = useGet<Record<string, unknown> | null>(['oidc'], '/api/v1/oidc');
  const [editing, setEditing] = useState(false);

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.put('/api/v1/oidc', {
        issuer: fd.get('issuer'), client_id: fd.get('client_id'),
        jwks_uri: fd.get('jwks_uri'), audience: fd.get('audience') || undefined,
        tenant_claim: fd.get('tenant_claim') || undefined,
      });
      refetch();
      setEditing(false);
      toast.success('OIDC configuration saved');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleDelete = async () => {
    if (!confirm('Remove OIDC configuration? Users will need to log in with email/password.')) return;
    try {
      await api.delete('/api/v1/oidc');
      refetch();
      toast.success('OIDC configuration removed');
    } catch (err) { toast.error(extractError(err)); }
  };

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <p className="text-sm text-slate-400 dark:text-slate-600 mb-4">
          Configure SSO via OpenID Connect. Users who authenticate via OIDC will be automatically provisioned as members.
          Ensure your IdP (Okta, Azure AD, Google Workspace, etc.) sends a JWT containing the <code className="text-blue-700 dark:text-blue-300 bg-slate-100 dark:bg-gray-800 px-1 rounded">email</code> claim.
        </p>

        {oidc && !editing && (
          <div className="space-y-2 mb-4">
            {[['Issuer', 'issuer'], ['Client ID', 'client_id'], ['JWKS URI', 'jwks_uri'], ['Audience', 'audience'], ['Tenant Claim', 'tenant_claim']].map(([label, key]) => (
              oidc[key] && (
                <div key={key} className="flex gap-3 text-sm">
                  <span className="text-slate-500 dark:text-slate-500 w-28 shrink-0">{label}</span>
                  <code className="text-slate-600 dark:text-slate-600 break-all">{oidc[key] as string}</code>
                </div>
              )
            ))}
          </div>
        )}

        <div className="flex gap-2">
          {oidc && <button onClick={handleDelete} className="btn-danger text-sm">Remove OIDC</button>}
          <button onClick={() => setEditing(!editing)} className="btn-secondary text-sm">{oidc ? 'Edit Config' : 'Configure OIDC'}</button>
        </div>

        {editing && (
          <form onSubmit={handleSave} className="mt-4 space-y-3">
            <div><label className="label">Issuer URL</label><input name="issuer" type="url" defaultValue={oidc?.issuer as string} className="input" placeholder="https://accounts.google.com" required /></div>
            <div><label className="label">Client ID</label><input name="client_id" defaultValue={oidc?.client_id as string} className="input" required /></div>
            <div><label className="label">JWKS URI</label><input name="jwks_uri" type="url" defaultValue={oidc?.jwks_uri as string} className="input" placeholder="https://accounts.google.com/.well-known/openid-configuration" required /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="label">Audience <span className="text-slate-500 dark:text-slate-500 text-xs">(optional)</span></label><input name="audience" defaultValue={oidc?.audience as string} className="input" /></div>
              <div><label className="label">Tenant Claim <span className="text-slate-500 dark:text-slate-500 text-xs">(optional)</span></label><input name="tenant_claim" defaultValue={oidc?.tenant_claim as string} className="input" placeholder="tenant_id" /></div>
            </div>
            <div className="flex gap-2">
              <button type="submit" className="btn-primary">Save Configuration</button>
              <button type="button" onClick={() => setEditing(false)} className="btn-secondary">Cancel</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

// ── Email Templates Tab ───────────────────────────────────────────────────────

function TemplatesTab() {
  type Template = { id: string; template_key: string; subject: string; body_text: string };
  const { data: templates, refetch } = useGet<Template[]>(['notification-templates'], '/api/v1/notification-templates');
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const STANDARD_KEYS = ['object_assigned', 'sla_warning', 'sla_breach', 'object_completed', 'comment_added', 'delegation_created'];

  const handleSave = async (key: string, e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.put(`/api/v1/notification-templates/${key}`, {
        subject: fd.get('subject'),
        body_html: fd.get('body_html'),
        body_text: fd.get('body_text'),
      });
      refetch();
      setEditing(null);
      setCreating(false);
      toast.success('Template saved');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleDelete = async (key: string) => {
    try {
      await api.delete(`/api/v1/notification-templates/${key}`);
      refetch();
      toast.success('Template deleted (reverting to default)');
    } catch (err) { toast.error(extractError(err)); }
  };

  const configured = new Set(templates?.map((t) => t.template_key));

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-500 dark:text-slate-500">Override default email templates. Use Handlebars syntax: {'{{object_type}}'}, {'{{state}}'}, {'{{actor_name}}'}, {'{{action_url}}'}.</p>

      {creating && (
        <form onSubmit={(e) => {
          const fd = new FormData(e.currentTarget);
          handleSave(fd.get('key') as string, e);
        }} className="card p-4">
          <h3 className="font-medium text-slate-700 dark:text-slate-600 mb-3">New Template</h3>
          <div className="space-y-3">
            <div><label className="label">Template Key</label><input name="key" className="input font-mono" placeholder="e.g. object_assigned" required />
              <p className="text-xs text-slate-500 dark:text-slate-500 mt-1">Standard keys: {STANDARD_KEYS.join(', ')}</p></div>
            <div><label className="label">Subject</label><input name="subject" className="input" required /></div>
            <div><label className="label">Plain Text Body</label><textarea name="body_text" className="input resize-none h-20" required /></div>
            <div><label className="label">HTML Body</label><textarea name="body_html" className="input resize-none h-32" required /></div>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Save Template</button>
            <button type="button" onClick={() => setCreating(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      {!creating && <div className="flex justify-end"><button onClick={() => setCreating(true)} className="btn-primary text-sm">+ New Template</button></div>}

      {STANDARD_KEYS.map((key) => {
        const t = templates?.find((x) => x.template_key === key);
        return (
          <div key={key} className="card p-3">
            <div className="flex items-center justify-between">
              <div>
                <code className="text-sm text-blue-700 dark:text-blue-300">{key}</code>
                {t && <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 truncate">{t.subject}</div>}
                {!t && <div className="text-xs text-slate-400 dark:text-slate-600 mt-0.5">Using platform default</div>}
              </div>
              <div className="flex gap-2">
                {t && <button onClick={() => handleDelete(key)} className="btn-danger text-xs px-2 py-1">Delete</button>}
                <button onClick={() => setEditing(editing === key ? null : key)} className="btn-secondary text-xs px-2 py-1">
                  {t ? 'Edit' : 'Override'}
                </button>
              </div>
            </div>

            {editing === key && (
              <form onSubmit={(e) => handleSave(key, e)} className="mt-3 space-y-3 pt-3 border-t border-slate-200 dark:border-gray-800">
                <div><label className="label">Subject</label><input name="subject" defaultValue={t?.subject} className="input" required /></div>
                <div><label className="label">Plain Text</label><textarea name="body_text" defaultValue={t?.body_text} className="input resize-none h-20" required /></div>
                <div><label className="label">HTML</label><textarea name="body_html" className="input resize-none h-32" required /></div>
                <div className="flex gap-2">
                  <button type="submit" className="btn-primary text-sm">Save</button>
                  <button type="button" onClick={() => setEditing(null)} className="btn-secondary text-sm">Cancel</button>
                </div>
              </form>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── SLA Breaches Tab ──────────────────────────────────────────────────────────

function SlaBreachesTab() {
  type Breach = { id: string; object_id: string; object_type_code: string; state: string; breach_type: string; breached_at: string; hours_elapsed: number };
  const { data: breaches } = useGet<Breach[]>(['sla-breaches'], '/api/v1/sla-breaches');

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <span className="text-sm text-slate-500 dark:text-slate-500">{breaches?.length ?? 0} breaches recorded</span>
      </div>
      {!breaches?.length ? (
        <div className="text-center py-10 text-green-600 dark:text-green-400 text-sm">✅ No SLA breaches — everything on track</div>
      ) : (
        <div className="space-y-2">
          {breaches.map((b) => (
            <div key={b.id} className={`card p-3 ${b.breach_type === 'breach' ? 'border-red-200' : 'border-amber-200'}`}>
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className={`badge ${b.breach_type === 'breach' ? 'badge-red' : 'badge-yellow'}`}>
                      {b.breach_type === 'breach' ? '🔴 Breach' : '⚠️ Warning'}
                    </span>
                    <span className="text-sm text-slate-700 dark:text-slate-600">{b.object_type_code}</span>
                    <span className="text-xs text-slate-500 dark:text-slate-500">in state: {b.state}</span>
                  </div>
                  <div className="text-xs text-slate-400 dark:text-slate-600 mt-0.5 font-mono">{b.object_id.slice(0,8)}… · {b.hours_elapsed.toFixed(1)}h elapsed</div>
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-500">{new Date(b.breached_at).toLocaleString()}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Dead Letters Tab ──────────────────────────────────────────────────────────

function DeadLettersTab() {
  type DL = { id: string; effect_type: string; last_error: string; attempts: number; object_type_code?: string };
  const { data: dls, refetch } = useGet<DL[]>(['dead-letters'], '/api/v1/admin/dead-letters');

  const handleAction = async (id: string, action: 'retry' | 'dismiss') => {
    try {
      await api.post(`/api/v1/admin/dead-letters/${id}/${action}`, {});
      refetch();
      toast.success(action === 'retry' ? 'Queued for retry' : 'Dismissed');
    } catch (err) { toast.error(extractError(err)); }
  };

  return (
    <div>
      {!dls?.length ? (
        <div className="text-center py-10 text-green-600 dark:text-green-400 text-sm">✅ No dead letters</div>
      ) : (
        <div className="space-y-2">
          {dls.map((dl) => (
            <div key={dl.id} className="card p-3 border-red-900">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm text-red-600 dark:text-red-400 font-medium">{dl.effect_type}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5">{dl.last_error}</div>
                  <div className="text-xs text-slate-400 dark:text-slate-600">Attempts: {dl.attempts}</div>
                </div>
                <div className="flex gap-2 shrink-0">
                  <button onClick={() => handleAction(dl.id, 'retry')} className="btn-secondary text-xs px-3 py-1.5">↻ Retry</button>
                  <button onClick={() => handleAction(dl.id, 'dismiss')} className="btn-danger text-xs px-3 py-1.5">✕ Dismiss</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Webhooks Tab ──────────────────────────────────────────────────────────────

function WebhooksTab() {
  type WH = { id: string; url: string; is_active: boolean; retry_count: number; created_at: string };
  const { data: webhooks, refetch } = useGet<WH[]>(['webhooks'], '/api/v1/webhooks');
  const [showAdd, setShowAdd] = useState(false);

  const handleAdd = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await api.post('/api/v1/webhooks', { url: fd.get('url'), secret: fd.get('secret') });
      refetch();
      setShowAdd(false);
      toast.success('Webhook registered');
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleToggle = async (wh: WH) => {
    try {
      await api.patch(`/api/v1/webhooks/${wh.id}`, { is_active: !wh.is_active });
      refetch();
    } catch (err) { toast.error(extractError(err)); }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this webhook?')) return;
    try {
      await api.delete(`/api/v1/webhooks/${id}`);
      refetch();
      toast.success('Webhook deleted');
    } catch (err) { toast.error(extractError(err)); }
  };

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button onClick={() => setShowAdd(!showAdd)} className="btn-primary">+ Add Webhook</button>
      </div>

      {showAdd && (
        <form onSubmit={handleAdd} className="card p-4 mb-4">
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">HTTPS URL</label><input name="url" type="url" className="input" placeholder="https://your-server.com/webhook" required /></div>
            <div><label className="label">Secret <span className="text-slate-500 dark:text-slate-500 text-xs">(min 16 chars)</span></label><input name="secret" className="input" minLength={16} required /></div>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-500 mt-2">Events are signed with HMAC-SHA256 in the <code className="text-blue-700 dark:text-blue-300">X-Greenfield-Signature</code> header.</p>
          <div className="flex gap-2 mt-3">
            <button type="submit" className="btn-primary">Register</button>
            <button type="button" onClick={() => setShowAdd(false)} className="btn-secondary">Cancel</button>
          </div>
        </form>
      )}

      <div className="space-y-2">
        {(webhooks ?? []).map((wh) => (
          <div key={wh.id} className="card p-3 flex items-center justify-between">
            <div className="min-w-0">
              <div className="font-mono text-sm text-slate-700 dark:text-slate-600 truncate">{wh.url}</div>
              <div className="text-xs text-slate-500 dark:text-slate-500">Retries: {wh.retry_count} · Added {new Date(wh.created_at).toLocaleDateString()}</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className={`badge ${wh.is_active ? 'badge-green' : 'badge-gray'}`}>{wh.is_active ? 'active' : 'paused'}</span>
              <button onClick={() => handleToggle(wh)} className="btn-secondary text-xs px-2 py-1">{wh.is_active ? '⏸' : '▶'}</button>
              <button onClick={() => handleDelete(wh.id)} className="btn-danger text-xs px-2 py-1">🗑</button>
            </div>
          </div>
        ))}
        {!webhooks?.length && <div className="text-center py-8 text-slate-400 dark:text-slate-600 text-sm">No webhooks registered</div>}
      </div>
    </div>
  );
}
