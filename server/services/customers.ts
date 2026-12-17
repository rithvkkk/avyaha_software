import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { maskEmail, maskPhone, normalizePhone } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';
import { computeBookingFinancials, getPaymentTotalsForBooking } from './finance.js';

export interface CustomerUpsertInput {
  name: string;
  phone: string;
  alternatePhone?: string | null;
  email?: string | null;
  address?: string | null;
  notes?: string | null;
}

export interface CustomerRow {
  id: string;
  name: string;
  phone: string;
  phone_normalized: string;
  alternate_phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export function upsertCustomerByMobile(
  db: DatabaseSync,
  input: CustomerUpsertInput,
  actorId: string | null
): { customer: CustomerRow; isExisting: boolean } {
  const normalized = normalizePhone(input.phone);
  if (normalized.length < 7) {
    throw new Error('Valid primary contact number (at least 7 digits) is required');
  }

  const now = nowIso();
  const existing = db
    .prepare('SELECT * FROM customers WHERE phone_normalized = ?')
    .get(normalized) as CustomerRow | undefined;

  if (existing) {
    const nextName = input.name.trim() || existing.name;
    const nextAlt = input.alternatePhone !== undefined ? (input.alternatePhone?.trim() || null) : existing.alternate_phone;
    const nextEmail = input.email !== undefined ? (input.email?.trim() || null) : existing.email;
    const nextAddress = input.address !== undefined ? (input.address?.trim() || null) : existing.address;
    const nextNotes = input.notes !== undefined ? (input.notes?.trim() || null) : existing.notes;

    db.prepare(
      `UPDATE customers
       SET name = ?, phone = ?, alternate_phone = ?, email = ?, address = ?, notes = ?, updated_by = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextName,
      input.phone.trim(),
      nextAlt,
      nextEmail,
      nextAddress,
      nextNotes,
      actorId,
      now,
      existing.id
    );

    const updated = db.prepare('SELECT * FROM customers WHERE id = ?').get(existing.id) as unknown as CustomerRow;
    return { customer: updated, isExisting: true };
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO customers (id, name, phone, phone_normalized, alternate_phone, email, address, notes, created_by, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.name.trim(),
    input.phone.trim(),
    normalized,
    input.alternatePhone?.trim() || null,
    input.email?.trim() || null,
    input.address?.trim() || null,
    input.notes?.trim() || null,
    actorId,
    actorId,
    now,
    now
  );

  const created = db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as unknown as CustomerRow;
  return { customer: created, isExisting: false };
}

export function lookupCustomerByPhone(db: DatabaseSync, phone: string): CustomerRow | null {
  const normalized = normalizePhone(phone);
  if (normalized.length < 7) return null;
  const row = db
    .prepare('SELECT * FROM customers WHERE phone_normalized = ?')
    .get(normalized) as unknown as CustomerRow | undefined;
  return row ?? null;
}

export function listCustomersWithMetrics(
  db: DatabaseSync,
  search = '',
  canViewContact = true
) {
  const rows = db
    .prepare(
      `SELECT * FROM customers
       WHERE (? = '' OR name LIKE ? OR phone LIKE ? OR phone_normalized LIKE ? OR COALESCE(email,'') LIKE ?)
       ORDER BY updated_at DESC`
    )
    .all(search, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`) as unknown as CustomerRow[];

  return rows.map((c) => {
    const venueBookings = db
      .prepare(
        `SELECT vb.*, v.name as venue_name
         FROM venue_bookings vb
         JOIN venues v ON v.id = vb.venue_id
         WHERE vb.customer_id = ?
         ORDER BY vb.event_date DESC`
      )
      .all(c.id) as Array<{
      id: string;
      booking_code: string;
      venue_name: string;
      event_name: string;
      event_type: string;
      event_date: string;
      slot: string;
      agreed_amount: number;
      booking_status: string;
      cancellation_fee: number;
    }>;

    const homestayBookings = db
      .prepare(
        `SELECT hb.*, p.name as property_name
         FROM homestay_bookings hb
         JOIN properties p ON p.id = hb.property_id
         WHERE hb.customer_id = ?
         ORDER BY hb.check_in_date DESC`
      )
      .all(c.id) as Array<{
      id: string;
      booking_code: string;
      property_name: string;
      check_in_date: string;
      check_out_date: string;
      nights: number;
      agreed_price: number;
      booking_status: string;
      cancellation_fee: number;
    }>;

    let totalBilled = 0;
    let totalSpent = 0;
    let outstandingBalance = 0;

    for (const vb of venueBookings) {
      const totals = getPaymentTotalsForBooking(db, 'VENUE', vb.id);
      const fin = computeBookingFinancials({
        agreedAmount: vb.agreed_amount,
        bookingStatus: vb.booking_status,
        cancellationFee: vb.cancellation_fee,
        totalPaid: totals.totalPaid,
        totalRefunded: totals.totalRefunded,
      });
      totalBilled += fin.effectiveRevenue;
      totalSpent += fin.netPaid;
      outstandingBalance += fin.balanceDue;
    }

    for (const hb of homestayBookings) {
      const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', hb.id);
      const fin = computeBookingFinancials({
        agreedAmount: hb.agreed_price,
        bookingStatus: hb.booking_status,
        cancellationFee: hb.cancellation_fee,
        totalPaid: totals.totalPaid,
        totalRefunded: totals.totalRefunded,
      });
      totalBilled += fin.effectiveRevenue;
      totalSpent += fin.netPaid;
      outstandingBalance += fin.balanceDue;
    }

    return {
      id: c.id,
      name: c.name,
      phone: canViewContact ? c.phone : maskPhone(c.phone),
      alternatePhone: canViewContact ? c.alternate_phone : maskPhone(c.alternate_phone),
      email: canViewContact ? c.email : maskEmail(c.email),
      address: canViewContact ? c.address : (c.address ? 'Protected' : null),
      notes: c.notes,
      venueBookingsCount: venueBookings.length,
      homestayBookingsCount: homestayBookings.length,
      totalBookingsCount: venueBookings.length + homestayBookings.length,
      totalBilled: Math.round(totalBilled * 100) / 100,
      totalSpent: Math.round(totalSpent * 100) / 100,
      outstandingBalance: Math.round(outstandingBalance * 100) / 100,
      createdAt: c.created_at,
      updatedAt: c.updated_at,
    };
  });
}
