import AppLayout from '../components/layout/AppLayout';
import { useReportObjectsByState, useReportSlaCompliance, useReportTransitionVolume } from '../hooks/useApi';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, Legend } from 'recharts';

const COLORS = ['#3b82f6','#10b981','#f59e0b','#ef4444','#8b5cf6','#06b6d4'];

export default function ReportsPage() {
  const { data: byState } = useReportObjectsByState();
  const { data: sla } = useReportSlaCompliance();
  const { data: volume } = useReportTransitionVolume(30);

  const slaChartData = sla?.map((r) => ({
    name: r.object_type_code,
    compliant: parseInt(r.compliant),
    breached: parseInt(r.breached),
  }));

  const volumeChartData = (() => {
    if (!volume) return [];
    const byKey: Record<string, number> = {};
    volume.forEach((r) => { byKey[r.transition_key] = (byKey[r.transition_key] ?? 0) + parseInt(r.count); });
    return Object.entries(byKey).sort((a,b) => b[1]-a[1]).slice(0, 10).map(([k,v]) => ({ name: k, count: v }));
  })();

  return (
    <AppLayout>
      <div className="p-6 max-w-6xl mx-auto space-y-8">
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-200">📊 Reports</h1>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Objects by State */}
          <div className="card p-4">
            <h2 className="font-medium text-slate-700 dark:text-slate-600 mb-4">Objects by State</h2>
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={byState?.slice(0, 10)}>
                <XAxis dataKey="current_state" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #334155', color: '#e2e8f0' }} />
                <Bar dataKey="count" fill="#3b82f6" radius={[3,3,0,0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          {/* SLA Compliance */}
          <div className="card p-4">
            <h2 className="font-medium text-slate-700 dark:text-slate-600 mb-4">SLA Compliance</h2>
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={slaChartData}>
                <XAxis dataKey="name" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #334155', color: '#e2e8f0' }} />
                <Bar dataKey="compliant" fill="#10b981" radius={[3,3,0,0]} name="Compliant" />
                <Bar dataKey="breached" fill="#ef4444" radius={[3,3,0,0]} name="Breached" />
                <Legend formatter={(v) => <span style={{ color: '#94a3b8', fontSize: 11 }}>{v}</span>} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          {/* Transition volume */}
          <div className="card p-4 lg:col-span-2">
            <h2 className="font-medium text-slate-700 dark:text-slate-600 mb-4">Top Transitions (30 days)</h2>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={volumeChartData} layout="vertical">
                <XAxis type="number" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <YAxis dataKey="name" type="category" tick={{ fill: '#94a3b8', fontSize: 11 }} width={160} />
                <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #334155', color: '#e2e8f0' }} />
                <Bar dataKey="count" fill="#3b82f6" radius={[0,3,3,0]}>
                  {volumeChartData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </AppLayout>
  );
}
