import { Request, Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { Db, dateRange, getDb, Row, runInTransaction, searchFilter, where } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { bookingsWithBalance, roomSnapshot, staysBetween } from '../services/analytics.js';
import { actorOf, logActivity } from '../services/audit.js';
import { assertNotPast, homestayBookingDetail, presentHomestayBooking } from '../services/bookings.js';
import { FINANCIAL_FIELDS, upsertCustomerByMobile } from '../services/customers.js';
import { generateHomestayConfirmationPdfBuffer } from '../services/exports.js';
import { bookingFinancials, noShowCharge, roundMoney, sumMoney } from '../services/finance.js';
import {
  allowsSameDayTurnover,
  assertGuestCapacity,
  bookedRooms,
  calculateHomestayQuote,
  checkHomestayRoomsAvailability,
  listRoomAvailability,
  ROOM_HOLDING,
} from '../services/homestayAvailability.js';
import { withNames } from '../services/lookups.js';
import { recordPaymentInTx } from '../services/payments.js';
import { nextSequenceCode } from '../services/sequence.js';
import { getSystemSettings } from '../services/settings.js';
import { isMasked } from '../utils/crypto.js';
import { diffDaysYmd, eachDateInclusiveYmd, nowIso, todayYmd } from '../utils/dates.js';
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
import { deleteFile, fileUrl, storeFiles, uploader } from '../utils/uploads.js';

export const homestayRouter = Router();
homestayRouter.use(authenticateSession);

const canViewBookings = requirePermission('viewCalendar', 'manageHomestayBookings');
const canManageBookings = requirePermission('manageHomestayBookings');
const canManageProperties = requirePermission('manageProperties');

const definedOnly = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined));

async function rejectDuplicate<T>(work: Promise<T>, message: string): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isDuplicateKey(err)) throw new HttpError(409, message);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

homestayRouter.get('/dashboard', canViewBookings, async (req, res) => {
  const db = await getDb();
  const today = todayYmd();
  const propertyId = q(req, 'propertyId');
  const own = where({ property_id: propertyId });

  const [totalProperties, rooms, todaysCheckIns, todaysCheckOuts, upcomingReservations] = await Promise.all([
    db.properties.count({ status: 'ACTIVE', ...where({ _id: propertyId }) }),
    roomSnapshot(db, today, propertyId),
    db.homestay_bookings.count({ ...own, check_in_date: today, booking_status: ROOM_HOLDING }),
    db.homestay_bookings.count({ ...own, check_out_date: today, booking_status: ROOM_HOLDING }),
    db.homestay_bookings.count({ ...own, check_in_date: { $gt: today }, booking_status: { $in: ['CONFIRMED', 'UPCOMING'] } }),
  ]);

  let money: { totalRevenue: number; outstandingPayments: number } | undefined;
  if (req.user!.permissions.viewPayments) {
    const [all, owing] = await Promise.all([
      db.homestay_bookings.many(own, { project: FINANCIAL_FIELDS }),
      bookingsWithBalance(db),
    ]);
    money = {
      totalRevenue: sumMoney(all, (b) => bookingFinancials(b).effectiveRevenue),
      outstandingPayments: sumMoney(
        owing.homestay.filter((b) => !propertyId || b.property_id === propertyId),
        (b) => bookingFinancials(b).balanceDue
      ),
    };
  }

  res.json({
    kpis: {
      totalProperties,
      totalRooms: rooms.total,
      availableRooms: rooms.available,
      occupiedRooms: rooms.occupied,
      todaysCheckIns,
      todaysCheckOuts,
      upcomingReservations,
      occupancyPct: rooms.total > 0 ? Math.round((rooms.occupied / rooms.total) * 1000) / 10 : 0,
      ...money,
    },
  });
});

// ---------------------------------------------------------------------------
// Room categories
// ---------------------------------------------------------------------------

homestayRouter.get('/categories', async (_req, res) => {
  const db = await getDb();
  res.json({ categories: await db.room_categories.many({}, { sort: { is_system: -1, name: 1 } }) });
});

const categorySchema = z.object({
  name: z.string().trim().min(2, 'Category name must be at least 2 characters').max(100),
  description: optionalText,
  isEntireProperty: z.boolean().default(false),
});

homestayRouter.post('/categories', canManageProperties, async (req, res) => {
  const d = parseBody(categorySchema, req.body);
  const db = await getDb();
  const category = {
    id: crypto.randomUUID(),
    name: d.name,
    name_key: d.name.toLowerCase(),
    description: d.description || null,
    is_system: 0,
    is_entire_property: Number(d.isEntireProperty),
    created_at: nowIso(),
  };
  await rejectDuplicate(db.room_categories.insert(category), 'Room category already exists');
  await logActivity(db, actorOf(req), 'CREATE', 'ROOM_CATEGORY', category.id, null, `Added room category "${d.name}"`);
  res.status(201).json({ category });
});

homestayRouter.delete('/categories/:id', canManageProperties, async (req, res) => {
  const db = await getDb();
  const category = await db.room_categories.get(param(req, 'id'));
  if (!category) throw new HttpError(404, 'Category not found');
  if (category.is_system) throw new HttpError(400, 'Default system categories cannot be deleted');
  if (await db.rooms.count({ category_id: category.id })) {
    throw new HttpError(400, 'Cannot delete a category currently assigned to rooms');
  }
  await db.room_categories.remove({ _id: category.id });
  await logActivity(db, actorOf(req), 'DELETE', 'ROOM_CATEGORY', category.id, null, `Deleted room category "${category.name}"`);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

async function presentProperties(db: Db, rows: Row[]) {
  const [rooms, settings] = await Promise.all([
    db.rooms.many({ property_id: { $in: rows.map((r) => r.id) } }, { project: { property_id: 1 } }),
    getSystemSettings(db),
  ]);
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    address: p.address,
    contactNumber: p.contact_number,
    description: p.description,
    photos: p.photos ?? [],
    totalRoomsConfigured: p.total_rooms_configured,
    actualRoomsCount: rooms.filter((r) => r.property_id === p.id).length,
    maxGuestCapacity: p.max_guest_capacity,
    facilities: p.facilities ?? [],
    checkInTime: p.check_in_time,
    checkOutTime: p.check_out_time,
    basePrice: p.base_price,
    weekendPrice: p.weekend_price,
    seasonalPricing: p.seasonal_pricing ?? [],
    allowSameDayTurnover: p.allow_same_day_turnover ?? null,
    effectiveSameDayTurnover: allowsSameDayTurnover(settings, p),
    status: p.status,
  }));
}

async function propertyResponse(db: Db, id: string) {
  const row = await db.properties.get(id);
  if (!row) throw new HttpError(404, 'Property not found');
  return { property: (await presentProperties(db, [row]))[0] };
}

homestayRouter.get('/properties', async (_req, res) => {
  const db = await getDb();
  res.json({ properties: await presentProperties(db, await db.properties.many({}, { sort: { status: 1, name: 1 } })) });
});

const facilities = z.array(z.string().trim().max(100)).max(100);
const season = z
  .object({
    name: z.string().trim().min(1).max(100),
    startDate: ymd('season start'),
    endDate: ymd('season end'),
    mode: z.enum(['FIXED', 'MULTIPLIER']),
    value: money,
  })
  .refine((s) => s.endDate >= s.startDate, 'Season end date must be on or after its start date');
const propertyFields = z
  .object({
    name: z.string().trim().min(2).max(200),
    address: z.string().trim().min(2).max(500),
    contactNumber: z.string().trim().min(5).max(30),
    description: optionalText,
    totalRoomsConfigured: z.coerce.number().int().min(0),
    maxGuestCapacity: z.coerce.number().int().min(1),
    facilities,
    checkInTime: z.string().max(5),
    checkOutTime: z.string().max(5),
    basePrice: money,
    weekendPrice: money,
    seasonalPricing: z.array(season).max(50),
    allowSameDayTurnover: z.boolean().nullable(),
    status: z.enum(['ACTIVE', 'INACTIVE']),
  })
  .partial();

const propertyColumns = (d: z.infer<typeof propertyFields>): Row =>
  definedOnly({
    name: d.name,
    address: d.address,
    contact_number: d.contactNumber,
    description: d.description === undefined ? undefined : d.description || null,
    total_rooms_configured: d.totalRoomsConfigured,
    max_guest_capacity: d.maxGuestCapacity,
    facilities: d.facilities,
    check_in_time: d.checkInTime,
    check_out_time: d.checkOutTime,
    base_price: d.basePrice,
    weekend_price: d.weekendPrice,
    seasonal_pricing: d.seasonalPricing,
    allow_same_day_turnover: d.allowSameDayTurnover,
    status: d.status,
  });

const DUPLICATE_PROPERTY = 'A property with this name already exists';

homestayRouter.post('/properties', canManageProperties, async (req, res) => {
  const d = parseBody(propertyFields.required({ name: true, address: true, contactNumber: true }), req.body);
  const db = await getDb();
  const { homestayPolicy } = await getSystemSettings(db);
  const now = nowIso();
  const property: Row = {
    id: crypto.randomUUID(),
    description: null,
    photos: [],
    total_rooms_configured: 1,
    max_guest_capacity: 4,
    facilities: [],
    check_in_time: homestayPolicy.defaultCheckInTime,
    check_out_time: homestayPolicy.defaultCheckOutTime,
    base_price: 0,
    weekend_price: 0,
    seasonal_pricing: [],
    allow_same_day_turnover: null,
    status: 'ACTIVE',
    ...propertyColumns(d),
    created_at: now,
    updated_at: now,
  };
  await rejectDuplicate(db.properties.insert(property), DUPLICATE_PROPERTY);
  await logActivity(db, actorOf(req), 'CREATE', 'PROPERTY', property.id, property.name, `Added homestay property "${property.name}"`);
  res.status(201).json(await propertyResponse(db, property.id));
});

homestayRouter.put('/properties/:id', canManageProperties, async (req, res) => {
  const d = parseBody(propertyFields, req.body);
  const db = await getDb();
  const id = param(req, 'id');
  const existing = await db.properties.get(id);
  if (!existing) throw new HttpError(404, 'Property not found');
  await rejectDuplicate(db.properties.patch(id, { ...propertyColumns(d), updated_at: nowIso() }), DUPLICATE_PROPERTY);
  const name = d.name ?? existing.name;
  await logActivity(db, actorOf(req), 'UPDATE', 'PROPERTY', id, name, `Updated property "${name}"`);
  res.json(await propertyResponse(db, id));
});

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

const presentRoom = (r: Row) => ({
  id: r.id,
  propertyId: r.property_id,
  propertyName: r.property_name ?? undefined,
  roomNumber: r.room_number,
  categoryId: r.category_id,
  categoryName: r.category_name,
  isEntireProperty: Boolean(r.is_entire_property),
  capacity: r.capacity,
  bedsCount: r.beds_count,
  facilities: r.facilities ?? [],
  photos: r.photos ?? [],
  pricePerNight: r.price_per_night,
  weekendPricePerNight: r.weekend_price_per_night ?? null,
  additionalGuestCharge: r.additional_guest_charge,
  status: r.status,
});

async function roomResponse(db: Db, id: string) {
  const row = await db.rooms.get(id);
  if (!row) throw new HttpError(404, 'Room not found');
  return { room: presentRoom((await withNames(db, [row]))[0]) };
}

const byPropertyThenRoom = (a: Row, b: Row) =>
  String(a.property_name).localeCompare(String(b.property_name)) ||
  String(a.room_number).localeCompare(String(b.room_number), undefined, { numeric: true });

homestayRouter.get('/rooms', async (req, res) => {
  const db = await getDb();
  const rooms = await withNames(db, await db.rooms.many(where({ property_id: q(req, 'propertyId') })));
  res.json({ rooms: rooms.sort(byPropertyThenRoom).map(presentRoom) });
});

const roomFields = z
  .object({
    propertyId: z.string().min(1),
    roomNumber: z.string().trim().min(1).max(50),
    categoryId: z.string().min(1),
    capacity: z.coerce.number().int().min(1).max(1000),
    bedsCount: z.coerce.number().int().min(1).max(1000),
    facilities,
    pricePerNight: money,
    weekendPricePerNight: money.nullable(),
    additionalGuestCharge: money,
    status: z.enum(['AVAILABLE', 'MAINTENANCE', 'BLOCKED', 'INACTIVE']),
  })
  .partial();

async function roomColumns(db: Db, d: z.infer<typeof roomFields>): Promise<Row> {
  let category: Row = {};
  if (d.categoryId) {
    const found = await db.room_categories.get(d.categoryId);
    if (!found) throw new HttpError(404, 'Room category not found');
    category = {
      category_id: found.id,
      category_name: found.name,
      is_entire_property: Boolean(found.is_entire_property),
    };
  }
  return definedOnly({
    ...category,
    room_number: d.roomNumber,
    capacity: d.capacity,
    beds_count: d.bedsCount,
    facilities: d.facilities,
    price_per_night: d.pricePerNight,
    weekend_price_per_night: d.weekendPricePerNight,
    additional_guest_charge: d.additionalGuestCharge,
    status: d.status,
  });
}

const DUPLICATE_ROOM = 'This room number already exists in the property';

homestayRouter.post('/rooms', canManageProperties, async (req, res) => {
  const schema = roomFields.required({ propertyId: true, roomNumber: true, categoryId: true, pricePerNight: true });
  const d = parseBody(schema, req.body);
  const db = await getDb();
  const property = await db.properties.get(d.propertyId);
  if (!property) throw new HttpError(404, 'Property not found');
  const now = nowIso();
  const room: Row = {
    id: crypto.randomUUID(),
    property_id: property.id,
    capacity: 2,
    beds_count: 1,
    facilities: [],
    photos: [],
    weekend_price_per_night: null,
    additional_guest_charge: 0,
    status: 'AVAILABLE',
    ...(await roomColumns(db, d)),
    created_at: now,
    updated_at: now,
  };
  await rejectDuplicate(db.rooms.insert(room), DUPLICATE_ROOM);
  await logActivity(
    db,
    actorOf(req),
    'CREATE',
    'ROOM',
    room.id,
    room.room_number,
    `Added room ${room.room_number} (${room.category_name}) to ${property.name}`
  );
  res.status(201).json(await roomResponse(db, room.id));
});

homestayRouter.put('/rooms/:id', canManageProperties, async (req, res) => {
  const d = parseBody(roomFields, req.body);
  const db = await getDb();
  const existing = await db.rooms.get(param(req, 'id'));
  if (!existing) throw new HttpError(404, 'Room not found');
  await rejectDuplicate(
    db.rooms.patch(existing.id, { ...(await roomColumns(db, d)), updated_at: nowIso() }),
    DUPLICATE_ROOM
  );
  await logActivity(
    db,
    actorOf(req),
    'UPDATE',
    'ROOM',
    existing.id,
    d.roomNumber ?? existing.room_number,
    `Updated room ${d.roomNumber ?? existing.room_number}`
  );
  res.json(await roomResponse(db, existing.id));
});

// ---------------------------------------------------------------------------
// Photos (the same rules apply to properties and rooms)
// ---------------------------------------------------------------------------

for (const { path, collection, respond } of [
  { path: '/properties/:id/photos', collection: 'properties', respond: propertyResponse },
  { path: '/rooms/:id/photos', collection: 'rooms', respond: roomResponse },
] as const) {
  homestayRouter.post(path, canManageProperties, uploader.array('photos', 8), async (req, res) => {
    const db = await getDb();
    const id = param(req, 'id');
    await respond(db, id); // 404 before storing anything
    const stored = await storeFiles(db, req.files as Express.Multer.File[], 'photos');
    await db[collection].push(id, 'photos', stored.map((f) => fileUrl(f.id)));
    res.json(await respond(db, id));
  });

  homestayRouter.delete(path, canManageProperties, async (req, res) => {
    const db = await getDb();
    const id = param(req, 'id');
    const url = String(req.body?.url || q(req, 'url'));
    const owner = await db[collection].get(id);
    // Only a photo that belongs to this record may be deleted through it.
    if (!owner || !(owner.photos as string[]).includes(url)) throw new HttpError(404, 'Photo not found');
    await db[collection].pull(id, 'photos', url);
    await deleteFile(db, url);
    res.json(await respond(db, id));
  });
}

// ---------------------------------------------------------------------------
// Availability, calendar and quotes
// ---------------------------------------------------------------------------

homestayRouter.get('/availability', canViewBookings, async (req, res) => {
  const propertyId = q(req, 'propertyId');
  const checkInDate = qDate(req, 'checkInDate');
  const checkOutDate = qDate(req, 'checkOutDate');
  if (!propertyId || !checkInDate || !checkOutDate) {
    throw new HttpError(400, 'Property, check-in date and check-out date are required');
  }
  const result = await listRoomAvailability(await getDb(), {
    propertyId,
    checkInDate,
    checkOutDate,
    excludeBookingId: q(req, 'excludeBookingId') || undefined,
  });
  res.json({
    propertyId,
    checkInDate,
    checkOutDate,
    nights: diffDaysYmd(checkInDate, checkOutDate),
    allowSameDayTurnover: result.sameDayTurnover,
    rooms: result.rooms.map((r) => ({
      ...presentRoom(r.room),
      available: r.available,
      conflictReason: r.conflictReason,
    })),
  });
});

homestayRouter.get('/calendar', canViewBookings, async (req, res) => {
  const db = await getDb();
  const propertyId = q(req, 'propertyId');
  const startDate = qDate(req, 'startDate') || `${todayYmd().slice(0, 7)}-01`;
  const endDate = qDate(req, 'endDate') || startDate;
  if (endDate < startDate) throw new HttpError(400, 'End date must be on or after start date');

  const dates = eachDateInclusiveYmd(startDate, endDate).slice(0, 62);
  const [properties, allRooms, bookings, blocks] = await Promise.all([
    db.properties.many({ status: 'ACTIVE', ...where({ _id: propertyId }) }, { project: { name: 1 } }),
    db.rooms.many({ status: { $ne: 'INACTIVE' } }),
    staysBetween(db, startDate, endDate),
    db.blocked_dates.many({
      target_type: { $in: ['PROPERTY', 'ROOM'] },
      start_date: { $lte: endDate },
      end_date: { $gte: startDate },
    }),
  ]);
  const names = new Map(properties.map((p) => [p.id, p.name]));
  const rooms = allRooms
    .filter((r) => names.has(r.property_id))
    .map((r): Row => ({ ...r, property_name: names.get(r.property_id) }))
    .sort(byPropertyThenRoom);

  const matrix = rooms.map((room) => {
    // A booking of any room also takes away the "entire property" option, and the other way round.
    const own = bookings.filter(
      (b) =>
        b.property_id === room.property_id &&
        (room.is_entire_property || (b.rooms as Row[]).some((r) => r.room_id === room.id || r.is_entire_property))
    );
    const cells = Object.fromEntries(
      dates.map((d) => {
        const staying = own.find((b) => b.check_in_date <= d && b.check_out_date > d);
        const leaving = own.find((b) => b.check_out_date === d);
        if (staying) {
          return [
            d,
            {
              status: staying.booking_status === 'CHECKED_IN' ? 'OCCUPIED' : 'RESERVED',
              isCheckIn: staying.check_in_date === d,
              isCheckOut: Boolean(leaving),
              bookingId: staying.id,
              bookingCode: staying.booking_code,
              customerName: staying.customer_name,
              bookingStatus: staying.booking_status,
            },
          ];
        }
        const flags = { isCheckIn: false, isCheckOut: false };
        if (room.status !== 'AVAILABLE') {
          return [d, { ...flags, status: room.status, reason: `Room marked ${room.status}` }];
        }
        const block = blocks.find(
          (b) =>
            b.start_date <= d &&
            b.end_date >= d &&
            (b.target_type === 'PROPERTY' ? b.property_id === room.property_id : b.room_id === room.id)
        );
        if (block) return [d, { ...flags, status: 'BLOCKED', reason: block.reason }];
        return [
          d,
          {
            status: 'AVAILABLE',
            isCheckIn: false,
            isCheckOut: Boolean(leaving),
            bookingId: leaving?.id,
            bookingCode: leaving?.booking_code,
          },
        ];
      })
    );
    return { room: presentRoom(room), cells };
  });
  res.json({ dates, matrix });
});

const extraCharges = z.array(z.object({ label: z.string().trim().max(200), amount: money })).max(50);
const guests = z.coerce.number().int().min(0).max(1000);
const quoteSchema = z.object({
  propertyId: z.string().min(1),
  roomIds: z.array(z.string().min(1)).min(1, 'Select at least one room').max(200),
  checkInDate: ymd('check-in date'),
  checkOutDate: ymd('check-out date'),
  additionalGuests: guests.default(0),
  extraCharges: extraCharges.default([]),
  discountAmount: money.default(0),
  excludeBookingId: z.string().optional(),
});

homestayRouter.post('/quote', canManageBookings, async (req, res) => {
  const d = parseBody(quoteSchema, req.body);
  const db = await getDb();
  const quote = await calculateHomestayQuote(db, d);
  const { available, conflicts } = await checkHomestayRoomsAvailability(db, d);
  res.json({ quote, availability: { available, conflicts } });
});

// ---------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------

homestayRouter.get('/bookings', canViewBookings, async (req, res) => {
  const db = await getDb();
  const p = req.user!.permissions;
  const fields = ['booking_code', 'customer_name'];
  if (p.viewCustomerContact) fields.push('mobile_number');
  const rows = await db.homestay_bookings.many(
    {
      ...where({
        property_id: q(req, 'propertyId'),
        booking_status: q(req, 'status'),
        check_out_date: dateRange(qDate(req, 'startDate'), ''),
        check_in_date: dateRange('', qDate(req, 'endDate')),
      }),
      ...searchFilter(q(req, 'search'), fields),
    },
    { sort: { check_in_date: -1, created_at: -1 }, limit: 1000 }
  );
  res.json({ bookings: (await withNames(db, rows)).map((b) => presentHomestayBooking(b, p)) });
});

homestayRouter.get('/bookings/:id', canViewBookings, async (req, res) => {
  res.json({ booking: await homestayBookingDetail(await getDb(), param(req, 'id'), req.user!.permissions) });
});

homestayRouter.get('/bookings/:id/confirmation.pdf', canViewBookings, async (req, res) => {
  const db = await getDb();
  sendPdf(res, await generateHomestayConfirmationPdfBuffer(db, param(req, 'id'), req.user!.permissions.viewCustomerContact));
});

const bookingFields = z.object({
  customerName: z.string().trim().min(2).max(200),
  mobileNumber: z.string().trim().min(7).max(30),
  alternateNumber: optionalText,
  email: optionalEmail,
  address: optionalText,
  propertyId: z.string().min(1),
  roomIds: z.array(z.string().min(1)).min(1, 'Select at least one room').max(200),
  checkInDate: ymd('check-in date'),
  checkOutDate: ymd('check-out date'),
  adults: z.coerce.number().int().min(1).max(1000),
  children: guests,
  additionalGuests: guests,
  specialRequests: optionalText,
  extraCharges,
  discountAmount: money,
  discountReason: optionalText,
  agreedPrice: money.optional(),
  paymentDueDate: optionalDate,
  bookingNotes: optionalText,
  allowPastDate: z.boolean().optional(),
});
const createBookingSchema = bookingFields.extend({
  adults: bookingFields.shape.adults.default(1),
  children: guests.default(0),
  additionalGuests: guests.default(0),
  extraCharges: extraCharges.default([]),
  discountAmount: money.default(0),
  advanceAmount: money.default(0),
  advancePaymentMethod: paymentMethod.default('UPI'),
  advanceTransactionRef: optionalText,
  bookingStatus: z.enum(['CONFIRMED', 'UPCOMING', 'CHECKED_IN']).optional(),
});

/** Staff without the pricing permission always get the calculated price. */
function assertMaySetPrice(req: Request, price: number, calculated: number, discountChanged: boolean): void {
  if (req.user!.permissions.setPrices) return;
  if (discountChanged) throw new HttpError(403, 'You do not have permission to give discounts');
  if (price !== calculated) {
    throw new HttpError(403, `You do not have permission to change prices. The price for this stay is ₹${calculated}.`);
  }
}

function quoteColumns(quote: Awaited<ReturnType<typeof calculateHomestayQuote>>): Row {
  return {
    nights: quote.nights,
    rooms: bookedRooms(quote),
    room_subtotal: quote.roomSubtotal,
    additional_guest_total: quote.additionalGuestTotal,
    extra_charges: quote.extraCharges,
    extra_charges_total: quote.extraChargesTotal,
    discount_amount: quote.discountAmount,
    calculated_total: quote.calculatedTotal,
  };
}

homestayRouter.post('/bookings', canManageBookings, async (req, res) => {
  const d = parseBody(createBookingSchema, req.body);
  const permissions = req.user!.permissions;
  assertNotPast(d.checkInDate, d.allowPastDate);
  if (d.advanceAmount > 0 && !permissions.managePayments) {
    throw new HttpError(403, 'You do not have permission to record payments. Save the booking without an advance.');
  }
  const db = await getDb();
  const actor = actorOf(req);

  const bookingId = await runInTransaction(db, async (tx) => {
    // Locking the property makes simultaneous bookings for its rooms run one after the other.
    if (!(await tx.properties.lock(d.propertyId))) throw new HttpError(404, 'Property not found');
    const { available, conflicts, property, rooms } = await checkHomestayRoomsAvailability(tx, d);
    if (!available) throw new HttpError(409, conflicts[0].reason);
    assertGuestCapacity(property, rooms, d);

    const quote = await calculateHomestayQuote(tx, d);
    const agreedPrice = roundMoney(d.agreedPrice ?? quote.calculatedTotal);
    assertMaySetPrice(req, agreedPrice, quote.calculatedTotal, d.discountAmount > 0);
    if (d.advanceAmount > agreedPrice) throw new HttpError(400, 'Advance amount cannot exceed agreed booking price');

    const settings = await getSystemSettings(tx);
    const { customer } = await upsertCustomerByMobile(
      tx,
      { ...d, name: d.customerName, phone: d.mobileNumber, alternatePhone: d.alternateNumber },
      actor.id
    );
    const now = nowIso();
    const status = d.bookingStatus || (d.checkInDate > todayYmd() ? 'UPCOMING' : 'CONFIRMED');
    const booking: Row = {
      id: crypto.randomUUID(),
      booking_code: await nextSequenceCode(tx, settings.bookingPrefixes.homestay, d.checkInDate),
      property_id: property.id,
      customer_id: customer.id,
      customer_name: d.customerName,
      mobile_number: d.mobileNumber,
      alternate_number: customer.alternate_phone,
      email: customer.email,
      address: customer.address,
      check_in_date: d.checkInDate,
      check_out_date: d.checkOutDate,
      adults: d.adults,
      children: d.children,
      additional_guests: d.additionalGuests,
      special_requests: d.specialRequests || null,
      ...quoteColumns(quote),
      discount_reason: d.discountReason || null,
      agreed_price: agreedPrice,
      total_paid: 0,
      total_refunded: 0,
      gst_rate: settings.tax.enabled ? settings.tax.homestayRatePct : 0,
      payment_due_date: d.paymentDueDate || null,
      booking_notes: d.bookingNotes || null,
      booking_status: status,
      actual_check_in_at: status === 'CHECKED_IN' ? now : null,
      actual_check_out_at: null,
      cancellation_fee: 0,
      cancellation_reason: null,
      cancelled_at: null,
      cancelled_by: null,
      no_show_charge: null,
      created_by: actor.id,
      updated_by: actor.id,
      created_at: now,
      updated_at: now,
    };
    await tx.homestay_bookings.insert(booking);

    if (d.advanceAmount > 0) {
      await recordPaymentInTx(
        tx,
        {
          bookingCategory: 'HOMESTAY',
          bookingId: booking.id,
          amount: d.advanceAmount,
          paymentMethod: d.advancePaymentMethod,
          transactionRef: d.advanceTransactionRef,
          notes: 'Advance payment at reservation creation',
        },
        actor
      );
    }
    const roomList = rooms.map((r) => r.room_number).join(', ');
    await logActivity(
      tx,
      actor,
      'CREATE',
      'HOMESTAY_BOOKING',
      booking.id,
      booking.booking_code,
      `Created homestay booking ${booking.booking_code} at ${property.name} (${d.checkInDate} to ${d.checkOutDate}, ${quote.nights}N, ${roomList})`,
      { propertyId: property.id, roomIds: d.roomIds, agreedPrice }
    );
    return booking.id as string;
  });
  res.status(201).json({ booking: await homestayBookingDetail(db, bookingId, permissions) });
});

homestayRouter.put('/bookings/:id', canManageBookings, async (req, res) => {
  const d = parseBody(bookingFields.partial(), req.body);
  const db = await getDb();
  const actor = actorOf(req);
  const id = param(req, 'id');

  await runInTransaction(db, async (tx) => {
    const existing = await tx.homestay_bookings.lock(id);
    if (!existing) throw new HttpError(404, 'Homestay booking not found');
    if (existing.booking_status === 'CANCELLED') {
      throw new HttpError(400, 'This booking is cancelled. Restore it before making changes.');
    }

    const currentRoomIds = (existing.rooms as Row[]).map((r) => r.room_id as string);
    const stay = {
      propertyId: d.propertyId ?? (existing.property_id as string),
      roomIds: d.roomIds ?? currentRoomIds,
      checkInDate: d.checkInDate ?? (existing.check_in_date as string),
      checkOutDate: d.checkOutDate ?? (existing.check_out_date as string),
      excludeBookingId: id,
    };
    const party = {
      adults: d.adults ?? existing.adults,
      children: d.children ?? existing.children,
      additionalGuests: d.additionalGuests ?? existing.additional_guests,
    };
    const charges = d.extraCharges ?? existing.extra_charges;
    const discountAmount = d.discountAmount ?? existing.discount_amount;

    const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
    const roomsOrDatesChanged =
      stay.propertyId !== existing.property_id ||
      stay.checkInDate !== existing.check_in_date ||
      stay.checkOutDate !== existing.check_out_date ||
      differs([...stay.roomIds].sort(), [...currentRoomIds].sort());
    const partyChanged =
      party.adults !== existing.adults ||
      party.children !== existing.children ||
      party.additionalGuests !== existing.additional_guests;
    const discountChanged = discountAmount !== existing.discount_amount;
    const priceInputsChanged =
      roomsOrDatesChanged ||
      party.additionalGuests !== existing.additional_guests ||
      differs(charges, existing.extra_charges) ||
      discountChanged;

    if (roomsOrDatesChanged || partyChanged) {
      if (!(await tx.properties.lock(stay.propertyId))) throw new HttpError(404, 'Property not found');
      const check = await checkHomestayRoomsAvailability(tx, stay);
      if (roomsOrDatesChanged && !check.available) throw new HttpError(409, check.conflicts[0].reason);
      assertGuestCapacity(check.property, check.rooms, party);
      if (stay.checkInDate !== existing.check_in_date) assertNotPast(stay.checkInDate, d.allowPastDate);
    }

    // Reprice only when something that affects the price changed, so that fixing a typo in the
    // notes never alters an agreed amount, and extending a stay always does.
    let pricing: Row = {};
    let calculated = existing.calculated_total as number;
    let agreedPrice = d.agreedPrice !== undefined ? roundMoney(d.agreedPrice) : (existing.agreed_price as number);
    if (priceInputsChanged) {
      const quote = await calculateHomestayQuote(tx, {
        ...stay,
        additionalGuests: party.additionalGuests,
        extraCharges: charges,
        discountAmount,
      });
      pricing = quoteColumns(quote);
      calculated = quote.calculatedTotal;
      if (d.agreedPrice === undefined) agreedPrice = calculated;
    }
    if (agreedPrice !== existing.agreed_price || discountChanged) {
      assertMaySetPrice(req, agreedPrice, calculated, discountChanged);
    }

    const changes: Row = {
      ...pricing,
      property_id: stay.propertyId,
      check_in_date: stay.checkInDate,
      check_out_date: stay.checkOutDate,
      adults: party.adults,
      children: party.children,
      additional_guests: party.additionalGuests,
      agreed_price: agreedPrice,
      special_requests: d.specialRequests !== undefined ? d.specialRequests || null : existing.special_requests,
      discount_reason: d.discountReason !== undefined ? d.discountReason || null : existing.discount_reason,
      payment_due_date: d.paymentDueDate !== undefined ? d.paymentDueDate || null : existing.payment_due_date,
      booking_notes: d.bookingNotes !== undefined ? d.bookingNotes || null : existing.booking_notes,
      updated_by: actor.id,
      updated_at: nowIso(),
    };

    const phone = d.mobileNumber && !isMasked(d.mobileNumber) ? d.mobileNumber : existing.mobile_number;
    if (
      phone !== existing.mobile_number ||
      (d.customerName && d.customerName !== existing.customer_name) ||
      d.alternateNumber ||
      d.email ||
      d.address
    ) {
      const name = d.customerName ?? existing.customer_name;
      const { customer } = await upsertCustomerByMobile(tx, { ...d, name, phone, alternatePhone: d.alternateNumber }, actor.id);
      Object.assign(changes, {
        customer_id: customer.id,
        customer_name: name,
        mobile_number: phone,
        alternate_number: customer.alternate_phone,
        email: customer.email,
        address: customer.address,
      });
    }
    await tx.homestay_bookings.patch(id, changes);
    const price = agreedPrice !== existing.agreed_price ? `, price ₹${existing.agreed_price} → ₹${agreedPrice}` : '';
    await logActivity(
      tx,
      actor,
      'UPDATE',
      'HOMESTAY_BOOKING',
      id,
      existing.booking_code,
      `Updated homestay booking ${existing.booking_code} (${stay.checkInDate} to ${stay.checkOutDate}${price})`
    );
  });
  res.json({ booking: await homestayBookingDetail(db, id, req.user!.permissions) });
});

const statusSchema = z.object({
  status: z.enum(['CONFIRMED', 'UPCOMING', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED', 'NO_SHOW']),
  cancellationFee: money.default(0),
  cancellationReason: optionalText,
  refundAmount: money.default(0),
  refundMethod: paymentMethod.default('BANK_TRANSFER'),
  refundTransactionRef: optionalText,
});

homestayRouter.post('/bookings/:id/status', canManageBookings, async (req, res) => {
  const d = parseBody(statusSchema, req.body);
  const cancelling = d.status === 'CANCELLED';
  if (cancelling && d.refundAmount > 0 && !req.user!.permissions.issueRefunds) {
    throw new HttpError(403, 'You do not have permission to issue refunds. Cancel without a refund and ask accounts to refund it.');
  }
  const db = await getDb();
  const actor = actorOf(req);
  const id = param(req, 'id');

  await runInTransaction(db, async (tx) => {
    const existing = await tx.homestay_bookings.lock(id);
    if (!existing) throw new HttpError(404, 'Homestay booking not found');
    if (cancelling && existing.booking_status === 'CANCELLED') throw new HttpError(400, 'Booking is already cancelled');
    if (cancelling && d.cancellationFee > existing.agreed_price) {
      throw new HttpError(400, 'Cancellation fee cannot be more than the booking amount');
    }

    // Cancelled and no-show bookings released their rooms, so check before taking them back.
    const released = ['CANCELLED', 'NO_SHOW'];
    if (released.includes(existing.booking_status) && !released.includes(d.status)) {
      await tx.properties.lock(existing.property_id);
      const check = await checkHomestayRoomsAvailability(tx, {
        propertyId: existing.property_id,
        roomIds: (existing.rooms as Row[]).map((r) => r.room_id),
        checkInDate: existing.check_in_date,
        checkOutDate: existing.check_out_date,
        excludeBookingId: id,
      });
      if (!check.available) throw new HttpError(409, check.conflicts[0].reason);
    }

    const now = nowIso();
    const reason = d.cancellationReason || 'Cancelled by guest/admin';
    await tx.homestay_bookings.patch(id, {
      booking_status: d.status,
      cancellation_fee: cancelling ? roundMoney(d.cancellationFee) : 0,
      cancellation_reason: cancelling ? reason : null,
      cancelled_at: cancelling ? now : null,
      cancelled_by: cancelling ? actor.id : null,
      no_show_charge: d.status === 'NO_SHOW' ? noShowCharge(await getSystemSettings(tx), existing.agreed_price) : null,
      actual_check_in_at: existing.actual_check_in_at ?? (d.status === 'CHECKED_IN' ? now : null),
      actual_check_out_at: d.status === 'CHECKED_OUT' ? now : null,
      updated_by: actor.id,
      updated_at: now,
    });
    if (cancelling && d.refundAmount > 0) {
      await recordPaymentInTx(
        tx,
        {
          bookingCategory: 'HOMESTAY',
          bookingId: id,
          entryType: 'REFUND',
          amount: d.refundAmount,
          paymentMethod: d.refundMethod,
          transactionRef: d.refundTransactionRef,
          notes: `Cancellation refund: ${reason}`,
        },
        actor
      );
    }
    await logActivity(
      tx,
      actor,
      cancelling ? 'CANCEL' : 'STATUS_CHANGE',
      'HOMESTAY_BOOKING',
      id,
      existing.booking_code,
      cancelling
        ? `Cancelled homestay booking ${existing.booking_code} (Fee: ₹${d.cancellationFee}, Refund: ₹${d.refundAmount})`
        : `Changed homestay booking ${existing.booking_code} from ${existing.booking_status} to ${d.status}`
    );
  });
  res.json({ booking: await homestayBookingDetail(db, id, req.user!.permissions) });
});
