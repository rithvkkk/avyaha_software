import { Router } from 'express';
import { getDb } from '../db/connection.js';
import { authenticateSession } from '../middleware/auth.js';
import { computeBookingFinancials, getPaymentTotalsForBooking } from '../services/finance.js';
import { maskPhone } from '../utils/crypto.js';

export const bookingsRouter = Router();
bookingsRouter.use(authenticateSession);

bookingsRouter.get('/', (req, res) => {
  const db = getDb();
  const category = String(req.query.category || 'ALL').toUpperCase();
  const status = String(req.query.status || '').toUpperCase();
  const paymentStatus = String(req.query.paymentStatus || '').toUpperCase();
  const startDate = req.query.startDate ? String(req.query.startDate) : '';
  const endDate = req.query.endDate ? String(req.query.endDate) : '';
  const search = String(req.query.search || '').trim().toLowerCase();
  const canViewContact = req.user!.permissions.viewCustomerContact;

  const combined: Array<Record<string, unknown>> = [];

  if (category === 'ALL' || category === 'VENUE') {
    const vbs = db
      .prepare(
        `SELECT vb.*, v.name as venue_name
         FROM venue_bookings vb
         JOIN venues v ON v.id = vb.venue_id
         WHERE (? = '' OR vb.event_date >= ?)
           AND (? = '' OR vb.event_date <= ?)
         ORDER BY vb.event_date DESC, vb.created_at DESC`
      )
      .all(startDate, startDate, endDate, endDate) as Array<Record<string, unknown>>;

    for (const vb of vbs) {
      if (status && String(vb.booking_status) !== status) continue;
      const totals = getPaymentTotalsForBooking(db, 'VENUE', String(vb.id));
      const fin = computeBookingFinancials({
        agreedAmount: Number(vb.agreed_amount),
        bookingStatus: String(vb.booking_status),
        cancellationFee: Number(vb.cancellation_fee || 0),
        totalPaid: totals.totalPaid,
        totalRefunded: totals.totalRefunded,
      });
      if (paymentStatus && fin.paymentStatus !== paymentStatus) continue;

      if (search) {
        const hay = [
          vb.booking_code,
          vb.customer_name,
          vb.primary_phone,
          vb.venue_name,
          vb.event_name,
          vb.event_type,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(search)) continue;
      }

      combined.push({
        id: vb.id,
        bookingCode: vb.booking_code,
        category: 'VENUE',
        assetName: vb.venue_name,
        title: `${vb.event_name} (${vb.event_type})`,
        customerId: vb.customer_id,
        customerName: vb.customer_name,
        phone: canViewContact ? vb.primary_phone : maskPhone(String(vb.primary_phone)),
        primaryDate: vb.event_date,
        endDate: vb.event_date,
        slotOrNights: vb.slot === 'FULL_DAY' ? 'Full Day' : vb.slot === 'MORNING' ? 'Morning Half-Day' : 'Evening Half-Day',
        bookingStatus: vb.booking_status,
        paymentStatus: fin.paymentStatus,
        agreedAmount: fin.agreedAmount,
        effectiveRevenue: fin.effectiveRevenue,
        netPaid: fin.netPaid,
        balanceDue: fin.balanceDue,
        createdAt: vb.created_at,
      });
    }
  }

  if (category === 'ALL' || category === 'HOMESTAY') {
    const hbs = db
      .prepare(
        `SELECT hb.*, p.name as property_name
         FROM homestay_bookings hb
         JOIN properties p ON p.id = hb.property_id
         WHERE (? = '' OR hb.check_out_date >= ?)
           AND (? = '' OR hb.check_in_date <= ?)
         ORDER BY hb.check_in_date DESC, hb.created_at DESC`
      )
      .all(startDate, startDate, endDate, endDate) as Array<Record<string, unknown>>;

    for (const hb of hbs) {
      if (status && String(hb.booking_status) !== status) continue;
      const rooms = db
        .prepare('SELECT room_number FROM homestay_booking_rooms WHERE homestay_booking_id = ?')
        .all(String(hb.id)) as Array<{ room_number: string }>;
      const roomsStr = rooms.map((r) => r.room_number).join(', ');

      const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', String(hb.id));
      const fin = computeBookingFinancials({
        agreedAmount: Number(hb.agreed_price),
        bookingStatus: String(hb.booking_status),
        cancellationFee: Number(hb.cancellation_fee || 0),
        totalPaid: totals.totalPaid,
        totalRefunded: totals.totalRefunded,
      });
      if (paymentStatus && fin.paymentStatus !== paymentStatus) continue;

      if (search) {
        const hay = [
          hb.booking_code,
          hb.customer_name,
          hb.mobile_number,
          hb.property_name,
          roomsStr,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(search)) continue;
      }

      combined.push({
        id: hb.id,
        bookingCode: hb.booking_code,
        category: 'HOMESTAY',
        assetName: hb.property_name,
        title: `Rooms: ${roomsStr || 'Assigned'}`,
        customerId: hb.customer_id,
        customerName: hb.customer_name,
        phone: canViewContact ? hb.mobile_number : maskPhone(String(hb.mobile_number)),
        primaryDate: hb.check_in_date,
        endDate: hb.check_out_date,
        slotOrNights: `${hb.nights} Night${Number(hb.nights) > 1 ? 's' : ''}`,
        bookingStatus: hb.booking_status,
        paymentStatus: fin.paymentStatus,
        agreedAmount: fin.agreedAmount,
        effectiveRevenue: fin.effectiveRevenue,
        netPaid: fin.netPaid,
        balanceDue: fin.balanceDue,
        createdAt: hb.created_at,
      });
    }
  }

  combined.sort((a, b) => String(b.primaryDate).localeCompare(String(a.primaryDate)));
  res.json({ bookings: combined });
});
