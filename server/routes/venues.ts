import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { PaymentMethod, VenueBookingStatus, VenueBookingType, VenueSlot } from '../../shared/types.js';
import { getDb, runInTransaction } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { logActivity } from '../services/audit.js';
import { upsertCustomerByMobile } from '../services/customers.js';
import { computeBookingFinancials, getPaymentTotalsForBooking, roundMoney } from '../services/finance.js';
import { generateVenueConfirmationPdfBuffer } from '../services/exports.js';
import { HttpError, recordPaymentInTx } from '../services/payments.js';
import { nextSequenceCode } from '../services/sequence.js';
import { getSystemSettings } from '../services/settings.js';
import { getVenueDateAvailability, syncVenueSlotLocks } from '../services/venueAvailability.js';
import { maskEmail, maskPhone } from '../utils/crypto.js';
import { isValidYmd, nowIso, todayYmd } from '../utils/dates.js';
import { createMulterUploader, safeDeleteUploadedFile } from '../utils/uploads.js';

export const venuesRouter = Router();
venuesRouter.use(authenticateSession);

const venueDocUpload = createMulterUploader('venue-docs');

function enrichVenueBooking(db: ReturnType<typeof getDb>, row: Record<string, unknown>, canViewContact: boolean) {
  const totals = getPaymentTotalsForBooking(db, 'VENUE', String(row.id));
  const fin = computeBookingFinancials({
    agreedAmount: Number(row.agreed_amount),
    bookingStatus: String(row.booking_status),
    cancellationFee: Number(row.cancellation_fee || 0),
    totalPaid: totals.totalPaid,
    totalRefunded: totals.totalRefunded,
  });

  const documents = db
    .prepare('SELECT * FROM venue_booking_documents WHERE venue_booking_id = ? ORDER BY created_at DESC')
    .all(String(row.id)) as Array<{
    id: string;
    original_name: string;
    stored_name: string;
    mime_type: string;
    size_bytes: number;
    created_at: string;
  }>;

  const payments = db
    .prepare('SELECT * FROM payments WHERE booking_category = ? AND venue_booking_id = ? AND is_voided = 0 ORDER BY payment_date DESC, created_at DESC')
    .all('VENUE', String(row.id));

  return {
    id: String(row.id),
    bookingCode: String(row.booking_code),
    venueId: String(row.venue_id),
    venueName: String(row.venue_name || ''),
    customerId: String(row.customer_id),
    customerName: String(row.customer_name),
    primaryPhone: canViewContact ? String(row.primary_phone) : maskPhone(String(row.primary_phone)),
    alternatePhone: canViewContact
      ? (row.alternate_phone ? String(row.alternate_phone) : null)
      : maskPhone(row.alternate_phone ? String(row.alternate_phone) : null),
    email: canViewContact
      ? (row.email ? String(row.email) : null)
      : maskEmail(row.email ? String(row.email) : null),
    address: canViewContact ? (row.address ? String(row.address) : null) : (row.address ? 'Protected' : null),
    eventName: String(row.event_name),
    eventType: String(row.event_type),
    eventDate: String(row.event_date),
    bookingType: String(row.booking_type) as VenueBookingType,
    slot: String(row.slot) as VenueSlot,
    startTime: String(row.start_time),
    endTime: String(row.end_time),
    guestCount: Number(row.guest_count),
    agreedAmount: fin.agreedAmount,
    effectiveRevenue: fin.effectiveRevenue,
    totalPaid: fin.totalPaid,
    totalRefunded: fin.totalRefunded,
    netPaid: fin.netPaid,
    balanceDue: fin.balanceDue,
    refundableAmount: fin.refundableAmount,
    paymentStatus: fin.paymentStatus,
    paymentDueDate: row.payment_due_date ? String(row.payment_due_date) : null,
    specialInstructions: row.special_instructions ? String(row.special_instructions) : null,
    internalNotes: row.internal_notes ? String(row.internal_notes) : null,
    bookingStatus: String(row.booking_status) as VenueBookingStatus,
    cancellationFee: Number(row.cancellation_fee || 0),
    cancellationReason: row.cancellation_reason ? String(row.cancellation_reason) : null,
    cancelledAt: row.cancelled_at ? String(row.cancelled_at) : null,
    createdByName: row.created_by_name ? String(row.created_by_name) : null,
    updatedByName: row.updated_by_name ? String(row.updated_by_name) : null,
    cancelledByName: row.cancelled_by_name ? String(row.cancelled_by_name) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    documents: documents.map((d) => ({
      id: d.id,
      originalName: d.original_name,
      url: `/uploads/venue-docs/${d.stored_name}`,
      mimeType: d.mime_type,
      sizeBytes: d.size_bytes,
      createdAt: d.created_at,
    })),
    payments,
  };
}

// List Venues
venuesRouter.get('/', (_req, res) => {
  const db = getDb();
  const venues = db.prepare('SELECT * FROM venues ORDER BY is_active DESC, name ASC').all();
  res.json({ venues });
});

const venueSchema = z.object({
  name: z.string().min(2),
  code: z.string().min(2).max(8).default('VEN'),
  address: z.string().optional().nullable(),
  capacity: z.coerce.number().int().min(1).default(500),
  description: z.string().optional().nullable(),
  morningBasePrice: z.coerce.number().min(0).default(0),
  eveningBasePrice: z.coerce.number().min(0).default(0),
  fullDayBasePrice: z.coerce.number().min(0).default(0),
  isActive: z.boolean().default(true),
});

venuesRouter.post('/', requirePermission('manageProperties', 'manageSettings'), (req, res) => {
  const parsed = venueSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid venue payload' });
    return;
  }

  const db = getDb();
  const now = nowIso();
  const id = crypto.randomUUID();
  const data = parsed.data;

  try {
    db.prepare(
      `INSERT INTO venues (id, name, code, address, capacity, description, morning_base_price, evening_base_price, full_day_base_price, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      data.name.trim(),
      data.code.trim().toUpperCase(),
      data.address?.trim() || null,
      data.capacity,
      data.description?.trim() || null,
      data.morningBasePrice,
      data.eveningBasePrice,
      data.fullDayBasePrice,
      data.isActive ? 1 : 0,
      now,
      now
    );

    logActivity(
      db,
      { id: req.user!.id, name: req.user!.name, role: req.user!.role },
      'CREATE',
      'VENUE',
      id,
      data.code.toUpperCase(),
      `Created venue "${data.name.trim()}"`
    );

    const venue = db.prepare('SELECT * FROM venues WHERE id = ?').get(id);
    res.status(201).json({ venue });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'A venue with this name already exists' });
      return;
    }
    throw err;
  }
});

venuesRouter.put('/:id', requirePermission('manageProperties', 'manageSettings'), (req, res) => {
  const parsed = venueSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid venue update' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM venues WHERE id = ?').get(req.params.id) as Record<string, string | number | null> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Venue not found' });
    return;
  }

  const d = parsed.data;
  db.prepare(
    `UPDATE venues SET
       name = ?, code = ?, address = ?, capacity = ?, description = ?,
       morning_base_price = ?, evening_base_price = ?, full_day_base_price = ?,
       is_active = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    d.name?.trim() ?? existing.name,
    d.code?.trim().toUpperCase() ?? existing.code,
    d.address !== undefined ? (d.address?.trim() || null) : existing.address,
    d.capacity ?? existing.capacity,
    d.description !== undefined ? (d.description?.trim() || null) : existing.description,
    d.morningBasePrice ?? existing.morning_base_price,
    d.eveningBasePrice ?? existing.evening_base_price,
    d.fullDayBasePrice ?? existing.full_day_base_price,
    d.isActive !== undefined ? (d.isActive ? 1 : 0) : existing.is_active,
    nowIso(),
    req.params.id
  );

  logActivity(
    db,
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'UPDATE',
    'VENUE',
    req.params.id,
    String(d.code ?? existing.code),
    `Updated venue "${d.name ?? existing.name}"`
  );

  const venue = db.prepare('SELECT * FROM venues WHERE id = ?').get(req.params.id);
  res.json({ venue });
});

// Check Availability for Date
venuesRouter.get('/:id/availability', (req, res) => {
  const date = String(req.query.date || todayYmd());
  const excludeBookingId = req.query.excludeBookingId ? String(req.query.excludeBookingId) : undefined;
  if (!isValidYmd(date)) {
    res.status(400).json({ error: 'Valid date (YYYY-MM-DD) is required' });
    return;
  }
  const db = getDb();
  const venue = db.prepare('SELECT * FROM venues WHERE id = ?').get(req.params.id);
  if (!venue) {
    res.status(404).json({ error: 'Venue not found' });
    return;
  }
  const availability = getVenueDateAvailability(db, req.params.id, date, excludeBookingId);
  res.json({ availability, venue });
});

// List Venue Bookings
venuesRouter.get('/bookings', (req, res) => {
  const db = getDb();
  const venueId = req.query.venueId ? String(req.query.venueId) : '';
  const slot = req.query.slot ? String(req.query.slot) : '';
  const bookingType = req.query.bookingType ? String(req.query.bookingType) : '';
  const status = req.query.status ? String(req.query.status) : '';
  const startDate = req.query.startDate ? String(req.query.startDate) : '';
  const endDate = req.query.endDate ? String(req.query.endDate) : '';
  const search = req.query.search ? String(req.query.search).trim() : '';

  const rows = db
    .prepare(
      `SELECT vb.*, v.name as venue_name,
              cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
       FROM venue_bookings vb
       JOIN venues v ON v.id = vb.venue_id
       LEFT JOIN users cu ON cu.id = vb.created_by
       LEFT JOIN users uu ON uu.id = vb.updated_by
       LEFT JOIN users xau ON xau.id = vb.cancelled_by
       WHERE (? = '' OR vb.venue_id = ?)
         AND (? = '' OR vb.slot = ?)
         AND (? = '' OR vb.booking_type = ?)
         AND (? = '' OR vb.booking_status = ?)
         AND (? = '' OR vb.event_date >= ?)
         AND (? = '' OR vb.event_date <= ?)
         AND (? = '' OR vb.booking_code LIKE ? OR vb.customer_name LIKE ? OR vb.primary_phone LIKE ? OR vb.event_name LIKE ? OR vb.event_type LIKE ? OR v.name LIKE ?)
       ORDER BY vb.event_date DESC, vb.created_at DESC`
    )
    .all(
      venueId, venueId,
      slot, slot,
      bookingType, bookingType,
      status, status,
      startDate, startDate,
      endDate, endDate,
      search, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`
    ) as Array<Record<string, unknown>>;

  const canViewContact = req.user!.permissions.viewCustomerContact;
  res.json({
    bookings: rows.map((r) => enrichVenueBooking(db, r, canViewContact)),
  });
});

venuesRouter.get('/bookings/:id', (req, res) => {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT vb.*, v.name as venue_name,
              cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
       FROM venue_bookings vb
       JOIN venues v ON v.id = vb.venue_id
       LEFT JOIN users cu ON cu.id = vb.created_by
       LEFT JOIN users uu ON uu.id = vb.updated_by
       LEFT JOIN users xau ON xau.id = vb.cancelled_by
       WHERE vb.id = ?`
    )
    .get(req.params.id) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(404).json({ error: 'Venue booking not found' });
    return;
  }

  res.json({ booking: enrichVenueBooking(db, row, req.user!.permissions.viewCustomerContact) });
});

const createVenueBookingSchema = z.object({
  venueId: z.string().min(1),
  customerName: z.string().min(2),
  primaryPhone: z.string().min(7),
  alternatePhone: z.string().optional().nullable(),
  email: z.string().email().optional().or(z.literal('')).nullable(),
  address: z.string().optional().nullable(),
  eventName: z.string().min(2),
  eventType: z.string().min(2),
  eventDate: z.string().refine(isValidYmd, 'Invalid event date (YYYY-MM-DD)'),
  bookingType: z.enum(['HALF_DAY', 'FULL_DAY']),
  slot: z.enum(['MORNING', 'EVENING', 'FULL_DAY']),
  guestCount: z.coerce.number().int().min(1).default(50),
  agreedAmount: z.coerce.number().min(0),
  advanceAmount: z.coerce.number().min(0).default(0),
  advancePaymentMethod: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CARD', 'OTHER']).default('UPI'),
  advanceTransactionRef: z.string().optional().nullable(),
  paymentDueDate: z.string().optional().nullable(),
  specialInstructions: z.string().optional().nullable(),
  internalNotes: z.string().optional().nullable(),
});

// Create Venue Booking (Concurrency-safe via BEGIN IMMEDIATE + venue_slot_locks)
venuesRouter.post('/bookings', requirePermission('manageVenueBookings'), (req, res) => {
  const parsed = createVenueBookingSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid venue booking payload' });
    return;
  }
  const d = parsed.data;

  // Enforce bookingType <-> slot consistency
  if (d.bookingType === 'FULL_DAY' && d.slot !== 'FULL_DAY') {
    res.status(400).json({ error: 'Full Day booking must use FULL_DAY slot' });
    return;
  }
  if (d.bookingType === 'HALF_DAY' && d.slot === 'FULL_DAY') {
    res.status(400).json({ error: 'Half Day booking must select MORNING or EVENING slot' });
    return;
  }
  if (d.advanceAmount > d.agreedAmount + 0.01) {
    res.status(400).json({ error: 'Advance payment cannot exceed agreed booking amount' });
    return;
  }

  const db = getDb();
  const actor = { id: req.user!.id, name: req.user!.name, role: req.user!.role };

  try {
    const bookingId = runInTransaction(db, (tx) => {
      const venue = tx
        .prepare('SELECT * FROM venues WHERE id = ? AND is_active = 1')
        .get(d.venueId) as { id: string; name: string; code: string } | undefined;
      if (!venue) {
        throw new HttpError(404, 'Selected venue was not found or is inactive');
      }

      const avail = getVenueDateAvailability(tx, d.venueId, d.eventDate);
      if (d.slot === 'MORNING' && !avail.morning.available) {
        throw new HttpError(409, avail.morning.reason || 'Morning slot is not available');
      }
      if (d.slot === 'EVENING' && !avail.evening.available) {
        throw new HttpError(409, avail.evening.reason || 'Evening slot is not available');
      }
      if (d.slot === 'FULL_DAY' && !avail.fullDay.available) {
        throw new HttpError(409, avail.fullDay.reason || 'Full Day is unavailable for this date');
      }

      const settings = getSystemSettings(tx);
      const startTime =
        d.slot === 'MORNING'
          ? settings.venueSlots.morningStart
          : d.slot === 'EVENING'
          ? settings.venueSlots.eveningStart
          : settings.venueSlots.fullDayStart;
      const endTime =
        d.slot === 'MORNING'
          ? settings.venueSlots.morningEnd
          : d.slot === 'EVENING'
          ? settings.venueSlots.eveningEnd
          : settings.venueSlots.fullDayEnd;

      const { customer } = upsertCustomerByMobile(
        tx,
        {
          name: d.customerName,
          phone: d.primaryPhone,
          alternatePhone: d.alternatePhone,
          email: d.email || null,
          address: d.address,
        },
        actor.id
      );

      const prefix = settings.bookingPrefixes.venue || venue.code || 'VEN';
      const bookingCode = nextSequenceCode(tx, prefix, d.eventDate, 3);
      const id = crypto.randomUUID();
      const now = nowIso();

      tx.prepare(
        `INSERT INTO venue_bookings (
           id, booking_code, venue_id, customer_id, customer_name, primary_phone,
           alternate_phone, email, address, event_name, event_type, event_date,
           booking_type, slot, start_time, end_time, guest_count, agreed_amount,
           payment_due_date, special_instructions, internal_notes, booking_status,
           created_by, updated_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, ?, ?, ?)`
      ).run(
        id,
        bookingCode,
        d.venueId,
        customer.id,
        d.customerName.trim(),
        d.primaryPhone.trim(),
        d.alternatePhone?.trim() || null,
        d.email?.trim() || null,
        d.address?.trim() || null,
        d.eventName.trim(),
        d.eventType.trim(),
        d.eventDate,
        d.bookingType,
        d.slot,
        startTime,
        endTime,
        d.guestCount,
        roundMoney(d.agreedAmount),
        d.paymentDueDate || null,
        d.specialInstructions?.trim() || null,
        d.internalNotes?.trim() || null,
        actor.id,
        actor.id,
        now,
        now
      );

      syncVenueSlotLocks(tx, {
        bookingId: id,
        venueId: d.venueId,
        eventDate: d.eventDate,
        slot: d.slot,
        bookingStatus: 'CONFIRMED',
        releaseNoShowSlot: settings.venueSlots.releaseNoShowSlot,
      });

      if (d.advanceAmount > 0) {
        recordPaymentInTx(
          tx,
          {
            bookingCategory: 'VENUE',
            bookingId: id,
            entryType: 'PAYMENT',
            paymentDate: todayYmd(),
            amount: d.advanceAmount,
            paymentMethod: d.advancePaymentMethod as PaymentMethod,
            transactionRef: d.advanceTransactionRef,
            notes: 'Advance payment at booking creation',
          },
          actor
        );
      }

      logActivity(
        tx,
        actor,
        'CREATE',
        'VENUE_BOOKING',
        id,
        bookingCode,
        `Confirmed ${d.slot} venue booking ${bookingCode} for ${d.customerName} on ${d.eventDate}`,
        { venueId: d.venueId, eventDate: d.eventDate, slot: d.slot, agreedAmount: d.agreedAmount }
      );

      return id;
    });

    const createdRow = db
      .prepare(
        `SELECT vb.*, v.name as venue_name,
                cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
         FROM venue_bookings vb
         JOIN venues v ON v.id = vb.venue_id
         LEFT JOIN users cu ON cu.id = vb.created_by
         LEFT JOIN users uu ON uu.id = vb.updated_by
         LEFT JOIN users xau ON xau.id = vb.cancelled_by
         WHERE vb.id = ?`
      )
      .get(bookingId) as Record<string, unknown>;

    res.status(201).json({
      booking: enrichVenueBooking(db, createdRow, req.user!.permissions.viewCustomerContact),
    });
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE') || msg.includes('PRIMARY KEY')) {
      res.status(409).json({ error: 'Selected venue slot was just booked by another user' });
      return;
    }
    throw err;
  }
});

// Edit / Reschedule Venue Booking
const updateVenueBookingSchema = z.object({
  venueId: z.string().min(1).optional(),
  customerName: z.string().min(2).optional(),
  primaryPhone: z.string().min(7).optional(),
  alternatePhone: z.string().optional().nullable(),
  email: z.string().email().optional().or(z.literal('')).nullable(),
  address: z.string().optional().nullable(),
  eventName: z.string().min(2).optional(),
  eventType: z.string().min(2).optional(),
  eventDate: z.string().refine(isValidYmd, 'Invalid event date').optional(),
  bookingType: z.enum(['HALF_DAY', 'FULL_DAY']).optional(),
  slot: z.enum(['MORNING', 'EVENING', 'FULL_DAY']).optional(),
  guestCount: z.coerce.number().int().min(1).optional(),
  agreedAmount: z.coerce.number().min(0).optional(),
  paymentDueDate: z.string().optional().nullable(),
  specialInstructions: z.string().optional().nullable(),
  internalNotes: z.string().optional().nullable(),
});

venuesRouter.put('/bookings/:id', requirePermission('manageVenueBookings'), (req, res) => {
  const parsed = updateVenueBookingSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload' });
    return;
  }
  const d = parsed.data;
  const db = getDb();
  const actor = { id: req.user!.id, name: req.user!.name, role: req.user!.role };

  try {
    runInTransaction(db, (tx) => {
      const existing = tx
        .prepare('SELECT * FROM venue_bookings WHERE id = ?')
        .get(req.params.id) as Record<string, string | number | null> | undefined;
      if (!existing) throw new HttpError(404, 'Venue booking not found');

      const nextVenueId = d.venueId ?? String(existing.venue_id);
      const nextDate = d.eventDate ?? String(existing.event_date);
      const nextSlot = (d.slot ?? String(existing.slot)) as VenueSlot;
      const nextType = (d.bookingType ?? (nextSlot === 'FULL_DAY' ? 'FULL_DAY' : 'HALF_DAY')) as VenueBookingType;

      if (nextType === 'FULL_DAY' && nextSlot !== 'FULL_DAY') {
        throw new HttpError(400, 'Full Day booking must use FULL_DAY slot');
      }
      if (nextType === 'HALF_DAY' && nextSlot === 'FULL_DAY') {
        throw new HttpError(400, 'Half Day booking must select MORNING or EVENING slot');
      }

      const status = String(existing.booking_status);
      const settings = getSystemSettings(tx);
      if (status !== 'CANCELLED') {
        const avail = getVenueDateAvailability(tx, nextVenueId, nextDate, req.params.id);
        if (nextSlot === 'MORNING' && !avail.morning.available) {
          throw new HttpError(409, avail.morning.reason || 'Morning slot unavailable');
        }
        if (nextSlot === 'EVENING' && !avail.evening.available) {
          throw new HttpError(409, avail.evening.reason || 'Evening slot unavailable');
        }
        if (nextSlot === 'FULL_DAY' && !avail.fullDay.available) {
          throw new HttpError(409, avail.fullDay.reason || 'Full Day slot unavailable');
        }
      }

      const startTime =
        nextSlot === 'MORNING'
          ? settings.venueSlots.morningStart
          : nextSlot === 'EVENING'
          ? settings.venueSlots.eveningStart
          : settings.venueSlots.fullDayStart;
      const endTime =
        nextSlot === 'MORNING'
          ? settings.venueSlots.morningEnd
          : nextSlot === 'EVENING'
          ? settings.venueSlots.eveningEnd
          : settings.venueSlots.fullDayEnd;

      let customerId = String(existing.customer_id);
      if (d.primaryPhone || d.customerName) {
        const { customer } = upsertCustomerByMobile(
          tx,
          {
            name: d.customerName ?? String(existing.customer_name),
            phone: d.primaryPhone ?? String(existing.primary_phone),
            alternatePhone: d.alternatePhone !== undefined ? d.alternatePhone : (existing.alternate_phone as string | null),
            email: d.email !== undefined ? d.email : (existing.email as string | null),
            address: d.address !== undefined ? d.address : (existing.address as string | null),
          },
          actor.id
        );
        customerId = customer.id;
      }

      tx.prepare(
        `UPDATE venue_bookings SET
           venue_id = ?, customer_id = ?, customer_name = ?, primary_phone = ?,
           alternate_phone = ?, email = ?, address = ?, event_name = ?, event_type = ?,
           event_date = ?, booking_type = ?, slot = ?, start_time = ?, end_time = ?,
           guest_count = ?, agreed_amount = ?, payment_due_date = ?,
           special_instructions = ?, internal_notes = ?, updated_by = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        nextVenueId,
        customerId,
        d.customerName?.trim() ?? String(existing.customer_name),
        d.primaryPhone?.trim() ?? String(existing.primary_phone),
        d.alternatePhone !== undefined ? (d.alternatePhone?.trim() || null) : existing.alternate_phone,
        d.email !== undefined ? (d.email?.trim() || null) : existing.email,
        d.address !== undefined ? (d.address?.trim() || null) : existing.address,
        d.eventName?.trim() ?? String(existing.event_name),
        d.eventType?.trim() ?? String(existing.event_type),
        nextDate,
        nextType,
        nextSlot,
        startTime,
        endTime,
        d.guestCount ?? Number(existing.guest_count),
        d.agreedAmount !== undefined ? roundMoney(d.agreedAmount) : Number(existing.agreed_amount),
        d.paymentDueDate !== undefined ? (d.paymentDueDate || null) : existing.payment_due_date,
        d.specialInstructions !== undefined ? (d.specialInstructions?.trim() || null) : existing.special_instructions,
        d.internalNotes !== undefined ? (d.internalNotes?.trim() || null) : existing.internal_notes,
        actor.id,
        nowIso(),
        req.params.id
      );

      syncVenueSlotLocks(tx, {
        bookingId: req.params.id,
        venueId: nextVenueId,
        eventDate: nextDate,
        slot: nextSlot,
        bookingStatus: status,
        releaseNoShowSlot: settings.venueSlots.releaseNoShowSlot,
      });

      logActivity(
        tx,
        actor,
        'UPDATE',
        'VENUE_BOOKING',
        req.params.id,
        String(existing.booking_code),
        `Updated venue booking ${existing.booking_code} (${nextDate}, ${nextSlot})`
      );
    });

    const updatedRow = db
      .prepare(
        `SELECT vb.*, v.name as venue_name,
                cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
         FROM venue_bookings vb
         JOIN venues v ON v.id = vb.venue_id
         LEFT JOIN users cu ON cu.id = vb.created_by
         LEFT JOIN users uu ON uu.id = vb.updated_by
         LEFT JOIN users xau ON xau.id = vb.cancelled_by
         WHERE vb.id = ?`
      )
      .get(req.params.id) as Record<string, unknown>;

    res.json({
      booking: enrichVenueBooking(db, updatedRow, req.user!.permissions.viewCustomerContact),
    });
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

// Cancel Venue Booking
const cancelVenueSchema = z.object({
  cancellationFee: z.coerce.number().min(0).default(0),
  cancellationReason: z.string().min(2).default('Cancelled by customer'),
  refundAmount: z.coerce.number().min(0).default(0),
  refundMethod: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CARD', 'OTHER']).default('BANK_TRANSFER'),
  refundTransactionRef: z.string().optional().nullable(),
});

venuesRouter.post('/bookings/:id/cancel', requirePermission('manageVenueBookings'), (req, res) => {
  const parsed = cancelVenueSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid cancellation input' });
    return;
  }
  const d = parsed.data;
  const db = getDb();
  const actor = { id: req.user!.id, name: req.user!.name, role: req.user!.role };

  try {
    runInTransaction(db, (tx) => {
      const existing = tx
        .prepare('SELECT * FROM venue_bookings WHERE id = ?')
        .get(req.params.id) as Record<string, unknown> | undefined;
      if (!existing) throw new HttpError(404, 'Venue booking not found');
      if (existing.booking_status === 'CANCELLED') {
        throw new HttpError(400, 'Booking is already cancelled');
      }

      const now = nowIso();
      tx.prepare(
        `UPDATE venue_bookings SET
           booking_status = 'CANCELLED',
           cancellation_fee = ?,
           cancellation_reason = ?,
           cancelled_at = ?,
           cancelled_by = ?,
           updated_by = ?,
           updated_at = ?
         WHERE id = ?`
      ).run(
        roundMoney(d.cancellationFee),
        d.cancellationReason.trim(),
        now,
        actor.id,
        actor.id,
        now,
        req.params.id
      );

      // Immediately release slot locks
      tx.prepare('DELETE FROM venue_slot_locks WHERE booking_id = ?').run(req.params.id);

      if (d.refundAmount > 0) {
        if (!req.user!.permissions.issueRefunds && !req.user!.permissions.managePayments) {
          throw new HttpError(403, 'Insufficient permissions to issue refund');
        }
        recordPaymentInTx(
          tx,
          {
            bookingCategory: 'VENUE',
            bookingId: req.params.id,
            entryType: 'REFUND',
            paymentDate: todayYmd(),
            amount: d.refundAmount,
            paymentMethod: d.refundMethod as PaymentMethod,
            transactionRef: d.refundTransactionRef,
            notes: `Cancellation refund: ${d.cancellationReason}`,
          },
          actor
        );
      }

      logActivity(
        tx,
        actor,
        'CANCEL',
        'VENUE_BOOKING',
        req.params.id,
        String(existing.booking_code),
        `Cancelled venue booking ${existing.booking_code} (Fee: ₹${d.cancellationFee}, Refund: ₹${d.refundAmount})`,
        { reason: d.cancellationReason, cancellationFee: d.cancellationFee, refundAmount: d.refundAmount }
      );
    });

    const row = db
      .prepare(
        `SELECT vb.*, v.name as venue_name,
                cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
         FROM venue_bookings vb
         JOIN venues v ON v.id = vb.venue_id
         LEFT JOIN users cu ON cu.id = vb.created_by
         LEFT JOIN users uu ON uu.id = vb.updated_by
         LEFT JOIN users xau ON xau.id = vb.cancelled_by
         WHERE vb.id = ?`
      )
      .get(req.params.id) as Record<string, unknown>;

    res.json({ booking: enrichVenueBooking(db, row, req.user!.permissions.viewCustomerContact) });
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

venuesRouter.post('/bookings/:id/status', requirePermission('manageVenueBookings'), (req, res) => {
  const status = String(req.body?.status || '') as VenueBookingStatus;
  if (!['CONFIRMED', 'COMPLETED', 'NO_SHOW'].includes(status)) {
    res.status(400).json({ error: 'Valid status (CONFIRMED, COMPLETED, NO_SHOW) required' });
    return;
  }

  const db = getDb();
  const actor = { id: req.user!.id, name: req.user!.name, role: req.user!.role };

  try {
    runInTransaction(db, (tx) => {
      const existing = tx
        .prepare('SELECT * FROM venue_bookings WHERE id = ?')
        .get(req.params.id) as Record<string, unknown> | undefined;
      if (!existing) throw new HttpError(404, 'Venue booking not found');

      const settings = getSystemSettings(tx);
      if (status !== 'NO_SHOW' || !settings.venueSlots.releaseNoShowSlot) {
        const avail = getVenueDateAvailability(
          tx,
          String(existing.venue_id),
          String(existing.event_date),
          req.params.id
        );
        const slot = String(existing.slot) as VenueSlot;
        if (
          (slot === 'MORNING' && !avail.morning.available) ||
          (slot === 'EVENING' && !avail.evening.available) ||
          (slot === 'FULL_DAY' && !avail.fullDay.available)
        ) {
          throw new HttpError(409, 'Slot is already occupied by another booking');
        }
      }

      tx.prepare(
        'UPDATE venue_bookings SET booking_status = ?, updated_by = ?, updated_at = ? WHERE id = ?'
      ).run(status, actor.id, nowIso(), req.params.id);

      syncVenueSlotLocks(tx, {
        bookingId: req.params.id,
        venueId: String(existing.venue_id),
        eventDate: String(existing.event_date),
        slot: String(existing.slot) as VenueSlot,
        bookingStatus: status,
        releaseNoShowSlot: settings.venueSlots.releaseNoShowSlot,
      });

      logActivity(
        tx,
        actor,
        'STATUS_CHANGE',
        'VENUE_BOOKING',
        req.params.id,
        String(existing.booking_code),
        `Updated venue booking ${existing.booking_code} status to ${status}`
      );
    });

    const row = db
      .prepare(
        `SELECT vb.*, v.name as venue_name,
                cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
         FROM venue_bookings vb
         JOIN venues v ON v.id = vb.venue_id
         LEFT JOIN users cu ON cu.id = vb.created_by
         LEFT JOIN users uu ON uu.id = vb.updated_by
         LEFT JOIN users xau ON xau.id = vb.cancelled_by
         WHERE vb.id = ?`
      )
      .get(req.params.id) as Record<string, unknown>;

    res.json({ booking: enrichVenueBooking(db, row, req.user!.permissions.viewCustomerContact) });
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

// Upload documents for a Venue Booking
venuesRouter.post(
  '/bookings/:id/documents',
  requirePermission('manageVenueBookings'),
  venueDocUpload.array('files', 10),
  (req, res) => {
    const db = getDb();
    const existing = db
      .prepare('SELECT id, booking_code FROM venue_bookings WHERE id = ?')
      .get(req.params.id) as { id: string; booking_code: string } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Venue booking not found' });
      return;
    }

    const files = (req.files as Express.Multer.File[]) || [];
    if (!files.length) {
      res.status(400).json({ error: 'No files uploaded' });
      return;
    }

    const now = nowIso();
    const insertDoc = db.prepare(
      `INSERT INTO venue_booking_documents (id, venue_booking_id, original_name, stored_name, mime_type, size_bytes, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const added = files.map((f) => {
      const id = crypto.randomUUID();
      insertDoc.run(id, existing.id, f.originalname, f.filename, f.mimetype, f.size, req.user!.id, now);
      return {
        id,
        originalName: f.originalname,
        url: `/uploads/venue-docs/${f.filename}`,
        mimeType: f.mimetype,
        sizeBytes: f.size,
        createdAt: now,
      };
    });

    logActivity(
      db,
      { id: req.user!.id, name: req.user!.name, role: req.user!.role },
      'UPLOAD_DOCUMENTS',
      'VENUE_BOOKING',
      existing.id,
      existing.booking_code,
      `Uploaded ${files.length} document(s) to ${existing.booking_code}`
    );

    res.status(201).json({ documents: added });
  }
);

venuesRouter.delete(
  '/bookings/:id/documents/:docId',
  requirePermission('manageVenueBookings'),
  (req, res) => {
    const db = getDb();
    const doc = db
      .prepare('SELECT * FROM venue_booking_documents WHERE id = ? AND venue_booking_id = ?')
      .get(req.params.docId, req.params.id) as { id: string; stored_name: string; original_name: string } | undefined;
    if (!doc) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    db.prepare('DELETE FROM venue_booking_documents WHERE id = ?').run(doc.id);
    safeDeleteUploadedFile(`venue-docs/${doc.stored_name}`);
    res.json({ ok: true });
  }
);

venuesRouter.get('/bookings/:id/confirmation.pdf', async (req, res) => {
  const db = getDb();
  try {
    const { buffer, filename } = await generateVenueConfirmationPdfBuffer(db, req.params.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});
