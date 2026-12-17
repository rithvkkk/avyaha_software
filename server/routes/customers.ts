import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { logActivity } from '../services/audit.js';
import {
  listCustomersWithMetrics,
  lookupCustomerByPhone,
  upsertCustomerByMobile,
} from '../services/customers.js';
import { computeBookingFinancials, getPaymentTotalsForBooking, roundMoney } from '../services/finance.js';
import { maskEmail, maskPhone } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';

export const customersRouter = Router();
customersRouter.use(authenticateSession);

customersRouter.get('/', requirePermission('viewCustomers'), (req, res) => {
  const db = getDb();
  const search = req.query.search ? String(req.query.search).trim() : '';
  const customers = listCustomersWithMetrics(db, search, req.user!.permissions.viewCustomerContact);
  res.json({ customers });
});

customersRouter.get('/lookup', (req, res) => {
  const phone = String(req.query.phone || '').trim();
  const db = getDb();
  const found = lookupCustomerByPhone(db, phone);
  if (!found) {
    res.json({ customer: null });
    return;
  }
  const canView = req.user!.permissions.viewCustomerContact;
  res.json({
    customer: {
      id: found.id,
      name: found.name,
      phone: canView ? found.phone : maskPhone(found.phone),
      alternatePhone: canView ? found.alternate_phone : maskPhone(found.alternate_phone),
      email: canView ? found.email : maskEmail(found.email),
      address: canView ? found.address : null,
      notes: found.notes,
    },
  });
});

customersRouter.get('/:id', requirePermission('viewCustomers'), (req, res) => {
  const db = getDb();
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id) as
    | Record<string, unknown>
    | undefined;
  if (!customer) {
    res.status(404).json({ error: 'Customer not found' });
    return;
  }

  const canView = req.user!.permissions.viewCustomerContact;
  const venueRows = db
    .prepare(
      `SELECT vb.*, v.name as venue_name
       FROM venue_bookings vb
       JOIN venues v ON v.id = vb.venue_id
       WHERE vb.customer_id = ?
       ORDER BY vb.event_date DESC`
    )
    .all(req.params.id) as Array<Record<string, unknown>>;

  const homestayRows = db
    .prepare(
      `SELECT hb.*, p.name as property_name
       FROM homestay_bookings hb
       JOIN properties p ON p.id = hb.property_id
       WHERE hb.customer_id = ?
       ORDER BY hb.check_in_date DESC`
    )
    .all(req.params.id) as Array<Record<string, unknown>>;

  let totalBilled = 0;
  let totalSpent = 0;
  let outstandingBalance = 0;

  const venueHistory = venueRows.map((vb) => {
    const totals = getPaymentTotalsForBooking(db, 'VENUE', String(vb.id));
    const fin = computeBookingFinancials({
      agreedAmount: Number(vb.agreed_amount),
      bookingStatus: String(vb.booking_status),
      cancellationFee: Number(vb.cancellation_fee || 0),
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    totalBilled = roundMoney(totalBilled + fin.effectiveRevenue);
    totalSpent = roundMoney(totalSpent + fin.netPaid);
    outstandingBalance = roundMoney(outstandingBalance + fin.balanceDue);
    return {
      id: vb.id,
      bookingCode: vb.booking_code,
      venueName: vb.venue_name,
      eventName: vb.event_name,
      eventType: vb.event_type,
      eventDate: vb.event_date,
      slot: vb.slot,
      bookingStatus: vb.booking_status,
      paymentStatus: fin.paymentStatus,
      effectiveRevenue: fin.effectiveRevenue,
      netPaid: fin.netPaid,
      balanceDue: fin.balanceDue,
    };
  });

  const homestayHistory = homestayRows.map((hb) => {
    const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', String(hb.id));
    const fin = computeBookingFinancials({
      agreedAmount: Number(hb.agreed_price),
      bookingStatus: String(hb.booking_status),
      cancellationFee: Number(hb.cancellation_fee || 0),
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    totalBilled = roundMoney(totalBilled + fin.effectiveRevenue);
    totalSpent = roundMoney(totalSpent + fin.netPaid);
    outstandingBalance = roundMoney(outstandingBalance + fin.balanceDue);
    return {
      id: hb.id,
      bookingCode: hb.booking_code,
      propertyName: hb.property_name,
      checkInDate: hb.check_in_date,
      checkOutDate: hb.check_out_date,
      nights: hb.nights,
      bookingStatus: hb.booking_status,
      paymentStatus: fin.paymentStatus,
      effectiveRevenue: fin.effectiveRevenue,
      netPaid: fin.netPaid,
      balanceDue: fin.balanceDue,
    };
  });

  const payments = db
    .prepare(
      'SELECT * FROM payments WHERE customer_id = ? AND is_voided = 0 ORDER BY payment_date DESC, created_at DESC'
    )
    .all(req.params.id);

  res.json({
    customer: {
      id: customer.id,
      name: customer.name,
      phone: canView ? customer.phone : maskPhone(String(customer.phone)),
      alternatePhone: canView
        ? customer.alternate_phone
        : maskPhone(customer.alternate_phone ? String(customer.alternate_phone) : null),
      email: canView ? customer.email : maskEmail(customer.email ? String(customer.email) : null),
      address: canView ? customer.address : (customer.address ? 'Protected' : null),
      notes: customer.notes,
      totalBilled,
      totalSpent,
      outstandingBalance,
      createdAt: customer.created_at,
    },
    venueHistory,
    homestayHistory,
    payments,
  });
});

const customerSchema = z.object({
  name: z.string().min(2),
  phone: z.string().min(7),
  alternatePhone: z.string().optional().nullable(),
  email: z.string().email().optional().or(z.literal('')).nullable(),
  address: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

customersRouter.post('/', requirePermission('manageCustomers'), (req, res) => {
  const parsed = customerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid customer payload' });
    return;
  }
  const db = getDb();
  try {
    const { customer, isExisting } = upsertCustomerByMobile(db, parsed.data, req.user!.id);
    logActivity(
      db,
      { id: req.user!.id, name: req.user!.name, role: req.user!.role },
      isExisting ? 'UPDATE' : 'CREATE',
      'CUSTOMER',
      customer.id,
      customer.phone,
      `${isExisting ? 'Updated existing' : 'Created'} customer ${customer.name} (${customer.phone})`
    );
    res.status(isExisting ? 200 : 201).json({ customer, isExisting });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save customer' });
  }
});

customersRouter.put('/:id', requirePermission('manageCustomers'), (req, res) => {
  const parsed = customerSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid customer update' });
    return;
  }
  const db = getDb();
  const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id) as
    | Record<string, string | number | null>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Customer not found' });
    return;
  }
  const d = parsed.data;
  db.prepare(
    `UPDATE customers SET name = ?, alternate_phone = ?, email = ?, address = ?, notes = ?, updated_by = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    d.name?.trim() ?? existing.name,
    d.alternatePhone !== undefined ? (d.alternatePhone?.trim() || null) : existing.alternate_phone,
    d.email !== undefined ? (d.email?.trim() || null) : existing.email,
    d.address !== undefined ? (d.address?.trim() || null) : existing.address,
    d.notes !== undefined ? (d.notes?.trim() || null) : existing.notes,
    req.user!.id,
    nowIso(),
    req.params.id
  );
  const updated = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
  res.json({ customer: updated });
});
