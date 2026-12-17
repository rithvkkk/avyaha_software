import { HomestayBookingStatus, PermissionKey, VenueBookingStatus, VenueBookingType, VenueSlot } from '../../shared/types.js';
import { Db, Row } from '../db/connection.js';
import { maskEmail, maskPhone } from '../utils/crypto.js';
import { todayYmd } from '../utils/dates.js';
import { HttpError } from '../utils/http.js';
import { fileUrl } from '../utils/uploads.js';
import { bookingFinancials } from './finance.js';
import { withNames } from './lookups.js';
import { listBookingPayments } from './payments.js';

type Permissions = Record<PermissionKey, boolean>;

/** Past dates are usually typing mistakes; the app asks the user to confirm before saving one. */
export function assertNotPast(date: string, allowPastDate: boolean | undefined): void {
  if (date < todayYmd() && !allowPastDate) {
    throw new HttpError(400, 'This date is in the past. Confirm that you want to save an old booking.', 'PAST_DATE');
  }
}

function contactDetails(phone: string, alternate: string | null, b: Row, p: Permissions) {
  const show = p.viewCustomerContact;
  return {
    phone: show ? phone : maskPhone(phone),
    alternate: show ? alternate : maskPhone(alternate) || null,
    email: show ? b.email : maskEmail(b.email) || null,
    address: show ? b.address : b.address ? 'Protected' : null,
  };
}

function commonFields(b: Row) {
  return {
    id: b.id as string,
    bookingCode: b.booking_code as string,
    customerId: b.customer_id as string,
    customerName: b.customer_name as string,
    ...bookingFinancials(b),
    gstRate: Number(b.gst_rate || 0),
    paymentDueDate: b.payment_due_date,
    cancellationFee: Number(b.cancellation_fee || 0),
    cancellationReason: b.cancellation_reason,
    cancelledAt: b.cancelled_at,
    createdByName: b.created_by_name,
    updatedByName: b.updated_by_name,
    cancelledByName: b.cancelled_by_name,
    createdAt: b.created_at,
    updatedAt: b.updated_at,
  };
}

/** Payment history needs its own permission; balances stay visible so front-desk staff can collect them. */
const paymentsFor = (db: Db, bookingId: string, p: Permissions) =>
  p.viewPayments || p.managePayments ? listBookingPayments(db, bookingId) : Promise.resolve([]);

export function presentVenueBooking(b: Row, p: Permissions, payments: Row[] = []) {
  const contact = contactDetails(b.primary_phone, b.alternate_phone, b, p);
  return {
    ...commonFields(b),
    venueId: b.venue_id as string,
    venueName: b.venue_name ?? '',
    primaryPhone: contact.phone,
    alternatePhone: contact.alternate,
    email: contact.email,
    address: contact.address,
    eventName: b.event_name,
    eventType: b.event_type,
    eventDate: b.event_date,
    bookingType: b.booking_type as VenueBookingType,
    slot: b.slot as VenueSlot,
    startTime: b.start_time,
    endTime: b.end_time,
    guestCount: b.guest_count,
    specialInstructions: b.special_instructions,
    internalNotes: b.internal_notes,
    bookingStatus: b.booking_status as VenueBookingStatus,
    documents: ((b.documents ?? []) as Row[]).map(presentDocument),
    payments,
  };
}

export const presentDocument = (d: Row) => ({
  id: d.id,
  originalName: d.original_name,
  url: fileUrl(d.id),
  mimeType: d.mime_type,
  sizeBytes: d.size_bytes,
  createdAt: d.created_at,
});

export function presentHomestayBooking(b: Row, p: Permissions, payments: Row[] = []) {
  const contact = contactDetails(b.mobile_number, b.alternate_number, b, p);
  const fin = commonFields(b);
  return {
    ...fin,
    propertyId: b.property_id as string,
    propertyName: b.property_name ?? '',
    mobileNumber: contact.phone,
    alternateNumber: contact.alternate,
    email: contact.email,
    address: contact.address,
    checkInDate: b.check_in_date,
    checkOutDate: b.check_out_date,
    nights: b.nights,
    adults: b.adults,
    children: b.children,
    additionalGuests: b.additional_guests,
    specialRequests: b.special_requests,
    roomSubtotal: b.room_subtotal,
    additionalGuestTotal: b.additional_guest_total,
    extraCharges: b.extra_charges ?? [],
    extraChargesTotal: b.extra_charges_total,
    discountAmount: b.discount_amount,
    discountReason: b.discount_reason,
    calculatedTotal: b.calculated_total,
    agreedPrice: fin.agreedAmount,
    bookingNotes: b.booking_notes,
    bookingStatus: b.booking_status as HomestayBookingStatus,
    actualCheckInAt: b.actual_check_in_at,
    actualCheckOutAt: b.actual_check_out_at,
    rooms: (b.rooms as Row[]).map((r) => ({
      roomId: r.room_id,
      roomNumber: r.room_number,
      categoryName: r.category_name,
      nightlyRate: r.nightly_rate,
      subtotal: r.subtotal,
    })),
    payments,
  };
}

export async function venueBookingDetail(db: Db, id: string, p: Permissions) {
  const found = await db.venue_bookings.get(id);
  if (!found) throw new HttpError(404, 'Venue booking not found');
  const [[booking], payments] = await Promise.all([withNames(db, [found]), paymentsFor(db, id, p)]);
  return presentVenueBooking(booking, p, payments);
}

export async function homestayBookingDetail(db: Db, id: string, p: Permissions) {
  const found = await db.homestay_bookings.get(id);
  if (!found) throw new HttpError(404, 'Homestay booking not found');
  const [[booking], payments] = await Promise.all([withNames(db, [found]), paymentsFor(db, id, p)]);
  return presentHomestayBooking(booking, p, payments);
}
