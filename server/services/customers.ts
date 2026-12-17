import crypto from 'node:crypto';
import { Db, Row, searchFilter } from '../db/connection.js';
import { isMasked, maskEmail, maskPhone, normalizePhone } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';
import { HttpError } from '../utils/http.js';
import { bookingFinancials, sumMoney } from './finance.js';

export interface CustomerInput {
  name: string;
  phone: string;
  alternatePhone?: string | null;
  email?: string | null;
  address?: string | null;
  notes?: string | null;
}

/** A blank or masked value means "not provided", so it must not replace what is already stored. */
function provided(next: string | null | undefined, existing: string | null = null): string | null {
  const value = next?.trim();
  return value && !isMasked(value) ? value : existing;
}

export async function upsertCustomerByMobile(
  db: Db,
  input: CustomerInput,
  actorId: string | null
): Promise<{ customer: Row; isExisting: boolean }> {
  if (isMasked(input.phone)) throw new HttpError(400, 'Enter the full mobile number');
  const normalized = normalizePhone(input.phone);
  if (normalized.length < 7 || normalized.length > 15) {
    throw new HttpError(400, 'Enter a valid mobile number');
  }

  const now = nowIso();
  const existing = await db.customers.one({ phone_normalized: normalized });
  const fields = {
    name: input.name.trim() || existing?.name,
    phone: input.phone.trim(),
    alternate_phone: provided(input.alternatePhone, existing?.alternate_phone),
    email: provided(input.email, existing?.email),
    address: provided(input.address, existing?.address),
    notes: provided(input.notes, existing?.notes),
    updated_by: actorId,
    updated_at: now,
  };

  if (existing) {
    await db.customers.patch(existing.id, fields);
    return { customer: { ...existing, ...fields }, isExisting: true };
  }
  const customer = {
    id: crypto.randomUUID(),
    ...fields,
    phone_normalized: normalized,
    created_by: actorId,
    created_at: now,
  };
  await db.customers.insert(customer);
  return { customer, isExisting: false };
}

export async function lookupCustomerByPhone(db: Db, phone: string): Promise<Row | null> {
  const normalized = normalizePhone(phone);
  return normalized.length < 7 ? null : db.customers.one({ phone_normalized: normalized });
}

export function presentCustomer(c: Row, canViewContact: boolean) {
  return {
    id: c.id as string,
    name: c.name as string,
    phone: canViewContact ? c.phone : maskPhone(c.phone),
    alternatePhone: canViewContact ? c.alternate_phone : maskPhone(c.alternate_phone),
    email: canViewContact ? c.email : maskEmail(c.email),
    address: canViewContact ? c.address : c.address ? 'Protected' : null,
    notes: c.notes,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  };
}

export function spendTotals(bookings: Row[]) {
  const fins = bookings.map(bookingFinancials);
  return {
    totalBilled: sumMoney(fins, (f) => f.effectiveRevenue),
    totalSpent: sumMoney(fins, (f) => f.netPaid),
    outstandingBalance: sumMoney(fins, (f) => f.balanceDue),
  };
}

export const FINANCIAL_FIELDS = {
  customer_id: 1,
  booking_code: 1,
  booking_status: 1,
  agreed_amount: 1,
  agreed_price: 1,
  cancellation_fee: 1,
  no_show_charge: 1,
  total_paid: 1,
  total_refunded: 1,
} as const;

export async function listCustomersWithMetrics(db: Db, search: string, canViewContact: boolean) {
  // Someone who only sees masked numbers must not be able to discover them through search.
  const fields = canViewContact ? ['name', 'phone', 'phone_normalized', 'email'] : ['name'];
  const customers = await db.customers.many(searchFilter(search, fields), { sort: { updated_at: -1 }, limit: 1000 });
  const filter = { customer_id: { $in: customers.map((c) => c.id) } };
  const [venue, homestay] = await Promise.all([
    db.venue_bookings.many(filter, { project: FINANCIAL_FIELDS }),
    db.homestay_bookings.many(filter, { project: FINANCIAL_FIELDS }),
  ]);
  const venueBy = Map.groupBy(venue, (b) => b.customer_id);
  const homestayBy = Map.groupBy(homestay, (b) => b.customer_id);

  return customers.map((c) => {
    const v = venueBy.get(c.id) ?? [];
    const h = homestayBy.get(c.id) ?? [];
    return {
      ...presentCustomer(c, canViewContact),
      venueBookingsCount: v.length,
      homestayBookingsCount: h.length,
      totalBookingsCount: v.length + h.length,
      ...spendTotals([...v, ...h]),
    };
  });
}
