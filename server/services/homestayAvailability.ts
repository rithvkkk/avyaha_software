import { DatabaseSync } from 'node:sqlite';
import {
  diffDaysYmd,
  eachNightYmd,
  getDayOfWeekYmd,
  isValidYmd,
} from '../utils/dates.js';
import { getSystemSettings } from './settings.js';
import { roundMoney } from './finance.js';
import { HttpError } from './payments.js';

export interface SeasonalPricingRule {
  name: string;
  startDate: string;
  endDate: string;
  mode: 'FIXED' | 'MULTIPLIER';
  value: number;
}

export interface RoomRow {
  id: string;
  property_id: string;
  room_number: string;
  category_id: string;
  category_name: string;
  capacity: number;
  beds_count: number;
  facilities_json: string;
  photos_json: string;
  price_per_night: number;
  weekend_price_per_night: number | null;
  additional_guest_charge: number;
  status: string;
}

export interface PropertyRow {
  id: string;
  name: string;
  address: string;
  contact_number: string;
  description: string | null;
  photos_json: string;
  total_rooms_configured: number;
  max_guest_capacity: number;
  facilities_json: string;
  check_in_time: string;
  check_out_time: string;
  base_price: number;
  weekend_price: number;
  seasonal_pricing_json: string;
  allow_same_day_turnover: number | null;
  status: string;
}

export function resolveAllowSameDayTurnover(db: DatabaseSync, property: PropertyRow): boolean {
  if (property.allow_same_day_turnover === 1) return true;
  if (property.allow_same_day_turnover === 0) return false;
  return getSystemSettings(db).homestayPolicy.allowSameDayTurnover;
}

export function datesOverlapWithTurnover(
  checkInA: string,
  checkOutA: string,
  checkInB: string,
  checkOutB: string,
  allowSameDayTurnover: boolean
): boolean {
  if (allowSameDayTurnover) {
    return checkInA < checkOutB && checkInB < checkOutA;
  }
  return checkInA <= checkOutB && checkInB <= checkOutA;
}

export function checkHomestayRoomsAvailability(
  db: DatabaseSync,
  params: {
    propertyId: string;
    roomIds: string[];
    checkInDate: string;
    checkOutDate: string;
    excludeBookingId?: string;
  }
): {
  available: boolean;
  conflicts: Array<{ roomId: string; roomNumber: string; reason: string; bookingCode?: string }>;
  property: PropertyRow;
  rooms: Array<RoomRow & { is_entire_property: number }>;
  allowSameDayTurnover: boolean;
} {
  if (!isValidYmd(params.checkInDate) || !isValidYmd(params.checkOutDate)) {
    throw new HttpError(400, 'Invalid check-in or check-out date format');
  }
  const nights = diffDaysYmd(params.checkInDate, params.checkOutDate);
  if (nights < 1) {
    throw new HttpError(400, 'Check-out date must be after check-in date');
  }
  if (!params.roomIds.length) {
    throw new HttpError(400, 'Select at least one room');
  }

  const property = db
    .prepare('SELECT * FROM properties WHERE id = ?')
    .get(params.propertyId) as unknown as PropertyRow | undefined;
  if (!property) {
    throw new HttpError(404, 'Property not found');
  }
  if (property.status !== 'ACTIVE') {
    throw new HttpError(400, `Property "${property.name}" is currently inactive`);
  }

  const uniqueRoomIds = Array.from(new Set(params.roomIds));
  const placeholders = uniqueRoomIds.map(() => '?').join(',');
  const rooms = db
    .prepare(
      `SELECT r.*, rc.is_entire_property
       FROM rooms r
       JOIN room_categories rc ON rc.id = r.category_id
       WHERE r.property_id = ? AND r.id IN (${placeholders})`
    )
    .all(params.propertyId, ...uniqueRoomIds) as unknown as Array<RoomRow & { is_entire_property: number }>;

  if (rooms.length !== uniqueRoomIds.length) {
    throw new HttpError(400, 'One or more selected rooms do not belong to the selected property');
  }

  const allowSameDayTurnover = resolveAllowSameDayTurnover(db, property);
  const conflicts: Array<{ roomId: string; roomNumber: string; reason: string; bookingCode?: string }> = [];

  for (const r of rooms) {
    if (r.status !== 'AVAILABLE') {
      conflicts.push({
        roomId: r.id,
        roomNumber: r.room_number,
        reason: `Room ${r.room_number} is currently marked ${r.status}`,
      });
    }
  }

  // Check property-level and room-level blocked dates (inclusive range vs stay nights)
  const lastNight = eachNightYmd(params.checkInDate, params.checkOutDate).slice(-1)[0];
  const propertyBlocks = db
    .prepare(
      `SELECT * FROM blocked_dates
       WHERE target_type = 'PROPERTY' AND property_id = ?
         AND start_date <= ? AND end_date >= ?`
    )
    .all(params.propertyId, lastNight, params.checkInDate) as Array<{ reason: string; start_date: string; end_date: string }>;

  if (propertyBlocks.length > 0) {
    for (const r of rooms) {
      conflicts.push({
        roomId: r.id,
        roomNumber: r.room_number,
        reason: `Property blocked (${propertyBlocks[0].start_date} to ${propertyBlocks[0].end_date}): ${propertyBlocks[0].reason}`,
      });
    }
  }

  const roomBlocks = db
    .prepare(
      `SELECT * FROM blocked_dates
       WHERE target_type = 'ROOM' AND room_id IN (${placeholders})
         AND start_date <= ? AND end_date >= ?`
    )
    .all(...uniqueRoomIds, lastNight, params.checkInDate) as Array<{
    room_id: string;
    reason: string;
    start_date: string;
    end_date: string;
  }>;

  for (const blk of roomBlocks) {
    const roomObj = rooms.find((r) => r.id === blk.room_id);
    conflicts.push({
      roomId: blk.room_id,
      roomNumber: roomObj?.room_number || blk.room_id,
      reason: `Room blocked (${blk.start_date} to ${blk.end_date}): ${blk.reason}`,
    });
  }

  // Check existing active bookings on this property
  const existingBookings = db
    .prepare(
      `SELECT hb.id, hb.booking_code, hb.check_in_date, hb.check_out_date, hb.booking_status,
              hbr.room_id, hbr.room_number, rc.is_entire_property
       FROM homestay_bookings hb
       JOIN homestay_booking_rooms hbr ON hbr.homestay_booking_id = hb.id
       JOIN rooms r ON r.id = hbr.room_id
       JOIN room_categories rc ON rc.id = r.category_id
       WHERE hb.property_id = ?
         AND hb.booking_status NOT IN ('CANCELLED', 'NO_SHOW')
         ${params.excludeBookingId ? 'AND hb.id != ?' : ''}`
    )
    .all(...(params.excludeBookingId ? [params.propertyId, params.excludeBookingId] : [params.propertyId])) as Array<{
    id: string;
    booking_code: string;
    check_in_date: string;
    check_out_date: string;
    booking_status: string;
    room_id: string;
    room_number: string;
    is_entire_property: number;
  }>;

  const requestingEntireProperty = rooms.some((r) => r.is_entire_property === 1);

  for (const eb of existingBookings) {
    const overlaps = datesOverlapWithTurnover(
      params.checkInDate,
      params.checkOutDate,
      eb.check_in_date,
      eb.check_out_date,
      allowSameDayTurnover
    );
    if (!overlaps) continue;

    if (requestingEntireProperty) {
      const entireRoom = rooms.find((r) => r.is_entire_property === 1)!;
      conflicts.push({
        roomId: entireRoom.id,
        roomNumber: entireRoom.room_number,
        bookingCode: eb.booking_code,
        reason: `Entire property unavailable: Room ${eb.room_number} reserved by ${eb.booking_code} (${eb.check_in_date} to ${eb.check_out_date})`,
      });
    } else if (eb.is_entire_property === 1) {
      for (const r of rooms) {
        conflicts.push({
          roomId: r.id,
          roomNumber: r.room_number,
          bookingCode: eb.booking_code,
          reason: `Entire property reserved by ${eb.booking_code} (${eb.check_in_date} to ${eb.check_out_date})`,
        });
      }
    } else if (uniqueRoomIds.includes(eb.room_id)) {
      conflicts.push({
        roomId: eb.room_id,
        roomNumber: eb.room_number,
        bookingCode: eb.booking_code,
        reason: `Room ${eb.room_number} already booked by ${eb.booking_code} (${eb.check_in_date} to ${eb.check_out_date})`,
      });
    }
  }

  return {
    available: conflicts.length === 0,
    conflicts,
    property,
    rooms,
    allowSameDayTurnover,
  };
}

export function calculateHomestayQuote(
  db: DatabaseSync,
  params: {
    propertyId: string;
    roomIds: string[];
    checkInDate: string;
    checkOutDate: string;
    additionalGuests?: number;
    extraCharges?: Array<{ label: string; amount: number }>;
    discountAmount?: number;
  }
) {
  const nightsCount = diffDaysYmd(params.checkInDate, params.checkOutDate);
  if (nightsCount < 1) {
    throw new HttpError(400, 'Check-out date must be after check-in date');
  }

  const property = db
    .prepare('SELECT * FROM properties WHERE id = ?')
    .get(params.propertyId) as unknown as PropertyRow | undefined;
  if (!property) throw new HttpError(404, 'Property not found');

  const uniqueRoomIds = Array.from(new Set(params.roomIds));
  if (!uniqueRoomIds.length) throw new HttpError(400, 'Select at least one room');

  const placeholders = uniqueRoomIds.map(() => '?').join(',');
  const rooms = db
    .prepare(`SELECT * FROM rooms WHERE property_id = ? AND id IN (${placeholders})`)
    .all(params.propertyId, ...uniqueRoomIds) as unknown as RoomRow[];

  if (rooms.length !== uniqueRoomIds.length) {
    throw new HttpError(400, 'Invalid rooms selected');
  }

  const settings = getSystemSettings(db);
  const weekendDays = settings.homestayPolicy.weekendDays || [5, 6];
  let seasonalRules: SeasonalPricingRule[] = [];
  try {
    seasonalRules = JSON.parse(property.seasonal_pricing_json || '[]');
  } catch {
    seasonalRules = [];
  }

  const nights = eachNightYmd(params.checkInDate, params.checkOutDate);

  const weekendRatio =
    property.base_price > 0 && property.weekend_price > 0
      ? property.weekend_price / property.base_price
      : 1;

  let roomSubtotal = 0;
  const perRoomBreakdown = rooms.map((room) => {
    let roomTotal = 0;
    const nightlyRates: Array<{ date: string; rate: number; tag: string }> = [];

    for (const nightDate of nights) {
      const dow = getDayOfWeekYmd(nightDate);
      const isWeekend = weekendDays.includes(dow);
      let rate = room.price_per_night;
      let tag = 'Base';

      if (isWeekend) {
        if (room.weekend_price_per_night && room.weekend_price_per_night > 0) {
          rate = room.weekend_price_per_night;
          tag = 'Weekend';
        } else if (weekendRatio !== 1) {
          rate = roundMoney(room.price_per_night * weekendRatio);
          tag = 'Weekend';
        }
      }

      const season = seasonalRules.find(
        (s) => s.startDate <= nightDate && s.endDate >= nightDate
      );
      if (season) {
        if (season.mode === 'MULTIPLIER' && season.value > 0) {
          rate = roundMoney(rate * season.value);
          tag = `${season.name} (×${season.value})`;
        } else if (season.mode === 'FIXED' && season.value > 0) {
          // If property base price exists, scale proportionally for room, else use fixed value
          if (property.base_price > 0) {
            rate = roundMoney((room.price_per_night / property.base_price) * season.value);
          } else {
            rate = roundMoney(season.value);
          }
          tag = season.name;
        }
      }

      roomTotal = roundMoney(roomTotal + rate);
      nightlyRates.push({ date: nightDate, rate, tag });
    }

    roomSubtotal = roundMoney(roomSubtotal + roomTotal);
    return {
      roomId: room.id,
      roomNumber: room.room_number,
      categoryName: room.category_name,
      avgNightlyRate: roundMoney(roomTotal / nightsCount),
      subtotal: roomTotal,
      additionalGuestChargePerNight: room.additional_guest_charge,
      nightlyRates,
    };
  });

  const additionalGuests = Math.max(0, Math.floor(params.additionalGuests ?? 0));
  const avgExtraGuestChargePerNight =
    rooms.length > 0
      ? Math.max(...rooms.map((r) => r.additional_guest_charge || 0))
      : 0;
  const additionalGuestTotal = roundMoney(additionalGuests * avgExtraGuestChargePerNight * nightsCount);

  const extraCharges = (params.extraCharges || [])
    .filter((c) => c.label.trim() && Number(c.amount) > 0)
    .map((c) => ({ label: c.label.trim(), amount: roundMoney(c.amount) }));
  const extraChargesTotal = roundMoney(extraCharges.reduce((acc, c) => acc + c.amount, 0));

  const discountAmount = roundMoney(Math.max(0, params.discountAmount ?? 0));
  const preDiscountTotal = roundMoney(roomSubtotal + additionalGuestTotal + extraChargesTotal);
  const calculatedTotal = roundMoney(Math.max(0, preDiscountTotal - discountAmount));

  return {
    nights: nightsCount,
    roomSubtotal,
    additionalGuestTotal,
    extraCharges,
    extraChargesTotal,
    discountAmount,
    calculatedTotal,
    perRoomBreakdown,
  };
}
