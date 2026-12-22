import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import api from '../api/axios';
import { downloadUploadDocument, readErrorMessage } from '../utils/downloadDocument';
import {
  AlertCircle,
  Ban,
  Check,
  ChevronLeft,
  CreditCard,
  Download,
  FileText,
  Receipt,
  RefreshCw,
  Search,
  Undo2,
  XCircle,
} from 'lucide-react';

const TABS = ['PENDING', 'VERIFIED', 'REJECTED', 'REVERSED', 'ALL', 'OUTSTANDING'];

const statusStyles = {
  VERIFIED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  SUCCESSFUL: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  SUCCESS: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  PENDING: 'bg-amber-50 text-amber-700 border-amber-200',
  PROCESSING: 'bg-blue-50 text-blue-700 border-blue-200',
  REJECTED: 'bg-red-50 text-red-700 border-red-200',
  FAILED: 'bg-red-50 text-red-700 border-red-200',
  REFUNDED: 'bg-slate-100 text-slate-700 border-slate-200',
  REVERSED: 'bg-slate-100 text-slate-700 border-slate-200',
  EXPIRED: 'bg-slate-100 text-slate-500 border-slate-200',
};

const StatusPill = ({ value }) => (
  <span
    className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${
      statusStyles[value] || 'bg-slate-100 text-slate-600 border-slate-200'
    }`}
  >
    {String(value || 'UNKNOWN').replaceAll('_', ' ')}
  </span>
);

const formatMoney = (value) => `ETB ${Number(value || 0).toLocaleString()}`;

const RegistrarPayments = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialStatus = TABS.includes(searchParams.get('status'))
    ? searchParams.get('status')
    : 'PENDING';

  const [tab, setTab] = useState(initialStatus);
  const [payments, setPayments] = useState([]);
  const [unpaidStudents, setUnpaidStudents] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [reviewNotes, setReviewNotes] = useState('');
  const [message, setMessage] = useState({ type: '', text: '' });

  const showMessage = (type, text) => setMessage({ type, text });

  const selectedPayment = useMemo(
    () => payments.find((payment) => payment.id === selectedId) || null,
    [payments, selectedId]
  );

  const fetchPayments = async (activeTab = tab) => {
    try {
      setLoading(true);
      setMessage({ type: '', text: '' });
      if (activeTab === 'OUTSTANDING') {
        const response = await api.get('/registrar/students/unpaid');
        setUnpaidStudents(response.data.data || []);
        setPayments([]);
        setSelectedId(null);
        return;
      }

      const params = {};
      if (activeTab !== 'ALL') params.status = activeTab;
      if (searchTerm.trim()) params.search = searchTerm.trim();
      const response = await api.get('/payments/admin/payments', { params });
      const rows = response.data.payments || [];
      setPayments(rows);
      setUnpaidStudents([]);
      setSelectedId((current) =>
        rows.some((payment) => payment.id === current) ? current : rows[0]?.id || null
      );
    } catch (error) {
      console.error('Failed to fetch payments:', error);
      showMessage('error', await readErrorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPayments(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    if (!message.text) return undefined;
    const timer = setTimeout(() => setMessage({ type: '', text: '' }), 6000);
    return () => clearTimeout(timer);
  }, [message.text]);

  const handleSearch = (event) => {
    event.preventDefault();
    fetchPayments(tab);
  };

  const handleDownloadProof = async (payment = selectedPayment) => {
    if (!payment?.proofUrl) return;
    try {
      await downloadUploadDocument(payment.proofUrl, 'payment-proof.jpg');
    } catch (error) {
      showMessage('error', await readErrorMessage(error));
    }
  };

  const handleReview = async (decision) => {
    if (!selectedPayment) return;
    const action = decision === 'VERIFIED' ? 'verify' : 'reject';
    if (decision === 'REJECTED' && !reviewNotes.trim()) {
      showMessage('error', 'A rejection reason is required.');
      return;
    }
    if (
      !window.confirm(
        decision === 'VERIFIED'
          ? `Verify ${formatMoney(selectedPayment.amount)} for ${selectedPayment.studentName || selectedPayment.studentId}? This updates the invoice balance and cannot be silently undone.`
          : 'Reject this payment evidence? The invoice balance will not change.'
      )
    ) {
      return;
    }

    setProcessing(true);
    try {
      await api.put(`/payments/admin/payments/${selectedPayment.id}/${action}`, {
        notes: reviewNotes.trim() || undefined,
      });
      showMessage(
        'success',
        decision === 'VERIFIED'
          ? 'Payment verified and invoice balance updated.'
          : 'Payment rejected. Invoice balance was not changed.'
      );
      setReviewNotes('');
      await fetchPayments(tab);
    } catch (error) {
      showMessage('error', await readErrorMessage(error));
    } finally {
      setProcessing(false);
    }
  };

  const handleReverse = async () => {
    if (!selectedPayment) return;
    if (!reviewNotes.trim()) {
      showMessage('error', 'A reversal reason is required.');
      return;
    }
    if (
      !window.confirm(
        `Reverse ${formatMoney(selectedPayment.amount)}? The payment stays in history and the outstanding balance will be restored.`
      )
    ) {
      return;
    }

    setProcessing(true);
    try {
      await api.post(`/payments/admin/payments/${selectedPayment.id}/reverse`, {
        reason: reviewNotes.trim(),
      });
      showMessage('success', 'Payment reversed. Outstanding balance restored.');
      setReviewNotes('');
      await fetchPayments(tab);
    } catch (error) {
      showMessage('error', await readErrorMessage(error));
    } finally {
      setProcessing(false);
    }
  };

  const filteredUnpaidStudents = unpaidStudents.filter((student) => {
    const text = searchTerm.trim().toLowerCase();
    if (!text) return true;
    return (
      student.user?.name?.toLowerCase().includes(text) ||
      student.studentId?.toLowerCase().includes(text)
    );
  });

  return (
    <div className="min-h-screen bg-gray-50 pb-12">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-4">
          <div>
            <button
              type="button"
              className="flex items-center gap-2 text-gray-500 mb-2 hover:text-brand-600 transition"
              onClick={() => navigate('/dashboard/registrar')}
            >
              <ChevronLeft className="w-4 h-4" />
              <span className="text-xs font-bold uppercase tracking-wider">
                Registrar Dashboard
              </span>
            </button>
            <h1 className="text-2xl font-black text-gray-900 flex items-center gap-3">
              <CreditCard className="w-8 h-8 text-brand-600" />
              Payment verification
            </h1>
            <p className="mt-1 text-sm text-gray-500">
              Pending evidence is not paid. Verify only after matching the bank reference,
              amount, and invoice.
            </p>
          </div>

          <form onSubmit={handleSearch} className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search ref, invoice, or student"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                className="pl-10 pr-4 py-2 bg-white border border-gray-200 rounded-xl text-sm focus:ring-4 focus:ring-blue-50 outline-none transition-all w-72 shadow-sm"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Search
            </button>
          </form>
        </div>

        {message.text && (
          <div
            className={`mb-5 rounded-xl border px-4 py-3 text-sm ${
              message.type === 'error'
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-emerald-200 bg-emerald-50 text-emerald-700'
            }`}
          >
            {message.text}
          </div>
        )}

        <div className="mb-5 flex flex-wrap gap-2">
          {TABS.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setTab(value)}
              className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                tab === value
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
              }`}
            >
              {value}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="grid gap-4 lg:grid-cols-5">
            <div className="lg:col-span-2 space-y-3">
              {[0, 1, 2].map((value) => (
                <div key={value} className="h-28 animate-pulse rounded-2xl bg-gray-200" />
              ))}
            </div>
            <div className="lg:col-span-3 h-72 animate-pulse rounded-2xl bg-gray-200" />
          </div>
        ) : tab === 'OUTSTANDING' ? (
          <div className="rounded-2xl border border-gray-200 bg-white shadow-sm overflow-hidden">
            <div className="border-b border-gray-100 bg-gray-50 px-5 py-3">
              <h2 className="text-sm font-semibold text-gray-700">
                Students with outstanding balances
              </h2>
            </div>
            {filteredUnpaidStudents.length === 0 ? (
              <p className="px-5 py-10 text-center text-sm text-gray-500">
                No outstanding students for the active semester.
              </p>
            ) : (
              <div className="divide-y divide-gray-100">
                {filteredUnpaidStudents.map((student) => (
                  <div key={student.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                    <div>
                      <p className="font-semibold text-gray-800">
                        {student.user?.name || student.studentId}
                      </p>
                      <p className="text-xs text-gray-500">
                        {student.studentId} · {student.program?.code || '—'}
                      </p>
                    </div>
                    <div className="text-right text-sm">
                      <p className="font-semibold text-gray-800">
                        {formatMoney(
                          (student.invoice || []).reduce(
                            (sum, invoice) => sum + Number(invoice.dueAmount || 0),
                            0
                          )
                        )}
                      </p>
                      <p className="text-xs text-gray-400">
                        {(student.invoice || []).length} invoice(s)
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : payments.length === 0 ? (
          <div className="rounded-2xl border border-gray-200 bg-white p-12 text-center shadow-sm">
            <Receipt className="w-10 h-10 text-gray-300 mx-auto mb-3" />
            <p className="font-semibold text-gray-700">No payments in this view</p>
            <p className="mt-1 text-sm text-gray-500">
              Pending student evidence will appear here for finance review.
            </p>
          </div>
        ) : (
          <div className="grid gap-6 xl:grid-cols-5">
            <div className="xl:col-span-2 space-y-3">
              {payments.map((payment) => (
                <button
                  key={payment.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(payment.id);
                    setReviewNotes('');
                  }}
                  className={`w-full rounded-2xl border bg-white p-4 text-left shadow-sm transition ${
                    selectedId === payment.id
                      ? 'border-slate-900 ring-1 ring-slate-900'
                      : 'border-gray-200 hover:border-gray-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-gray-900">
                        {payment.studentName || payment.studentId || 'Unknown student'}
                      </p>
                      <p className="text-xs text-gray-500">
                        {payment.studentId} · {payment.invoiceNumber || 'No invoice'}
                      </p>
                    </div>
                    <StatusPill value={payment.workflowState || payment.status} />
                  </div>
                  <div className="mt-3 flex items-end justify-between gap-2">
                    <div>
                      <p className="font-semibold text-gray-800">
                        {formatMoney(payment.amount)}
                      </p>
                      <p className="font-mono text-[11px] text-gray-400">
                        {payment.transactionRef || payment.referenceNumber}
                      </p>
                    </div>
                    <span className="text-[11px] text-gray-400">
                      {new Date(payment.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                </button>
              ))}
            </div>

            <div className="xl:col-span-3">
              {!selectedPayment ? (
                <div className="rounded-2xl border border-gray-200 bg-white p-10 text-center text-sm text-gray-500 shadow-sm">
                  Select a payment to inspect its invoice, evidence, and history.
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusPill
                            value={selectedPayment.workflowState || selectedPayment.status}
                          />
                          <span className="text-xs text-gray-400">
                            {selectedPayment.semesterName || 'No semester'}
                          </span>
                        </div>
                        <h2 className="mt-2 text-lg font-black text-gray-900">
                          {selectedPayment.studentName || selectedPayment.studentId}
                        </h2>
                        <p className="text-xs text-gray-500">
                          {selectedPayment.studentId} · Invoice{' '}
                          {selectedPayment.invoiceNumber || '—'}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-xl font-black text-gray-900">
                          {formatMoney(selectedPayment.amount)}
                        </p>
                        <p className="text-xs text-gray-400">
                          {selectedPayment.currency || 'ETB'}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 grid gap-2 sm:grid-cols-3">
                      <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                          Invoice total
                        </p>
                        <p className="mt-1 text-sm font-semibold text-gray-800">
                          {formatMoney(selectedPayment.invoiceTotal)}
                        </p>
                      </div>
                      <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                          Verified paid
                        </p>
                        <p className="mt-1 text-sm font-semibold text-emerald-700">
                          {formatMoney(selectedPayment.invoicePaid)}
                        </p>
                      </div>
                      <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                          Outstanding
                        </p>
                        <p className="mt-1 text-sm font-semibold text-amber-700">
                          {formatMoney(selectedPayment.invoiceDue)}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 grid gap-2 text-xs text-gray-600 sm:grid-cols-2">
                      <p>
                        <span className="font-semibold text-gray-500">Reference:</span>{' '}
                        <span className="font-mono">
                          {selectedPayment.referenceNumber}
                        </span>
                      </p>
                      <p>
                        <span className="font-semibold text-gray-500">
                          Transaction ref:
                        </span>{' '}
                        <span className="font-mono">
                          {selectedPayment.transactionRef || 'Not supplied'}
                        </span>
                      </p>
                      <p>
                        <span className="font-semibold text-gray-500">Method:</span>{' '}
                        {selectedPayment.paymentMethod}
                      </p>
                      <p>
                        <span className="font-semibold text-gray-500">Submitted:</span>{' '}
                        {new Date(selectedPayment.createdAt).toLocaleString()}
                      </p>
                      <p>
                        <span className="font-semibold text-gray-500">Verified by:</span>{' '}
                        {selectedPayment.verifiedByName ||
                          (selectedPayment.verificationMethod === 'BANK_API'
                            ? 'Provider verification'
                            : 'Not verified')}
                      </p>
                      <p>
                        <span className="font-semibold text-gray-500">Verified at:</span>{' '}
                        {selectedPayment.verifiedAt
                          ? new Date(selectedPayment.verifiedAt).toLocaleString()
                          : 'Not verified'}
                      </p>
                    </div>

                    {selectedPayment.proofUrl ? (
                      <button
                        type="button"
                        onClick={() => handleDownloadProof()}
                        className="mt-4 inline-flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download payment evidence
                      </button>
                    ) : (
                      <p className="mt-4 inline-flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700">
                        <AlertCircle className="w-3.5 h-3.5" />
                        No receipt evidence attached
                      </p>
                    )}

                    {selectedPayment.notes && (
                      <p className="mt-3 rounded-xl bg-gray-50 px-3 py-2 text-xs text-gray-600">
                        <span className="font-semibold">Notes:</span>{' '}
                        {selectedPayment.notes}
                      </p>
                    )}
                  </div>

                  <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
                    <h3 className="flex items-center gap-2 font-bold text-gray-900">
                      <FileText className="w-4 h-4" />
                      Verification history
                    </h3>
                    {selectedPayment.history?.length ? (
                      <ol className="mt-3 space-y-2">
                        {selectedPayment.history.map((event, index) => (
                          <li
                            key={`${selectedPayment.id}-history-${index}`}
                            className="rounded-xl border border-gray-100 px-3 py-2"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs font-bold text-gray-800">
                                {String(event.eventType).replaceAll('_', ' ')} ·{' '}
                                {event.status}
                              </p>
                              <span className="text-[11px] text-gray-400">
                                {event.processedAt || event.receivedAt
                                  ? new Date(
                                      event.processedAt || event.receivedAt
                                    ).toLocaleString()
                                  : '—'}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-gray-500">
                              {event.actorName ? `${event.actorName} · ` : ''}
                              {event.message || 'No note'}
                            </p>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="mt-2 text-sm text-gray-500">
                        No review events recorded yet.
                      </p>
                    )}
                  </div>

                  <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
                    <h3 className="font-bold text-gray-900">Finance decision</h3>
                    <p className="mt-1 text-xs text-gray-500">
                      A note is required to reject or reverse. Verification changes the
                      invoice balance; rejection does not.
                    </p>
                    <textarea
                      rows={3}
                      maxLength={1000}
                      value={reviewNotes}
                      onChange={(event) => setReviewNotes(event.target.value)}
                      placeholder="Reviewer note, rejection reason, or reversal reason"
                      className="mt-3 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:border-blue-400"
                    />

                    <div className="mt-3 flex flex-wrap gap-2">
                      {['PENDING', 'PROCESSING'].includes(selectedPayment.status) && (
                        <>
                          <button
                            type="button"
                            disabled={processing}
                            onClick={() => handleReview('VERIFIED')}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Verify payment
                          </button>
                          <button
                            type="button"
                            disabled={processing}
                            onClick={() => handleReview('REJECTED')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject evidence
                          </button>
                        </>
                      )}

                      {selectedPayment.workflowState === 'VERIFIED' && (
                        <button
                          type="button"
                          disabled={processing}
                          onClick={handleReverse}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                        >
                          <Undo2 className="w-3.5 h-3.5" />
                          Reverse payment
                        </button>
                      )}

                      {!['PENDING', 'PROCESSING'].includes(selectedPayment.status) &&
                        selectedPayment.workflowState !== 'VERIFIED' && (
                          <span className="inline-flex items-center gap-1.5 rounded-lg bg-gray-50 px-3 py-2 text-xs font-semibold text-gray-500">
                            <Ban className="w-3.5 h-3.5" />
                            No action available for this status
                          </span>
                        )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default RegistrarPayments;
