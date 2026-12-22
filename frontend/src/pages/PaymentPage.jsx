import { useEffect, useMemo, useState } from 'react';
import api from '../api/axios';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CreditCard,
  ReceiptText,
  RefreshCw,
  Upload,
  WalletCards,
} from 'lucide-react';
import StudentPortalLayout from '../components/StudentPortalLayout';
import { downloadUploadDocument, readErrorMessage } from '../utils/downloadDocument';

const workflowLabel = (value) => String(value || '').replaceAll('_', ' ');

const StatusBadge = ({ status }) => {
  const map = {
    VERIFIED: 'bg-green-100 text-green-700',
    SUCCESSFUL: 'bg-green-100 text-green-700',
    SUCCESS: 'bg-green-100 text-green-700',
    PENDING: 'bg-amber-100 text-amber-700',
    PROCESSING: 'bg-blue-100 text-blue-700',
    FAILED: 'bg-red-100 text-red-700',
    REJECTED: 'bg-red-100 text-red-700',
    REVERSED: 'bg-slate-200 text-slate-700',
    REFUNDED: 'bg-slate-200 text-slate-700',
    EXPIRED: 'bg-slate-200 text-slate-700',
  };
  return (
    <span
      className={`text-xs px-2 py-0.5 rounded-full font-medium ${
        map[status] || 'bg-gray-100 text-gray-500'
      }`}
    >
      {workflowLabel(status)}
    </span>
  );
};

export default function PaymentPage() {
  const [payments, setPayments] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeSemester, setActiveSemester] = useState(null);
  const [selectedInvoice, setSelectedInvoice] = useState(null);
  const [pendingPayment, setPendingPayment] = useState(null);
  const [step, setStep] = useState('overview');
  const [processing, setProcessing] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [form, setForm] = useState({
    transactionRef: '',
    amount: '',
    notes: '',
    paymentMethod: 'BANK_TRANSFER',
  });
  const [proofFile, setProofFile] = useState(null);

  const showMessage = (type, text) => setMessage({ type, text });

  const loadData = async () => {
    try {
      const [paymentRes, invoiceRes, semesterRes] = await Promise.all([
        api.get('/payments/my-payments'),
        api.get('/payments/my-invoices').catch(() => ({ data: { invoices: [] } })),
        api.get('/academic/semesters/active').catch(() => ({ data: { semester: null } })),
      ]);

      const nextPayments = paymentRes.data.payments || [];
      const nextInvoices = invoiceRes.data.invoices || [];
      const semester = semesterRes.data.semester || null;

      setPayments(nextPayments);
      setInvoices(nextInvoices);
      setActiveSemester(semester);

      const invoice =
        nextInvoices.find((row) => row.semesterName === semester?.name) ||
        nextInvoices.find((row) => ['PENDING', 'OVERDUE'].includes(row.status)) ||
        nextInvoices[0] ||
        null;
      setSelectedInvoice(invoice);

      const pending = invoice
        ? nextPayments.find(
            (row) =>
              row.invoice?.id === invoice.id &&
              ['PENDING', 'PROCESSING'].includes(row.status)
          )
        : null;
      setPendingPayment(pending || null);
      if (pending) {
        setStep('evidence');
        setForm((current) => ({
          ...current,
          amount: current.amount || String(pending.amount ?? ''),
          transactionRef: current.transactionRef || pending.transactionRef || '',
        }));
      }
    } catch (error) {
      showMessage('error', await readErrorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const pendingPayments = useMemo(
    () => payments.filter((payment) => ['PENDING', 'PROCESSING'].includes(payment.status)),
    [payments]
  );
  const completedPayments = useMemo(
    () => payments.filter((payment) => !['PENDING', 'PROCESSING'].includes(payment.status)),
    [payments]
  );

  const hasVerifiedForInvoice = (invoiceId) =>
    payments.some(
      (payment) =>
        payment.invoice?.id === invoiceId && payment.workflowState === 'VERIFIED'
    );

  const handleInitiate = async () => {
    if (!activeSemester) {
      showMessage('error', 'No active semester found.');
      return;
    }
    setProcessing(true);
    setMessage({ type: '', text: '' });
    try {
      const res = await api.post('/payments/initiate', { semesterId: activeSemester.id });
      const created = res.data.payment;
      setPendingPayment(created);
      setSelectedInvoice((current) => ({
        ...(current || {}),
        id: created.invoiceId || current?.id,
        invoiceNumber: created.invoiceNumber || current?.invoiceNumber,
        dueAmount: created.invoiceDue ?? created.amount,
      }));
      setForm((current) => ({
        ...current,
        amount: String(created.amount ?? ''),
      }));
      setStep('evidence');
      showMessage(
        'success',
        'Reference generated. Pay at the bank, then upload your transaction ID and receipt.'
      );
      await loadData();
    } catch (error) {
      showMessage('error', await readErrorMessage(error));
    } finally {
      setProcessing(false);
    }
  };

  const handleSubmitEvidence = async (event) => {
    event.preventDefault();
    if (!selectedInvoice?.id) {
      showMessage('error', 'No invoice is available for this payment.');
      return;
    }
    if (!proofFile) {
      showMessage('error', 'Attach a photo or PDF of your bank receipt.');
      return;
    }
    if (!form.transactionRef.trim()) {
      showMessage('error', 'Enter the bank transaction reference from your receipt.');
      return;
    }
    if (
      !window.confirm(
        'Submit this evidence for finance review? This does not mark the payment as paid until a finance officer verifies it.'
      )
    ) {
      return;
    }

    setProcessing(true);
    setMessage({ type: '', text: '' });
    try {
      const payload = new FormData();
      payload.append('invoiceId', selectedInvoice.id);
      if (pendingPayment?.id) payload.append('paymentId', pendingPayment.id);
      payload.append('proof', proofFile);
      payload.append('transactionRef', form.transactionRef.trim());
      payload.append('paymentMethod', form.paymentMethod);
      if (form.amount !== '') payload.append('amount', form.amount);
      if (form.notes.trim()) payload.append('notes', form.notes.trim());

      const res = await api.post('/payments/upload-proof', payload, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setPendingPayment(res.data.payment);
      setProofFile(null);
      setStep('submitted');
      showMessage(
        'success',
        'Evidence submitted. Your payment is pending finance verification.'
      );
      await loadData();
    } catch (error) {
      showMessage('error', await readErrorMessage(error));
    } finally {
      setProcessing(false);
    }
  };

  const handleDownloadEvidence = async (payment) => {
    if (!payment?.proofUrl) return;
    try {
      await downloadUploadDocument(payment.proofUrl, 'payment-proof.jpg');
    } catch (error) {
      showMessage('error', await readErrorMessage(error));
    }
  };

  const paidAmount = Number(selectedInvoice?.paidAmount || 0);
  const dueAmount = Number(selectedInvoice?.dueAmount || 0);
  const invoiceFullyVerified = hasVerifiedForInvoice(selectedInvoice?.id);

  return (
    <StudentPortalLayout
      title="Tuition payment"
      subtitle="Generate a reference, pay at the bank, and submit evidence for finance verification"
    >
      <div className="max-w-5xl space-y-6">
        {message.text && (
          <div
            className={`text-sm px-4 py-3 rounded-lg border ${
              message.type === 'error'
                ? 'bg-red-50 border-red-200 text-red-700'
                : 'bg-emerald-50 border-emerald-200 text-emerald-700'
            }`}
          >
            {message.text}
          </div>
        )}

        <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center">
                <CreditCard className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs text-gray-400 uppercase tracking-wide mb-1">
                  Current semester
                </p>
                <p className="font-semibold text-gray-800">
                  {activeSemester?.name || 'No active semester'}
                </p>
              </div>
            </div>
            {invoiceFullyVerified ? (
              <span className="inline-flex items-center gap-2 text-sm bg-green-100 text-green-700 px-4 py-2 rounded-lg font-medium">
                <CheckCircle2 className="w-4 h-4" />
                Invoice verified as paid
              </span>
            ) : (
              <span className="inline-flex items-center gap-2 text-sm bg-amber-100 text-amber-700 px-4 py-2 rounded-lg font-medium">
                <WalletCards className="w-4 h-4" />
                Payment not yet verified
              </span>
            )}
          </div>

          {selectedInvoice && (
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                  Invoice
                </p>
                <p className="mt-1 font-mono text-sm text-gray-800">
                  {selectedInvoice.invoiceNumber}
                </p>
              </div>
              <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                  Verified paid
                </p>
                <p className="mt-1 text-sm font-semibold text-gray-800">
                  ETB {paidAmount.toLocaleString()}
                </p>
              </div>
              <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                  Outstanding
                </p>
                <p className="mt-1 text-sm font-semibold text-gray-800">
                  ETB {dueAmount.toLocaleString()}
                </p>
              </div>
            </div>
          )}
        </div>

        {!selectedInvoice && !invoiceFullyVerified && (
          <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm">
            <h2 className="font-semibold text-gray-800">No invoice found</h2>
            <p className="mt-1 text-sm text-gray-500">
              An invoice must exist before a payment reference can be generated. Contact the
              registrar if you believe this is an error.
            </p>
          </div>
        )}

        {selectedInvoice && !invoiceFullyVerified && step === 'overview' && !pendingPayment && (
          <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-sm">
            <div className="px-5 py-4 border-b border-gray-100 bg-gray-50">
              <h2 className="font-medium text-gray-700 text-sm">How to pay</h2>
            </div>
            <div className="p-5 space-y-4">
              {[
                ['1', 'Generate a payment reference for your invoice'],
                ['2', 'Pay the exact amount at Awash Bank or Telebirr'],
                ['3', 'Keep the bank transaction ID and receipt image or PDF'],
                ['4', 'Upload the evidence in this portal'],
                ['5', 'Finance reviews the evidence before the payment is marked verified'],
              ].map(([num, text]) => (
                <div key={num} className="flex items-start gap-3">
                  <span className="w-6 h-6 rounded-full bg-gray-100 text-gray-600 text-xs font-semibold flex items-center justify-center flex-shrink-0 mt-0.5">
                    {num}
                  </span>
                  <p className="text-sm text-gray-600">{text}</p>
                </div>
              ))}
              <button
                onClick={handleInitiate}
                disabled={processing || !activeSemester}
                className="w-full inline-flex items-center justify-center gap-2 bg-slate-800 text-white rounded-lg py-3 text-sm font-medium hover:bg-slate-700 disabled:opacity-50"
              >
                {processing ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <ReceiptText className="w-4 h-4" />
                )}
                {processing ? 'Generating...' : 'Generate payment reference'}
              </button>
            </div>
          </div>
        )}

        {pendingPayment && ['evidence', 'submitted'].includes(step) && (
          <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-sm">
            <div className="px-5 py-4 border-b border-gray-100 bg-gray-50 flex items-center justify-between gap-3">
              <h2 className="font-medium text-gray-700 text-sm">Payment reference</h2>
              <StatusBadge status={pendingPayment.workflowState || pendingPayment.status} />
            </div>
            <div className="p-5 space-y-5">
              <div className="text-center py-5 bg-gray-50 rounded-xl border border-gray-200">
                <p className="text-xs text-gray-400 uppercase tracking-wide mb-2">
                  Bank reference
                </p>
                <p className="text-3xl font-bold text-gray-800 font-mono tracking-wider break-all">
                  {pendingPayment.referenceNumber || pendingPayment.reference}
                </p>
                <p className="text-sm text-gray-500 mt-2">
                  Amount to pay:{' '}
                  <span className="font-semibold text-gray-800">
                    ETB {Number(pendingPayment.amount || 0).toLocaleString()}
                  </span>
                </p>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 flex gap-2">
                <Clock className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                <p className="text-xs text-amber-800">
                  Pending does not mean paid. Submit the bank transaction ID and receipt below.
                  A finance officer must verify the evidence before your invoice balance changes.
                </p>
              </div>

              {step === 'submitted' ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                  <p className="font-semibold text-emerald-800">
                    Evidence submitted — awaiting finance verification
                  </p>
                  <p className="mt-1 text-sm text-emerald-700">
                    You will be notified when a finance officer verifies or rejects this payment.
                    Verification history is shown below.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setStep('evidence');
                    }}
                    className="mt-3 text-xs font-semibold text-emerald-800 underline"
                  >
                    Submit updated evidence
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSubmitEvidence} className="space-y-3">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">
                      Bank transaction reference
                    </label>
                    <input
                      type="text"
                      value={form.transactionRef}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          transactionRef: event.target.value,
                        }))
                      }
                      placeholder="Reference printed on your bank receipt"
                      className="w-full text-sm border border-gray-200 rounded-lg px-4 py-2.5 focus:outline-none focus:border-blue-400 font-mono"
                      required
                    />
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">
                        Amount paid (ETB)
                      </label>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={form.amount}
                        onChange={(event) =>
                          setForm((current) => ({ ...current, amount: event.target.value }))
                        }
                        className="w-full text-sm border border-gray-200 rounded-lg px-4 py-2.5 focus:outline-none focus:border-blue-400"
                      />
                      <p className="mt-1 text-[11px] text-gray-400">
                        Partial payments are allowed but cannot exceed the outstanding balance.
                      </p>
                    </div>
                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">
                        Payment channel
                      </label>
                      <select
                        value={form.paymentMethod}
                        onChange={(event) =>
                          setForm((current) => ({
                            ...current,
                            paymentMethod: event.target.value,
                          }))
                        }
                        className="w-full text-sm border border-gray-200 rounded-lg px-4 py-2.5 focus:outline-none focus:border-blue-400 bg-white"
                      >
                        <option value="BANK_TRANSFER">Bank transfer</option>
                        <option value="MOBILE_MONEY">Mobile money / Telebirr</option>
                        <option value="CASH">Cash deposit</option>
                        <option value="CARD">Card</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">
                      Receipt image (JPEG, PNG, or WEBP, max 2 MB)
                    </label>
                    <label className="flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-gray-200 bg-gray-50 px-4 py-6 text-sm text-gray-500 cursor-pointer hover:border-blue-300 hover:bg-blue-50/50">
                      <Upload className="w-4 h-4" />
                      {proofFile ? proofFile.name : 'Choose a receipt image'}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(event) => setProofFile(event.target.files?.[0] || null)}
                      />
                    </label>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">
                      Note for finance (optional)
                    </label>
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={form.notes}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, notes: event.target.value }))
                      }
                      placeholder="Anything the reviewer should know about this payment"
                      className="w-full text-sm border border-gray-200 rounded-lg px-4 py-2.5 focus:outline-none focus:border-blue-400"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={processing}
                    className="w-full inline-flex items-center justify-center gap-2 bg-slate-800 text-white rounded-lg py-3 text-sm font-medium hover:bg-slate-700 disabled:opacity-50"
                  >
                    {processing ? (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    ) : (
                      <Upload className="w-4 h-4" />
                    )}
                    {processing ? 'Submitting...' : 'Submit evidence for verification'}
                  </button>
                </form>
              )}

              {pendingPayment.proofUrl && (
                <button
                  type="button"
                  onClick={() => handleDownloadEvidence(pendingPayment)}
                  className="text-xs font-semibold text-slate-600 underline"
                >
                  Download the evidence already on file
                </button>
              )}
            </div>
          </div>
        )}

        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-sm">
          <div className="px-5 py-3 border-b border-gray-100 bg-gray-50 flex items-center justify-between">
            <h2 className="font-medium text-gray-700 text-sm">Payment history</h2>
            <span className="text-xs text-gray-400">
              {pendingPayments.length} pending · {completedPayments.length} completed
            </span>
          </div>

          {loading ? (
            <p className="text-center text-gray-400 text-sm py-8">Loading...</p>
          ) : payments.length === 0 ? (
            <p className="text-center text-gray-400 text-sm py-8">
              No payment history yet.
            </p>
          ) : (
            <div className="divide-y divide-gray-100">
              {payments.map((payment) => (
                <div key={payment.id} className="p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge
                          status={payment.workflowState || payment.status}
                        />
                        <span className="text-xs text-gray-400">
                          {payment.invoice?.semesterName || 'No semester'}
                        </span>
                      </div>
                      <p className="mt-2 font-mono text-sm text-gray-800">
                        {payment.referenceNumber || payment.reference}
                      </p>
                      <p className="mt-1 text-xs text-gray-500">
                        Invoice {payment.invoice?.invoiceNumber || '—'} · Transaction{' '}
                        {payment.transactionRef || 'not supplied'}
                      </p>
                      {payment.notes && (
                        <p className="mt-2 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
                          {payment.notes}
                        </p>
                      )}
                      {payment.history?.length > 0 && (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-xs font-semibold text-slate-600">
                            Verification history
                          </summary>
                          <ul className="mt-2 space-y-1 text-xs text-gray-500">
                            {payment.history.map((event, index) => (
                              <li key={`${payment.id}-event-${index}`}>
                                {workflowLabel(event.eventType)} · {event.status}
                                {event.message ? ` — ${event.message}` : ''}
                                {event.processedAt
                                  ? ` · ${new Date(event.processedAt).toLocaleString()}`
                                  : ''}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>
                    <div className="text-right">
                      <p className="font-semibold text-gray-800">
                        ETB {Number(payment.amount || 0).toLocaleString()}
                      </p>
                      <p className="text-xs text-gray-400">
                        {payment.verifiedAt
                          ? `Verified ${new Date(payment.verifiedAt).toLocaleString()}`
                          : `Submitted ${new Date(payment.createdAt).toLocaleString()}`}
                      </p>
                      {payment.receiptNumber && (
                        <p className="mt-1 font-mono text-[11px] text-emerald-700">
                          Receipt {payment.receiptNumber}
                        </p>
                      )}
                      {payment.proofUrl && (
                        <button
                          type="button"
                          onClick={() => handleDownloadEvidence(payment)}
                          className="mt-2 text-xs font-semibold text-slate-600 underline"
                        >
                          Download evidence
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {payments.some((payment) => payment.workflowState === 'REJECTED') && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 flex gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <p className="text-xs text-amber-800">
              Rejected payments do not reduce your invoice balance. Review the rejection reason
              in the history above and submit corrected evidence if needed.
            </p>
          </div>
        )}
      </div>
    </StudentPortalLayout>
  );
}
