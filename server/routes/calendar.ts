import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { getDb } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { logActivity } from '../services/audit.js';
import { computeBookingFinancials, getPaymentTotalsForBooking } from '../services/finance.js';
import { maskPhone } from '../utils/crypto.js';
import { isValidYmd, nowIso } from '../utils/dates.js';

export const calendarRouter = Router();
calendarRouter.use(authenticateSession);

calendarRouter.get('/', requirePermission('viewCalendar'), (req, res) => {
  const db = getDb();
  const startDate = String(req.query.startDate || '2000-01-01');
  const endDate = String(req.query.endDate || '2099-12-31');
  const filter = String(req.query.filter || 'ALL').toUpperCase();
  const search = String(req.query.search || '').trim().toLowerCase();
  const canViewContact = req.user!.permissions.viewCustomerContact;

  const events: Array<Record<string, unknown>> = [];

  // 1. Venue Bookings
  const includeVenue = ['ALL', 'VENUE', 'HALF_DAY', 'FULL_DAY', 'MORNING', 'EVENING'].includes(filter);
  if (includeVenue) {
    const vbs = db
      .prepare(
        `SELECT vb.*, v.name as venue_name
         FROM venue_bookings vb
         JOIN venues v ON v.id = vb.venue_id
         WHERE vb.event_date BETWEEN ? AND ?
           AND vb.booking_status != 'CANCELLED'
         ORDER BY vb.event_date ASC`
      )
      .all(startDate, endDate) as Array<Record<string, unknown>>;

    for (const vb of vbs) {
      const slot = String(vb.slot);
      const bType = String(vb.booking_type);
      if (filter === 'HALF_DAY' && bType !== 'HALF_DAY') continue;
      if (filter === 'FULL_DAY' && bType !== 'FULL_DAY') continue;
      if (filter === 'MORNING' && slot !== 'MORNING' && slot !== 'FULL_DAY') continue;
      if (filter === 'EVENING' && slot !== 'EVENING' && slot !== 'FULL_DAY') continue;

      if (search) {
        const hay = [
          vb.customer_name,
          vb.primary_phone,
          vb.booking_code,
          vb.venue_name,
          vb.event_type,
          vb.event_name,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(search)) continue;
      }

      const totals = getPaymentTotalsForBooking(db, 'VENUE', String(vb.id));
      const fin = computeBookingFinancials({
        agreedAmount: Number(vb.agreed_amount),
        bookingStatus: String(vb.booking_status),
        cancellationFee: Number(vb.cancellation_fee || 0),
        totalPaid: totals.totalPaid,
        totalRefunded: totals.totalRefunded,
      });

      events.push({
        id: `venue-${vb.id}`,
        bookingId: vb.id,
        category: 'VENUE',
        bookingCode: vb.booking_code,
        title: `${vb.event_name} • ${vb.customer_name}`,
        assetName: vb.venue_name,
        customerName: vb.customer_name,
        phone: canViewContact ? vb.primary_phone : maskPhone(String(vb.primary_phone)),
        eventType: vb.event_type,
        date: vb.event_date,
        startDate: vb.event_date,
        endDate: vb.event_date,
        slot: vb.slot,
        bookingType: vb.booking_type,
        startTime: vb.start_time,
        endTime: vb.end_time,
        bookingStatus: vb.booking_status,
        paymentStatus: fin.paymentStatus,
        agreedAmount: fin.effectiveRevenue,
        balanceDue: fin.balanceDue,
        kind: slot === 'FULL_DAY' ? 'FULL_DAY' : slot,
      });
    }
  }

  // 2. Homestay Bookings
  const includeHomestay = ['ALL', 'HOMESTAY', 'CHECK_IN', 'CHECK_OUT'].includes(filter);
  if (includeHomestay) {
    const hbs = db
      .prepare(
        `SELECT hb.*, p.name as property_name
         FROM homestay_bookings hb
         JOIN properties p ON p.id = hb.property_id
         WHERE hb.booking_status NOT IN ('CANCELLED','NO_SHOW')
           AND hb.check_in_date <= ? AND hb.check_out_date >= ?
         ORDER BY hb.check_in_date ASC`
      )
      .all(endDate, startDate) as Array<Record<string, unknown>>;

    for (const hb of hbs) {
      const rooms = db
        .prepare('SELECT room_number FROM homestay_booking_rooms WHERE homestay_booking_id = ?')
        .all(String(hb.id)) as Array<{ room_number: string }>;
      const roomLabels = rooms.map((r) => r.room_number).join(', ');

      if (search) {
        const hay = [
          hb.customer_name,
          hb.mobile_number,
          hb.booking_code,
          hb.property_name,
          roomLabels,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(search)) continue;
      }

      const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', String(hb.id));
      const fin = computeBookingFinancials({
        agreedAmount: Number(hb.agreed_price),
        bookingStatus: String(hb.booking_status),
        cancellationFee: Number(hb.cancellation_fee || 0),
        totalPaid: totals.totalPaid,
        totalRefunded: totals.totalRefunded,
      });

      if (filter === 'CHECK_IN') {
        if (String(hb.check_in_date) < startDate || String(hb.check_in_date) > endDate) continue;
        events.push({
          id: `hms-ci-${hb.id}`,
          bookingId: hb.id,
          category: 'HOMESTAY',
          bookingCode: hb.booking_code,
          title: `Check-in: ${hb.customer_name} (${roomLabels})`,
          assetName: hb.property_name,
          roomsLabel: roomLabels,
          customerName: hb.customer_name,
          phone: canViewContact ? hb.mobile_number : maskPhone(String(hb.mobile_number)),
          date: hb.check_in_date,
          startDate: hb.check_in_date,
          endDate: hb.check_in_date,
          checkInDate: hb.check_in_date,
          checkOutDate: hb.check_out_date,
          nights: hb.nights,
          bookingStatus: hb.booking_status,
          paymentStatus: fin.paymentStatus,
          agreedAmount: fin.effectiveRevenue,
          balanceDue: fin.balanceDue,
          kind: 'CHECK_IN',
        });
      } else if (filter === 'CHECK_OUT') {
        if (String(hb.check_out_date) < startDate || String(hb.check_out_date) > endDate) continue;
        events.push({
          id: `hms-co-${hb.id}`,
          bookingId: hb.id,
          category: 'HOMESTAY',
          bookingCode: hb.booking_code,
          title: `Check-out: ${hb.customer_name} (${roomLabels})`,
          assetName: hb.property_name,
          roomsLabel: roomLabels,
          customerName: hb.customer_name,
          phone: canViewContact ? hb.mobile_number : maskPhone(String(hb.mobile_number)),
          date: hb.check_out_date,
          startDate: hb.check_out_date,
          endDate: hb.check_out_date,
          checkInDate: hb.check_in_date,
          checkOutDate: hb.check_out_date,
          nights: hb.nights,
          bookingStatus: hb.booking_status,
          paymentStatus: fin.paymentStatus,
          agreedAmount: fin.effectiveRevenue,
          balanceDue: fin.balanceDue,
          kind: 'CHECK_OUT',
        });
      } else {
        events.push({
          id: `hms-${hb.id}`,
          bookingId: hb.id,
          category: 'HOMESTAY',
          bookingCode: hb.booking_code,
          title: `${hb.customer_name} • ${hb.property_name} (${roomLabels})`,
          assetName: hb.property_name,
          roomsLabel: roomLabels,
          customerName: hb.customer_name,
          phone: canViewContact ? hb.mobile_number : maskPhone(String(hb.mobile_number)),
          date: hb.check_in_date,
          startDate: hb.check_in_date,
          endDate: hb.check_out_date,
          checkInDate: hb.check_in_date,
          checkOutDate: hb.check_out_date,
          nights: hb.nights,
          bookingStatus: hb.booking_status,
          paymentStatus: fin.paymentStatus,
          agreedAmount: fin.effectiveRevenue,
          balanceDue: fin.balanceDue,
          kind: 'HOMESTAY_STAY',
        });
      }
    }
  }

  // 3. Blocked Dates
  const blocked = db
    .prepare(
      `SELECT bd.*, v.name as venue_name, p.name as property_name, r.room_number
       FROM blocked_dates bd
       LEFT JOIN venues v ON v.id = bd.venue_id
       LEFT JOIN properties p ON p.id = bd.property_id
       LEFT JOIN rooms r ON r.id = bd.room_id
       WHERE bd.start_date <= ? AND bd.end_date >= ?
       ORDER BY bd.start_date ASC`
    )
    .all(endDate, startDate) as Array<Record<string, unknown>>;

  res.json({ events, blockedDates: blocked });
});

calendarRouter.get('/blocked-dates', requirePermission('viewCalendar'), (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT bd.*, v.name as venue_name, p.name as property_name, r.room_number
       FROM blocked_dates bd
       LEFT JOIN venues v ON v.id = bd.venue_id
       LEFT JOIN properties p ON p.id = bd.property_id
       LEFT JOIN rooms r ON r.id = bd.room_id
       ORDER BY bd.start_date DESC`
    )
    .all();
  res.json({ blockedDates: rows });
});

const blockDateSchema = z.object({
  targetType: z.enum(['VENUE', 'PROPERTY', 'ROOM']),
  venueId: z.string().optional().nullable(),
  propertyId: z.string().optional().nullable(),
  roomId: z.string().optional().nullable(),
  startDate: z.string().refine(isValidYmd, 'Invalid start date'),
  endDate: z.string().refine(isValidYmd, 'Invalid end date'),
  slot: z.enum(['MORNING', 'EVENING', 'FULL_DAY']).optional().nullable(),
  reason: z.string().min(2),
});

calendarRouter.post('/blocked-dates', requirePermission('manageVenueBookings', 'manageHomestayBookings', 'manageProperties'), (req, res) => {
  const parsed = blockDateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid blocked date input' });
    return;
  }
  const d = parsed.data;
  if (d.endDate < d.startDate) {
    res.status(400).json({ error: 'End date must be on or after start date' });
    return;
  }

  const db = getDb();
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO blocked_dates (id, target_type, venue_id, property_id, room_id, start_date, end_date, slot, reason, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    d.targetType,
    d.targetType === 'VENUE' ? (d.venueId ?? null) : null,
    d.targetType === 'PROPERTY' || d.targetType === 'ROOM' ? (d.propertyId ?? null) : null,
    d.targetType === 'ROOM' ? (d.roomId ?? null) : null,
    d.startDate,
    d.endDate,
    d.targetType === 'VENUE' ? (d.slot || 'FULL_DAY') : null,
    d.reason.trim(),
    req.user!.id,
    nowIso()
  );

  logActivity(
    db,
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'BLOCK_DATE',
    'BLOCKED_DATE',
    id,
    d.targetType,
    `Blocked ${d.targetType} dates (${d.startDate} to ${d.endDate}): ${d.reason}`
  );

  const created = db.prepare('SELECT * FROM blocked_dates WHERE id = ?').get(id);
  res.status(201).json({ blockedDate: created });
});

calendarRouter.delete('/blocked-dates/:id', requirePermission('manageVenueBookings', 'manageHomestayBookings', 'manageProperties'), (req, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM blocked_dates WHERE id = ?').get(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Blocked date record not found' });
    return;
  }
  db.prepare('DELETE FROM blocked_dates WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});
