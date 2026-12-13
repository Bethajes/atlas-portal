import { useEffect, useState } from 'react';
import api from '../api/axios';

export default function StudentDeficiencies() {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const res = await api.get('/student/deficiencies');
        setReport(res.data?.data || null);
      } catch (e) {
        setError(e.response?.data?.message || 'Failed to load deficiencies');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (loading) return <div className="p-6 text-sm text-slate-500">Loading deficiencies...</div>;
  if (error) return <div className="p-6 text-sm text-red-600">{error}</div>;
  if (!report) return <div className="p-6 text-sm text-slate-500">No deficiency report.</div>;

  const { summary, deficiencies } = report;

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-black text-slate-900">My Academic Deficiencies</h1>
        <p className="text-sm text-slate-500 mt-1">Live report from your enrollment and curriculum records.</p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          ['Total', summary.total],
          ['High', summary.high],
          ['Medium', summary.medium],
          ['Low', summary.low],
        ].map(([label, value]) => (
          <div key={label} className="bg-white border border-slate-200 rounded-2xl p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500">{label}</p>
            <p className="text-2xl font-black text-slate-900 mt-1">{value ?? 0}</p>
          </div>
        ))}
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100">
          <h2 className="font-bold text-slate-900">Deficiency Details</h2>
        </div>
        {deficiencies.length === 0 ? (
          <div className="p-8 text-sm text-emerald-700 bg-emerald-50">No deficiencies found. You are on track.</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {deficiencies.map((d, i) => (
              <div key={`${d.type}-${d.courseId || i}-${i}`} className="p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`text-[10px] font-bold px-2 py-1 rounded-full ${d.severity === 'HIGH' ? 'bg-red-50 text-red-700' : d.severity === 'MEDIUM' ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>{d.severity}</span>
                  <span className="text-[10px] font-bold px-2 py-1 rounded-full bg-slate-100 text-slate-700">{d.type.replaceAll('_', ' ')}</span>
                  {d.courseCode && <span className="text-sm font-semibold text-slate-900">{d.courseCode} {d.courseTitle ? `— ${d.courseTitle}` : ''}</span>}
                </div>
                <p className="text-sm text-slate-600 mt-2">{d.details}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
