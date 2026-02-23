import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, useAuthStore, extractError } from '../lib/api';

export default function SetupPage() {
  const navigate = useNavigate();
  const setAuth = useAuthStore((s) => s.setAuth);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    if (fd.get('password') !== fd.get('confirm')) { setError('Passwords do not match'); return; }
    setLoading(true);
    setError('');
    try {
      const res = await api.post<{ ok: true; data: { tokens: { access_token: string; refresh_token: string }; user: { id: string; email: string } } }>(
        '/api/v1/setup',
        { email: fd.get('email'), display_name: fd.get('name'), password: fd.get('password') }
      );
      const { tokens, user } = res.data.data;
      setAuth({ user_id: user.id, email: user.email, tenant_id: null, tenant_role: null, global_roles: ['global_admin'], team_ids: [], is_global_admin: true, is_tenant_admin: false, delegation_as: [] }, tokens.access_token, tokens.refresh_token, null);
      setDone(true);
      setTimeout(() => navigate('/platform'), 2000);
    } catch (err) {
      setError(extractError(err));
    } finally { setLoading(false); }
  };

  if (done) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-gray-950 flex items-center justify-center">
        <div className="text-center">
          <div className="text-5xl mb-4">✅</div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-200">Platform initialised!</h1>
          <p className="text-slate-500 dark:text-slate-500 mt-2">Redirecting to Platform Admin…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-gray-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="text-4xl mb-3">⬡</div>
          <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-200">Welcome to Greenfield</h1>
          <p className="text-slate-500 dark:text-slate-500 mt-1 text-sm">Create the first global admin account to get started</p>
        </div>

        <div className="card p-6">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="label">Display Name</label>
              <input name="name" className="input" placeholder="Global Admin" required />
            </div>
            <div>
              <label className="label">Email</label>
              <input name="email" type="email" className="input" placeholder="admin@company.com" required />
            </div>
            <div>
              <label className="label">Password <span className="text-slate-500 dark:text-slate-500 text-xs">(min 12 chars)</span></label>
              <input name="password" type="password" className="input" minLength={12} required />
            </div>
            <div>
              <label className="label">Confirm Password</label>
              <input name="confirm" type="password" className="input" minLength={12} required />
            </div>

            {error && (
              <div className="bg-red-50 dark:bg-red-950 border border-red-200 dark:border-red-900 rounded-lg px-4 py-3 text-sm text-red-600 dark:text-red-400">
                {error === 'Platform already initialised. Use normal admin login.' ? (
                  <span>Platform already set up. <a href="/login" className="underline text-red-300">Sign in instead.</a></span>
                ) : error}
              </div>
            )}

            <button type="submit" disabled={loading} className="btn-primary w-full py-2.5">
              {loading ? 'Initialising…' : '🚀 Initialise Platform'}
            </button>
          </form>
        </div>

        <p className="text-center text-xs text-slate-400 dark:text-slate-600 mt-4">
          This page is only accessible before any global admins exist.
        </p>
      </div>
    </div>
  );
}
