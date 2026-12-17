import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { dateRange, Db, getDb, Row, searchFilter } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { actorOf, logActivity } from '../services/audit.js';
import { bookingFinancials } from '../services/finance.js';
import { ROOM_HOLDING } from '../services/homestayAvailability.js';
import { withNames } from '../services/lookups.js';
import { maskPhone } from '../utils/crypto.js';
import { addDaysYmd, nowIso, todayYmd } from '../utils/dates.js';
import { HttpError, optionalText, param, parseBody, q, qDate, ymd } from '../utils/http.js';

export const calendarRouter = Router();
calendarRouter.use(authenticateSession);

async function withBlockNames(db: Db, rows: Row[]): Promise<Row[]> {
  const ids = rows.map((r) => r.room_id).filter(Boolean);
  const rooms = new Map((await db.rooms.many({ _id: { $in: ids } })).map((r) => [r.id, r.room_number]));
  return (await withNames(db, rows)).map((r) => ({ ...r, room_number: rooms.get(r.room_id) ?? null }));
}

const VENUE_FILTERS: Record<string, Row> = {
  ALL: {},
  VENUE: {},
  HALF_DAY: { booking_type: 'HALF_DAY' },
  FULL_DAY: { booking_type: 'FULL_DAY' },
  MORNING: { slot: { $in: ['MORNING', 'FULL_DAY'] } },
  EVENING: { slot: { $in: ['EVENING', 'FULL_DAY'] } },
};

calendarRouter.get('/', requirePermission('viewCalendar'), async (req, res) => {
  const db = await getDb();
  const startDate = qDate(req, 'startDate') || addDaysYmd(todayYmd(), -31);
  const endDate = qDate(req, 'endDate') || addDaysYmd(startDate, 92);
  const filter = q(req, 'filter').toUpperCase() || 'ALL';
  const search = q(req, 'search');
  const canViewContact = req.user!.permissions.viewCustomerContact;
  const phone = (value: string) => (canViewContact ? value : maskPhone(value));
  const within = dateRange(startDate, endDate);

  const venueFilter = VENUE_FILTERS[filter];
  const homestayFilter: Row | undefined = {
    ALL: { check_in_date: { $lte: endDate }, check_out_date: { $gte: startDate } },
    HOMESTAY: { check_in_date: { $lte: endDate }, check_out_date: { $gte: startDate } },
    CHECK_IN: { check_in_date: within },
    CHECK_OUT: { check_out_date: within },
  }[filter];

  const [venue, homestay, blocked] = await Promise.all([
    venueFilter
      ? db.venue_bookings
          .many({ event_date: within, booking_status: { $ne: 'CANCELLED' }, ...venueFilter }, { sort: { event_date: 1 } })
          .then((r) => withNames(db, r))
      : [],
    homestayFilter
      ? db.homestay_bookings
          .many({ booking_status: ROOM_HOLDING, ...homestayFilter }, { sort: { check_in_date: 1 } })
          .then((r) => withNames(db, r))
      : [],
    db.blocked_dates.many({ start_date: { $lte: endDate }, end_date: { $gte: startDate } }, { sort: { start_date: 1 } }),
  ]);

  const shared = (b: Row) => {
    const fin = bookingFinancials(b);
    return {
      bookingId: b.id,
      bookingCode: b.booking_code,
      customerName: b.customer_name,
      bookingStatus: b.booking_status,
      paymentStatus: fin.paymentStatus,
      agreedAmount: fin.effectiveRevenue,
      balanceDue: fin.balanceDue,
    };
  };
  const venueEvents = venue.map((b) => ({
    ...shared(b),
    id: `venue-${b.id}`,
    category: 'VENUE',
    title: `${b.event_name} • ${b.customer_name}`,
    assetName: b.venue_name,
    phone: phone(b.primary_phone),
    eventType: b.event_type,
    date: b.event_date,
    startDate: b.event_date,
    endDate: b.event_date,
    slot: b.slot,
    bookingType: b.booking_type,
    startTime: b.start_time,
    endTime: b.end_time,
    kind: b.slot,
  }));
  const homestayEvents = homestay.map((b) => {
    const roomsLabel = (b.rooms as Row[]).map((r) => r.room_number).join(', ');
    const isIn = filter === 'CHECK_IN';
    const isOut = filter === 'CHECK_OUT';
    return {
      ...shared(b),
      id: `${isIn ? 'hms-ci' : isOut ? 'hms-co' : 'hms'}-${b.id}`,
      category: 'HOMESTAY',
      title:
        isIn || isOut
          ? `${isIn ? 'Check-in' : 'Check-out'}: ${b.customer_name} (${roomsLabel})`
          : `${b.customer_name} • ${b.property_name} (${roomsLabel})`,
      assetName: b.property_name,
      roomsLabel,
      phone: phone(b.mobile_number),
      date: isOut ? b.check_out_date : b.check_in_date,
      startDate: isOut ? b.check_out_date : b.check_in_date,
      endDate: isIn ? b.check_in_date : b.check_out_date,
      checkInDate: b.check_in_date,
      checkOutDate: b.check_out_date,
      nights: b.nights,
      kind: isIn ? 'CHECK_IN' : isOut ? 'CHECK_OUT' : 'HOMESTAY_STAY',
    };
  });

  const needle = search.toLowerCase();
  const events = [...venueEvents, ...homestayEvents].filter(
    (e) =>
      !needle ||
      [e.title, e.customerName, e.bookingCode, e.assetName, e.phone, 'eventType' in e ? e.eventType : '']
        .join(' ')
        .toLowerCase()
        .includes(needle)
  );
  res.json({ events, blockedDates: await withBlockNames(db, blocked) });
});

calendarRouter.get('/blocked-dates', requirePermission('viewCalendar'), async (req, res) => {
  const db = await getDb();
  const rows = await db.blocked_dates.many(searchFilter(q(req, 'search'), ['reason']), { sort: { start_date: -1 } });
  res.json({ blockedDates: await withBlockNames(db, rows) });
});

const blockDateSchema = z.object({
  targetType: z.enum(['VENUE', 'PROPERTY', 'ROOM']),
  venueId: optionalText,
  propertyId: optionalText,
  roomId: optionalText,
  startDate: ymd('start date'),
  endDate: ymd('end date'),
  slot: z.enum(['MORNING', 'EVENING', 'FULL_DAY']).optional().nullable(),
  reason: z.string().trim().min(2).max(500),
});
const canBlock = requirePermission('manageVenueBookings', 'manageHomestayBookings', 'manageProperties');

calendarRouter.post('/blocked-dates', canBlock, async (req, res) => {
  const d = parseBody(blockDateSchema, req.body);
  if (d.endDate < d.startDate) throw new HttpError(400, 'End date must be on or after start date');
  const db = await getDb();

  const target = { venue_id: null as string | null, property_id: null as string | null, room_id: null as string | null };
  if (d.targetType === 'VENUE') target.venue_id = (await db.venues.get(d.venueId))?.id ?? null;
  if (d.targetType === 'PROPERTY') target.property_id = (await db.properties.get(d.propertyId))?.id ?? null;
  if (d.targetType === 'ROOM') {
    const room = await db.rooms.get(d.roomId);
    target.room_id = room?.id ?? null;
    target.property_id = room?.property_id ?? null;
  }
  if (!target.venue_id && !target.property_id) {
    throw new HttpError(400, `Select the ${d.targetType.toLowerCase()} to block`);
  }

  const row = {
    id: crypto.randomUUID(),
    target_type: d.targetType,
    ...target,
    start_date: d.startDate,
    end_date: d.endDate,
    slot: d.targetType === 'VENUE' ? d.slot || 'FULL_DAY' : null,
    reason: d.reason,
    created_by: req.user!.id,
    created_at: nowIso(),
  };
  await db.blocked_dates.insert(row);
  await logActivity(
    db,
    actorOf(req),
    'BLOCK_DATE',
    'BLOCKED_DATE',
    row.id,
    d.targetType,
    `Blocked ${d.targetType} dates (${d.startDate} to ${d.endDate}): ${d.reason}`
  );
  res.status(201).json({ blockedDate: row });
});

calendarRouter.delete('/blocked-dates/:id', canBlock, async (req, res) => {
  const db = await getDb();
  const existing = await db.blocked_dates.get(param(req, 'id'));
  if (!existing) throw new HttpError(404, 'Blocked date record not found');
  await db.blocked_dates.remove({ _id: existing.id });
  await logActivity(
    db,
    actorOf(req),
    'UNBLOCK_DATE',
    'BLOCKED_DATE',
    existing.id,
    existing.target_type,
    `Unblocked ${existing.target_type} dates (${existing.start_date} to ${existing.end_date})`
  );
  res.json({ ok: true });
});
