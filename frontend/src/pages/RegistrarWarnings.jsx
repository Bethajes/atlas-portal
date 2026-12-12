import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlertTriangle, ArrowLeft, CheckCircle2, Plus, Search, Send } from 'lucide-react';
import api from '../api/axios';

const TYPES = ['ACADEMIC', 'ATTENDANCE', 'CONDUCT', 'FINANCIAL', 'OTHER'];
const SEVERITIES = ['INFO', 'WARNING', 'PROBATION_RISK', 'FINAL'];

export default function RegistrarWarnings() {
  const navigate = useNavigate();
  const [warnings, setWarnings] = useState([]);
  const [students, setStudents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [form, setForm] = useState({
    studentId: '',
    type: 'ACADEMIC',
    severity: 'WARNING',
    title: '',
    message: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const [warningsRes, studentsRes] = await Promise.all([
        api.get('/registrar/warnings', { params: { limit: 100 } }),
        api.get('/registrar/students'),
      ]);
      setWarnings(Array.isArray(warningsRes.data?.data) ? warningsRes.data.data : []);
      setStudents(Array.isArray(studentsRes.data?.data) ? studentsRes.data.data : []);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to load warnings');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const filteredStudents = students.filter((s) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [s.studentId, s.name, s.email, s.program].some((v) => String(v || '').toLowerCase().includes(q));
  });

  const submit = async (e) => {
    e.preventDefault();
    if (!form.studentId || !form.title.trim() || !form.message.trim()) {
      toast.error('Student, title, and message are required.');
      return;
    }
    setSaving(true);
    try {
      await api.post('/registrar/warnings', form);
      toast.success('Warning issued.');
      setForm({ studentId: '', type: 'ACADEMIC', severity: 'WARNING', title: '', message: '' });
      setQuery('');
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to issue warning');
    } finally {
      setSaving(false);
    }
  };

  const resolve = async (id) => {
    try {
      await api.put(`/registrar/warnings/${id}/resolve`, {});
      toast.success('Warning resolved.');
      setWarnings((prev) => prev.map((w) => (w.id === id ? { ...w, status: 'RESOLVED' } : w)));
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to resolve warning');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-7xl mx-auto px-6 py-8 space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <button type="button" onClick={() => navigate('/registrar')} className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900 mb-2">
              <ArrowLeft className="w-4 h-4" /> Back to registrar
            </button>
            <h1 className="text-2xl font-black text-slate-900">Academic Warnings</h1>
            <p className="text-sm text-slate-500 mt-1">Issue and track student warnings. Students are notified in the portal.</p>
          </div>
        </div>

        <div className="grid lg:grid-cols-5 gap-6">
          <form onSubmit={submit} className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 space-y-4 shadow-sm">
            <h2 className="font-bold text-slate-900 flex items-center gap-2"><Plus className="w-4 h-4" /> Issue warning</h2>
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Student</label>
              <div className="relative mb-2">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search student..." className="w-full pl-9 pr-3 py-2.5 border border-slate-200 rounded-xl text-sm" />
              </div>
              <select value={form.studentId} onChange={(e) => setForm((p) => ({ ...p, studentId: e.target.value }))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm bg-white" required>
                <option value="">Select student</option>
                {filteredStudents.slice(0, 100).map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.studentId || s.email})</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Type</label>
                <select value={form.type} onChange={(e) => setForm((p) => ({ ...p, type: e.target.value }))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm bg-white">
                  {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Severity</label>
                <select value={form.severity} onChange={(e) => setForm((p) => ({ ...p, severity: e.target.value }))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm bg-white">
                  {SEVERITIES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Title</label>
              <input value={form.title} onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))} maxLength={160} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm" placeholder="e.g. Low attendance in semester" required />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Message</label>
              <textarea value={form.message} onChange={(e) => setForm((p) => ({ ...p, message: e.target.value }))} maxLength={2000} rows={4} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm" placeholder="Explain the warning and required action..." required />
            </div>
            <button type="submit" disabled={saving} className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white font-semibold text-sm hover:bg-slate-700 disabled:opacity-60">
              <Send className="w-4 h-4" /> {saving ? 'Issuing...' : 'Issue warning'}
            </button>
          </form>

          <div className="lg:col-span-3 bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="font-bold text-slate-900">Warning records</h2>
              <span className="text-xs font-semibold text-slate-500">{warnings.length} record(s)</span>
            </div>
            {loading ? (
              <div className="p-8 space-y-3">{[0,1,2].map((i) => <div key={i} className="h-16 bg-slate-100 rounded-xl animate-pulse" />)}</div>
            ) : warnings.length === 0 ? (
              <div className="p-12 text-center text-sm text-slate-500">No warnings issued.</div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[720px] overflow-auto">
                {warnings.map((w) => (
                  <div key={w.id} className="p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900">{w.title}</span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${w.status === 'RESOLVED' ? 'bg-emerald-50 text-emerald-700' : w.status === 'ACKNOWLEDGED' ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-700'}`}>{w.status}</span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">{w.type}</span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-50 text-red-700">{w.severity.replace('_', ' ')}</span>
                        </div>
                        <p className="text-sm text-slate-600 mt-1">{w.message}</p>
                        <p className="text-xs text-slate-400 mt-2">
                          {w.student?.user?.name || 'Student'} ({w.student?.studentId || w.studentId}) · {new Date(w.createdAt).toLocaleDateString()}
                          {w.issuedBy?.name ? ` · by ${w.issuedBy.name}` : ''}
                        </p>
                      </div>
                      {w.status !== 'RESOLVED' && (
                        <button type="button" onClick={() => resolve(w.id)} className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-200 text-emerald-700 text-xs font-semibold hover:bg-emerald-50">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Resolve
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
