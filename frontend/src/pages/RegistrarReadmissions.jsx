import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowLeft, CheckCircle2, FileSearch, GraduationCap, RefreshCw, Wallet, XCircle } from 'lucide-react';
import api from '../api/axios';
import RequestStatusBadge from '../components/RequestStatusBadge';

const STATUS_FILTERS = ['ALL', 'PENDING', 'UNDER_REVIEW', 'CLEARANCE_PENDING', 'COMPLETED', 'REJECTED', 'CANCELLED'];

export default function RegistrarReadmissions() {
  const navigate = useNavigate();
  const [requests, setRequests] = useState([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const response = await api.get('/registrar/readmissions', {
        params: statusFilter === 'ALL' ? {} : { status: statusFilter },
      });
      const data = Array.isArray(response.data?.data) ? response.data.data : [];
      setRequests(data);
      setSelectedId((prev) => (data.some((row) => row.id === prev) ? prev : data[0]?.id || null));
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to load readmission applications');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [statusFilter]);

  const selected = useMemo(
    () => requests.find((row) => row.id === selectedId) || null,
    [requests, selectedId],
  );

  const act = async (path, body, message) => {
    if (!selected) return;
    setBusy(true);
    try {
      await api.put(`/registrar/readmissions/${selected.id}${path}`, body);
      toast.success(message);
      setNote('');
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const canFinal = selected?.recordsVerifiedAt && selected?.departmentReviewedAt
    && ['VERIFIED', 'NOT_REQUIRED'].includes(selected?.clearanceStatus)
    && ['UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(selected?.status);

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-7xl px-6 py-8 space-y-6">
        <div>
          <button type="button" onClick={() => navigate('/registrar')} className="mb-2 inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900">
            <ArrowLeft className="h-4 w-4" /> Back to registrar
          </button>
          <h1 className="text-2xl font-black text-slate-900">Readmissions</h1>
          <p className="mt-1 text-sm text-slate-500">Verify previous records, review the department decision, confirm clearance, and reactivate students.</p>
        </div>

        <div className="flex flex-wrap gap-2">
          {STATUS_FILTERS.map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setStatusFilter(status)}
              className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                statusFilter === status ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
              }`}
            >
              {status.replaceAll('_', ' ')}
            </button>
          ))}
          <button type="button" onClick={load} className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>

        <div className="grid gap-6 xl:grid-cols-5">
          <div className="xl:col-span-2 space-y-3">
            {loading ? (
              <div className="space-y-3">{[0, 1, 2].map((row) => <div key={row} className="h-24 animate-pulse rounded-2xl bg-slate-200" />)}</div>
            ) : requests.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">No readmission applications for this filter.</div>
            ) : (
              requests.map((request) => (
                <button
                  key={request.id}
                  type="button"
                  onClick={() => { setSelectedId(request.id); setNote(''); }}
                  className={`w-full rounded-2xl border p-4 text-left shadow-sm transition ${
                    selectedId === request.id ? 'border-slate-900 bg-white ring-1 ring-slate-900' : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <RequestStatusBadge status={request.status} />
                    <span className="text-[11px] text-slate-400">{new Date(request.createdAt).toLocaleDateString()}</span>
                  </div>
                  <p className="mt-2 font-semibold text-slate-900">{request.student?.user?.name || request.student?.studentId}</p>
                  <p className="text-xs text-slate-500">{request.student?.studentId} · previous {request.previousStatus || '—'}</p>
                  <p className="mt-1 text-[11px] text-slate-400">{request.targetDepartment?.code} · {request.targetProgram?.code}</p>
                </button>
              ))
            )}
          </div>

          <div className="xl:col-span-3">
            {!selected ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">Select a readmission application to review.</div>
            ) : (
              <div className="space-y-4">
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <RequestStatusBadge status={selected.status} />
                        <span className="text-xs text-slate-400">{selected.academicYear} {selected.semester}</span>
                      </div>
                      <h2 className="mt-2 text-lg font-black text-slate-900">{selected.student?.user?.name || selected.student?.studentId}</h2>
                      <p className="text-xs text-slate-500">
                        {selected.student?.studentId} · previous status: {selected.previousStatus || '—'} · current: {selected.student?.status}
                      </p>
                    </div>
                    <div className="text-right text-xs text-slate-500">
                      <p>Target department</p>
                      <p className="font-bold text-slate-700">{selected.targetDepartment?.name}</p>
                      <p>{selected.targetProgram?.name}</p>
                    </div>
                  </div>
                  <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">{selected.reason}</p>
                </div>

                {selected.recordSnapshot && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                    <h3 className="font-bold text-slate-900">Verified previous record</h3>
                    <p className="mt-1 text-xs text-slate-500">
                      Captured {selected.recordSnapshot.capturedAt ? new Date(selected.recordSnapshot.capturedAt).toLocaleString() : '—'}
                    </p>
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {[
                        ['Section enrollments', selected.recordSnapshot.academicHistory?.sectionEnrollments],
                        ['Legacy enrollments', selected.recordSnapshot.academicHistory?.legacyEnrollments],
                        ['Grades', selected.recordSnapshot.academicHistory?.grades],
                        ['Registrations', selected.recordSnapshot.academicHistory?.semesterRegistrations],
                        ['Payments', selected.recordSnapshot.financialHistory?.payments],
                        ['Invoices', selected.recordSnapshot.financialHistory?.invoices],
                        ['CGPA', selected.recordSnapshot.cumulativeGPA],
                        ['Outstanding', selected.recordSnapshot.financialHistory?.outstandingBalance],
                      ].map(([label, value]) => (
                        <div key={label} className="rounded-xl border border-slate-100 p-2.5">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
                          <p className="mt-0.5 text-sm font-bold text-slate-800">{value ?? 0}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="font-bold text-slate-900">Review</h3>
                  <div className="mt-3 flex flex-wrap gap-2 text-xs">
                    <span className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1 text-slate-600">
                      Records: <strong>{selected.recordsVerifiedAt ? 'verified' : 'pending'}</strong>
                    </span>
                    <span className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1 text-slate-600">
                      Department: <strong>{selected.departmentReviewedAt ? 'completed' : 'pending'}</strong>
                    </span>
                    <span className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1 text-slate-600">
                      Finance: <strong>{String(selected.clearanceStatus || 'PENDING').replaceAll('_', ' ')}</strong>
                    </span>
                  </div>

                  {selected.departmentReviewNote && (
                    <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">Department note: {selected.departmentReviewNote}</p>
                  )}
                  {selected.clearanceNote && (
                    <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">Clearance note: {selected.clearanceNote}</p>
                  )}
                  {selected.finalDecisionNote && (
                    <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">Final note: {selected.finalDecisionNote}</p>
                  )}

                  <label className="mt-4 block text-xs font-bold uppercase tracking-wider text-slate-500">Review note</label>
                  <textarea
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    rows={2}
                    maxLength={2000}
                    className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                    placeholder="Optional note recorded with the next action..."
                  />

                  <div className="mt-3 flex flex-wrap gap-2">
                    {selected.status === 'PENDING' && (
                      <button type="button" disabled={busy} onClick={() => act('/verify-records', { note }, 'Previous records verified.')} className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-60">
                        <FileSearch className="h-3.5 w-3.5" /> Verify previous records
                      </button>
                    )}

                    {selected.status === 'UNDER_REVIEW' && selected.recordsVerifiedAt && !selected.departmentReviewedAt && (
                      <>
                        <button type="button" disabled={busy} onClick={() => act('/department-review', { decision: 'APPROVED', note }, 'Department approved the readmission.')} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Department approve
                        </button>
                        <button type="button" disabled={busy} onClick={() => act('/department-review', { decision: 'REJECTED', note }, 'Department rejected the readmission.')} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                          <XCircle className="h-3.5 w-3.5" /> Reject
                        </button>
                      </>
                    )}

                    {['CLEARANCE_PENDING', 'UNDER_REVIEW'].includes(selected.status) && selected.departmentReviewedAt
                      && ['PENDING', 'REJECTED'].includes(selected.clearanceStatus) && (
                      <>
                        <button type="button" disabled={busy} onClick={() => act('/clearance', { status: 'VERIFIED', note }, 'Financial clearance verified.')} className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-60">
                          <Wallet className="h-3.5 w-3.5" /> Verify clearance
                        </button>
                        <button type="button" disabled={busy} onClick={() => act('/clearance', { status: 'REJECTED', note }, 'Financial clearance rejected.')} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 px-3 py-2 text-xs font-semibold text-amber-700 hover:bg-amber-50 disabled:opacity-60">
                          <XCircle className="h-3.5 w-3.5" /> Reject clearance
                        </button>
                      </>
                    )}

                    {canFinal && (
                      <>
                        <button type="button" disabled={busy} onClick={() => act('/decision', { decision: 'APPROVED', note }, 'Readmission approved. Student reactivated.')} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-60">
                          <GraduationCap className="h-3.5 w-3.5" /> Final approve
                        </button>
                        <button type="button" disabled={busy} onClick={() => act('/decision', { decision: 'REJECTED', note }, 'Readmission rejected.')} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                          <XCircle className="h-3.5 w-3.5" /> Final reject
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {selected.registrationEligibility && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-600">
                    Future registration eligibility: <strong>{selected.registrationEligibility.eligible ? 'Eligible' : selected.registrationEligibility.reasons?.join('; ')}</strong>
                    {selected.registrationEligibility.outstandingBalance > 0 && (
                      <span> · Outstanding ETB {Number(selected.registrationEligibility.outstandingBalance).toFixed(2)}</span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
