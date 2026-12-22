import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowLeft, CheckCircle2, FileText, RefreshCw, Wallet, XCircle } from 'lucide-react';
import api from '../api/axios';
import RequestStatusBadge from '../components/RequestStatusBadge';
import { downloadUploadDocument, readErrorMessage } from '../utils/downloadDocument';

const STATUS_FILTERS = ['ALL', 'PENDING', 'CLEARANCE_PENDING', 'UNDER_REVIEW', 'COMPLETED', 'REJECTED', 'CANCELLED'];

export default function RegistrarWithdrawals() {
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
      const response = await api.get('/registrar/withdrawals', {
        params: statusFilter === 'ALL' ? {} : { status: statusFilter },
      });
      const data = Array.isArray(response.data?.data) ? response.data.data : [];
      setRequests(data);
      setSelectedId((prev) => (data.some((row) => row.id === prev) ? prev : data[0]?.id || null));
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to load withdrawal requests');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [statusFilter]);

  const selected = useMemo(
    () => requests.find((row) => row.id === selectedId) || null,
    [requests, selectedId],
  );

  const handleViewDocument = async () => {
    if (!selected?.supportingDocumentUrl) return;
    try {
      await downloadUploadDocument(selected.supportingDocumentUrl, 'withdrawal-supporting-document');
    } catch (error) {
      toast.error(await readErrorMessage(error));
    }
  };

  const act = async (path, body, message) => {
    if (!selected) return;
    setBusy(true);
    try {
      await api.put(`/registrar/withdrawals/${selected.id}${path}`, body);
      toast.success(message);
      setNote('');
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const canFinal = selected?.departmentReviewedAt
    && ['VERIFIED', 'NOT_REQUIRED'].includes(selected?.clearanceStatus)
    && ['UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(selected?.status);

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-7xl px-6 py-8 space-y-6">
        <div>
          <button type="button" onClick={() => navigate('/registrar')} className="mb-2 inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900">
            <ArrowLeft className="h-4 w-4" /> Back to registrar
          </button>
          <h1 className="text-2xl font-black text-slate-900">Withdrawals</h1>
          <p className="mt-1 text-sm text-slate-500">Review temporary/permanent withdrawals, verify financial clearance, and record the final decision.</p>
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
              <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">No withdrawal requests for this filter.</div>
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
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-600">{request.type}</span>
                  </div>
                  <p className="mt-2 font-semibold text-slate-900">{request.student?.user?.name || request.student?.studentId}</p>
                  <p className="text-xs text-slate-500">{request.student?.studentId} · {request.department?.code}</p>
                  <p className="mt-1 text-[11px] text-slate-400">Clearance: {String(request.clearanceStatus || 'PENDING').replaceAll('_', ' ')}</p>
                </button>
              ))
            )}
          </div>

          <div className="xl:col-span-3">
            {!selected ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">Select a withdrawal request to review.</div>
            ) : (
              <div className="space-y-4">
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <RequestStatusBadge status={selected.status} />
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-600">{selected.type}</span>
                      </div>
                      <h2 className="mt-2 text-lg font-black text-slate-900">{selected.student?.user?.name || selected.student?.studentId}</h2>
                      <p className="text-xs text-slate-500">{selected.student?.studentId} · {selected.department?.name} · {selected.program?.name}</p>
                    </div>
                    <div className="text-right text-xs text-slate-500">
                      <p>Submitted {new Date(selected.createdAt).toLocaleDateString()}</p>
                      <p>Student status: {selected.student?.status}</p>
                    </div>
                  </div>

                  <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">{selected.reason}</p>

                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <div className="rounded-xl border border-slate-100 p-3 text-xs">
                      <p className="font-bold uppercase tracking-wider text-slate-400">Effective date</p>
                      <p className="mt-1 font-semibold text-slate-700">{selected.effectiveDate ? new Date(selected.effectiveDate).toLocaleDateString() : 'Not set'}</p>
                    </div>
                    <div className="rounded-xl border border-slate-100 p-3 text-xs">
                      <p className="font-bold uppercase tracking-wider text-slate-400">Expected return</p>
                      <p className="mt-1 font-semibold text-slate-700">
                        {selected.expectedReturnDate ? new Date(selected.expectedReturnDate).toLocaleDateString() : selected.type === 'PERMANENT' ? 'Not applicable' : 'Not set'}
                      </p>
                    </div>
                  </div>

                  {selected.supportingDocumentUrl && (
                    <button
                      type="button"
                      onClick={handleViewDocument}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                    >
                      <FileText className="h-3.5 w-3.5" /> Download supporting document
                    </button>
                  )}
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="font-bold text-slate-900">Review</h3>
                  <div className="mt-3 flex flex-wrap gap-2 text-xs">
                    <span className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1 text-slate-600">
                      Department review: <strong>{selected.departmentReviewedAt ? 'completed' : 'pending'}</strong>
                    </span>
                    <span className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1 text-slate-600">
                      Financial clearance: <strong>{String(selected.clearanceStatus || 'PENDING').replaceAll('_', ' ')}</strong>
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
                      <>
                        <button type="button" disabled={busy} onClick={() => act('/department-review', { decision: 'APPROVED', note }, 'Department approved the withdrawal.')} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Department approve
                        </button>
                        <button type="button" disabled={busy} onClick={() => act('/department-review', { decision: 'REJECTED', note }, 'Department rejected the withdrawal.')} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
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
                        <button type="button" disabled={busy} onClick={() => act('/decision', { decision: 'APPROVED', note }, 'Withdrawal approved and student status updated.')} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-60">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Final approve
                        </button>
                        <button type="button" disabled={busy} onClick={() => act('/decision', { decision: 'REJECTED', note }, 'Withdrawal rejected.')} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                          <XCircle className="h-3.5 w-3.5" /> Final reject
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
