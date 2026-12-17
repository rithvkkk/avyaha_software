import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { SystemSettings, VenueSlot } from '../../shared/types.js';
import { dateRange, getDb, Row, runInTransaction, searchFilter, where } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { actorOf, logActivity } from '../services/audit.js';
import { assertNotPast, presentDocument, presentVenueBooking, venueBookingDetail } from '../services/bookings.js';
import { upsertCustomerByMobile } from '../services/customers.js';
import { generateVenueConfirmationPdfBuffer } from '../services/exports.js';
import { bookingFinancials, noShowCharge, roundMoney } from '../services/finance.js';
import { withNames } from '../services/lookups.js';
import { recordPaymentInTx } from '../services/payments.js';
import { nextSequenceCode } from '../services/sequence.js';
import { getSystemSettings } from '../services/settings.js';
import { assertVenueSlotFree, getVenueDateAvailability } from '../services/venueAvailability.js';
import { isMasked } from '../utils/crypto.js';
import { nowIso, todayYmd } from '../utils/dates.js';
import {
  HttpError,
  isDuplicateKey,
  money,
  optionalDate,
  optionalEmail,
  optionalText,
  param,
  parseBody,
  paymentMethod,
  q,
  qDate,
  sendPdf,
  ymd,
} from '../utils/http.js';
import { deleteFile, storeFiles, uploader } from '../utils/uploads.js';

export const venuesRouter = Router();
venuesRouter.use(authenticateSession);

const canViewBookings = requirePermission('viewCalendar', 'manageVenueBookings');
const canManageBookings = requirePermission('manageVenueBookings');
const canManageVenues = requirePermission('manageProperties', 'manageSettings');

// ---------------------------------------------------------------------------
// Venues
// ---------------------------------------------------------------------------

venuesRouter.get('/', async (_req, res) => {
  const db = await getDb();
  res.json({ venues: await db.venues.many({}, { sort: { is_active: -1, name: 1 } }) });
});

const venueFields = z.object({
  name: z.string().trim().min(2).max(200),
  code: z.string().trim().toUpperCase().min(2).max(8),
  address: optionalText,
  capacity: z.coerce.number().int().min(1).max(100_000),
  description: optionalText,
  morningBasePrice: money,
  eveningBasePrice: money,
  fullDayBasePrice: money,
  isActive: z.boolean(),
});
// Defaults are only for new venues: an update must leave missing fields untouched.
const createVenueSchema = venueFields.partial().required({ name: true });

function venueColumns(d: Partial<z.infer<typeof venueFields>>): Row {
  const columns: Row = {
    name: d.name,
    code: d.code,
    address: d.address === undefined ? undefined : d.address || null,
    capacity: d.capacity,
    description: d.description === undefined ? undefined : d.description || null,
    morning_base_price: d.morningBasePrice,
    evening_base_price: d.eveningBasePrice,
    full_day_base_price: d.fullDayBasePrice,
    is_active: d.isActive === undefined ? undefined : Number(d.isActive),
  };
  return Object.fromEntries(Object.entries(columns).filter(([, v]) => v !== undefined));
}

async function rejectDuplicateVenue<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isDuplicateKey(err)) throw new HttpError(409, 'A venue with this name already exists');
    throw err;
  }
}

venuesRouter.post('/', canManageVenues, async (req, res) => {
  const d = parseBody(createVenueSchema, req.body);
  const db = await getDb();
  const now = nowIso();
  const venue: Row = {
    id: crypto.randomUUID(),
    code: 'VEN',
    address: null,
    capacity: 500,
    description: null,
    morning_base_price: 0,
    evening_base_price: 0,
    full_day_base_price: 0,
    is_active: 1,
    ...venueColumns(d),
    created_at: now,
    updated_at: now,
  };
  await rejectDuplicateVenue(db.venues.insert(venue));
  await logActivity(db, actorOf(req), 'CREATE', 'VENUE', venue.id, venue.code, `Created venue "${venue.name}"`);
  res.status(201).json({ venue });
});

venuesRouter.put('/:id', canManageVenues, async (req, res) => {
  const d = parseBody(venueFields.partial(), req.body);
  const db = await getDb();
  const id = param(req, 'id');
  const existing = await db.venues.get(id);
  if (!existing) throw new HttpError(404, 'Venue not found');
  await rejectDuplicateVenue(db.venues.patch(id, { ...venueColumns(d), updated_at: nowIso() }));
  const venue = (await db.venues.get(id))!;
  await logActivity(db, actorOf(req), 'UPDATE', 'VENUE', id, venue.code, `Updated venue "${venue.name}"`);
  res.json({ venue });
});

venuesRouter.get('/:id/availability', async (req, res) => {
  const db = await getDb();
  const venue = await db.venues.get(param(req, 'id'));
  if (!venue) throw new HttpError(404, 'Venue not found');
  const date = qDate(req, 'date') || todayYmd();
  const availability = await getVenueDateAvailability(db, venue.id, date, q(req, 'excludeBookingId') || undefined);
  res.json({ availability, venue });
});

// ---------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------

venuesRouter.get('/bookings', canViewBookings, async (req, res) => {
  const db = await getDb();
  const p = req.user!.permissions;
  const fields = ['booking_code', 'customer_name', 'event_name', 'event_type'];
  if (p.viewCustomerContact) fields.push('primary_phone');
  const rows = await db.venue_bookings.many(
    {
      ...where({
        venue_id: q(req, 'venueId'),
        slot: q(req, 'slot'),
        booking_type: q(req, 'bookingType'),
        booking_status: q(req, 'status'),
        event_date: dateRange(qDate(req, 'startDate'), qDate(req, 'endDate')),
      }),
      ...searchFilter(q(req, 'search'), fields),
    },
    { sort: { event_date: -1, created_at: -1 }, limit: 1000 }
  );
  res.json({ bookings: (await withNames(db, rows)).map((b) => presentVenueBooking(b, p)) });
});

venuesRouter.get('/bookings/:id', canViewBookings, async (req, res) => {
  res.json({ booking: await venueBookingDetail(await getDb(), param(req, 'id'), req.user!.permissions) });
});

const slotField = z.enum(['MORNING', 'EVENING', 'FULL_DAY']);
const bookingFields = z.object({
  venueId: z.string().min(1),
  customerName: z.string().trim().min(2).max(200),
  primaryPhone: z.string().trim().min(7).max(30),
  alternatePhone: optionalText,
  email: optionalEmail,
  address: optionalText,
  eventName: z.string().trim().min(2).max(200),
  eventType: z.string().trim().min(2).max(100),
  eventDate: ymd('event date'),
  bookingType: z.enum(['HALF_DAY', 'FULL_DAY']),
  slot: slotField,
  guestCount: z.coerce.number().int().min(1),
  agreedAmount: money,
  paymentDueDate: optionalDate,
  specialInstructions: optionalText,
  internalNotes: optionalText,
  allowPastDate: z.boolean().optional(),
});
const createBookingSchema = bookingFields.extend({
  guestCount: z.coerce.number().int().min(1).default(50),
  advanceAmount: money.default(0),
  advancePaymentMethod: paymentMethod.default('UPI'),
  advanceTransactionRef: optionalText,
});

const bookingTypeFor = (slot: VenueSlot) => (slot === 'FULL_DAY' ? 'FULL_DAY' : 'HALF_DAY');

function slotTimes({ venueSlots: s }: SystemSettings, slot: VenueSlot) {
  if (slot === 'MORNING') return { start_time: s.morningStart, end_time: s.morningEnd };
  if (slot === 'EVENING') return { start_time: s.eveningStart, end_time: s.eveningEnd };
  return { start_time: s.fullDayStart, end_time: s.fullDayEnd };
}

const listPrice = (venue: Row, slot: VenueSlot): number =>
  ({ MORNING: venue.morning_base_price, EVENING: venue.evening_base_price, FULL_DAY: venue.full_day_base_price })[slot];

/** The only price available to staff who may not set prices themselves. */
function staffPrice(venue: Row, slot: VenueSlot): number {
  const price = listPrice(venue, slot);
  if (!(price > 0)) throw new HttpError(400, 'No price is set for this slot. Ask a manager to set one first.');
  return price;
}

function assertVenueCapacity(venue: Row, guests: number): void {
  if (guests > venue.capacity) {
    throw new HttpError(400, `${venue.name} holds at most ${venue.capacity} guests (${guests} entered)`);
  }
}

function assertTypeMatchesSlot(type: string | undefined, slot: VenueSlot): void {
  if (type && type !== bookingTypeFor(slot)) {
    throw new HttpError(
      400,
      type === 'FULL_DAY' ? 'Full Day booking must use the Full Day slot' : 'Half Day booking must use the Morning or Evening slot'
    );
  }
}

venuesRouter.post('/bookings', canManageBookings, async (req, res) => {
  const d = parseBody(createBookingSchema, req.body);
  const permissions = req.user!.permissions;
  assertTypeMatchesSlot(d.bookingType, d.slot);
  assertNotPast(d.eventDate, d.allowPastDate);
  if (d.advanceAmount > d.agreedAmount) throw new HttpError(400, 'Advance payment cannot exceed agreed booking amount');
  if (d.advanceAmount > 0 && !permissions.managePayments) {
    throw new HttpError(403, 'You do not have permission to record payments. Save the booking without an advance.');
  }

  const db = await getDb();
  const actor = actorOf(req);
  const bookingId = await runInTransaction(db, async (tx) => {
    // Locking the venue makes simultaneous bookings for it run one after the other.
    const venue = await tx.venues.lock(d.venueId);
    if (!venue || !venue.is_active) throw new HttpError(404, 'Selected venue was not found or is inactive');
    assertVenueCapacity(venue, d.guestCount);
    if (!permissions.setPrices && d.agreedAmount !== staffPrice(venue, d.slot)) {
      throw new HttpError(403, `You cannot change prices. The price for this slot is ₹${staffPrice(venue, d.slot)}.`);
    }
    await assertVenueSlotFree(tx, venue.id, d.eventDate, d.slot);

    const settings = await getSystemSettings(tx);
    const { customer } = await upsertCustomerByMobile(tx, { ...d, name: d.customerName, phone: d.primaryPhone }, actor.id);
    const now = nowIso();
    const booking = {
      id: crypto.randomUUID(),
      booking_code: await nextSequenceCode(tx, settings.bookingPrefixes.venue, d.eventDate),
      venue_id: venue.id,
      customer_id: customer.id,
      customer_name: d.customerName,
      primary_phone: d.primaryPhone,
      alternate_phone: customer.alternate_phone,
      email: customer.email,
      address: customer.address,
      event_name: d.eventName,
      event_type: d.eventType,
      event_date: d.eventDate,
      booking_type: bookingTypeFor(d.slot),
      slot: d.slot,
      ...slotTimes(settings, d.slot),
      guest_count: d.guestCount,
      agreed_amount: roundMoney(d.agreedAmount),
      total_paid: 0,
      total_refunded: 0,
      gst_rate: settings.tax.enabled ? settings.tax.venueRatePct : 0,
      payment_due_date: d.paymentDueDate || null,
      special_instructions: d.specialInstructions || null,
      internal_notes: d.internalNotes || null,
      booking_status: 'CONFIRMED',
      cancellation_fee: 0,
      cancellation_reason: null,
      cancelled_at: null,
      cancelled_by: null,
      no_show_charge: null,
      documents: [],
      created_by: actor.id,
      updated_by: actor.id,
      created_at: now,
      updated_at: now,
    };
    await tx.venue_bookings.insert(booking);

    if (d.advanceAmount > 0) {
      await recordPaymentInTx(
        tx,
        {
          bookingCategory: 'VENUE',
          bookingId: booking.id,
          amount: d.advanceAmount,
          paymentMethod: d.advancePaymentMethod,
          transactionRef: d.advanceTransactionRef,
          notes: 'Advance payment at booking creation',
        },
        actor
      );
    }
    await logActivity(
      tx,
      actor,
      'CREATE',
      'VENUE_BOOKING',
      booking.id,
      booking.booking_code,
      `Confirmed ${d.slot} venue booking ${booking.booking_code} for ${d.customerName} on ${d.eventDate}`,
      { venueId: venue.id, eventDate: d.eventDate, slot: d.slot, agreedAmount: booking.agreed_amount }
    );
    return booking.id;
  });
  res.status(201).json({ booking: await venueBookingDetail(db, bookingId, permissions) });
});

venuesRouter.put('/bookings/:id', canManageBookings, async (req, res) => {
  const d = parseBody(bookingFields.partial(), req.body);
  const permissions = req.user!.permissions;
  const db = await getDb();
  const actor = actorOf(req);
  const id = param(req, 'id');

  await runInTransaction(db, async (tx) => {
    const existing = await tx.venue_bookings.lock(id);
    if (!existing) throw new HttpError(404, 'Venue booking not found');
    if (existing.booking_status === 'CANCELLED') {
      throw new HttpError(400, 'This booking is cancelled. Restore it before making changes.');
    }
    const venueId = d.venueId ?? existing.venue_id;
    const eventDate = d.eventDate ?? existing.event_date;
    const slot = (d.slot ?? existing.slot) as VenueSlot;
    const guestCount = d.guestCount ?? existing.guest_count;
    const moved = venueId !== existing.venue_id || eventDate !== existing.event_date || slot !== existing.slot;
    assertTypeMatchesSlot(d.bookingType, slot);

    const venue = await tx.venues.lock(venueId);
    if (!venue) throw new HttpError(404, 'Venue not found');
    if (guestCount !== existing.guest_count || venueId !== existing.venue_id) assertVenueCapacity(venue, guestCount);
    let agreedAmount = d.agreedAmount !== undefined ? roundMoney(d.agreedAmount) : (existing.agreed_amount as number);
    if (!permissions.setPrices) {
      // A different slot or venue costs its own list price; otherwise the agreed price stays.
      const fixedPrice = venueId !== existing.venue_id || slot !== existing.slot ? staffPrice(venue, slot) : existing.agreed_amount;
      if (d.agreedAmount !== undefined && agreedAmount !== fixedPrice) {
        throw new HttpError(403, 'You do not have permission to change prices');
      }
      agreedAmount = fixedPrice;
    }
    if (moved) {
      if (!venue.is_active) throw new HttpError(400, 'This venue is inactive');
      if (eventDate !== existing.event_date) assertNotPast(eventDate, d.allowPastDate);
      await assertVenueSlotFree(tx, venueId, eventDate, slot, id);
    }

    const changes: Row = {
      venue_id: venueId,
      event_name: d.eventName ?? existing.event_name,
      event_type: d.eventType ?? existing.event_type,
      event_date: eventDate,
      booking_type: bookingTypeFor(slot),
      slot,
      guest_count: guestCount,
      agreed_amount: agreedAmount,
      payment_due_date: d.paymentDueDate !== undefined ? d.paymentDueDate || null : existing.payment_due_date,
      special_instructions: d.specialInstructions !== undefined ? d.specialInstructions || null : existing.special_instructions,
      internal_notes: d.internalNotes !== undefined ? d.internalNotes || null : existing.internal_notes,
      updated_by: actor.id,
      updated_at: nowIso(),
      // Keep the agreed hours unless the slot itself changes.
      ...(slot !== existing.slot ? slotTimes(await getSystemSettings(tx), slot) : {}),
    };

    const phone = d.primaryPhone && !isMasked(d.primaryPhone) ? d.primaryPhone : existing.primary_phone;
    const contactChanged =
      phone !== existing.primary_phone ||
      (d.customerName && d.customerName !== existing.customer_name) ||
      Boolean(d.alternatePhone || d.email || d.address);
    if (contactChanged) {
      const name = d.customerName ?? existing.customer_name;
      const { customer } = await upsertCustomerByMobile(tx, { ...d, name, phone }, actor.id);
      Object.assign(changes, {
        customer_id: customer.id,
        customer_name: name,
        primary_phone: phone,
        alternate_phone: customer.alternate_phone,
        email: customer.email,
        address: customer.address,
      });
    }
    await tx.venue_bookings.patch(id, changes);
    const price = agreedAmount !== existing.agreed_amount ? `, price ₹${existing.agreed_amount} → ₹${agreedAmount}` : '';
    await logActivity(
      tx,
      actor,
      'UPDATE',
      'VENUE_BOOKING',
      id,
      existing.booking_code,
      `Updated venue booking ${existing.booking_code} (${eventDate}, ${slot}${price})`
    );
  });
  res.json({ booking: await venueBookingDetail(db, id, permissions) });
});

const cancelSchema = z.object({
  cancellationFee: money.default(0),
  cancellationReason: z.string().trim().min(2).max(500).default('Cancelled by customer'),
  refundAmount: money.default(0),
  refundMethod: paymentMethod.default('BANK_TRANSFER'),
  refundTransactionRef: optionalText,
});

venuesRouter.post('/bookings/:id/cancel', canManageBookings, async (req, res) => {
  const d = parseBody(cancelSchema, req.body);
  if (d.refundAmount > 0 && !req.user!.permissions.issueRefunds) {
    throw new HttpError(403, 'You do not have permission to issue refunds. Cancel without a refund and ask accounts to refund it.');
  }
  const db = await getDb();
  const actor = actorOf(req);
  const id = param(req, 'id');

  await runInTransaction(db, async (tx) => {
    const existing = await tx.venue_bookings.lock(id);
    if (!existing) throw new HttpError(404, 'Venue booking not found');
    if (existing.booking_status === 'CANCELLED') throw new HttpError(400, 'Booking is already cancelled');
    if (d.cancellationFee > existing.agreed_amount) {
      throw new HttpError(400, 'Cancellation fee cannot be more than the booking amount');
    }
    const now = nowIso();
    await tx.venue_bookings.patch(id, {
      booking_status: 'CANCELLED',
      cancellation_fee: roundMoney(d.cancellationFee),
      cancellation_reason: d.cancellationReason,
      cancelled_at: now,
      cancelled_by: actor.id,
      updated_by: actor.id,
      updated_at: now,
    });
    if (d.refundAmount > 0) {
      await recordPaymentInTx(
        tx,
        {
          bookingCategory: 'VENUE',
          bookingId: id,
          entryType: 'REFUND',
          amount: d.refundAmount,
          paymentMethod: d.refundMethod,
          transactionRef: d.refundTransactionRef,
          notes: `Cancellation refund: ${d.cancellationReason}`,
        },
        actor
      );
    }
    await logActivity(
      tx,
      actor,
      'CANCEL',
      'VENUE_BOOKING',
      id,
      existing.booking_code,
      `Cancelled venue booking ${existing.booking_code} (Fee: ₹${d.cancellationFee}, Refund: ₹${d.refundAmount})`,
      { reason: d.cancellationReason, cancellationFee: d.cancellationFee, refundAmount: d.refundAmount }
    );
  });
  res.json({ booking: await venueBookingDetail(db, id, req.user!.permissions) });
});

venuesRouter.post('/bookings/:id/status', canManageBookings, async (req, res) => {
  const { status } = parseBody(z.object({ status: z.enum(['CONFIRMED', 'COMPLETED', 'NO_SHOW']) }), req.body);
  const db = await getDb();
  const actor = actorOf(req);
  const id = param(req, 'id');

  await runInTransaction(db, async (tx) => {
    const existing = await tx.venue_bookings.lock(id);
    if (!existing) throw new HttpError(404, 'Venue booking not found');
    const settings = await getSystemSettings(tx);
    // Cancelled and no-show bookings may have given up their slot, so check before taking it back.
    if (status !== 'NO_SHOW' && ['CANCELLED', 'NO_SHOW'].includes(existing.booking_status)) {
      await tx.venues.lock(existing.venue_id);
      await assertVenueSlotFree(tx, existing.venue_id, existing.event_date, existing.slot, id);
    }
    await tx.venue_bookings.patch(id, {
      booking_status: status,
      no_show_charge: status === 'NO_SHOW' ? noShowCharge(settings, bookingFinancials(existing).agreedAmount) : null,
      cancellation_fee: 0,
      cancellation_reason: null,
      cancelled_at: null,
      cancelled_by: null,
      updated_by: actor.id,
      updated_at: nowIso(),
    });
    await logActivity(
      tx,
      actor,
      'STATUS_CHANGE',
      'VENUE_BOOKING',
      id,
      existing.booking_code,
      `Changed venue booking ${existing.booking_code} from ${existing.booking_status} to ${status}`
    );
  });
  res.json({ booking: await venueBookingDetail(db, id, req.user!.permissions) });
});

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

venuesRouter.post('/bookings/:id/documents', canManageBookings, uploader.array('files', 10), async (req, res) => {
  const db = await getDb();
  const booking = await db.venue_bookings.get(param(req, 'id'));
  if (!booking) throw new HttpError(404, 'Venue booking not found');
  const stored = await storeFiles(db, req.files as Express.Multer.File[], 'venue-docs');
  await db.venue_bookings.push(
    booking.id,
    'documents',
    stored.map((f) => ({ ...f, uploaded_by: req.user!.id }))
  );
  await logActivity(
    db,
    actorOf(req),
    'UPLOAD_DOCUMENTS',
    'VENUE_BOOKING',
    booking.id,
    booking.booking_code,
    `Uploaded ${stored.length} document(s) to ${booking.booking_code}`
  );
  res.status(201).json({ documents: stored.map(presentDocument) });
});

venuesRouter.delete('/bookings/:id/documents/:docId', canManageBookings, async (req, res) => {
  const db = await getDb();
  const booking = await db.venue_bookings.get(param(req, 'id'));
  const doc = (booking?.documents as Row[] | undefined)?.find((d) => d.id === param(req, 'docId'));
  if (!booking || !doc) throw new HttpError(404, 'Document not found');
  await db.venue_bookings.pull(booking.id, 'documents', { id: doc.id });
  await deleteFile(db, doc.id);
  await logActivity(
    db,
    actorOf(req),
    'DELETE_DOCUMENT',
    'VENUE_BOOKING',
    booking.id,
    booking.booking_code,
    `Deleted "${doc.original_name}" from ${booking.booking_code}`
  );
  res.json({ ok: true });
});

venuesRouter.get('/bookings/:id/confirmation.pdf', canViewBookings, async (req, res) => {
  const db = await getDb();
  sendPdf(res, await generateVenueConfirmationPdfBuffer(db, param(req, 'id'), req.user!.permissions.viewCustomerContact));
});
