import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import api from '../api/axios';
import StudentPortalLayout from '../components/StudentPortalLayout';

export default function StudentWarnings() {
  const [warnings, setWarnings] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.get('/student/warnings');
      setWarnings(Array.isArray(res.data?.data) ? res.data.data : []);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to load warnings');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const acknowledge = async (id) => {
    try {
      await api.put(`/student/warnings/${id}/acknowledge`);
      setWarnings((prev) => prev.map((w) => (w.id === id ? { ...w, status: 'ACKNOWLEDGED', acknowledgedAt: new Date().toISOString() } : w)));
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to acknowledge warning');
    }
  };

  return (
    <StudentPortalLayout title="Warnings" subtitle="Academic and administrative warnings issued to your record">
      <div className="max-w-3xl space-y-4">
        {loading ? (
          <div className="space-y-3">{[0,1,2].map((i) => <div key={i} className="h-20 bg-slate-100 rounded-2xl animate-pulse" />)}</div>
        ) : warnings.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
            <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-3" />
            <p className="font-semibold text-slate-800">No warnings on your record.</p>
          </div>
        ) : (
          warnings.map((w) => (
            <div key={w.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertTriangle className={`w-4 h-4 ${w.status === 'RESOLVED' ? 'text-emerald-500' : 'text-amber-500'}`} />
                    <h3 className="font-bold text-slate-900">{w.title}</h3>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${w.status === 'RESOLVED' ? 'bg-emerald-50 text-emerald-700' : w.status === 'ACKNOWLEDGED' ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-700'}`}>{w.status}</span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">{w.type}</span>
                  </div>
                  <p className="text-sm text-slate-600 mt-2">{w.message}</p>
                  <p className="text-xs text-slate-400 mt-2">{new Date(w.createdAt).toLocaleString()}{w.semester?.name ? ` · ${w.semester.name}` : ''}</p>
                  {w.resolutionNotes ? <p className="text-xs text-emerald-700 mt-2">Resolution: {w.resolutionNotes}</p> : null}
                </div>
                {w.status === 'ACTIVE' && (
                  <button type="button" onClick={() => acknowledge(w.id)} className="shrink-0 px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                    Acknowledge
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </StudentPortalLayout>
  );
}
