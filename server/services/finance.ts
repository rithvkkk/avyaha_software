import { PaymentStatus, SystemSettings } from '../../shared/types.js';
import { Row } from '../db/connection.js';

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

export function sumMoney<T>(items: T[], pick: (item: T) => number): number {
  return roundMoney(items.reduce((sum, item) => sum + (Number(pick(item)) || 0), 0));
}

/** Works for both venue bookings (agreed_amount) and homestay bookings (agreed_price). */
export function bookingFinancials(b: Row): BookingFinancialSummary {
  const agreedAmount = roundMoney(b.agreed_amount ?? b.agreed_price ?? 0);
  const totalPaid = roundMoney(b.total_paid ?? 0);
  const totalRefunded = roundMoney(b.total_refunded ?? 0);
  const netPaid = roundMoney(totalPaid - totalRefunded);

  let effectiveRevenue = agreedAmount;
  if (b.booking_status === 'CANCELLED') {
    effectiveRevenue = roundMoney(b.cancellation_fee ?? 0);
  } else if (b.booking_status === 'NO_SHOW') {
    // null = "advance only": the business keeps whatever was already paid and nothing more is owed.
    effectiveRevenue = b.no_show_charge == null ? Math.max(0, netPaid) : roundMoney(b.no_show_charge);
  }

  const balanceDue = roundMoney(Math.max(0, effectiveRevenue - netPaid));
  const refundableAmount = roundMoney(Math.max(0, netPaid - effectiveRevenue));

  let paymentStatus: PaymentStatus;
  if (refundableAmount > 0) paymentStatus = 'REFUND_DUE';
  else if (b.booking_status === 'CANCELLED' && totalRefunded > 0 && balanceDue === 0) paymentStatus = 'REFUNDED';
  else if (balanceDue === 0 && (netPaid > 0 || (effectiveRevenue === 0 && b.booking_status !== 'CANCELLED' && b.booking_status !== 'NO_SHOW')))
    paymentStatus = 'FULLY_PAID';
  else if (netPaid > 0) paymentStatus = 'PARTIALLY_PAID';
  else paymentStatus = 'UNPAID';

  return { agreedAmount, effectiveRevenue, totalPaid, totalRefunded, netPaid, balanceDue, refundableAmount, paymentStatus };
}

/** Amount to store on a booking when it is marked as a no-show. */
export function noShowCharge(settings: SystemSettings, agreedAmount: number): number | null {
  const { charge, fixedFee } = settings.noShowPolicy;
  if (charge === 'FULL_AMOUNT') return roundMoney(agreedAmount);
  if (charge === 'FIXED_FEE') return roundMoney(Math.min(fixedFee, agreedAmount));
  return null;
}

/** Splits a GST-inclusive amount into taxable value and CGST/SGST halves. */
export function gstBreakdown(inclusiveAmount: number, ratePct: number) {
  const taxable = roundMoney(inclusiveAmount / (1 + ratePct / 100));
  const tax = roundMoney(inclusiveAmount - taxable);
  const cgst = roundMoney(tax / 2);
  return { taxable, cgst, sgst: roundMoney(tax - cgst) };
}
