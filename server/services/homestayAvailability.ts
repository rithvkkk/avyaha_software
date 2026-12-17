import { SystemSettings } from '../../shared/types.js';
import { Db, Row } from '../db/connection.js';
import { diffDaysYmd, eachNightYmd, getDayOfWeekYmd } from '../utils/dates.js';
import { HttpError } from '../utils/http.js';
import { roundMoney, sumMoney } from './finance.js';
import { getSystemSettings } from './settings.js';

export interface StayRequest {
  propertyId: string;
  roomIds: string[];
  checkInDate: string;
  checkOutDate: string;
  excludeBookingId?: string;
}

export interface RoomConflict {
  roomId: string;
  roomNumber: string;
  reason: string;
  bookingCode?: string;
}

/** Booking statuses that hold a room. */
export const ROOM_HOLDING = { $nin: ['CANCELLED', 'NO_SHOW'] };

export function allowsSameDayTurnover(settings: SystemSettings, property: Row): boolean {
  return property.allow_same_day_turnover ?? settings.homestayPolicy.allowSameDayTurnover;
}

export function staysOverlap(inA: string, outA: string, inB: string, outB: string, sameDayTurnover: boolean): boolean {
  return sameDayTurnover ? inA < outB && inB < outA : inA <= outB && inB <= outA;
}

function assertStayDates(checkIn: string, checkOut: string): number {
  const nights = diffDaysYmd(checkIn, checkOut);
  if (nights < 1) throw new HttpError(400, 'Check-out date must be after check-in date');
  if (nights > 365) throw new HttpError(400, 'A stay cannot be longer than 365 nights');
  return nights;
}

/** Everything that can make a property's rooms unavailable for the given dates. */
async function loadContext(db: Db, p: Omit<StayRequest, 'roomIds'>) {
  assertStayDates(p.checkInDate, p.checkOutDate);
  const property = await db.properties.get(p.propertyId);
  if (!property) throw new HttpError(404, 'Property not found');
  const settings = await getSystemSettings(db);
  const rooms = await db.rooms.many({ property_id: p.propertyId }, { sort: { room_number: 1 } });
  const lastNight = eachNightYmd(p.checkInDate, p.checkOutDate).at(-1)!;
  const blocks = await db.blocked_dates.many({
    $or: [
      { target_type: 'PROPERTY', property_id: p.propertyId },
      { target_type: 'ROOM', room_id: { $in: rooms.map((r) => r.id) } },
    ],
    start_date: { $lte: lastNight },
    end_date: { $gte: p.checkInDate },
  });
  const sameDayTurnover = allowsSameDayTurnover(settings, property);
  const nearby = await db.homestay_bookings.many({
    property_id: p.propertyId,
    booking_status: ROOM_HOLDING,
    check_in_date: { $lte: p.checkOutDate },
    check_out_date: { $gte: p.checkInDate },
    ...(p.excludeBookingId ? { _id: { $ne: p.excludeBookingId } } : {}),
  });
  const bookings = nearby.filter((b) =>
    staysOverlap(p.checkInDate, p.checkOutDate, b.check_in_date, b.check_out_date, sameDayTurnover)
  );
  return { property, rooms, blocks, bookings, sameDayTurnover };
}

function conflictsFor(room: Row, ctx: Awaited<ReturnType<typeof loadContext>>): RoomConflict[] {
  const found: RoomConflict[] = [];
  const add = (reason: string, bookingCode?: string) =>
    found.push({ roomId: room.id, roomNumber: room.room_number, reason, bookingCode });

  if (ctx.property.status !== 'ACTIVE') add(`Property "${ctx.property.name}" is currently inactive`);
  if (room.status !== 'AVAILABLE') add(`Room ${room.room_number} is currently marked ${room.status}`);

  for (const blk of ctx.blocks) {
    // Blocking one room also makes the whole property unavailable as a single unit.
    if (blk.target_type === 'PROPERTY') add(`Property blocked (${blk.start_date} to ${blk.end_date}): ${blk.reason}`);
    else if (blk.room_id === room.id || room.is_entire_property)
      add(`Room blocked (${blk.start_date} to ${blk.end_date}): ${blk.reason}`);
  }
  for (const b of ctx.bookings) {
    const stay = `${b.booking_code} (${b.check_in_date} to ${b.check_out_date})`;
    for (const booked of b.rooms as Row[]) {
      if (room.is_entire_property) add(`Entire property unavailable: Room ${booked.room_number} reserved by ${stay}`, b.booking_code);
      else if (booked.is_entire_property) add(`Entire property reserved by ${stay}`, b.booking_code);
      else if (booked.room_id === room.id) add(`Room ${room.room_number} already booked by ${stay}`, b.booking_code);
    }
  }
  return found;
}

export async function checkHomestayRoomsAvailability(db: Db, p: StayRequest) {
  const ctx = await loadContext(db, p);
  const ids = [...new Set(p.roomIds)];
  if (!ids.length) throw new HttpError(400, 'Select at least one room');
  const rooms = ctx.rooms.filter((r) => ids.includes(r.id));
  if (rooms.length !== ids.length) {
    throw new HttpError(400, 'One or more selected rooms do not belong to the selected property');
  }
  if (rooms.length > 1 && rooms.some((r) => r.is_entire_property)) {
    throw new HttpError(400, 'Select either the entire property or individual rooms, not both');
  }
  const conflicts = rooms.flatMap((r) => conflictsFor(r, ctx));
  return { available: conflicts.length === 0, conflicts, property: ctx.property, rooms };
}

/** Availability of every room in the property for the given dates. */
export async function listRoomAvailability(db: Db, p: Omit<StayRequest, 'roomIds'>) {
  const ctx = await loadContext(db, p);
  return {
    sameDayTurnover: ctx.sameDayTurnover,
    rooms: ctx.rooms.map((room) => {
      const conflicts = conflictsFor(room, ctx);
      return { room, available: conflicts.length === 0, conflictReason: conflicts[0]?.reason ?? null };
    }),
  };
}

export function assertGuestCapacity(
  property: Row,
  rooms: Row[],
  guests: { adults: number; children: number; additionalGuests: number }
): void {
  const regular = guests.adults + guests.children;
  const beds = rooms.reduce((sum, r) => sum + Number(r.capacity), 0);
  if (regular > beds) {
    throw new HttpError(
      400,
      `The selected rooms sleep ${beds}, but ${regular} guests were entered. Add a room or count the extra people as additional guests.`
    );
  }
  const total = regular + guests.additionalGuests;
  if (total > property.max_guest_capacity) {
    throw new HttpError(400, `${property.name} allows at most ${property.max_guest_capacity} guests (${total} entered)`);
  }
}

export async function calculateHomestayQuote(
  db: Db,
  p: StayRequest & {
    additionalGuests?: number;
    extraCharges?: Array<{ label: string; amount: number }>;
    discountAmount?: number;
  }
) {
  const nightsCount = assertStayDates(p.checkInDate, p.checkOutDate);
  const property = await db.properties.get(p.propertyId);
  if (!property) throw new HttpError(404, 'Property not found');
  const ids = [...new Set(p.roomIds)];
  const rooms = await db.rooms.many({ property_id: p.propertyId, _id: { $in: ids } }, { sort: { room_number: 1 } });
  if (!ids.length || rooms.length !== ids.length) throw new HttpError(400, 'Invalid rooms selected');

  const { homestayPolicy } = await getSystemSettings(db);
  const seasons = (property.seasonal_pricing ?? []) as Row[];
  const nights = eachNightYmd(p.checkInDate, p.checkOutDate);
  const weekendRatio =
    property.base_price > 0 && property.weekend_price > 0 ? property.weekend_price / property.base_price : 1;

  const rateFor = (room: Row, date: string): { date: string; rate: number; tag: string } => {
    let rate = Number(room.price_per_night);
    let tag = 'Base';
    if (homestayPolicy.weekendDays.includes(getDayOfWeekYmd(date))) {
      if (room.weekend_price_per_night > 0) {
        rate = room.weekend_price_per_night;
        tag = 'Weekend';
      } else if (weekendRatio !== 1) {
        rate = roundMoney(room.price_per_night * weekendRatio);
        tag = 'Weekend';
      }
    }
    const season = seasons.find((s) => s.startDate <= date && s.endDate >= date);
    if (season && season.value > 0) {
      if (season.mode === 'MULTIPLIER') {
        rate = roundMoney(rate * season.value);
        tag = `${season.name} (×${season.value})`;
      } else {
        // A fixed seasonal price applies to the base rate; other rooms scale in proportion.
        rate = roundMoney(property.base_price > 0 ? (room.price_per_night / property.base_price) * season.value : season.value);
        tag = season.name;
      }
    }
    return { date, rate, tag };
  };

  const perRoomBreakdown = rooms.map((room) => {
    const nightlyRates = nights.map((date) => rateFor(room, date));
    const subtotal = sumMoney(nightlyRates, (n) => n.rate);
    return {
      roomId: room.id as string,
      roomNumber: room.room_number as string,
      categoryName: room.category_name as string,
      isEntireProperty: Boolean(room.is_entire_property),
      avgNightlyRate: roundMoney(subtotal / nightsCount),
      subtotal,
      additionalGuestChargePerNight: room.additional_guest_charge,
      nightlyRates,
    };
  });

  const roomSubtotal = sumMoney(perRoomBreakdown, (r) => r.subtotal);
  const extraGuestRate = Math.max(...rooms.map((r) => Number(r.additional_guest_charge) || 0));
  const additionalGuestTotal = roundMoney((p.additionalGuests ?? 0) * extraGuestRate * nightsCount);
  const extraCharges = (p.extraCharges ?? [])
    .filter((c) => c.label.trim() && c.amount > 0)
    .map((c) => ({ label: c.label.trim(), amount: roundMoney(c.amount) }));
  const extraChargesTotal = sumMoney(extraCharges, (c) => c.amount);
  const gross = roundMoney(roomSubtotal + additionalGuestTotal + extraChargesTotal);
  const discountAmount = roundMoney(p.discountAmount ?? 0);
  if (discountAmount > gross) throw new HttpError(400, 'Discount cannot be more than the total price');

  return {
    nights: nightsCount,
    roomSubtotal,
    additionalGuestTotal,
    extraCharges,
    extraChargesTotal,
    discountAmount,
    calculatedTotal: roundMoney(gross - discountAmount),
    perRoomBreakdown,
  };
}

/** One stored row per booked room. */
export function bookedRooms(quote: Awaited<ReturnType<typeof calculateHomestayQuote>>): Row[] {
  return quote.perRoomBreakdown.map((r) => ({
    room_id: r.roomId,
    room_number: r.roomNumber,
    category_name: r.categoryName,
    is_entire_property: r.isEntireProperty,
    nightly_rate: r.avgNightlyRate,
    subtotal: r.subtotal,
  }));
}
