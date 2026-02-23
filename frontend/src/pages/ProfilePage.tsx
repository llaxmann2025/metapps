import { useState } from 'react';
import AppLayout from '../components/layout/AppLayout';
import { useAuth } from '../main';
import { api, extractError } from '../lib/api';
import toast from 'react-hot-toast';

export default function ProfilePage() {
  const { actor } = useAuth();

  return (
    <AppLayout>
      <div className="p-6 max-w-2xl mx-auto space-y-6">
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-200">👤 My Profile</h1>

        <ProfileSection actor={actor} />
        <ChangePasswordSection />
      </div>
    </AppLayout>
  );
}

function ProfileSection({ actor }: { actor: import('../lib/api').ActorContext | null }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setSaving(true);
    try {
      await api.patch(`/api/v1/users/${actor?.user_id}`, {
        display_name: fd.get('display_name'),
        email: fd.get('email'),
      });
      toast.success('Profile updated — please refresh to see changes');
      setEditing(false);
    } catch (err) { toast.error(extractError(err)); }
    finally { setSaving(false); }
  };

  return (
    <div className="card p-5">
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-medium text-slate-700 dark:text-slate-600">Account Details</h2>
        <button onClick={() => setEditing(!editing)} className="btn-secondary text-sm">{editing ? 'Cancel' : '✏️ Edit'}</button>
      </div>

      {editing ? (
        <form onSubmit={handleSave} className="space-y-3">
          <div>
            <label className="label">Display Name</label>
            <input name="display_name" defaultValue={actor?.email?.split('@')[0]} className="input" required />
          </div>
          <div>
            <label className="label">Email</label>
            <input name="email" type="email" defaultValue={actor?.email} className="input" required />
          </div>
          <button type="submit" disabled={saving} className="btn-primary">{saving ? 'Saving…' : 'Save Changes'}</button>
        </form>
      ) : (
        <div className="space-y-3">
          {[
            ['Email', actor?.email],
            ['User ID', actor?.user_id],
            ['Tenant Role', actor?.tenant_role ?? '—'],
            ['Global Roles', actor?.global_roles.join(', ') || 'none'],
            ['Teams', actor?.team_ids.length ? `${actor.team_ids.length} team(s)` : 'none'],
          ].map(([label, value]) => (
            <div key={label as string} className="flex gap-3 text-sm">
              <span className="text-slate-500 dark:text-slate-500 w-32 shrink-0">{label}</span>
              <span className="text-slate-600 dark:text-slate-600 font-mono text-xs break-all">{value as string}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ChangePasswordSection() {
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    if (fd.get('new_password') !== fd.get('confirm_password')) {
      toast.error('New passwords do not match'); return;
    }
    setSaving(true);
    try {
      await api.post('/api/v1/auth/change-password', {
        current_password: fd.get('current_password'),
        new_password: fd.get('new_password'),
      });
      toast.success('Password changed successfully');
      (e.target as HTMLFormElement).reset();
    } catch (err) { toast.error(extractError(err)); }
    finally { setSaving(false); }
  };

  return (
    <div className="card p-5">
      <h2 className="font-medium text-slate-700 dark:text-slate-600 mb-4">Change Password</h2>
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="label">Current Password</label>
          <input name="current_password" type="password" className="input" required />
        </div>
        <div>
          <label className="label">New Password <span className="text-slate-500 dark:text-slate-500 text-xs">(min 8 chars)</span></label>
          <input name="new_password" type="password" className="input" minLength={8} required />
        </div>
        <div>
          <label className="label">Confirm New Password</label>
          <input name="confirm_password" type="password" className="input" minLength={8} required />
        </div>
        <button type="submit" disabled={saving} className="btn-primary">{saving ? 'Changing…' : 'Change Password'}</button>
      </form>
    </div>
  );
}
