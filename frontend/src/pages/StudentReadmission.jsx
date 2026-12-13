import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Building2, GraduationCap, Send, XCircle } from 'lucide-react';
import api from '../api/axios';
import StudentPortalLayout from '../components/StudentPortalLayout';
import RequestStatusBadge from '../components/RequestStatusBadge';

const ELIGIBLE_STATUSES = ['WITHDRAWN', 'ON_LEAVE', 'DROPPED'];
const TERMS = ['FALL', 'SPRING', 'SUMMER'];

export default function StudentReadmission() {
  const [requests, setRequests] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [me, setMe] = useState(null);
  const [activeSemester, setActiveSemester] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    targetDepartmentId: '',
    targetProgramId: '',
    academicYear: '',
    semester: '',
    reason: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const [requestsRes, departmentsRes, meRes, semesterRes] = await Promise.allSettled([
        api.get('/student/readmission-requests'),
        api.get('/academic/departments'),
        api.get('/student/me'),
        api.get('/academic/semesters/active'),
      ]);
      if (requestsRes.status === 'fulfilled') setRequests(requestsRes.value.data?.data || []);
      if (departmentsRes.status === 'fulfilled') setDepartments(departmentsRes.value.data?.data || []);
      if (meRes.status === 'fulfilled') {
        const student = meRes.value.data?.data || null;
        setMe(student);
        if (student?.department?.id) {
          setForm((prev) => ({
            ...prev,
            targetDepartmentId: prev.targetDepartmentId || student.department.id,
            targetProgramId: prev.targetProgramId || student.program?.id || '',
          }));
        }
      }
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
      toast.error(error.response?.data?.message || 'Failed to load readmission applications');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const eligible = ELIGIBLE_STATUSES.includes(me?.status);
  const programs = useMemo(() => {
    const department = departments.find((row) => row.id === form.targetDepartmentId);
    return Array.isArray(department?.programs) ? department.programs.filter((program) => !program.isDeleted) : [];
  }, [departments, form.targetDepartmentId]);

  const submit = async (event) => {
    event.preventDefault();
    if (!form.targetDepartmentId || !form.targetProgramId || !form.reason.trim()) {
      toast.error('Department, program, and reason are required.');
      return;
    }
    setSaving(true);
    try {
      await api.post('/student/readmission-requests', form);
      toast.success('Readmission application submitted.');
      setForm((prev) => ({ ...prev, reason: '' }));
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to submit readmission application');
    } finally {
      setSaving(false);
    }
  };

  const cancel = async (request) => {
    if (!window.confirm('Cancel this readmission application?')) return;
    try {
      await api.put(`/student/readmission-requests/${request.id}/cancel`, { reason: 'Cancelled from the student portal' });
      toast.success('Readmission application cancelled.');
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to cancel readmission application');
    }
  };

  const canCancel = (status) => ['PENDING', 'UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(status);

  return (
    <StudentPortalLayout title="Readmission" subtitle="Apply to resume your studies after withdrawal or leave">
      <div className="max-w-6xl mx-auto grid gap-6 lg:grid-cols-5">
        <form onSubmit={submit} className="lg:col-span-2 space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm h-fit">
          <div>
            <h2 className="font-bold text-slate-900 flex items-center gap-2"><GraduationCap className="w-4 h-4" /> New readmission application</h2>
            <p className="mt-1 text-xs text-slate-500">
              Current status: <strong>{me?.status || '—'}</strong>. Readmission is available to withdrawn, on-leave, or dropped students.
            </p>
          </div>

          {!loading && !eligible && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              You are not currently eligible to apply. Contact the registrar if your status is incorrect.
            </div>
          )}

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Department</label>
            <select
              value={form.targetDepartmentId}
              onChange={(event) => setForm((prev) => ({ ...prev, targetDepartmentId: event.target.value, targetProgramId: '' }))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm bg-white"
              required
              disabled={!eligible}
            >
              <option value="">Select department</option>
              {departments.map((department) => (
                <option key={department.id} value={department.id}>{department.name} ({department.code})</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Program</label>
            <select
              value={form.targetProgramId}
              onChange={(event) => setForm((prev) => ({ ...prev, targetProgramId: event.target.value }))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm bg-white"
              required
              disabled={!eligible || !form.targetDepartmentId}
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
                disabled={!eligible}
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
                disabled={!eligible}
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
              placeholder="Explain your readiness and reason for returning..."
              required
              disabled={!eligible}
            />
          </div>

          <button
            type="submit"
            disabled={saving || !eligible}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-60"
          >
            <Send className="h-4 w-4" /> {saving ? 'Submitting...' : 'Apply for readmission'}
          </button>
        </form>

        <div className="lg:col-span-3 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-slate-900">My readmission applications</h2>
            <span className="text-xs font-semibold text-slate-500">{requests.length} application(s)</span>
          </div>

          {loading ? (
            <div className="space-y-3">{[0, 1, 2].map((row) => <div key={row} className="h-28 animate-pulse rounded-2xl bg-slate-100" />)}</div>
          ) : requests.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
              <Building2 className="mx-auto mb-3 h-10 w-10 text-slate-300" />
              <p className="font-semibold text-slate-800">No readmission applications yet.</p>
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
                    <p className="mt-3 text-sm font-semibold text-slate-900">
                      {request.targetDepartment?.name || 'Department'} · {request.targetProgram?.name || 'Program'}
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      Previous status: {request.previousStatus || '—'} · {request.academicYear || '—'} {request.semester || ''}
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

                <div className="mt-3 flex flex-wrap gap-2 text-xs">
                  <span className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1 text-slate-600">
                    Records verified: <strong>{request.recordsVerifiedAt ? 'Yes' : 'Pending'}</strong>
                  </span>
                  <span className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1 text-slate-600">
                    Department review: <strong>{request.departmentReviewedAt ? 'Completed' : 'Pending'}</strong>
                  </span>
                  <span className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1 text-slate-600">
                    Finance clearance: <strong>{String(request.clearanceStatus || 'PENDING').replaceAll('_', ' ')}</strong>
                  </span>
                </div>

                {request.registrationEligibility && (
                  <p className={`mt-3 text-xs font-semibold ${request.registrationEligibility.eligible ? 'text-emerald-700' : 'text-amber-700'}`}>
                    Future registration: {request.registrationEligibility.eligible ? 'eligible' : request.registrationEligibility.reasons?.join('; ')}
                  </p>
                )}
                {request.finalDecisionNote && (
                  <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{request.finalDecisionNote}</p>
                )}
              </article>
            ))
          )}
        </div>
      </div>
    </StudentPortalLayout>
  );
}
