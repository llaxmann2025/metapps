import { useState } from 'react';
import AppLayout from '../components/layout/AppLayout';
import { useGet } from '../hooks/useApi';
import { api, extractError } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import type { ObjectType } from '../types';

export default function LibraryPage() {
  const { data: types, isLoading } = useGet<ObjectType[]>(['library'], '/api/v1/library');
  const [adopting, setAdopting] = useState<string | null>(null);
  const qc = useQueryClient();

  const handleAdopt = async (id: string) => {
    setAdopting(id);
    try {
      await api.post('/api/v1/library/adopt', { global_object_type_id: id });
      qc.invalidateQueries({ queryKey: ['dictionary'] });
      toast.success('Definition adopted as draft — edit in Dictionary Studio before publishing');
    } catch (err) { toast.error(extractError(err)); }
    finally { setAdopting(null); }
  };

  return (
    <AppLayout>
      <div className="p-6 max-w-5xl mx-auto">
        <div className="mb-6">
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-200">🏛 Global Library</h1>
          <p className="text-sm text-slate-500 dark:text-slate-500 mt-0.5">Adopt curated workflow definitions as drafts. You can freely modify adopted definitions before publishing.</p>
        </div>

        {isLoading ? (
          <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" /></div>
        ) : !types?.length ? (
          <div className="text-center py-16 text-slate-400 dark:text-slate-600">No definitions in the global library yet</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {types.map((ot) => (
              <div key={ot.id} className="card p-4 flex flex-col">
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      {ot.icon && <span className="text-lg">{ot.icon}</span>}
                      <span className="font-medium text-slate-700 dark:text-slate-600">{ot.name}</span>
                    </div>
                    <span className="text-xs text-slate-500 dark:text-slate-500 font-mono">{ot.code}</span>
                  </div>
                  <span className="badge badge-blue">v{ot.version}</span>
                </div>

                {ot.description && (
                  <p className="text-sm text-slate-400 dark:text-slate-600 mb-3 flex-1">{ot.description}</p>
                )}

                <div className="text-xs text-slate-400 dark:text-slate-600 mb-3">
                  Terminal states: {ot.terminal_states.join(', ')}
                </div>

                <button
                  onClick={() => handleAdopt(ot.id)}
                  disabled={adopting === ot.id}
                  className="btn-primary text-sm"
                >
                  {adopting === ot.id ? 'Adopting…' : '📥 Adopt Definition'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </AppLayout>
  );
}
