import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { HomestayBookingStatus, PaymentMethod } from '../../shared/types.js';
import { getDb, runInTransaction } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import {
  getBlockedRoomIdsOnDate,
  getOccupiedRoomIdsOnDate,
} from '../services/analytics.js';
import { logActivity } from '../services/audit.js';
import { upsertCustomerByMobile } from '../services/customers.js';
import {
  computeBookingFinancials,
  getPaymentTotalsForBooking,
  roundMoney,
} from '../services/finance.js';
import {
  calculateHomestayQuote,
  checkHomestayRoomsAvailability,
  datesOverlapWithTurnover,
  PropertyRow,
  resolveAllowSameDayTurnover,
} from '../services/homestayAvailability.js';
import { HttpError, recordPaymentInTx } from '../services/payments.js';
import { generateHomestayConfirmationPdfBuffer } from '../services/exports.js';
import { nextSequenceCode } from '../services/sequence.js';
import { getSystemSettings } from '../services/settings.js';
import { maskEmail, maskPhone } from '../utils/crypto.js';
import {
  diffDaysYmd,
  eachDateInclusiveYmd,
  isValidYmd,
  nowIso,
  todayYmd,
} from '../utils/dates.js';
import { createMulterUploader, safeDeleteUploadedFile } from '../utils/uploads.js';

export const homestayRouter = Router();
homestayRouter.use(authenticateSession);

const propertyPhotoUpload = createMulterUploader('properties');
const roomPhotoUpload = createMulterUploader('rooms');

function safeParseJson<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function enrichProperty(db: ReturnType<typeof getDb>, row: PropertyRow) {
  const rooms = db
    .prepare('SELECT * FROM rooms WHERE property_id = ? ORDER BY room_number ASC')
    .all(row.id) as Array<Record<string, unknown>>;

  return {
    id: row.id,
    name: row.name,
    address: row.address,
    contactNumber: row.contact_number,
    description: row.description,
    photos: safeParseJson<string[]>(row.photos_json, []),
    totalRoomsConfigured: row.total_rooms_configured,
    actualRoomsCount: rooms.length,
    maxGuestCapacity: row.max_guest_capacity,
    facilities: safeParseJson<string[]>(row.facilities_json, []),
    checkInTime: row.check_in_time,
    checkOutTime: row.check_out_time,
    basePrice: row.base_price,
    weekendPrice: row.weekend_price,
    seasonalPricing: safeParseJson<Array<Record<string, unknown>>>(row.seasonal_pricing_json, []),
    allowSameDayTurnover:
      row.allow_same_day_turnover === null
        ? null
        : row.allow_same_day_turnover === 1,
    effectiveSameDayTurnover: resolveAllowSameDayTurnover(db, row),
    status: row.status,
  };
}

function enrichRoom(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    propertyId: String(row.property_id),
    propertyName: row.property_name ? String(row.property_name) : undefined,
    roomNumber: String(row.room_number),
    categoryId: String(row.category_id),
    categoryName: String(row.category_name),
    isEntireProperty: Number(row.is_entire_property || 0) === 1,
    capacity: Number(row.capacity),
    bedsCount: Number(row.beds_count),
    facilities: safeParseJson<string[]>(row.facilities_json, []),
    photos: safeParseJson<string[]>(row.photos_json, []),
    pricePerNight: Number(row.price_per_night),
    weekendPricePerNight:
      row.weekend_price_per_night !== null && row.weekend_price_per_night !== undefined
        ? Number(row.weekend_price_per_night)
        : null,
    additionalGuestCharge: Number(row.additional_guest_charge || 0),
    status: String(row.status),
  };
}

function enrichHomestayBooking(
  db: ReturnType<typeof getDb>,
  row: Record<string, unknown>,
  canViewContact: boolean
) {
  const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', String(row.id));
  const fin = computeBookingFinancials({
    agreedAmount: Number(row.agreed_price),
    bookingStatus: String(row.booking_status),
    cancellationFee: Number(row.cancellation_fee || 0),
    totalPaid: totals.totalPaid,
    totalRefunded: totals.totalRefunded,
  });

  const rooms = db
    .prepare(
      `SELECT hbr.*, r.capacity, r.beds_count
       FROM homestay_booking_rooms hbr
       LEFT JOIN rooms r ON r.id = hbr.room_id
       WHERE hbr.homestay_booking_id = ?
       ORDER BY hbr.room_number ASC`
    )
    .all(String(row.id)) as Array<Record<string, unknown>>;

  const payments = db
    .prepare(
      'SELECT * FROM payments WHERE booking_category = ? AND homestay_booking_id = ? AND is_voided = 0 ORDER BY payment_date DESC, created_at DESC'
    )
    .all('HOMESTAY', String(row.id));

  return {
    id: String(row.id),
    bookingCode: String(row.booking_code),
    propertyId: String(row.property_id),
    propertyName: String(row.property_name || ''),
    customerId: String(row.customer_id),
    customerName: String(row.customer_name),
    mobileNumber: canViewContact ? String(row.mobile_number) : maskPhone(String(row.mobile_number)),
    alternateNumber: canViewContact
      ? (row.alternate_number ? String(row.alternate_number) : null)
      : maskPhone(row.alternate_number ? String(row.alternate_number) : null),
    email: canViewContact
      ? (row.email ? String(row.email) : null)
      : maskEmail(row.email ? String(row.email) : null),
    address: canViewContact ? (row.address ? String(row.address) : null) : (row.address ? 'Protected' : null),
    checkInDate: String(row.check_in_date),
    checkOutDate: String(row.check_out_date),
    nights: Number(row.nights),
    adults: Number(row.adults),
    children: Number(row.children),
    additionalGuests: Number(row.additional_guests),
    specialRequests: row.special_requests ? String(row.special_requests) : null,
    roomSubtotal: Number(row.room_subtotal),
    additionalGuestTotal: Number(row.additional_guest_total),
    extraCharges: safeParseJson<Array<{ label: string; amount: number }>>(row.extra_charges_json, []),
    extraChargesTotal: Number(row.extra_charges_total),
    discountAmount: Number(row.discount_amount),
    discountReason: row.discount_reason ? String(row.discount_reason) : null,
    calculatedTotal: Number(row.calculated_total),
    agreedPrice: fin.agreedAmount,
    effectiveRevenue: fin.effectiveRevenue,
    totalPaid: fin.totalPaid,
    totalRefunded: fin.totalRefunded,
    netPaid: fin.netPaid,
    balanceDue: fin.balanceDue,
    refundableAmount: fin.refundableAmount,
    paymentStatus: fin.paymentStatus,
    paymentDueDate: row.payment_due_date ? String(row.payment_due_date) : null,
    bookingNotes: row.booking_notes ? String(row.booking_notes) : null,
    bookingStatus: String(row.booking_status) as HomestayBookingStatus,
    actualCheckInAt: row.actual_check_in_at ? String(row.actual_check_in_at) : null,
    actualCheckOutAt: row.actual_check_out_at ? String(row.actual_check_out_at) : null,
    cancellationFee: Number(row.cancellation_fee || 0),
    cancellationReason: row.cancellation_reason ? String(row.cancellation_reason) : null,
    cancelledAt: row.cancelled_at ? String(row.cancelled_at) : null,
    createdByName: row.created_by_name ? String(row.created_by_name) : null,
    updatedByName: row.updated_by_name ? String(row.updated_by_name) : null,
    cancelledByName: row.cancelled_by_name ? String(row.cancelled_by_name) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    rooms: rooms.map((rm) => ({
      id: String(rm.id),
      roomId: String(rm.room_id),
      roomNumber: String(rm.room_number),
      categoryName: String(rm.category_name),
      nightlyRate: Number(rm.nightly_rate),
      subtotal: Number(rm.subtotal),
      capacity: rm.capacity ? Number(rm.capacity) : 2,
      bedsCount: rm.beds_count ? Number(rm.beds_count) : 1,
    })),
    payments,
  };
}

// Homestay Dashboard KPIs
homestayRouter.get('/dashboard', (req, res) => {
  const db = getDb();
  const today = todayYmd();
  const propertyId = req.query.propertyId ? String(req.query.propertyId) : '';

  const totalProperties = (
    db
      .prepare(`SELECT COUNT(*) as cnt FROM properties WHERE status = 'ACTIVE' ${propertyId ? 'AND id = ?' : ''}`)
      .get(...(propertyId ? [propertyId] : [])) as { cnt: number }
  ).cnt;

  const activeRooms = db
    .prepare(
      `SELECT r.id, r.status
       FROM rooms r
       JOIN properties p ON p.id = r.property_id
       WHERE p.status = 'ACTIVE' AND r.status != 'INACTIVE'
         ${propertyId ? 'AND r.property_id = ?' : ''}`
    )
    .all(...(propertyId ? [propertyId] : [])) as Array<{ id: string; status: string }>;

  const occupiedIds = getOccupiedRoomIdsOnDate(db, today);
  const blockedIds = getBlockedRoomIdsOnDate(db, today);

  let occupiedRooms = 0;
  let availableRooms = 0;
  for (const r of activeRooms) {
    if (occupiedIds.has(r.id)) occupiedRooms++;
    else if (r.status === 'AVAILABLE' && !blockedIds.has(r.id)) availableRooms++;
  }

  const todaysCheckIns = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM homestay_bookings
         WHERE check_in_date = ? AND booking_status NOT IN ('CANCELLED','NO_SHOW')
           ${propertyId ? 'AND property_id = ?' : ''}`
      )
      .get(...(propertyId ? [today, propertyId] : [today])) as { cnt: number }
  ).cnt;

  const todaysCheckOuts = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM homestay_bookings
         WHERE check_out_date = ? AND booking_status NOT IN ('CANCELLED','NO_SHOW')
           ${propertyId ? 'AND property_id = ?' : ''}`
      )
      .get(...(propertyId ? [today, propertyId] : [today])) as { cnt: number }
  ).cnt;

  const upcomingReservations = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM homestay_bookings
         WHERE check_in_date > ? AND booking_status IN ('CONFIRMED','UPCOMING')
           ${propertyId ? 'AND property_id = ?' : ''}`
      )
      .get(...(propertyId ? [today, propertyId] : [today])) as { cnt: number }
  ).cnt;

  const allHbs = db
    .prepare(
      `SELECT id, agreed_price, booking_status, cancellation_fee
       FROM homestay_bookings
       ${propertyId ? 'WHERE property_id = ?' : ''}`
    )
    .all(...(propertyId ? [propertyId] : [])) as Array<{
    id: string;
    agreed_price: number;
    booking_status: string;
    cancellation_fee: number;
  }>;

  let totalRevenue = 0;
  let outstandingPayments = 0;
  for (const hb of allHbs) {
    const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', hb.id);
    const fin = computeBookingFinancials({
      agreedAmount: hb.agreed_price,
      bookingStatus: hb.booking_status,
      cancellationFee: hb.cancellation_fee,
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    totalRevenue = roundMoney(totalRevenue + fin.effectiveRevenue);
    outstandingPayments = roundMoney(outstandingPayments + fin.balanceDue);
  }

  const totalRooms = activeRooms.length;
  const occupancyPct = totalRooms > 0 ? Math.round((occupiedRooms / totalRooms) * 1000) / 10 : 0;

  res.json({
    kpis: {
      totalProperties,
      totalRooms,
      availableRooms,
      occupiedRooms,
      todaysCheckIns,
      todaysCheckOuts,
      upcomingReservations,
      occupancyPct,
      totalRevenue,
      outstandingPayments,
    },
  });
});

// Room Categories
homestayRouter.get('/categories', (_req, res) => {
  const db = getDb();
  const categories = db
    .prepare('SELECT * FROM room_categories ORDER BY is_system DESC, name ASC')
    .all();
  res.json({ categories });
});

homestayRouter.post('/categories', requirePermission('manageProperties'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  const description = req.body?.description ? String(req.body.description).trim() : null;
  const isEntireProperty = Boolean(req.body?.isEntireProperty);
  if (name.length < 2) {
    res.status(400).json({ error: 'Category name must be at least 2 characters' });
    return;
  }
  const db = getDb();
  const id = crypto.randomUUID();
  try {
    db.prepare(
      `INSERT INTO room_categories (id, name, description, is_system, is_entire_property, created_at)
       VALUES (?, ?, ?, 0, ?, ?)`
    ).run(id, name, description, isEntireProperty ? 1 : 0, nowIso());
    const category = db.prepare('SELECT * FROM room_categories WHERE id = ?').get(id);
    res.status(201).json({ category });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Room category already exists' });
      return;
    }
    throw err;
  }
});

homestayRouter.delete('/categories/:id', requirePermission('manageProperties'), (req, res) => {
  const db = getDb();
  const cat = db
    .prepare('SELECT * FROM room_categories WHERE id = ?')
    .get(req.params.id) as { id: string; is_system: number } | undefined;
  if (!cat) {
    res.status(404).json({ error: 'Category not found' });
    return;
  }
  if (cat.is_system === 1) {
    res.status(400).json({ error: 'Default system categories cannot be deleted' });
    return;
  }
  const inUse = (
    db.prepare('SELECT COUNT(*) as cnt FROM rooms WHERE category_id = ?').get(req.params.id) as { cnt: number }
  ).cnt;
  if (inUse > 0) {
    res.status(400).json({ error: 'Cannot delete a category currently assigned to rooms' });
    return;
  }
  db.prepare('DELETE FROM room_categories WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Properties CRUD
homestayRouter.get('/properties', (_req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM properties ORDER BY status ASC, name ASC').all() as unknown as PropertyRow[];
  res.json({ properties: rows.map((r) => enrichProperty(db, r)) });
});

const propertySchema = z.object({
  name: z.string().min(2),
  address: z.string().min(2),
  contactNumber: z.string().min(5),
  description: z.string().optional().nullable(),
  totalRoomsConfigured: z.coerce.number().int().min(0).default(1),
  maxGuestCapacity: z.coerce.number().int().min(1).default(4),
  facilities: z.array(z.string()).default([]),
  checkInTime: z.string().default('14:00'),
  checkOutTime: z.string().default('11:00'),
  basePrice: z.coerce.number().min(0).default(0),
  weekendPrice: z.coerce.number().min(0).default(0),
  seasonalPricing: z
    .array(
      z.object({
        name: z.string().min(1),
        startDate: z.string().refine(isValidYmd),
        endDate: z.string().refine(isValidYmd),
        mode: z.enum(['FIXED', 'MULTIPLIER']),
        value: z.coerce.number().min(0),
      })
    )
    .default([]),
  allowSameDayTurnover: z.boolean().nullable().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
});

homestayRouter.post('/properties', requirePermission('manageProperties'), (req, res) => {
  const parsed = propertySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid property details' });
    return;
  }
  const d = parsed.data;
  const db = getDb();
  const id = crypto.randomUUID();
  const now = nowIso();

  try {
    db.prepare(
      `INSERT INTO properties (
         id, name, address, contact_number, description, photos_json,
         total_rooms_configured, max_guest_capacity, facilities_json,
         check_in_time, check_out_time, base_price, weekend_price,
         seasonal_pricing_json, allow_same_day_turnover, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      d.name.trim(),
      d.address.trim(),
      d.contactNumber.trim(),
      d.description?.trim() || null,
      d.totalRoomsConfigured,
      d.maxGuestCapacity,
      JSON.stringify(d.facilities),
      d.checkInTime,
      d.checkOutTime,
      roundMoney(d.basePrice),
      roundMoney(d.weekendPrice),
      JSON.stringify(d.seasonalPricing),
      d.allowSameDayTurnover === undefined || d.allowSameDayTurnover === null
        ? null
        : d.allowSameDayTurnover
        ? 1
        : 0,
      d.status,
      now,
      now
    );

    logActivity(
      db,
      { id: req.user!.id, name: req.user!.name, role: req.user!.role },
      'CREATE',
      'PROPERTY',
      id,
      d.name.trim(),
      `Added homestay property "${d.name.trim()}"`
    );

    const row = db.prepare('SELECT * FROM properties WHERE id = ?').get(id) as unknown as PropertyRow;
    res.status(201).json({ property: enrichProperty(db, row) });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'A property with this name already exists' });
      return;
    }
    throw err;
  }
});

homestayRouter.put('/properties/:id', requirePermission('manageProperties'), (req, res) => {
  const parsed = propertySchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid property update' });
    return;
  }
  const db = getDb();
  const existing = db.prepare('SELECT * FROM properties WHERE id = ?').get(req.params.id) as PropertyRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Property not found' });
    return;
  }
  const d = parsed.data;

  db.prepare(
    `UPDATE properties SET
       name = ?, address = ?, contact_number = ?, description = ?,
       total_rooms_configured = ?, max_guest_capacity = ?, facilities_json = ?,
       check_in_time = ?, check_out_time = ?, base_price = ?, weekend_price = ?,
       seasonal_pricing_json = ?, allow_same_day_turnover = ?, status = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    d.name?.trim() ?? existing.name,
    d.address?.trim() ?? existing.address,
    d.contactNumber?.trim() ?? existing.contact_number,
    d.description !== undefined ? (d.description?.trim() || null) : existing.description,
    d.totalRoomsConfigured ?? existing.total_rooms_configured,
    d.maxGuestCapacity ?? existing.max_guest_capacity,
    d.facilities !== undefined ? JSON.stringify(d.facilities) : existing.facilities_json,
    d.checkInTime ?? existing.check_in_time,
    d.checkOutTime ?? existing.check_out_time,
    d.basePrice !== undefined ? roundMoney(d.basePrice) : existing.base_price,
    d.weekendPrice !== undefined ? roundMoney(d.weekendPrice) : existing.weekend_price,
    d.seasonalPricing !== undefined ? JSON.stringify(d.seasonalPricing) : existing.seasonal_pricing_json,
    d.allowSameDayTurnover !== undefined
      ? d.allowSameDayTurnover === null
        ? null
        : d.allowSameDayTurnover
        ? 1
        : 0
      : existing.allow_same_day_turnover,
    d.status ?? existing.status,
    nowIso(),
    req.params.id
  );

  logActivity(
    db,
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'UPDATE',
    'PROPERTY',
    req.params.id,
    d.name ?? existing.name,
    `Updated property "${d.name ?? existing.name}"`
  );

  const row = db.prepare('SELECT * FROM properties WHERE id = ?').get(req.params.id) as unknown as PropertyRow;
  res.json({ property: enrichProperty(db, row) });
});

homestayRouter.post(
  '/properties/:id/photos',
  requirePermission('manageProperties'),
  propertyPhotoUpload.array('photos', 8),
  (req, res) => {
    const db = getDb();
    const existing = db.prepare('SELECT * FROM properties WHERE id = ?').get(req.params.id) as PropertyRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Property not found' });
      return;
    }
    const files = (req.files as Express.Multer.File[]) || [];
    if (!files.length) {
      res.status(400).json({ error: 'No photos uploaded' });
      return;
    }
    const currentPhotos = safeParseJson<string[]>(existing.photos_json, []);
    const newUrls = files.map((f) => `/uploads/properties/${f.filename}`);
    const updatedPhotos = [...currentPhotos, ...newUrls];
    db.prepare('UPDATE properties SET photos_json = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(updatedPhotos),
      nowIso(),
      req.params.id
    );
    const updated = db.prepare('SELECT * FROM properties WHERE id = ?').get(req.params.id) as unknown as PropertyRow;
    res.json({ property: enrichProperty(db, updated) });
  }
);

homestayRouter.delete('/properties/:id/photos', requirePermission('manageProperties'), (req, res) => {
  const url = String(req.body?.url || req.query.url || '');
  const db = getDb();
  const existing = db.prepare('SELECT * FROM properties WHERE id = ?').get(req.params.id) as PropertyRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Property not found' });
    return;
  }
  const currentPhotos = safeParseJson<string[]>(existing.photos_json, []);
  const nextPhotos = currentPhotos.filter((p) => p !== url);
  db.prepare('UPDATE properties SET photos_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(nextPhotos),
    nowIso(),
    req.params.id
  );
  if (url) safeDeleteUploadedFile(url);
  const updated = db.prepare('SELECT * FROM properties WHERE id = ?').get(req.params.id) as unknown as PropertyRow;
  res.json({ property: enrichProperty(db, updated) });
});

// Rooms CRUD
homestayRouter.get('/rooms', (req, res) => {
  const db = getDb();
  const propertyId = req.query.propertyId ? String(req.query.propertyId) : '';
  const rows = db
    .prepare(
      `SELECT r.*, p.name as property_name, rc.is_entire_property
       FROM rooms r
       JOIN properties p ON p.id = r.property_id
       JOIN room_categories rc ON rc.id = r.category_id
       WHERE (? = '' OR r.property_id = ?)
       ORDER BY p.name ASC, r.room_number ASC`
    )
    .all(propertyId, propertyId) as Array<Record<string, unknown>>;
  res.json({ rooms: rows.map(enrichRoom) });
});

const roomSchema = z.object({
  propertyId: z.string().min(1),
  roomNumber: z.string().min(1),
  categoryId: z.string().min(1),
  capacity: z.coerce.number().int().min(1).default(2),
  bedsCount: z.coerce.number().int().min(1).default(1),
  facilities: z.array(z.string()).default([]),
  pricePerNight: z.coerce.number().min(0),
  weekendPricePerNight: z.coerce.number().min(0).nullable().optional(),
  additionalGuestCharge: z.coerce.number().min(0).default(0),
  status: z.enum(['AVAILABLE', 'MAINTENANCE', 'BLOCKED', 'INACTIVE']).default('AVAILABLE'),
});

homestayRouter.post('/rooms', requirePermission('manageProperties'), (req, res) => {
  const parsed = roomSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room details' });
    return;
  }
  const d = parsed.data;
  const db = getDb();

  const prop = db.prepare('SELECT id, name FROM properties WHERE id = ?').get(d.propertyId) as
    | { id: string; name: string }
    | undefined;
  if (!prop) {
    res.status(404).json({ error: 'Property not found' });
    return;
  }

  const cat = db.prepare('SELECT id, name FROM room_categories WHERE id = ?').get(d.categoryId) as
    | { id: string; name: string }
    | undefined;
  if (!cat) {
    res.status(404).json({ error: 'Room category not found' });
    return;
  }

  const id = crypto.randomUUID();
  const now = nowIso();
  try {
    db.prepare(
      `INSERT INTO rooms (
         id, property_id, room_number, category_id, category_name, capacity, beds_count,
         facilities_json, photos_json, price_per_night, weekend_price_per_night,
         additional_guest_charge, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      d.propertyId,
      d.roomNumber.trim(),
      cat.id,
      cat.name,
      d.capacity,
      d.bedsCount,
      JSON.stringify(d.facilities),
      roundMoney(d.pricePerNight),
      d.weekendPricePerNight !== undefined && d.weekendPricePerNight !== null
        ? roundMoney(d.weekendPricePerNight)
        : null,
      roundMoney(d.additionalGuestCharge),
      d.status,
      now,
      now
    );

    logActivity(
      db,
      { id: req.user!.id, name: req.user!.name, role: req.user!.role },
      'CREATE',
      'ROOM',
      id,
      d.roomNumber.trim(),
      `Added room ${d.roomNumber.trim()} (${cat.name}) to ${prop.name}`
    );

    const row = db
      .prepare(
        `SELECT r.*, p.name as property_name, rc.is_entire_property
         FROM rooms r
         JOIN properties p ON p.id = r.property_id
         JOIN room_categories rc ON rc.id = r.category_id
         WHERE r.id = ?`
      )
      .get(id) as Record<string, unknown>;
    res.status(201).json({ room: enrichRoom(row) });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: `Room "${d.roomNumber}" already exists in ${prop.name}` });
      return;
    }
    throw err;
  }
});

homestayRouter.put('/rooms/:id', requirePermission('manageProperties'), (req, res) => {
  const parsed = roomSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room update' });
    return;
  }
  const db = getDb();
  const existing = db.prepare('SELECT * FROM rooms WHERE id = ?').get(req.params.id) as Record<string, string | number | null> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  const d = parsed.data;
  let categoryId = String(existing.category_id);
  let categoryName = String(existing.category_name);
  if (d.categoryId) {
    const cat = db.prepare('SELECT id, name FROM room_categories WHERE id = ?').get(d.categoryId) as
      | { id: string; name: string }
      | undefined;
    if (!cat) {
      res.status(404).json({ error: 'Room category not found' });
      return;
    }
    categoryId = cat.id;
    categoryName = cat.name;
  }

  try {
    db.prepare(
      `UPDATE rooms SET
         room_number = ?, category_id = ?, category_name = ?, capacity = ?, beds_count = ?,
         facilities_json = ?, price_per_night = ?, weekend_price_per_night = ?,
         additional_guest_charge = ?, status = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      d.roomNumber?.trim() ?? existing.room_number,
      categoryId,
      categoryName,
      d.capacity ?? existing.capacity,
      d.bedsCount ?? existing.beds_count,
      d.facilities !== undefined ? JSON.stringify(d.facilities) : existing.facilities_json,
      d.pricePerNight !== undefined ? roundMoney(d.pricePerNight) : existing.price_per_night,
      d.weekendPricePerNight !== undefined
        ? d.weekendPricePerNight === null
          ? null
          : roundMoney(d.weekendPricePerNight)
        : existing.weekend_price_per_night,
      d.additionalGuestCharge !== undefined
        ? roundMoney(d.additionalGuestCharge)
        : existing.additional_guest_charge,
      d.status ?? existing.status,
      nowIso(),
      req.params.id
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Room number already exists in this property' });
      return;
    }
    throw err;
  }

  const row = db
    .prepare(
      `SELECT r.*, p.name as property_name, rc.is_entire_property
       FROM rooms r
       JOIN properties p ON p.id = r.property_id
       JOIN room_categories rc ON rc.id = r.category_id
       WHERE r.id = ?`
    )
    .get(req.params.id) as Record<string, unknown>;
  res.json({ room: enrichRoom(row) });
});

homestayRouter.post(
  '/rooms/:id/photos',
  requirePermission('manageProperties'),
  roomPhotoUpload.array('photos', 8),
  (req, res) => {
    const db = getDb();
    const existing = db.prepare('SELECT * FROM rooms WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    const files = (req.files as Express.Multer.File[]) || [];
    if (!files.length) {
      res.status(400).json({ error: 'No photos uploaded' });
      return;
    }
    const current = safeParseJson<string[]>(existing.photos_json, []);
    const updated = [...current, ...files.map((f) => `/uploads/rooms/${f.filename}`)];
    db.prepare('UPDATE rooms SET photos_json = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(updated),
      nowIso(),
      req.params.id
    );
    const row = db
      .prepare(
        `SELECT r.*, p.name as property_name, rc.is_entire_property
         FROM rooms r
         JOIN properties p ON p.id = r.property_id
         JOIN room_categories rc ON rc.id = r.category_id
         WHERE r.id = ?`
      )
      .get(req.params.id) as Record<string, unknown>;
    res.json({ room: enrichRoom(row) });
  }
);

homestayRouter.delete('/rooms/:id/photos', requirePermission('manageProperties'), (req, res) => {
  const url = String(req.body?.url || req.query.url || '');
  const db = getDb();
  const existing = db.prepare('SELECT * FROM rooms WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  const current = safeParseJson<string[]>(existing.photos_json, []);
  const next = current.filter((p) => p !== url);
  db.prepare('UPDATE rooms SET photos_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(next),
    nowIso(),
    req.params.id
  );
  if (url) safeDeleteUploadedFile(url);
  const row = db
    .prepare(
      `SELECT r.*, p.name as property_name, rc.is_entire_property
       FROM rooms r
       JOIN properties p ON p.id = r.property_id
       JOIN room_categories rc ON rc.id = r.category_id
       WHERE r.id = ?`
    )
    .get(req.params.id) as Record<string, unknown>;
  res.json({ room: enrichRoom(row) });
});

// Check Availability for rooms in a property over [checkInDate, checkOutDate)
homestayRouter.get('/availability', (req, res) => {
  const propertyId = String(req.query.propertyId || '');
  const checkInDate = String(req.query.checkInDate || '');
  const checkOutDate = String(req.query.checkOutDate || '');
  const excludeBookingId = req.query.excludeBookingId ? String(req.query.excludeBookingId) : undefined;

  if (!propertyId || !isValidYmd(checkInDate) || !isValidYmd(checkOutDate) || diffDaysYmd(checkInDate, checkOutDate) < 1) {
    res.status(400).json({ error: 'Valid propertyId, checkInDate, and checkOutDate (> checkInDate) are required' });
    return;
  }

  const db = getDb();
  const prop = db.prepare('SELECT * FROM properties WHERE id = ?').get(propertyId) as PropertyRow | undefined;
  if (!prop) {
    res.status(404).json({ error: 'Property not found' });
    return;
  }

  const rooms = db
    .prepare(
      `SELECT r.*, rc.is_entire_property
       FROM rooms r
       JOIN room_categories rc ON rc.id = r.category_id
       WHERE r.property_id = ?
       ORDER BY r.room_number ASC`
    )
    .all(propertyId) as Array<Record<string, unknown>>;

  const results = rooms.map((r) => {
    const check = checkHomestayRoomsAvailability(db, {
      propertyId,
      roomIds: [String(r.id)],
      checkInDate,
      checkOutDate,
      excludeBookingId,
    });
    return {
      ...enrichRoom(r),
      available: check.available,
      conflictReason: check.conflicts[0]?.reason || null,
    };
  });

  res.json({
    propertyId,
    checkInDate,
    checkOutDate,
    nights: diffDaysYmd(checkInDate, checkOutDate),
    allowSameDayTurnover: resolveAllowSameDayTurnover(db, prop),
    rooms: results,
  });
});

// Homestay Availability Calendar Grid (Room x Date matrix)
homestayRouter.get('/calendar', (req, res) => {
  const db = getDb();
  const propertyId = req.query.propertyId ? String(req.query.propertyId) : '';
  const today = todayYmd();
  const startDate = String(req.query.startDate || `${today.slice(0, 7)}-01`);
  const endDate = String(req.query.endDate || startDate);
  const canViewContact = req.user!.permissions.viewCustomerContact;

  if (!isValidYmd(startDate) || !isValidYmd(endDate) || endDate < startDate) {
    res.status(400).json({ error: 'Valid startDate and endDate are required' });
    return;
  }

  const dates = eachDateInclusiveYmd(startDate, endDate).slice(0, 62);
  const rooms = db
    .prepare(
      `SELECT r.*, p.name as property_name, rc.is_entire_property
       FROM rooms r
       JOIN properties p ON p.id = r.property_id
       JOIN room_categories rc ON rc.id = r.category_id
       WHERE p.status = 'ACTIVE' AND r.status != 'INACTIVE'
         ${propertyId ? 'AND r.property_id = ?' : ''}
       ORDER BY p.name ASC, r.room_number ASC`
    )
    .all(...(propertyId ? [propertyId] : [])) as Array<Record<string, unknown>>;

  const bookings = db
    .prepare(
      `SELECT hb.*, p.name as property_name, hbr.room_id, rc.is_entire_property
       FROM homestay_bookings hb
       JOIN properties p ON p.id = hb.property_id
       JOIN homestay_booking_rooms hbr ON hbr.homestay_booking_id = hb.id
       JOIN rooms r ON r.id = hbr.room_id
       JOIN room_categories rc ON rc.id = r.category_id
       WHERE hb.booking_status NOT IN ('CANCELLED','NO_SHOW')
         AND hb.check_in_date <= ? AND hb.check_out_date >= ?
         ${propertyId ? 'AND hb.property_id = ?' : ''}`
    )
    .all(...(propertyId ? [endDate, startDate, propertyId] : [endDate, startDate])) as Array<Record<string, unknown>>;

  const blocked = db
    .prepare(
      `SELECT * FROM blocked_dates
       WHERE target_type IN ('PROPERTY','ROOM')
         AND start_date <= ? AND end_date >= ?`
    )
    .all(endDate, startDate) as Array<{
    id: string;
    target_type: string;
    property_id: string | null;
    room_id: string | null;
    start_date: string;
    end_date: string;
    reason: string;
  }>;

  const matrix = rooms.map((room) => {
    const rid = String(room.id);
    const pid = String(room.property_id);

    const cells: Record<
      string,
      {
        status: 'AVAILABLE' | 'RESERVED' | 'OCCUPIED' | 'BLOCKED' | 'MAINTENANCE';
        isCheckIn: boolean;
        isCheckOut: boolean;
        bookingId?: string;
        bookingCode?: string;
        customerName?: string;
        bookingStatus?: string;
        reason?: string;
      }
    > = {};

    for (const d of dates) {
      if (room.status === 'MAINTENANCE' || room.status === 'BLOCKED') {
        cells[d] = {
          status: room.status === 'MAINTENANCE' ? 'MAINTENANCE' : 'BLOCKED',
          isCheckIn: false,
          isCheckOut: false,
          reason: `Room marked ${room.status}`,
        };
        continue;
      }

      const blk = blocked.find(
        (b) =>
          b.start_date <= d &&
          b.end_date >= d &&
          ((b.target_type === 'PROPERTY' && b.property_id === pid) ||
            (b.target_type === 'ROOM' && b.room_id === rid))
      );
      if (blk) {
        cells[d] = {
          status: 'BLOCKED',
          isCheckIn: false,
          isCheckOut: false,
          reason: blk.reason,
        };
        continue;
      }

      const stayingBooking = bookings.find(
        (b) =>
          String(b.check_in_date) <= d &&
          String(b.check_out_date) > d &&
          (String(b.room_id) === rid || (Number(b.is_entire_property) === 1 && String(b.property_id) === pid))
      );

      const checkOutBooking = bookings.find(
        (b) =>
          String(b.check_out_date) === d &&
          (String(b.room_id) === rid || (Number(b.is_entire_property) === 1 && String(b.property_id) === pid))
      );

      if (stayingBooking) {
        const bStatus = String(stayingBooking.booking_status);
        const cellStatus = bStatus === 'CHECKED_IN' ? 'OCCUPIED' : 'RESERVED';
        cells[d] = {
          status: cellStatus,
          isCheckIn: String(stayingBooking.check_in_date) === d,
          isCheckOut: Boolean(checkOutBooking),
          bookingId: String(stayingBooking.id),
          bookingCode: String(stayingBooking.booking_code),
          customerName: canViewContact ? String(stayingBooking.customer_name) : String(stayingBooking.customer_name),
          bookingStatus: bStatus,
        };
      } else {
        cells[d] = {
          status: 'AVAILABLE',
          isCheckIn: false,
          isCheckOut: Boolean(checkOutBooking),
          bookingId: checkOutBooking ? String(checkOutBooking.id) : undefined,
          bookingCode: checkOutBooking ? String(checkOutBooking.booking_code) : undefined,
        };
      }
    }

    return {
      room: enrichRoom(room),
      cells,
    };
  });

  res.json({ dates, matrix });
});

// Price Breakdown Quote before confirmation
const quoteSchema = z.object({
  propertyId: z.string().min(1),
  roomIds: z.array(z.string().min(1)).min(1),
  checkInDate: z.string().refine(isValidYmd),
  checkOutDate: z.string().refine(isValidYmd),
  additionalGuests: z.coerce.number().int().min(0).default(0),
  extraCharges: z
    .array(z.object({ label: z.string(), amount: z.coerce.number().min(0) }))
    .default([]),
  discountAmount: z.coerce.number().min(0).default(0),
});

homestayRouter.post('/quote', (req, res) => {
  const parsed = quoteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid quote request' });
    return;
  }
  const db = getDb();
  try {
    const quote = calculateHomestayQuote(db, parsed.data);
    const availability = checkHomestayRoomsAvailability(db, parsed.data);
    res.json({ quote, availability });
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

homestayRouter.get('/bookings/:id/confirmation.pdf', async (req, res) => {
  const db = getDb();
  try {
    const { buffer, filename } = await generateHomestayConfirmationPdfBuffer(db, req.params.id);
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

// List Homestay Bookings
homestayRouter.get('/bookings', (req, res) => {
  const db = getDb();
  const propertyId = req.query.propertyId ? String(req.query.propertyId) : '';
  const status = req.query.status ? String(req.query.status) : '';
  const startDate = req.query.startDate ? String(req.query.startDate) : '';
  const endDate = req.query.endDate ? String(req.query.endDate) : '';
  const search = req.query.search ? String(req.query.search).trim() : '';

  const rows = db
    .prepare(
      `SELECT hb.*, p.name as property_name,
              cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
       FROM homestay_bookings hb
       JOIN properties p ON p.id = hb.property_id
       LEFT JOIN users cu ON cu.id = hb.created_by
       LEFT JOIN users uu ON uu.id = hb.updated_by
       LEFT JOIN users xau ON xau.id = hb.cancelled_by
       WHERE (? = '' OR hb.property_id = ?)
         AND (? = '' OR hb.booking_status = ?)
         AND (? = '' OR hb.check_out_date >= ?)
         AND (? = '' OR hb.check_in_date <= ?)
         AND (? = '' OR hb.booking_code LIKE ? OR hb.customer_name LIKE ? OR hb.mobile_number LIKE ? OR p.name LIKE ?)
       ORDER BY hb.check_in_date DESC, hb.created_at DESC`
    )
    .all(
      propertyId, propertyId,
      status, status,
      startDate, startDate,
      endDate, endDate,
      search, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`
    ) as Array<Record<string, unknown>>;

  const canViewContact = req.user!.permissions.viewCustomerContact;
  res.json({ bookings: rows.map((r) => enrichHomestayBooking(db, r, canViewContact)) });
});

homestayRouter.get('/bookings/:id', (req, res) => {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT hb.*, p.name as property_name,
              cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
       FROM homestay_bookings hb
       JOIN properties p ON p.id = hb.property_id
       LEFT JOIN users cu ON cu.id = hb.created_by
       LEFT JOIN users uu ON uu.id = hb.updated_by
       LEFT JOIN users xau ON xau.id = hb.cancelled_by
       WHERE hb.id = ?`
    )
    .get(req.params.id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Homestay booking not found' });
    return;
  }
  res.json({ booking: enrichHomestayBooking(db, row, req.user!.permissions.viewCustomerContact) });
});

const createHomestayBookingSchema = z.object({
  customerName: z.string().min(2),
  mobileNumber: z.string().min(7),
  alternateNumber: z.string().optional().nullable(),
  email: z.string().email().optional().or(z.literal('')).nullable(),
  address: z.string().optional().nullable(),
  propertyId: z.string().min(1),
  roomIds: z.array(z.string().min(1)).min(1),
  checkInDate: z.string().refine(isValidYmd),
  checkOutDate: z.string().refine(isValidYmd),
  adults: z.coerce.number().int().min(1).default(1),
  children: z.coerce.number().int().min(0).default(0),
  additionalGuests: z.coerce.number().int().min(0).default(0),
  specialRequests: z.string().optional().nullable(),
  extraCharges: z
    .array(z.object({ label: z.string(), amount: z.coerce.number().min(0) }))
    .default([]),
  discountAmount: z.coerce.number().min(0).default(0),
  discountReason: z.string().optional().nullable(),
  agreedPrice: z.coerce.number().min(0).optional(),
  advanceAmount: z.coerce.number().min(0).default(0),
  advancePaymentMethod: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CARD', 'OTHER']).default('UPI'),
  advanceTransactionRef: z.string().optional().nullable(),
  paymentDueDate: z.string().optional().nullable(),
  bookingNotes: z.string().optional().nullable(),
  bookingStatus: z.enum(['CONFIRMED', 'UPCOMING', 'CHECKED_IN']).optional(),
});

// Create Homestay Booking (atomic BEGIN IMMEDIATE transaction)
homestayRouter.post('/bookings', requirePermission('manageHomestayBookings'), (req, res) => {
  const parsed = createHomestayBookingSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid homestay booking payload' });
    return;
  }
  const d = parsed.data;
  const db = getDb();
  const actor = { id: req.user!.id, name: req.user!.name, role: req.user!.role };

  try {
    const bookingId = runInTransaction(db, (tx) => {
      const avail = checkHomestayRoomsAvailability(tx, {
        propertyId: d.propertyId,
        roomIds: d.roomIds,
        checkInDate: d.checkInDate,
        checkOutDate: d.checkOutDate,
      });

      if (!avail.available) {
        throw new HttpError(409, avail.conflicts[0]?.reason || 'Selected rooms are not available for those dates');
      }

      const quote = calculateHomestayQuote(tx, {
        propertyId: d.propertyId,
        roomIds: d.roomIds,
        checkInDate: d.checkInDate,
        checkOutDate: d.checkOutDate,
        additionalGuests: d.additionalGuests,
        extraCharges: d.extraCharges,
        discountAmount: d.discountAmount,
      });

      const finalAgreedPrice = roundMoney(
        d.agreedPrice !== undefined ? d.agreedPrice : quote.calculatedTotal
      );
      if (d.advanceAmount > finalAgreedPrice + 0.01) {
        throw new HttpError(400, 'Advance amount cannot exceed agreed booking price');
      }

      const { customer } = upsertCustomerByMobile(
        tx,
        {
          name: d.customerName,
          phone: d.mobileNumber,
          alternatePhone: d.alternateNumber,
          email: d.email || null,
          address: d.address,
        },
        actor.id
      );

      const settings = getSystemSettings(tx);
      const bookingCode = nextSequenceCode(tx, settings.bookingPrefixes.homestay || 'HMS', d.checkInDate, 3);
      const id = crypto.randomUUID();
      const now = nowIso();
      const initialStatus: HomestayBookingStatus =
        d.bookingStatus || (d.checkInDate > todayYmd() ? 'UPCOMING' : 'CONFIRMED');

      tx.prepare(
        `INSERT INTO homestay_bookings (
           id, booking_code, property_id, customer_id, customer_name, mobile_number,
           alternate_number, email, address, check_in_date, check_out_date, nights,
           adults, children, additional_guests, special_requests, room_subtotal,
           additional_guest_total, extra_charges_json, extra_charges_total,
           discount_amount, discount_reason, calculated_total, agreed_price,
           payment_due_date, booking_notes, booking_status, actual_check_in_at,
           created_by, updated_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        bookingCode,
        d.propertyId,
        customer.id,
        d.customerName.trim(),
        d.mobileNumber.trim(),
        d.alternateNumber?.trim() || null,
        d.email?.trim() || null,
        d.address?.trim() || null,
        d.checkInDate,
        d.checkOutDate,
        quote.nights,
        d.adults,
        d.children,
        d.additionalGuests,
        d.specialRequests?.trim() || null,
        quote.roomSubtotal,
        quote.additionalGuestTotal,
        JSON.stringify(quote.extraCharges),
        quote.extraChargesTotal,
        quote.discountAmount,
        d.discountReason?.trim() || null,
        quote.calculatedTotal,
        finalAgreedPrice,
        d.paymentDueDate || null,
        d.bookingNotes?.trim() || null,
        initialStatus,
        initialStatus === 'CHECKED_IN' ? now : null,
        actor.id,
        actor.id,
        now,
        now
      );

      const insertHbr = tx.prepare(
        `INSERT INTO homestay_booking_rooms (id, homestay_booking_id, room_id, room_number, category_name, nightly_rate, subtotal)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const rm of quote.perRoomBreakdown) {
        insertHbr.run(
          crypto.randomUUID(),
          id,
          rm.roomId,
          rm.roomNumber,
          rm.categoryName,
          rm.avgNightlyRate,
          rm.subtotal
        );
      }

      if (d.advanceAmount > 0) {
        recordPaymentInTx(
          tx,
          {
            bookingCategory: 'HOMESTAY',
            bookingId: id,
            entryType: 'PAYMENT',
            paymentDate: todayYmd(),
            amount: d.advanceAmount,
            paymentMethod: d.advancePaymentMethod as PaymentMethod,
            transactionRef: d.advanceTransactionRef,
            notes: 'Advance payment at reservation creation',
          },
          actor
        );
      }

      logActivity(
        tx,
        actor,
        'CREATE',
        'HOMESTAY_BOOKING',
        id,
        bookingCode,
        `Created homestay booking ${bookingCode} at ${avail.property.name} (${d.checkInDate} to ${d.checkOutDate}, ${quote.nights}N, ${quote.perRoomBreakdown.map((r) => r.roomNumber).join(', ')})`,
        { propertyId: d.propertyId, roomIds: d.roomIds, checkInDate: d.checkInDate, checkOutDate: d.checkOutDate, agreedPrice: finalAgreedPrice }
      );

      return id;
    });

    const row = db
      .prepare(
        `SELECT hb.*, p.name as property_name,
                cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
         FROM homestay_bookings hb
         JOIN properties p ON p.id = hb.property_id
         LEFT JOIN users cu ON cu.id = hb.created_by
         LEFT JOIN users uu ON uu.id = hb.updated_by
         LEFT JOIN users xau ON xau.id = hb.cancelled_by
         WHERE hb.id = ?`
      )
      .get(bookingId) as Record<string, unknown>;

    res.status(201).json({
      booking: enrichHomestayBooking(db, row, req.user!.permissions.viewCustomerContact),
    });
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

homestayRouter.get('/bookings/:id/confirmation.pdf', async (req, res) => {
  const db = getDb();
  try {
    const { buffer, filename } = await generateHomestayConfirmationPdfBuffer(db, req.params.id);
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

// Edit / Reschedule Homestay Booking
homestayRouter.put('/bookings/:id', requirePermission('manageHomestayBookings'), (req, res) => {
  const parsed = createHomestayBookingSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid homestay booking update' });
    return;
  }
  const d = parsed.data;
  const db = getDb();
  const actor = { id: req.user!.id, name: req.user!.name, role: req.user!.role };

  try {
    runInTransaction(db, (tx) => {
      const existing = tx
        .prepare('SELECT * FROM homestay_bookings WHERE id = ?')
        .get(req.params.id) as Record<string, string | number | null> | undefined;
      if (!existing) throw new HttpError(404, 'Homestay booking not found');

      const existingRooms = tx
        .prepare('SELECT room_id FROM homestay_booking_rooms WHERE homestay_booking_id = ?')
        .all(req.params.id) as Array<{ room_id: string }>;

      const nextPropertyId = d.propertyId ?? String(existing.property_id);
      const nextRoomIds = d.roomIds ?? existingRooms.map((r) => r.room_id);
      const nextCheckIn = d.checkInDate ?? String(existing.check_in_date);
      const nextCheckOut = d.checkOutDate ?? String(existing.check_out_date);

      if (!['CANCELLED', 'NO_SHOW'].includes(String(existing.booking_status))) {
        const avail = checkHomestayRoomsAvailability(tx, {
          propertyId: nextPropertyId,
          roomIds: nextRoomIds,
          checkInDate: nextCheckIn,
          checkOutDate: nextCheckOut,
          excludeBookingId: req.params.id,
        });
        if (!avail.available) {
          throw new HttpError(409, avail.conflicts[0]?.reason || 'Selected rooms are not available');
        }
      }

      const nextExtraCharges =
        d.extraCharges ??
        safeParseJson<Array<{ label: string; amount: number }>>(existing.extra_charges_json, []);
      const nextDiscount = d.discountAmount ?? Number(existing.discount_amount);
      const nextAddGuests = d.additionalGuests ?? Number(existing.additional_guests);

      const quote = calculateHomestayQuote(tx, {
        propertyId: nextPropertyId,
        roomIds: nextRoomIds,
        checkInDate: nextCheckIn,
        checkOutDate: nextCheckOut,
        additionalGuests: nextAddGuests,
        extraCharges: nextExtraCharges,
        discountAmount: nextDiscount,
      });

      let customerId = String(existing.customer_id);
      if (d.mobileNumber || d.customerName) {
        const { customer } = upsertCustomerByMobile(
          tx,
          {
            name: d.customerName ?? String(existing.customer_name),
            phone: d.mobileNumber ?? String(existing.mobile_number),
            alternatePhone: d.alternateNumber !== undefined ? d.alternateNumber : (existing.alternate_number as string | null),
            email: d.email !== undefined ? d.email : (existing.email as string | null),
            address: d.address !== undefined ? d.address : (existing.address as string | null),
          },
          actor.id
        );
        customerId = customer.id;
      }

      const nextAgreed =
        d.agreedPrice !== undefined
          ? roundMoney(d.agreedPrice)
          : d.roomIds || d.checkInDate || d.checkOutDate || d.extraCharges || d.discountAmount !== undefined || d.additionalGuests !== undefined
          ? quote.calculatedTotal
          : Number(existing.agreed_price);

      tx.prepare(
        `UPDATE homestay_bookings SET
           property_id = ?, customer_id = ?, customer_name = ?, mobile_number = ?,
           alternate_number = ?, email = ?, address = ?, check_in_date = ?, check_out_date = ?,
           nights = ?, adults = ?, children = ?, additional_guests = ?, special_requests = ?,
           room_subtotal = ?, additional_guest_total = ?, extra_charges_json = ?,
           extra_charges_total = ?, discount_amount = ?, discount_reason = ?,
           calculated_total = ?, agreed_price = ?, payment_due_date = ?, booking_notes = ?,
           updated_by = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        nextPropertyId,
        customerId,
        d.customerName?.trim() ?? String(existing.customer_name),
        d.mobileNumber?.trim() ?? String(existing.mobile_number),
        d.alternateNumber !== undefined ? (d.alternateNumber?.trim() || null) : existing.alternate_number,
        d.email !== undefined ? (d.email?.trim() || null) : existing.email,
        d.address !== undefined ? (d.address?.trim() || null) : existing.address,
        nextCheckIn,
        nextCheckOut,
        quote.nights,
        d.adults ?? Number(existing.adults),
        d.children ?? Number(existing.children),
        nextAddGuests,
        d.specialRequests !== undefined ? (d.specialRequests?.trim() || null) : existing.special_requests,
        quote.roomSubtotal,
        quote.additionalGuestTotal,
        JSON.stringify(quote.extraCharges),
        quote.extraChargesTotal,
        quote.discountAmount,
        d.discountReason !== undefined ? (d.discountReason?.trim() || null) : existing.discount_reason,
        quote.calculatedTotal,
        nextAgreed,
        d.paymentDueDate !== undefined ? (d.paymentDueDate || null) : existing.payment_due_date,
        d.bookingNotes !== undefined ? (d.bookingNotes?.trim() || null) : existing.booking_notes,
        actor.id,
        nowIso(),
        req.params.id
      );

      tx.prepare('DELETE FROM homestay_booking_rooms WHERE homestay_booking_id = ?').run(req.params.id);
      const insertHbr = tx.prepare(
        `INSERT INTO homestay_booking_rooms (id, homestay_booking_id, room_id, room_number, category_name, nightly_rate, subtotal)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const rm of quote.perRoomBreakdown) {
        insertHbr.run(
          crypto.randomUUID(),
          req.params.id,
          rm.roomId,
          rm.roomNumber,
          rm.categoryName,
          rm.avgNightlyRate,
          rm.subtotal
        );
      }

      logActivity(
        tx,
        actor,
        'UPDATE',
        'HOMESTAY_BOOKING',
        req.params.id,
        String(existing.booking_code),
        `Updated homestay booking ${existing.booking_code} (${nextCheckIn} to ${nextCheckOut}, ${quote.nights}N)`
      );
    });

    const row = db
      .prepare(
        `SELECT hb.*, p.name as property_name,
                cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
         FROM homestay_bookings hb
         JOIN properties p ON p.id = hb.property_id
         LEFT JOIN users cu ON cu.id = hb.created_by
         LEFT JOIN users uu ON uu.id = hb.updated_by
         LEFT JOIN users xau ON xau.id = hb.cancelled_by
         WHERE hb.id = ?`
      )
      .get(req.params.id) as Record<string, unknown>;

    res.json({
      booking: enrichHomestayBooking(db, row, req.user!.permissions.viewCustomerContact),
    });
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

homestayRouter.get('/bookings/:id/confirmation.pdf', async (req, res) => {
  const db = getDb();
  try {
    const { buffer, filename } = await generateHomestayConfirmationPdfBuffer(db, req.params.id);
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

// Homestay Status Transition (Confirmed, Upcoming, Checked In, Checked Out, Cancelled, No Show)
const homestayStatusSchema = z.object({
  status: z.enum(['CONFIRMED', 'UPCOMING', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED', 'NO_SHOW']),
  cancellationFee: z.coerce.number().min(0).default(0),
  cancellationReason: z.string().optional().nullable(),
  refundAmount: z.coerce.number().min(0).default(0),
  refundMethod: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CARD', 'OTHER']).default('BANK_TRANSFER'),
  refundTransactionRef: z.string().optional().nullable(),
});

homestayRouter.post('/bookings/:id/status', requirePermission('manageHomestayBookings'), (req, res) => {
  const parsed = homestayStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid status update' });
    return;
  }
  const d = parsed.data;
  const db = getDb();
  const actor = { id: req.user!.id, name: req.user!.name, role: req.user!.role };

  try {
    runInTransaction(db, (tx) => {
      const existing = tx
        .prepare('SELECT * FROM homestay_bookings WHERE id = ?')
        .get(req.params.id) as Record<string, string | number | null> | undefined;
      if (!existing) throw new HttpError(404, 'Homestay booking not found');

      const now = nowIso();
      if (d.status === 'CANCELLED') {
        tx.prepare(
          `UPDATE homestay_bookings SET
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
          d.cancellationReason?.trim() || 'Cancelled by guest/admin',
          now,
          actor.id,
          actor.id,
          now,
          req.params.id
        );

        if (d.refundAmount > 0) {
          if (!req.user!.permissions.issueRefunds && !req.user!.permissions.managePayments) {
            throw new HttpError(403, 'Insufficient permissions to issue refund');
          }
          recordPaymentInTx(
            tx,
            {
              bookingCategory: 'HOMESTAY',
              bookingId: req.params.id,
              entryType: 'REFUND',
              paymentDate: todayYmd(),
              amount: d.refundAmount,
              paymentMethod: d.refundMethod as PaymentMethod,
              transactionRef: d.refundTransactionRef,
              notes: `Cancellation refund: ${d.cancellationReason || 'Cancelled'}`,
            },
            actor
          );
        }
      } else {
        // Re-check room availability if transitioning back from CANCELLED or NO_SHOW
        if (['CANCELLED', 'NO_SHOW'].includes(String(existing.booking_status))) {
          const rooms = tx
            .prepare('SELECT room_id FROM homestay_booking_rooms WHERE homestay_booking_id = ?')
            .all(req.params.id) as Array<{ room_id: string }>;
          const avail = checkHomestayRoomsAvailability(tx, {
            propertyId: String(existing.property_id),
            roomIds: rooms.map((r) => r.room_id),
            checkInDate: String(existing.check_in_date),
            checkOutDate: String(existing.check_out_date),
            excludeBookingId: req.params.id,
          });
          if (!avail.available) {
            throw new HttpError(409, avail.conflicts[0]?.reason || 'Rooms are no longer available');
          }
        }

        const actualCheckIn =
          d.status === 'CHECKED_IN' && !existing.actual_check_in_at
            ? now
            : existing.actual_check_in_at;
        const actualCheckOut =
          d.status === 'CHECKED_OUT' && !existing.actual_check_out_at
            ? now
            : existing.actual_check_out_at;

        tx.prepare(
          `UPDATE homestay_bookings SET
             booking_status = ?,
             actual_check_in_at = ?,
             actual_check_out_at = ?,
             updated_by = ?,
             updated_at = ?
           WHERE id = ?`
        ).run(d.status, actualCheckIn, actualCheckOut, actor.id, now, req.params.id);
      }

      logActivity(
        tx,
        actor,
        d.status === 'CANCELLED' ? 'CANCEL' : 'STATUS_CHANGE',
        'HOMESTAY_BOOKING',
        req.params.id,
        String(existing.booking_code),
        `Updated homestay booking ${existing.booking_code} status to ${d.status}`
      );
    });

    const row = db
      .prepare(
        `SELECT hb.*, p.name as property_name,
                cu.name as created_by_name, uu.name as updated_by_name, xau.name as cancelled_by_name
         FROM homestay_bookings hb
         JOIN properties p ON p.id = hb.property_id
         LEFT JOIN users cu ON cu.id = hb.created_by
         LEFT JOIN users uu ON uu.id = hb.updated_by
         LEFT JOIN users xau ON xau.id = hb.cancelled_by
         WHERE hb.id = ?`
      )
      .get(req.params.id) as Record<string, unknown>;

    res.json({
      booking: enrichHomestayBooking(db, row, req.user!.permissions.viewCustomerContact),
    });
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

homestayRouter.get('/bookings/:id/confirmation.pdf', async (req, res) => {
  const db = getDb();
  try {
    const { buffer, filename } = await generateHomestayConfirmationPdfBuffer(db, req.params.id);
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
