import { DatabaseSync } from 'node:sqlite';
import { PaymentStatus } from '../../shared/types.js';

export interface BookingFinancialSummary {
  agreedAmount: number;
  effectiveRevenue: number;
  totalPaid: number;
  totalRefunded: number;
  netPaid: number;
  balanceDue: number;
  refundableAmount: number;
  paymentStatus: PaymentStatus;
}

export function roundMoney(val: number): number {
  return Math.round((Number(val) || 0) * 100) / 100;
}

export function computeBookingFinancials(params: {
  agreedAmount: number;
  bookingStatus: string;
  cancellationFee?: number;
  totalPaid: number;
  totalRefunded: number;
}): BookingFinancialSummary {
  const agreedAmount = roundMoney(params.agreedAmount);
  const cancellationFee = roundMoney(params.cancellationFee ?? 0);
  const totalPaid = roundMoney(params.totalPaid);
  const totalRefunded = roundMoney(params.totalRefunded);
  const netPaid = roundMoney(totalPaid - totalRefunded);

  if (params.bookingStatus === 'CANCELLED') {
    const effectiveRevenue = cancellationFee;
    const balanceDue = roundMoney(Math.max(0, effectiveRevenue - netPaid));
    const refundableAmount = roundMoney(Math.max(0, netPaid - effectiveRevenue));
    let paymentStatus: PaymentStatus = 'UNPAID';
    if (totalRefunded > 0 && netPaid <= effectiveRevenue) {
      paymentStatus = 'REFUNDED';
    } else if (netPaid <= 0) {
      paymentStatus = 'UNPAID';
    } else if (netPaid < effectiveRevenue) {
      paymentStatus = 'PARTIALLY_PAID';
    } else if (effectiveRevenue === 0 && netPaid > 0) {
      // Advance collected but refund still pending
      paymentStatus = 'PARTIALLY_PAID';
    } else {
      paymentStatus = 'FULLY_PAID';
    }
    return {
      agreedAmount,
      effectiveRevenue,
      totalPaid,
      totalRefunded,
      netPaid,
      balanceDue,
      refundableAmount,
      paymentStatus,
    };
  }

  const effectiveRevenue = agreedAmount;
  const balanceDue = roundMoney(Math.max(0, effectiveRevenue - netPaid));
  let paymentStatus: PaymentStatus = 'UNPAID';
  if (netPaid <= 0 && effectiveRevenue > 0) {
    paymentStatus = 'UNPAID';
  } else if (netPaid < effectiveRevenue) {
    paymentStatus = 'PARTIALLY_PAID';
  } else {
    paymentStatus = 'FULLY_PAID';
  }

  return {
    agreedAmount,
    effectiveRevenue,
    totalPaid,
    totalRefunded,
    netPaid,
    balanceDue,
    refundableAmount: 0,
    paymentStatus,
  };
}

export function getPaymentTotalsForBooking(
  db: DatabaseSync,
  category: 'VENUE' | 'HOMESTAY',
  bookingId: string
): { totalPaid: number; totalRefunded: number } {
  const col = category === 'VENUE' ? 'venue_booking_id' : 'homestay_booking_id';
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN entry_type = 'PAYMENT' THEN amount ELSE 0 END), 0) AS total_paid,
         COALESCE(SUM(CASE WHEN entry_type = 'REFUND' THEN amount ELSE 0 END), 0) AS total_refunded
       FROM payments
       WHERE booking_category = ? AND ${col} = ? AND is_voided = 0`
    )
    .get(category, bookingId) as { total_paid: number; total_refunded: number };

  return {
    totalPaid: roundMoney(row?.total_paid ?? 0),
    totalRefunded: roundMoney(row?.total_refunded ?? 0),
  };
}
