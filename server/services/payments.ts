import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { PaymentMethod } from '../../shared/types.js';
import { nowIso, todayYmd } from '../utils/dates.js';
import { nextSequenceCode } from './sequence.js';
import { getSystemSettings } from './settings.js';
import { computeBookingFinancials, getPaymentTotalsForBooking, roundMoney } from './finance.js';
import { AuditActor, logActivity } from './audit.js';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface RecordPaymentParams {
  bookingCategory: 'VENUE' | 'HOMESTAY';
  bookingId: string;
  entryType?: 'PAYMENT' | 'REFUND';
  paymentDate?: string;
  amount: number;
  paymentMethod: PaymentMethod;
  transactionRef?: string | null;
  notes?: string | null;
}

export function recordPaymentInTx(
  db: DatabaseSync,
  params: RecordPaymentParams,
  actor: AuditActor
) {
  const amount = roundMoney(params.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new HttpError(400, 'Payment amount must be greater than ₹0');
  }

  const entryType = params.entryType ?? 'PAYMENT';
  const paymentDate = params.paymentDate?.trim() || todayYmd();
  const txRef = params.transactionRef?.trim() || null;

  let bookingCode = '';
  let customerId = '';
  let customerName = '';
  let agreedAmount = 0;
  let bookingStatus = '';
  let cancellationFee = 0;

  if (params.bookingCategory === 'VENUE') {
    const vb = db
      .prepare('SELECT * FROM venue_bookings WHERE id = ?')
      .get(params.bookingId) as
      | {
          id: string;
          booking_code: string;
          customer_id: string;
          customer_name: string;
          agreed_amount: number;
          booking_status: string;
          cancellation_fee: number;
        }
      | undefined;
    if (!vb) throw new HttpError(404, 'Venue booking not found');
    bookingCode = vb.booking_code;
    customerId = vb.customer_id;
    customerName = vb.customer_name;
    agreedAmount = vb.agreed_amount;
    bookingStatus = vb.booking_status;
    cancellationFee = vb.cancellation_fee;
  } else {
    const hb = db
      .prepare('SELECT * FROM homestay_bookings WHERE id = ?')
      .get(params.bookingId) as
      | {
          id: string;
          booking_code: string;
          customer_id: string;
          customer_name: string;
          agreed_price: number;
          booking_status: string;
          cancellation_fee: number;
        }
      | undefined;
    if (!hb) throw new HttpError(404, 'Homestay booking not found');
    bookingCode = hb.booking_code;
    customerId = hb.customer_id;
    customerName = hb.customer_name;
    agreedAmount = hb.agreed_price;
    bookingStatus = hb.booking_status;
    cancellationFee = hb.cancellation_fee;
  }

  const totals = getPaymentTotalsForBooking(db, params.bookingCategory, params.bookingId);
  const fin = computeBookingFinancials({
    agreedAmount,
    bookingStatus,
    cancellationFee,
    totalPaid: totals.totalPaid,
    totalRefunded: totals.totalRefunded,
  });

  if (entryType === 'PAYMENT') {
    if (bookingStatus === 'CANCELLED' && fin.balanceDue <= 0) {
      throw new HttpError(400, 'Cannot record a payment for a cancelled booking with no cancellation fee due');
    }
    if (amount > fin.balanceDue + 0.01) {
      throw new HttpError(
        400,
        `Payment amount (₹${amount.toFixed(2)}) exceeds outstanding balance (₹${fin.balanceDue.toFixed(2)})`
      );
    }
  } else {
    // REFUND
    if (amount > fin.netPaid + 0.01) {
      throw new HttpError(
        400,
        `Refund amount (₹${amount.toFixed(2)}) exceeds net collected amount (₹${fin.netPaid.toFixed(2)})`
      );
    }
  }

  if (txRef) {
    const duplicateRef = db
      .prepare(
        `SELECT id, booking_code FROM payments
         WHERE payment_method = ? AND LOWER(TRIM(transaction_ref)) = LOWER(?) AND is_voided = 0`
      )
      .get(params.paymentMethod, txRef) as { id: string; booking_code: string } | undefined;
    if (duplicateRef) {
      throw new HttpError(
        409,
        `Duplicate transaction reference "${txRef}" already recorded for booking ${duplicateRef.booking_code}`
      );
    }
  }

  const settings = getSystemSettings(db);
  const receiptNumber = nextSequenceCode(db, settings.bookingPrefixes.receipt || 'RCP', paymentDate, 4);
  const id = crypto.randomUUID();
  const now = nowIso();

  db.prepare(
    `INSERT INTO payments (
       id, receipt_number, booking_category, venue_booking_id, homestay_booking_id,
       booking_code, customer_id, customer_name, entry_type, payment_date,
       amount, payment_method, transaction_ref, notes, is_voided, created_by, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(
    id,
    receiptNumber,
    params.bookingCategory,
    params.bookingCategory === 'VENUE' ? params.bookingId : null,
    params.bookingCategory === 'HOMESTAY' ? params.bookingId : null,
    bookingCode,
    customerId,
    customerName,
    entryType,
    paymentDate,
    amount,
    params.paymentMethod,
    txRef,
    params.notes?.trim() || null,
    actor.id,
    now
  );

  logActivity(
    db,
    actor,
    entryType,
    'PAYMENT',
    id,
    receiptNumber,
    `${entryType === 'REFUND' ? 'Issued refund' : 'Recorded payment'} of ₹${amount.toLocaleString('en-IN')} (${params.paymentMethod}) for ${bookingCode}`,
    { bookingCategory: params.bookingCategory, bookingId: params.bookingId, amount, paymentMethod: params.paymentMethod, txRef }
  );

  const created = db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
  const updatedTotals = getPaymentTotalsForBooking(db, params.bookingCategory, params.bookingId);
  const updatedFinancials = computeBookingFinancials({
    agreedAmount,
    bookingStatus,
    cancellationFee,
    totalPaid: updatedTotals.totalPaid,
    totalRefunded: updatedTotals.totalRefunded,
  });

  return { payment: created, financials: updatedFinancials };
}
