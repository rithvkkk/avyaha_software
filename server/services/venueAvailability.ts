import { VenueSlot } from '../../shared/types.js';
import { Db, Row } from '../db/connection.js';
import { HttpError } from '../utils/http.js';
import { getSystemSettings } from './settings.js';

export interface SlotAvailabilityDetail {
  available: boolean;
  reason?: string;
  bookingId?: string;
  bookingCode?: string;
  customerName?: string;
  eventName?: string;
  blockedReason?: string;
}

const HALVES = { MORNING: 'Morning', EVENING: 'Evening' } as const;

function slotDetail(half: keyof typeof HALVES, bookings: Row[], blocks: Row[]): SlotAvailabilityDetail {
  const booking = bookings.find((b) => b.slot === half || b.slot === 'FULL_DAY');
  if (booking) {
    return {
      available: false,
      bookingId: booking.id,
      bookingCode: booking.booking_code,
      customerName: booking.customer_name,
      eventName: booking.event_name,
      reason:
        booking.slot === 'FULL_DAY'
          ? `Blocked by Full Day booking (${booking.booking_code})`
          : `${HALVES[half]} slot booked (${booking.booking_code})`,
    };
  }
  const block = blocks.find((b) => (b.slot || 'FULL_DAY') === 'FULL_DAY' || b.slot === half);
  if (block) return { available: false, blockedReason: block.reason, reason: `Blocked: ${block.reason}` };
  return { available: true };
}

export async function getVenueDateAvailability(db: Db, venueId: string, eventDate: string, excludeBookingId?: string) {
  const { venueSlots } = await getSystemSettings(db);
  const bookings = await db.venue_bookings.many({
    venue_id: venueId,
    event_date: eventDate,
    booking_status: { $nin: venueSlots.releaseNoShowSlot ? ['CANCELLED', 'NO_SHOW'] : ['CANCELLED'] },
    ...(excludeBookingId ? { _id: { $ne: excludeBookingId } } : {}),
  });
  const blocks = await db.blocked_dates.many({
    target_type: 'VENUE',
    venue_id: venueId,
    start_date: { $lte: eventDate },
    end_date: { $gte: eventDate },
  });

  const morning = slotDetail('MORNING', bookings, blocks);
  const evening = slotDetail('EVENING', bookings, blocks);
  let fullDayReason: string | undefined;
  if (!morning.available && !evening.available) {
    fullDayReason =
      morning.bookingCode && morning.bookingCode === evening.bookingCode
        ? `Full day already booked (${morning.bookingCode})`
        : 'Both Morning and Evening slots are occupied or blocked';
  } else if (!morning.available) {
    fullDayReason = `Morning slot is unavailable (${morning.reason})`;
  } else if (!evening.available) {
    fullDayReason = `Evening slot is unavailable (${evening.reason})`;
  }

  return {
    venueId,
    date: eventDate,
    morning,
    evening,
    fullDay: { available: morning.available && evening.available, reason: fullDayReason },
    slotsConfig: venueSlots,
  };
}

/** Throws 409 when the slot is taken. Call after locking the venue inside a transaction. */
export async function assertVenueSlotFree(tx: Db, venueId: string, date: string, slot: VenueSlot, excludeBookingId?: string) {
  const a = await getVenueDateAvailability(tx, venueId, date, excludeBookingId);
  const detail = slot === 'MORNING' ? a.morning : slot === 'EVENING' ? a.evening : a.fullDay;
  if (!detail.available) throw new HttpError(409, detail.reason || 'This slot is not available');
}
