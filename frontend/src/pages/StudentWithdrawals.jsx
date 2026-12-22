import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { CalendarDays, FileText, Paperclip, Send, XCircle } from 'lucide-react';
import api from '../api/axios';
import StudentPortalLayout from '../components/StudentPortalLayout';
import RequestStatusBadge from '../components/RequestStatusBadge';
import { downloadUploadDocument, readErrorMessage } from '../utils/downloadDocument';

const WITHDRAWAL_TYPES = [
  { value: 'TEMPORARY', label: 'Temporary (leave of absence)' },
  { value: 'PERMANENT', label: 'Permanent' },
];

export default function StudentWithdrawals() {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    type: 'TEMPORARY',
    reason: '',
    effectiveDate: '',
    expectedReturnDate: '',
  });
  const [document, setDocument] = useState(null);
  const [fileInputKey, setFileInputKey] = useState(0);

  const load = async () => {
    setLoading(true);
    try {
      const response = await api.get('/student/withdrawal-requests');
      setRequests(Array.isArray(response.data?.data) ? response.data.data : []);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to load withdrawal requests');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleViewDocument = async (url) => {
    try {
      await downloadUploadDocument(url, 'withdrawal-supporting-document');
    } catch (error) {
      toast.error(await readErrorMessage(error));
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!form.reason.trim()) {
      toast.error('A withdrawal reason is required.');
      return;
    }
    if (form.type === 'TEMPORARY' && form.effectiveDate && form.expectedReturnDate
      && form.expectedReturnDate <= form.effectiveDate) {
      toast.error('Expected return date must be after the effective date.');
      return;
    }

    setSaving(true);
    try {
      const payload = new FormData();
      payload.append('type', form.type);
      payload.append('reason', form.reason);
      if (form.effectiveDate) payload.append('effectiveDate', form.effectiveDate);
      if (form.expectedReturnDate) payload.append('expectedReturnDate', form.expectedReturnDate);
      if (document) payload.append('document', document);

      await api.post('/student/withdrawal-requests', payload, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      toast.success('Withdrawal request submitted.');
      setForm({ type: 'TEMPORARY', reason: '', effectiveDate: '', expectedReturnDate: '' });
      setDocument(null);
      setFileInputKey((key) => key + 1);
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to submit withdrawal request');
    } finally {
      setSaving(false);
    }
  };

  const cancel = async (request) => {
    if (!window.confirm('Cancel this withdrawal request?')) return;
    try {
      await api.put(`/student/withdrawal-requests/${request.id}/cancel`, { reason: 'Cancelled from the student portal' });
      toast.success('Withdrawal request cancelled.');
      await load();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to cancel withdrawal request');
    }
  };

  const canCancel = (status) => ['PENDING', 'UNDER_REVIEW', 'CLEARANCE_PENDING'].includes(status);

  return (
    <StudentPortalLayout title="Withdrawal" subtitle="Request a temporary leave or permanent withdrawal and track the decision">
      <div className="max-w-6xl mx-auto grid gap-6 lg:grid-cols-5">
        <form onSubmit={submit} className="lg:col-span-2 space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm h-fit">
          <div>
            <h2 className="font-bold text-slate-900 flex items-center gap-2"><FileText className="w-4 h-4" /> New withdrawal request</h2>
            <p className="mt-1 text-xs text-slate-500">
              Your student status stays unchanged until the final registrar approval.
            </p>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Withdrawal type</label>
            <select
              value={form.type}
              onChange={(event) => setForm((prev) => ({ ...prev, type: event.target.value }))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm bg-white"
            >
              {WITHDRAWAL_TYPES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Effective date</label>
              <input
                type="date"
                value={form.effectiveDate}
                onChange={(event) => setForm((prev) => ({ ...prev, effectiveDate: event.target.value }))}
                className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Expected return</label>
              <input
                type="date"
                value={form.expectedReturnDate}
                onChange={(event) => setForm((prev) => ({ ...prev, expectedReturnDate: event.target.value }))}
                disabled={form.type === 'PERMANENT'}
                className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm disabled:bg-slate-50 disabled:text-slate-400"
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
              placeholder="Explain the circumstances for this withdrawal..."
              className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Supporting document</label>
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 px-3 py-4 text-sm text-slate-500 hover:bg-slate-50">
              <Paperclip className="h-4 w-4" />
              {document ? document.name : 'Attach JPG, PNG, or PDF (optional)'}
              <input
                key={fileInputKey}
                type="file"
                accept=".jpg,.jpeg,.png,.pdf"
                className="hidden"
                onChange={(event) => setDocument(event.target.files?.[0] || null)}
              />
            </label>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-60"
          >
            <Send className="h-4 w-4" /> {saving ? 'Submitting...' : 'Submit withdrawal request'}
          </button>
        </form>

        <div className="lg:col-span-3 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-slate-900">My withdrawal requests</h2>
            <span className="text-xs font-semibold text-slate-500">{requests.length} request(s)</span>
          </div>

          {loading ? (
            <div className="space-y-3">{[0, 1, 2].map((row) => <div key={row} className="h-28 animate-pulse rounded-2xl bg-slate-100" />)}</div>
          ) : requests.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
              <FileText className="mx-auto mb-3 h-10 w-10 text-slate-300" />
              <p className="font-semibold text-slate-800">No withdrawal requests yet.</p>
            </div>
          ) : (
            requests.map((request) => (
              <article key={request.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <RequestStatusBadge status={request.status} />
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-600">{request.type}</span>
                      <span className="text-xs text-slate-400">{new Date(request.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="mt-3 text-sm text-slate-600">{request.reason}</p>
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

                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <p className="flex items-center gap-1.5 text-xs text-slate-500">
                    <CalendarDays className="h-3.5 w-3.5" /> Effective: {request.effectiveDate ? new Date(request.effectiveDate).toLocaleDateString() : 'Not set'}
                  </p>
                  <p className="flex items-center gap-1.5 text-xs text-slate-500">
                    <CalendarDays className="h-3.5 w-3.5" /> Return: {request.expectedReturnDate ? new Date(request.expectedReturnDate).toLocaleDateString() : request.type === 'PERMANENT' ? 'Not applicable' : 'Not set'}
                  </p>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1 text-slate-600">
                    Department: <strong>{request.department?.name || '—'}</strong>
                  </span>
                  <span className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1 text-slate-600">
                    Finance clearance: <strong>{String(request.clearanceStatus || 'PENDING').replaceAll('_', ' ')}</strong>
                  </span>
                  {request.supportingDocumentUrl && (
                    <button
                      type="button"
                      onClick={() => handleViewDocument(request.supportingDocumentUrl)}
                      className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 font-semibold text-sky-700 hover:bg-sky-100"
                    >
                      <Paperclip className="h-3 w-3" /> Download supporting document
                    </button>
                  )}
                </div>

                {request.departmentReviewNote && (
                  <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                    Department note: {request.departmentReviewNote}
                  </p>
                )}
                {request.finalDecisionNote && (
                  <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                    Decision note: {request.finalDecisionNote}
                  </p>
                )}
              </article>
            ))
          )}
        </div>
      </div>
    </StudentPortalLayout>
  );
}
