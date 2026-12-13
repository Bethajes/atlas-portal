import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowLeft, ArrowRight, CheckCircle2, FileSearch, GraduationCap, RefreshCw, XCircle } from 'lucide-react';
import api from '../api/axios';
import RequestStatusBadge from '../components/RequestStatusBadge';

const STATUS_FILTERS = ['ALL', 'PENDING', 'UNDER_REVIEW', 'CLEARANCE_PENDING', 'APPROVED', 'COMPLETED', 'REJECTED', 'CANCELLED'];

export default function RegistrarTransfers() {
  const navigate = useNavigate();
  const [requests, setRequests] = useState([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [candidates, setCandidates] = useState(null);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const [manual, setManual] = useState({ sourceCourseId: '', targetCourseId: '', creditsAwarded: '' });

  const load = async () => {
    setLoading(true);
    try {
      const response = await api.get('/registrar/transfers', {
        params: statusFilter === 'ALL' ? {} : { status: statusFilter },
      });
      const data = Array.isArray(response.data?.data) ? response.data.data : [];
      setRequests(data);
      setSelectedId((prev) => (data.some((row) => row.id === prev) ? prev : data[0]?.id || null));
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to load transfer requests');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [statusFilter]);

  const selected = useMemo(
    () => requests.find((row) => row.id === selectedId) || null,
    [requests, selectedId],
  );

  const stageApproved = (stage) => (selected?.approvals || []).some((row) => row.stage === stage && row.status === 'APPROVED');

  const act = async (path, body, message) => {
    if (!selected) return;
    setBusy(true);
    try {
      await api.put(`/registrar/transfers/${selected.id}${path}`, body);
      toast.success(message);
      setNote('');
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const loadCandidates = async () => {
    if (!selected) return;
    setCandidateLoading(true);
    try {
      const response = await api.get(`/registrar/transfers/${selected.id}/equivalency-candidates`);
      setCandidates(response.data?.data || null);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to load equivalency candidates');
    } finally {
      setCandidateLoading(false);
    }
  };

  const evaluate = async (rows, message) => {
    if (!selected) return;
    setBusy(true);
    try {
      await api.put(`/registrar/transfers/${selected.id}/equivalencies`, {
        equivalencies: rows,
        comments: note || undefined,
      });
      toast.success(message);
      setNote('');
      await loadCandidates();
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Equivalency evaluation failed');
    } finally {
      setBusy(false);
    }
  };

  const approveSuggestion = (suggestion) => evaluate([{
    sourceCourseId: suggestion.sourceCourseId,
    targetCourseId: suggestion.targetCourseId,
    creditsAwarded: suggestion.creditsAwarded,
    status: 'APPROVED',
  }], 'Equivalency approved.');

  const rejectSuggestion = (suggestion) => evaluate([{
    sourceCourseId: suggestion.sourceCourseId,
    targetCourseId: suggestion.targetCourseId,
    status: 'REJECTED',
  }], 'Equivalency rejected.');

  const submitManual = () => {
    if (!manual.sourceCourseId || !manual.targetCourseId) {
      toast.error('Select both a source and a target course.');
      return;
    }
    evaluate([{
      sourceCourseId: manual.sourceCourseId,
      targetCourseId: manual.targetCourseId,
      creditsAwarded: manual.creditsAwarded === '' ? undefined : Number(manual.creditsAwarded),
      status: 'APPROVED',
    }], 'Manual equivalency approved.');
    setManual({ sourceCourseId: '', targetCourseId: '', creditsAwarded: '' });
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-7xl px-6 py-8 space-y-6">
        <div>
          <button type="button" onClick={() => navigate('/registrar')} className="mb-2 inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900">
            <ArrowLeft className="h-4 w-4" /> Back to registrar
          </button>
          <h1 className="text-2xl font-black text-slate-900">Department Transfers</h1>
          <p className="mt-1 text-sm text-slate-500">Review current/receiving departments, evaluate course equivalencies, decide, and finalize transfers.</p>
        </div>

        <div className="flex flex-wrap gap-2">
          {STATUS_FILTERS.map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setStatusFilter(status)}
              className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                statusFilter === status
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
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
              <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">No transfer requests for this filter.</div>
            ) : (
              requests.map((request) => (
                <button
                  key={request.id}
                  type="button"
                  onClick={() => { setSelectedId(request.id); setCandidates(null); setNote(''); }}
                  className={`w-full rounded-2xl border p-4 text-left shadow-sm transition ${
                    selectedId === request.id ? 'border-slate-900 bg-white ring-1 ring-slate-900' : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <RequestStatusBadge status={request.status} />
                    <span className="text-[11px] text-slate-400">{new Date(request.createdAt).toLocaleDateString()}</span>
                  </div>
                  <p className="mt-2 font-semibold text-slate-900">{request.student?.user?.name || request.student?.studentId}</p>
                  <p className="text-xs text-slate-500">{request.student?.studentId}</p>
                  <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                    <span>{request.fromDepartment?.code || '—'}</span>
                    <ArrowRight className="h-3 w-3 text-slate-400" />
                    <span>{request.toDepartment?.code || '—'}</span>
                    <span>· {request.toProgram?.code || ''}</span>
                  </p>
                  {request.transferableCredits > 0 && (
                    <p className="mt-1 text-[11px] font-semibold text-emerald-700">{request.transferableCredits} transfer credit(s)</p>
                  )}
                </button>
              ))
            )}
          </div>

          <div className="xl:col-span-3">
            {!selected ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">Select a request to review.</div>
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
                      <p className="text-xs text-slate-500">{selected.student?.studentId} · student status: {selected.student?.status}</p>
                    </div>
                    <div className="text-right text-xs text-slate-500">
                      <p>{selected.fromDepartment?.name}</p>
                      <p className="font-bold text-slate-700">→ {selected.toDepartment?.name}</p>
                      <p>{selected.toProgram?.name}</p>
                    </div>
                  </div>
                  <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">{selected.reason}</p>

                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <div className="rounded-xl border border-slate-100 p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Capacity</p>
                      <p className="text-sm font-semibold text-slate-800">
                        {selected.toDepartment?.capacity ? `${selected.toDepartment.capacity} configured` : 'Unlimited / not set'}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-100 p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Transferable credits</p>
                      <p className="text-sm font-semibold text-slate-800">{selected.transferableCredits || 0}</p>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="font-bold text-slate-900">Review timeline</h3>
                  {selected.approvals?.length ? (
                    <ol className="mt-3 space-y-2">
                      {selected.approvals.map((approval) => (
                        <li key={approval.id} className="flex items-start gap-2 rounded-xl border border-slate-100 px-3 py-2">
                          <CheckCircle2 className={`mt-0.5 h-4 w-4 ${approval.status === 'REJECTED' ? 'text-red-500' : 'text-emerald-500'}`} />
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-800">{approval.stage.replaceAll('_', ' ')} · {approval.status}</p>
                            <p className="text-[11px] text-slate-500">
                              {approval.reviewedBy?.name || 'Staff'} · {new Date(approval.createdAt).toLocaleString()}
                            </p>
                            {approval.comments && <p className="mt-1 text-xs text-slate-600">{approval.comments}</p>}
                          </div>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="mt-2 text-sm text-slate-500">No review records yet.</p>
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
                      <>
                        <button type="button" disabled={busy} onClick={() => act('/current-department-review', { decision: 'APPROVED', comments: note }, 'Current department approved the transfer.')} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Current dept approve
                        </button>
                        <button type="button" disabled={busy} onClick={() => act('/current-department-review', { decision: 'REJECTED', comments: note }, 'Current department rejected the transfer.')} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                          <XCircle className="h-3.5 w-3.5" /> Reject
                        </button>
                      </>
                    )}

                    {selected.status === 'UNDER_REVIEW' && stageApproved('CURRENT_DEPARTMENT') && !stageApproved('RECEIVING_DEPARTMENT') && (
                      <>
                        <button type="button" disabled={busy} onClick={() => act('/receiving-department-review', { decision: 'APPROVED', comments: note }, 'Receiving department approved the transfer.')} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Receiving dept approve
                        </button>
                        <button type="button" disabled={busy} onClick={() => act('/receiving-department-review', { decision: 'REJECTED', comments: note }, 'Receiving department rejected the transfer.')} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                          <XCircle className="h-3.5 w-3.5" /> Reject
                        </button>
                      </>
                    )}

                    {['UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(selected.status) && stageApproved('CURRENT_DEPARTMENT') && stageApproved('RECEIVING_DEPARTMENT') && (
                      <button type="button" disabled={busy || candidateLoading} onClick={loadCandidates} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                        <FileSearch className="h-3.5 w-3.5" /> {candidateLoading ? 'Loading...' : 'Load equivalency candidates'}
                      </button>
                    )}

                    {['UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(selected.status) && stageApproved('CURRENT_DEPARTMENT') && stageApproved('RECEIVING_DEPARTMENT') && stageApproved('COURSE_EQUIVALENCY') && (
                      <>
                        <button type="button" disabled={busy} onClick={() => act('/decision', { decision: 'APPROVED', note }, 'Transfer approved. Finalize it when ready.')} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-60">
                          <GraduationCap className="h-3.5 w-3.5" /> Final approve
                        </button>
                        <button type="button" disabled={busy} onClick={() => act('/decision', { decision: 'REJECTED', note }, 'Transfer rejected.')} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                          <XCircle className="h-3.5 w-3.5" /> Final reject
                        </button>
                      </>
                    )}

                    {selected.status === 'APPROVED' && (
                      <button type="button" disabled={busy} onClick={() => act('/finalize', {}, 'Transfer finalized. Student record moved.')} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Finalize transfer
                      </button>
                    )}
                  </div>
                </div>

                {selected.equivalencies?.length > 0 && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                    <h3 className="font-bold text-slate-900">Evaluated equivalencies</h3>
                    <div className="mt-3 space-y-2">
                      {selected.equivalencies.map((row) => (
                        <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 px-3 py-2 text-xs">
                          <span>
                            <strong>{row.sourceCourse?.code}</strong> {row.sourceCourse?.title} → <strong>{row.targetCourse?.code}</strong> {row.targetCourse?.title}
                          </span>
                          <span className={`font-bold ${row.status === 'APPROVED' ? 'text-emerald-700' : 'text-slate-500'}`}>{row.status} · {row.creditsAwarded} cr</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {candidates && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-bold text-slate-900">Course equivalency</h3>
                      <span className="text-xs text-slate-500">{candidates.suggestions?.length || 0} suggested match(es)</span>
                    </div>

                    {candidates.suggestions?.length > 0 && (
                      <div className="mt-3 space-y-2">
                        {candidates.suggestions.map((suggestion) => (
                          <div key={`${suggestion.sourceCourseId}-${suggestion.targetCourseId}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 px-3 py-2 text-xs">
                            <span>
                              <strong>{suggestion.sourceCourseCode}</strong> → <strong>{suggestion.targetCourseCode}</strong>
                              <span className="text-slate-400"> · {suggestion.match} match · {suggestion.creditsAwarded} cr</span>
                            </span>
                            <span className="flex gap-1.5">
                              <button type="button" disabled={busy} onClick={() => approveSuggestion(suggestion)} className="rounded-lg bg-emerald-600 px-2.5 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">Approve</button>
                              <button type="button" disabled={busy} onClick={() => rejectSuggestion(suggestion)} className="rounded-lg border border-red-200 px-2.5 py-1.5 font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">Reject</button>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="mt-4 rounded-xl border border-slate-100 bg-slate-50 p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Manual mapping</p>
                      <div className="mt-2 grid gap-2 sm:grid-cols-3">
                        <select value={manual.sourceCourseId} onChange={(event) => setManual((prev) => ({ ...prev, sourceCourseId: event.target.value }))} className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs">
                          <option value="">Source course</option>
                          {candidates.sourceCourses?.map((course) => (
                            <option key={course.id} value={course.id}>{course.code} — {course.title}</option>
                          ))}
                        </select>
                        <select value={manual.targetCourseId} onChange={(event) => setManual((prev) => ({ ...prev, targetCourseId: event.target.value }))} className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs">
                          <option value="">Target course</option>
                          {candidates.targetCourses?.map((course) => (
                            <option key={course.id} value={course.id}>{course.code} — {course.title}</option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min="0"
                          value={manual.creditsAwarded}
                          onChange={(event) => setManual((prev) => ({ ...prev, creditsAwarded: event.target.value }))}
                          placeholder="Credits"
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                        />
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button type="button" disabled={busy} onClick={submitManual} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-60">
                          Record approved mapping
                        </button>
                        <button type="button" disabled={busy} onClick={() => evaluate([], 'Equivalency review completed with no approved mappings.')} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60">
                          No equivalencies apply
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {selected.finalDecisionNote && (
                  <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                    Final decision note: {selected.finalDecisionNote}
                  </div>
                )}
                {selected.registrationEligibility && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-600">
                    Future registration eligibility: <strong>{selected.registrationEligibility.eligible ? 'Eligible' : selected.registrationEligibility.reasons?.join('; ')}</strong>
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
