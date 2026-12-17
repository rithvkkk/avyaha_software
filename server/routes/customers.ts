import { Router } from 'express';
import { z } from 'zod';
import { getDb, Row } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { actorOf, logActivity } from '../services/audit.js';
import {
  listCustomersWithMetrics,
  lookupCustomerByPhone,
  presentCustomer,
  spendTotals,
  upsertCustomerByMobile,
} from '../services/customers.js';
import { bookingFinancials } from '../services/finance.js';
import { withNames } from '../services/lookups.js';
import { isMasked, normalizePhone } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';
import { HttpError, isDuplicateKey, optionalEmail, optionalText, param, parseBody, q } from '../utils/http.js';

export const customersRouter = Router();
customersRouter.use(authenticateSession);

customersRouter.get('/', requirePermission('viewCustomers'), async (req, res) => {
  const db = await getDb();
  res.json({
    customers: await listCustomersWithMetrics(db, q(req, 'search'), req.user!.permissions.viewCustomerContact),
  });
});

customersRouter.get(
  '/lookup',
  requirePermission('viewCustomers', 'manageVenueBookings', 'manageHomestayBookings'),
  async (req, res) => {
    const found = await lookupCustomerByPhone(await getDb(), q(req, 'phone'));
    const canView = req.user!.permissions.viewCustomerContact;
    res.json({
      customer: found && {
        id: found.id,
        name: found.name,
        // Hidden details are left out rather than masked, so a form can never save a mask.
        // Saved values are kept automatically when the booking form leaves them blank.
        alternatePhone: canView ? found.alternate_phone : null,
        email: canView ? found.email : null,
        address: canView ? found.address : null,
        notes: found.notes,
      },
    });
  }
);

customersRouter.get('/:id', requirePermission('viewCustomers'), async (req, res) => {
  const db = await getDb();
  const id = param(req, 'id');
  const customer = await db.customers.get(id);
  if (!customer) throw new HttpError(404, 'Customer not found');

  const [venue, homestay, payments] = await Promise.all([
    db.venue_bookings.many({ customer_id: id }, { sort: { event_date: -1 } }).then((r) => withNames(db, r)),
    db.homestay_bookings.many({ customer_id: id }, { sort: { check_in_date: -1 } }).then((r) => withNames(db, r)),
    req.user!.permissions.viewPayments
      ? db.payments.many({ customer_id: id, is_voided: false }, { sort: { payment_date: -1, created_at: -1 } })
      : [],
  ]);
  const money = (b: Row) => {
    const fin = bookingFinancials(b);
    return {
      id: b.id,
      bookingCode: b.booking_code,
      bookingStatus: b.booking_status,
      paymentStatus: fin.paymentStatus,
      effectiveRevenue: fin.effectiveRevenue,
      netPaid: fin.netPaid,
      balanceDue: fin.balanceDue,
    };
  };

  res.json({
    customer: {
      ...presentCustomer(customer, req.user!.permissions.viewCustomerContact),
      ...spendTotals([...venue, ...homestay]),
    },
    venueHistory: venue.map((b) => ({
      ...money(b),
      venueName: b.venue_name,
      eventName: b.event_name,
      eventType: b.event_type,
      eventDate: b.event_date,
      slot: b.slot,
    })),
    homestayHistory: homestay.map((b) => ({
      ...money(b),
      propertyName: b.property_name,
      checkInDate: b.check_in_date,
      checkOutDate: b.check_out_date,
      nights: b.nights,
    })),
    payments,
  });
});

const customerSchema = z.object({
  name: z.string().trim().min(2).max(200),
  phone: z.string().trim().min(7).max(30),
  alternatePhone: optionalText,
  email: optionalEmail,
  address: optionalText,
  notes: optionalText,
});

customersRouter.post('/', requirePermission('manageCustomers'), async (req, res) => {
  const d = parseBody(customerSchema, req.body);
  const db = await getDb();
  const { customer, isExisting } = await upsertCustomerByMobile(db, d, req.user!.id);
  await logActivity(
    db,
    actorOf(req),
    isExisting ? 'UPDATE' : 'CREATE',
    'CUSTOMER',
    customer.id,
    null,
    `${isExisting ? 'Updated existing' : 'Created'} customer ${customer.name}`
  );
  res.status(isExisting ? 200 : 201).json({
    customer: presentCustomer(customer, req.user!.permissions.viewCustomerContact),
    isExisting,
  });
});

customersRouter.put('/:id', requirePermission('manageCustomers'), async (req, res) => {
  const d = parseBody(customerSchema.partial(), req.body);
  const db = await getDb();
  const existing = await db.customers.get(param(req, 'id'));
  if (!existing) throw new HttpError(404, 'Customer not found');

  // Here a blank value is a deliberate "clear this field"; a masked one means "unchanged".
  const next = (value: string | null | undefined, current: string | null) =>
    value === undefined || isMasked(value) ? current : value || null;
  const phone = d.phone && !isMasked(d.phone) ? d.phone : existing.phone;
  const normalized = normalizePhone(phone);
  if (normalized.length < 7 || normalized.length > 15) throw new HttpError(400, 'Enter a valid mobile number');
  const updated = {
    name: d.name ?? existing.name,
    phone,
    phone_normalized: normalized,
    alternate_phone: next(d.alternatePhone, existing.alternate_phone),
    email: next(d.email, existing.email),
    address: next(d.address, existing.address),
    notes: next(d.notes, existing.notes),
    updated_by: req.user!.id,
    updated_at: nowIso(),
  };
  try {
    await db.customers.patch(existing.id, updated);
  } catch (err) {
    if (isDuplicateKey(err)) throw new HttpError(409, 'Another customer already uses this mobile number');
    throw err;
  }
  await logActivity(db, actorOf(req), 'UPDATE', 'CUSTOMER', existing.id, null, `Updated customer ${updated.name}`);
  res.json({ customer: presentCustomer({ ...existing, ...updated }, req.user!.permissions.viewCustomerContact) });
});
