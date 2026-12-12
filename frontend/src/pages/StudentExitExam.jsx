import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { GraduationCap } from 'lucide-react';
import api from '../api/axios';
import StudentPortalLayout from '../components/StudentPortalLayout';

export default function StudentExitExam() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const res = await api.get('/student/exit-exam');
        setData(res.data?.data || null);
      } catch (error) {
        toast.error(error.response?.data?.message || 'Failed to load exit exam status');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  return (
    <StudentPortalLayout title="Exit Exam" subtitle="Your graduation exit exam requirement and records">
      <div className="max-w-3xl space-y-4">
        {loading ? (
          <div className="h-32 bg-slate-100 rounded-2xl animate-pulse" />
        ) : !data ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500">No exit exam information available.</div>
        ) : (
          <>
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex items-start gap-3">
                <div className={`p-3 rounded-xl ${data.passed ? 'bg-emerald-50 text-emerald-700' : data.required ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>
                  <GraduationCap className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-black text-slate-900">{data.examName}</h2>
                  <p className="text-sm text-slate-600 mt-1">
                    {data.required
                      ? (data.passed ? 'Requirement satisfied.' : 'This exam is required for graduation.')
                      : 'This exam is not currently required for graduation by institutional policy.'}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold">
                    <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700">Required: {data.required ? 'Yes' : 'No'}</span>
                    <span className={`px-2.5 py-1 rounded-full ${data.passed ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{data.passed ? 'Passed/Exempt' : 'Not satisfied'}</span>
                    <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700">Pass score: {data.passScore}%</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100">
                <h3 className="font-bold text-slate-900">Records</h3>
              </div>
              {data.records?.length ? (
                <div className="divide-y divide-slate-100">
                  {data.records.map((r) => (
                    <div key={r.id} className="px-5 py-4 flex items-center justify-between gap-4">
                      <div>
                        <p className="font-semibold text-slate-900">Attempt {r.attemptNumber} — {r.status.replace('_', ' ')}</p>
                        <p className="text-xs text-slate-500 mt-1">{r.examDate ? new Date(r.examDate).toLocaleDateString() : 'No date'}{r.score !== null && r.score !== undefined ? ` · ${r.score}/${r.maxScore}` : ''}</p>
                        {r.notes ? <p className="text-xs text-slate-500 mt-1">{r.notes}</p> : null}
                      </div>
                      <span className={`text-[10px] font-bold px-2 py-1 rounded-full ${r.status === 'PASSED' || r.passed === true ? 'bg-emerald-50 text-emerald-700' : r.status === 'FAILED' ? 'bg-red-50 text-red-700' : r.status === 'EXEMPT' ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-700'}`}>
                        {r.passed === true ? 'PASS' : r.passed === false ? 'FAIL' : 'PENDING'}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-8 text-sm text-slate-500">No exit exam records yet.</div>
              )}
            </div>
          </>
        )}
      </div>
    </StudentPortalLayout>
  );
}
