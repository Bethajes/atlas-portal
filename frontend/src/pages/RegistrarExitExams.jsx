import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowLeft, GraduationCap, Save, Search } from 'lucide-react';
import api from '../api/axios';

const STATUSES = ['NOT_SCHEDULED', 'SCHEDULED', 'PASSED', 'FAILED', 'EXEMPT'];

export default function RegistrarExitExams() {
  const navigate = useNavigate();
  const [records, setRecords] = useState([]);
  const [students, setStudents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [form, setForm] = useState({
    studentId: '',
    examName: 'National Exit Examination',
    examDate: '',
    score: '',
    maxScore: '100',
    status: 'SCHEDULED',
    attemptNumber: '1',
    notes: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const [recordsRes, studentsRes] = await Promise.all([
        api.get('/registrar/exit-exams', { params: { limit: 100 } }),
        api.get('/registrar/students'),
      ]);
      setRecords(Array.isArray(recordsRes.data?.data) ? recordsRes.data.data : []);
      setStudents(Array.isArray(studentsRes.data?.data) ? studentsRes.data.data : []);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to load exit exam records');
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
    if (!form.studentId) {
      toast.error('Select a student.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        studentId: form.studentId,
        examName: form.examName,
        examDate: form.examDate || undefined,
        score: form.score === '' ? undefined : Number(form.score),
        maxScore: form.maxScore === '' ? 100 : Number(form.maxScore),
        status: form.status,
        attemptNumber: form.attemptNumber === '' ? undefined : Number(form.attemptNumber),
        notes: form.notes || undefined,
      };
      await api.post('/registrar/exit-exams', payload);
      toast.success('Exit exam record saved.');
      setForm((p) => ({ ...p, score: '', notes: '', examDate: '' }));
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to save exit exam record');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-7xl mx-auto px-6 py-8 space-y-6">
        <div>
          <button type="button" onClick={() => navigate('/registrar')} className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900 mb-2">
            <ArrowLeft className="w-4 h-4" /> Back to registrar
          </button>
          <h1 className="text-2xl font-black text-slate-900">Exit Exams</h1>
          <p className="text-sm text-slate-500 mt-1">Record and track graduation exit exam outcomes. When exit-exam is required by policy, graduation is blocked until a passing/exempt record exists.</p>
        </div>

        <div className="grid lg:grid-cols-5 gap-6">
          <form onSubmit={submit} className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 space-y-4 shadow-sm">
            <h2 className="font-bold text-slate-900 flex items-center gap-2"><GraduationCap className="w-4 h-4" /> Record result</h2>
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
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Exam name</label>
              <input value={form.examName} onChange={(e) => setForm((p) => ({ ...p, examName: e.target.value }))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Status</label>
                <select value={form.status} onChange={(e) => setForm((p) => ({ ...p, status: e.target.value }))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm bg-white">
                  {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Attempt #</label>
                <input type="number" min="1" value={form.attemptNumber} onChange={(e) => setForm((p) => ({ ...p, attemptNumber: e.target.value }))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm" />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Score</label>
                <input type="number" min="0" step="0.01" value={form.score} onChange={(e) => setForm((p) => ({ ...p, score: e.target.value }))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm" placeholder="e.g. 75" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Max</label>
                <input type="number" min="1" step="0.01" value={form.maxScore} onChange={(e) => setForm((p) => ({ ...p, maxScore: e.target.value }))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm" />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Exam date</label>
                <input type="date" value={form.examDate} onChange={(e) => setForm((p) => ({ ...p, examDate: e.target.value }))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Notes</label>
              <textarea value={form.notes} onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))} rows={3} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm" placeholder="Optional notes" />
            </div>
            <button type="submit" disabled={saving} className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white font-semibold text-sm hover:bg-slate-700 disabled:opacity-60">
              <Save className="w-4 h-4" /> {saving ? 'Saving...' : 'Save record'}
            </button>
          </form>

          <div className="lg:col-span-3 bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="font-bold text-slate-900">Exit exam records</h2>
              <span className="text-xs font-semibold text-slate-500">{records.length} record(s)</span>
            </div>
            {loading ? (
              <div className="p-8 space-y-3">{[0,1,2].map((i) => <div key={i} className="h-16 bg-slate-100 rounded-xl animate-pulse" />)}</div>
            ) : records.length === 0 ? (
              <div className="p-12 text-center text-sm text-slate-500">No exit exam records.</div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[720px] overflow-auto">
                {records.map((r) => (
                  <div key={r.id} className="p-4 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900">{r.student?.user?.name || 'Student'}</span>
                        <span className="text-xs text-slate-500">({r.student?.studentId || r.studentId})</span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${r.status === 'PASSED' || r.passed === true ? 'bg-emerald-50 text-emerald-700' : r.status === 'FAILED' ? 'bg-red-50 text-red-700' : r.status === 'EXEMPT' ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-700'}`}>{r.status.replace('_', ' ')}</span>
                      </div>
                      <p className="text-sm text-slate-600 mt-1">{r.examName} · Attempt {r.attemptNumber}{r.score !== null && r.score !== undefined ? ` · Score ${r.score}/${r.maxScore}` : ''}</p>
                      <p className="text-xs text-slate-400 mt-1">{r.examDate ? new Date(r.examDate).toLocaleDateString() : 'No exam date'}{r.recordedBy?.name ? ` · recorded by ${r.recordedBy.name}` : ''}</p>
                      {r.notes ? <p className="text-xs text-slate-500 mt-1">{r.notes}</p> : null}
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
