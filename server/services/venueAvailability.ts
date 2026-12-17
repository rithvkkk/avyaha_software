import { DatabaseSync } from 'node:sqlite';
import { VenueSlot } from '../../shared/types.js';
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

export function getVenueDateAvailability(
  db: DatabaseSync,
  venueId: string,
  eventDate: string,
  excludeBookingId?: string
) {
  const settings = getSystemSettings(db);
  const slotsConfig = settings.venueSlots;

  const activeBookings = db
    .prepare(
      `SELECT id, booking_code, customer_name, event_name, slot, booking_status
       FROM venue_bookings
       WHERE venue_id = ? AND event_date = ?
         AND booking_status != 'CANCELLED'
         ${slotsConfig.releaseNoShowSlot ? "AND booking_status != 'NO_SHOW'" : ''}
         ${excludeBookingId ? 'AND id != ?' : ''}`
    )
    .all(...(excludeBookingId ? [venueId, eventDate, excludeBookingId] : [venueId, eventDate])) as Array<{
    id: string;
    booking_code: string;
    customer_name: string;
    event_name: string;
    slot: VenueSlot;
    booking_status: string;
  }>;

  const blockedRows = db
    .prepare(
      `SELECT id, slot, reason
       FROM blocked_dates
       WHERE target_type = 'VENUE' AND venue_id = ?
         AND start_date <= ? AND end_date >= ?`
    )
    .all(venueId, eventDate, eventDate) as Array<{
    id: string;
    slot: VenueSlot | null;
    reason: string;
  }>;

  const morning: SlotAvailabilityDetail = { available: true };
  const evening: SlotAvailabilityDetail = { available: true };

  for (const b of activeBookings) {
    if (b.slot === 'MORNING' || b.slot === 'FULL_DAY') {
      morning.available = false;
      morning.bookingId = b.id;
      morning.bookingCode = b.booking_code;
      morning.customerName = b.customer_name;
      morning.eventName = b.event_name;
      morning.reason =
        b.slot === 'FULL_DAY'
          ? `Blocked by Full Day booking (${b.booking_code})`
          : `Morning slot booked (${b.booking_code})`;
    }
    if (b.slot === 'EVENING' || b.slot === 'FULL_DAY') {
      evening.available = false;
      evening.bookingId = b.id;
      evening.bookingCode = b.booking_code;
      evening.customerName = b.customer_name;
      evening.eventName = b.event_name;
      evening.reason =
        b.slot === 'FULL_DAY'
          ? `Blocked by Full Day booking (${b.booking_code})`
          : `Evening slot booked (${b.booking_code})`;
    }
  }

  for (const blk of blockedRows) {
    const blkSlot = blk.slot || 'FULL_DAY';
    if ((blkSlot === 'MORNING' || blkSlot === 'FULL_DAY') && morning.available) {
      morning.available = false;
      morning.blockedReason = blk.reason;
      morning.reason = `Blocked: ${blk.reason}`;
    }
    if ((blkSlot === 'EVENING' || blkSlot === 'FULL_DAY') && evening.available) {
      evening.available = false;
      evening.blockedReason = blk.reason;
      evening.reason = `Blocked: ${blk.reason}`;
    }
  }

  const fullDayAvailable = morning.available && evening.available;
  let fullDayReason: string | undefined;
  if (!fullDayAvailable) {
    if (!morning.available && !evening.available) {
      fullDayReason = morning.bookingCode === evening.bookingCode && morning.bookingCode
        ? `Full day already booked (${morning.bookingCode})`
        : 'Both Morning and Evening slots are occupied or blocked';
    } else if (!morning.available) {
      fullDayReason = `Morning slot is unavailable (${morning.reason})`;
    } else {
      fullDayReason = `Evening slot is unavailable (${evening.reason})`;
    }
  }

  return {
    venueId,
    date: eventDate,
    morning,
    evening,
    fullDay: {
      available: fullDayAvailable,
      reason: fullDayReason,
    },
    slotsConfig,
  };
}

export function syncVenueSlotLocks(
  db: DatabaseSync,
  params: {
    bookingId: string;
    venueId: string;
    eventDate: string;
    slot: VenueSlot;
    bookingStatus: string;
    releaseNoShowSlot: boolean;
  }
): void {
  db.prepare('DELETE FROM venue_slot_locks WHERE booking_id = ?').run(params.bookingId);

  const occupiesSlot =
    params.bookingStatus === 'CONFIRMED' ||
    params.bookingStatus === 'COMPLETED' ||
    (params.bookingStatus === 'NO_SHOW' && !params.releaseNoShowSlot);

  if (!occupiesSlot) return;

  const halves: ('MORNING' | 'EVENING')[] =
    params.slot === 'FULL_DAY' ? ['MORNING', 'EVENING'] : [params.slot];

  const insertLock = db.prepare(
    'INSERT INTO venue_slot_locks (venue_id, event_date, slot_half, booking_id) VALUES (?, ?, ?, ?)'
  );
  for (const half of halves) {
    insertLock.run(params.venueId, params.eventDate, half, params.bookingId);
  }
}
