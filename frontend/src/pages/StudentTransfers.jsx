import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { ArrowRight, BookOpen, Building2, FileText, Send, XCircle } from 'lucide-react';
import api from '../api/axios';
import StudentPortalLayout from '../components/StudentPortalLayout';
import RequestStatusBadge from '../components/RequestStatusBadge';

const TERMS = ['FALL', 'SPRING', 'SUMMER'];

export default function StudentTransfers() {
  const [requests, setRequests] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [me, setMe] = useState(null);
  const [activeSemester, setActiveSemester] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ toDepartmentId: '', toProgramId: '', semester: '', academicYear: '', reason: '' });

  const load = async () => {
    setLoading(true);
    try {
      const [requestsRes, departmentsRes, meRes, semesterRes] = await Promise.allSettled([
        api.get('/student/transfer-requests'),
        api.get('/academic/departments'),
        api.get('/student/me'),
        api.get('/academic/semesters/active'),
      ]);
      if (requestsRes.status === 'fulfilled') setRequests(requestsRes.value.data?.data || []);
      if (departmentsRes.status === 'fulfilled') setDepartments(departmentsRes.value.data?.data || []);
      if (meRes.status === 'fulfilled') setMe(meRes.value.data?.data || null);
      if (semesterRes.status === 'fulfilled') {
        const semester = semesterRes.value.data?.data || null;
        setActiveSemester(semester);
        if (semester) {
          setForm((prev) => ({
            ...prev,
            semester: prev.semester || semester.type || '',
            academicYear: prev.academicYear || String(semester.year || ''),
          }));
        }
      }
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to load transfer requests');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const destinationDepartments = useMemo(
    () => departments.filter((department) => department.id !== me?.department?.id),
    [departments, me],
  );
  const programs = useMemo(() => {
    const department = departments.find((row) => row.id === form.toDepartmentId);
    return Array.isArray(department?.programs) ? department.programs.filter((program) => !program.isDeleted) : [];
  }, [departments, form.toDepartmentId]);

  const submit = async (event) => {
    event.preventDefault();
    if (!form.toDepartmentId || !form.toProgramId || !form.reason.trim()) {
      toast.error('Destination department, program, and reason are required.');
      return;
    }
    setSaving(true);
    try {
      await api.post('/student/transfer-requests', form);
      toast.success('Transfer request submitted.');
      setForm((prev) => ({ ...prev, toDepartmentId: '', toProgramId: '', reason: '' }));
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to submit transfer request');
    } finally {
      setSaving(false);
    }
  };

  const cancel = async (request) => {
    if (!window.confirm('Cancel this department transfer request?')) return;
    try {
      await api.put(`/student/transfer-requests/${request.id}/cancel`, { reason: 'Cancelled from the student portal' });
      toast.success('Transfer request cancelled.');
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to cancel transfer request');
    }
  };

  const canCancel = (status) => ['PENDING', 'UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(status);

  return (
    <StudentPortalLayout title="Department Transfer" subtitle="Apply to move to another department and track every review stage">
      <div className="max-w-6xl mx-auto grid gap-6 lg:grid-cols-5">
        <form onSubmit={submit} className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4 h-fit">
          <div>
            <h2 className="font-bold text-slate-900 flex items-center gap-2"><Building2 className="w-4 h-4" /> New transfer request</h2>
            <p className="text-xs text-slate-500 mt-1">
              Current: {me?.department?.name || '—'} · {me?.program?.name || '—'}
            </p>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Destination department</label>
            <select
              value={form.toDepartmentId}
              onChange={(event) => setForm((prev) => ({ ...prev, toDepartmentId: event.target.value, toProgramId: '' }))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm bg-white"
              required
            >
              <option value="">Select department</option>
              {destinationDepartments.map((department) => (
                <option key={department.id} value={department.id}>{department.name} ({department.code})</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Destination program</label>
            <select
              value={form.toProgramId}
              onChange={(event) => setForm((prev) => ({ ...prev, toProgramId: event.target.value }))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm bg-white"
              required
              disabled={!form.toDepartmentId}
            >
              <option value="">Select program</option>
              {programs.map((program) => (
                <option key={program.id} value={program.id}>{program.name} ({program.code})</option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Semester</label>
              <select
                value={form.semester}
                onChange={(event) => setForm((prev) => ({ ...prev, semester: event.target.value }))}
                className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm bg-white"
              >
                <option value="">Active term</option>
                {TERMS.map((term) => <option key={term} value={term}>{term}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Academic year</label>
              <input
                value={form.academicYear}
                onChange={(event) => setForm((prev) => ({ ...prev, academicYear: event.target.value }))}
                className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
                placeholder={activeSemester ? String(activeSemester.year) : '2026'}
                maxLength={20}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Reason</label>
            <textarea
              value={form.reason}
              onChange={(event) => setForm((prev) => ({ ...prev, reason: event.target.value }))}
              rows={4}
              maxLength={2000}
              className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
              placeholder="Explain why you are requesting this transfer..."
              required
            />
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-60"
          >
            <Send className="w-4 h-4" /> {saving ? 'Submitting...' : 'Submit transfer request'}
          </button>
          <p className="text-[11px] text-slate-400">
            Your current department reviews first, followed by the receiving department, course equivalency, and the central registrar.
          </p>
        </form>

        <div className="lg:col-span-3 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-slate-900">My transfer requests</h2>
            <span className="text-xs font-semibold text-slate-500">{requests.length} request(s)</span>
          </div>

          {loading ? (
            <div className="space-y-3">{[0, 1, 2].map((row) => <div key={row} className="h-28 animate-pulse rounded-2xl bg-slate-100" />)}</div>
          ) : requests.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
              <FileText className="mx-auto mb-3 h-10 w-10 text-slate-300" />
              <p className="font-semibold text-slate-800">No transfer requests yet.</p>
              <p className="text-sm text-slate-500 mt-1">Submit a request to start the departmental review process.</p>
            </div>
          ) : (
            requests.map((request) => (
              <article key={request.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <RequestStatusBadge status={request.status} />
                      <span className="text-xs text-slate-400">{new Date(request.createdAt).toLocaleString()}</span>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                      <span>{request.fromDepartment?.name || 'Current department'}</span>
                      <ArrowRight className="h-4 w-4 text-slate-400" />
                      <span>{request.toDepartment?.name || 'Destination department'}</span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      {request.toProgram?.name || request.toProgramId} · {request.academicYear} {request.semester}
                    </p>
                  </div>
                  {canCancel(request.status) && (
                    <button
                      type="button"
                      onClick={() => cancel(request)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
                    >
                      <XCircle className="h-3.5 w-3.5" /> Cancel
                    </button>
                  )}
                </div>

                <p className="mt-3 text-sm text-slate-600">{request.reason}</p>

                {request.approvals?.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {request.approvals.map((approval) => (
                      <span key={approval.id} className="rounded-lg bg-slate-50 px-2.5 py-1 text-[11px] text-slate-600 border border-slate-100">
                        {approval.stage.replaceAll('_', ' ')}: <strong>{approval.status.replaceAll('_', ' ')}</strong>
                      </span>
                    ))}
                  </div>
                )}

                {request.transferableCredits > 0 && (
                  <p className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                    <BookOpen className="h-3.5 w-3.5" /> {request.transferableCredits} transfer credit(s) approved
                  </p>
                )}

                {request.equivalencies?.length > 0 && (
                  <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Course equivalencies</p>
                    <ul className="mt-2 space-y-1.5">
                      {request.equivalencies.map((equivalency) => (
                        <li key={equivalency.id} className="text-xs text-slate-600 flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-800">{equivalency.sourceCourseCode || equivalency.sourceCourse?.code}</span>
                          <ArrowRight className="h-3 w-3 text-slate-400" />
                          <span>{equivalency.targetCourseCode || equivalency.targetCourse?.code}</span>
                          <span className={`font-semibold ${equivalency.status === 'APPROVED' ? 'text-emerald-700' : 'text-slate-500'}`}>
                            {equivalency.status} · {equivalency.creditsAwarded} cr
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </article>
            ))
          )}
        </div>
      </div>
    </StudentPortalLayout>
  );
}
