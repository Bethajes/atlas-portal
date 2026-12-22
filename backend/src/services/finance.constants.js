/**
 * Canonical finance status helpers.
 *
 * The existing PaymentStatus enum predates this remediation and contains both
 * historical aliases (APPROVED, SUCCESS) and the canonical successful value
 * (SUCCESSFUL). New writes use SUCCESSFUL for paid/verified money and REFUNDED
 * for an auditable reversal. These helpers keep every reader consistent.
 */

const SETTLED_PAYMENT_STATUSES = Object.freeze(['SUCCESSFUL', 'APPROVED', 'SUCCESS']);
const REVIEWABLE_PAYMENT_STATUSES = Object.freeze(['PENDING', 'PROCESSING']);
const TERMINAL_FAILED_PAYMENT_STATUSES = Object.freeze(['FAILED', 'REJECTED', 'EXPIRED']);
const REVERSED_PAYMENT_STATUSES = Object.freeze(['REFUNDED']);
const PAID_INVOICE_STATUSES = Object.freeze(['PAID', 'SUCCESS', 'SUCCESSFUL']);
const PAYMENT_CURRENCY = 'ETB';
const MONEY_EPSILON = 0.005;

function isSettledPaymentStatus(status) {
  return SETTLED_PAYMENT_STATUSES.includes(status);
}

function isReviewablePaymentStatus(status) {
  return REVIEWABLE_PAYMENT_STATUSES.includes(status);
}

function isPaidInvoiceStatus(status) {
  return PAID_INVOICE_STATUSES.includes(status);
}

/** Map persisted enum values onto the workflow labels used by the audit. */
function toWorkflowState(status) {
  if (isSettledPaymentStatus(status)) return 'VERIFIED';
  if (REVERSED_PAYMENT_STATUSES.includes(status)) return 'REVERSED';
  return status;
}

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

module.exports = {
  SETTLED_PAYMENT_STATUSES,
  REVIEWABLE_PAYMENT_STATUSES,
  TERMINAL_FAILED_PAYMENT_STATUSES,
  REVERSED_PAYMENT_STATUSES,
  PAID_INVOICE_STATUSES,
  PAYMENT_CURRENCY,
  MONEY_EPSILON,
  isSettledPaymentStatus,
  isReviewablePaymentStatus,
  isPaidInvoiceStatus,
  toWorkflowState,
  roundMoney,
};
