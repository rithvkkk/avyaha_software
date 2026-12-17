import crypto from 'node:crypto';
import { PaymentMethod } from '../../shared/types.js';
import { Db, Row } from '../db/connection.js';
import { nowIso, todayYmd } from '../utils/dates.js';
import { HttpError } from '../utils/http.js';
import { AuditActor, logActivity } from './audit.js';
import { bookingFinancials, roundMoney } from './finance.js';
import { nextSequenceCode } from './sequence.js';
import { getSystemSettings } from './settings.js';

export type BookingCategory = 'VENUE' | 'HOMESTAY';

export interface RecordPaymentParams {
  bookingCategory: BookingCategory;
  bookingId: string;
  entryType?: 'PAYMENT' | 'REFUND';
  paymentDate?: string | null;
  amount: number;
  paymentMethod: PaymentMethod;
  transactionRef?: string | null;
  notes?: string | null;
}

export const bookingStore = (db: Db, category: BookingCategory) =>
  category === 'VENUE' ? db.venue_bookings : db.homestay_bookings;

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;

/** Recomputes the totals stored on the booking from the payment ledger. */
async function refreshTotals(tx: Db, category: BookingCategory, bookingId: string): Promise<Row> {
  const sums = await tx.payments.aggregate([
    { $match: { booking_id: bookingId, is_voided: false } },
    { $group: { _id: '$entry_type', total: { $sum: '$amount' } } },
  ]);
  const of = (type: string) => roundMoney(sums.find((s) => s.id === type)?.total ?? 0);
  const totals = { total_paid: of('PAYMENT'), total_refunded: of('REFUND') };
  await bookingStore(tx, category).patch(bookingId, totals);
  return totals;
}

/** Must be called inside runInTransaction. */
export async function recordPaymentInTx(tx: Db, params: RecordPaymentParams, actor: AuditActor) {
  const amount = roundMoney(params.amount);
  if (!(amount > 0)) throw new HttpError(400, 'Payment amount must be greater than ₹0');

  const isVenue = params.bookingCategory === 'VENUE';
  const entryType = params.entryType ?? 'PAYMENT';
  const paymentDate = params.paymentDate || todayYmd();
  const txRef = params.transactionRef?.trim() || null;

  const booking = await bookingStore(tx, params.bookingCategory).lock(params.bookingId);
  if (!booking) throw new HttpError(404, `${isVenue ? 'Venue' : 'Homestay'} booking not found`);
  const fin = bookingFinancials(booking);

  if (entryType === 'PAYMENT') {
    if (amount > fin.balanceDue + 0.001) {
      throw new HttpError(400, `Payment ${rupees(amount)} is more than the balance due (${rupees(fin.balanceDue)})`);
    }
  } else {
    // After a cancellation or no-show only the part above the retained fee can be returned.
    const feeIsFixed =
      booking.booking_status === 'CANCELLED' || (booking.booking_status === 'NO_SHOW' && booking.no_show_charge != null);
    const max = feeIsFixed ? fin.refundableAmount : fin.netPaid;
    if (amount > max + 0.001) {
      throw new HttpError(400, `Refund ${rupees(amount)} is more than the refundable amount (${rupees(max)})`);
    }
  }

  if (txRef) {
    const duplicate = await tx.payments.one({
      payment_method: params.paymentMethod,
      transaction_ref_key: txRef.toLowerCase(),
      is_voided: false,
    });
    if (duplicate) {
      throw new HttpError(409, `Duplicate transaction reference "${txRef}" already recorded for booking ${duplicate.booking_code}`);
    }
  }

  const settings = await getSystemSettings(tx);
  const payment = {
    id: crypto.randomUUID(),
    receipt_number: await nextSequenceCode(tx, settings.bookingPrefixes.receipt, paymentDate, 4),
    booking_category: params.bookingCategory,
    booking_id: params.bookingId,
    booking_code: booking.booking_code,
    customer_id: booking.customer_id,
    customer_name: booking.customer_name,
    entry_type: entryType,
    payment_date: paymentDate,
    amount,
    payment_method: params.paymentMethod,
    transaction_ref: txRef,
    transaction_ref_key: txRef?.toLowerCase() ?? null,
    notes: params.notes?.trim() || null,
    is_voided: false,
    created_by: actor.id,
    created_at: nowIso(),
  };
  await tx.payments.insert(payment);
  const totals = await refreshTotals(tx, params.bookingCategory, params.bookingId);

  await logActivity(
    tx,
    actor,
    entryType,
    'PAYMENT',
    payment.id,
    payment.receipt_number,
    `${entryType === 'REFUND' ? 'Issued refund' : 'Recorded payment'} of ${rupees(amount)} (${params.paymentMethod}) for ${booking.booking_code}`,
    { bookingId: params.bookingId, amount, paymentMethod: params.paymentMethod, txRef }
  );

  return { payment, financials: bookingFinancials({ ...booking, ...totals }) };
}

/** Marks a mistaken entry as void. The record stays in the database for the audit trail. */
export async function voidPaymentInTx(tx: Db, paymentId: string, reason: string, actor: AuditActor) {
  const payment = await tx.payments.lock(paymentId);
  if (!payment) throw new HttpError(404, 'Payment not found');
  if (payment.is_voided) throw new HttpError(400, 'This payment is already voided');

  const category = payment.booking_category as BookingCategory;
  const booking = await bookingStore(tx, category).lock(payment.booking_id);
  if (!booking) throw new HttpError(404, 'Booking not found');
  if (payment.entry_type === 'PAYMENT' && bookingFinancials(booking).netPaid < payment.amount - 0.001) {
    throw new HttpError(400, 'This payment has already been refunded. Void the refund first.');
  }

  await tx.payments.patch(paymentId, {
    is_voided: true,
    void_reason: reason,
    voided_by: actor.id,
    voided_at: nowIso(),
  });
  const totals = await refreshTotals(tx, category, payment.booking_id);
  await logActivity(
    tx,
    actor,
    'VOID',
    'PAYMENT',
    paymentId,
    payment.receipt_number,
    `Voided ${payment.receipt_number} (${rupees(payment.amount)}) for ${payment.booking_code}: ${reason}`
  );
  return { financials: bookingFinancials({ ...booking, ...totals }) };
}

export async function listBookingPayments(db: Db, bookingId: string): Promise<Row[]> {
  return db.payments.many({ booking_id: bookingId, is_voided: false }, { sort: { payment_date: -1, created_at: -1 } });
}
