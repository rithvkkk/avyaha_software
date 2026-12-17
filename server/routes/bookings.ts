import { Router } from 'express';
import { dateRange, getDb, Row, searchFilter, where } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { bookingFinancials } from '../services/finance.js';
import { withNames } from '../services/lookups.js';
import { maskPhone } from '../utils/crypto.js';
import { q, qDate } from '../utils/http.js';

export const bookingsRouter = Router();
bookingsRouter.use(authenticateSession);

const SLOT_LABELS: Record<string, string> = {
  FULL_DAY: 'Full Day',
  MORNING: 'Morning Half-Day',
  EVENING: 'Evening Half-Day',
};

bookingsRouter.get('/', requirePermission('viewCalendar', 'manageVenueBookings', 'manageHomestayBookings'), async (req, res) => {
  const db = await getDb();
  const category = q(req, 'category').toUpperCase() || 'ALL';
  const status = q(req, 'status').toUpperCase();
  const paymentStatus = q(req, 'paymentStatus').toUpperCase();
  const start = qDate(req, 'startDate');
  const end = qDate(req, 'endDate');
  const search = q(req, 'search');
  const canViewContact = req.user!.permissions.viewCustomerContact;
  const phoneField = (name: string) => (canViewContact ? [name] : []);

  // Venue and property names live in their own collections, so match those by id.
  const byName = async (store: typeof db.venues) =>
    search ? (await store.many(searchFilter(search, ['name']), { project: { name: 1 } })).map((r) => r.id) : [];
  const matching = (fields: string[], idField: string, ids: unknown[]) =>
    search ? { $or: [...searchFilter(search, fields).$or, { [idField]: { $in: ids } }] } : {};

  const loadVenue = async () =>
    db.venue_bookings.many({
      ...where({ booking_status: status, event_date: dateRange(start, end) }),
      ...matching(
        ['booking_code', 'customer_name', 'event_name', 'event_type', ...phoneField('primary_phone')],
        'venue_id',
        await byName(db.venues)
      ),
    });
  const loadHomestay = async () =>
    db.homestay_bookings.many({
      ...where({
        booking_status: status,
        check_out_date: dateRange(start, ''),
        check_in_date: dateRange('', end),
      }),
      ...matching(
        ['booking_code', 'customer_name', 'rooms.room_number', ...phoneField('mobile_number')],
        'property_id',
        await byName(db.properties)
      ),
    });

  const [venue, homestay] = await Promise.all([
    category === 'HOMESTAY' ? [] : loadVenue(),
    category === 'VENUE' ? [] : loadHomestay(),
  ]);

  const bookings = (await withNames(db, [...venue, ...homestay]))
    .map((b) => {
      const isVenue = Boolean(b.event_date);
      const fin = bookingFinancials(b);
      const phone = b.primary_phone ?? b.mobile_number;
      return {
        id: b.id,
        bookingCode: b.booking_code,
        category: isVenue ? 'VENUE' : 'HOMESTAY',
        assetName: b.venue_name ?? b.property_name,
        title: isVenue
          ? `${b.event_name} (${b.event_type})`
          : `Rooms: ${(b.rooms as Row[]).map((r) => r.room_number).join(', ')}`,
        customerId: b.customer_id,
        customerName: b.customer_name,
        phone: canViewContact ? phone : maskPhone(phone),
        primaryDate: b.event_date ?? b.check_in_date,
        endDate: b.event_date ?? b.check_out_date,
        slotOrNights: isVenue ? SLOT_LABELS[b.slot] : `${b.nights} Night${b.nights > 1 ? 's' : ''}`,
        bookingStatus: b.booking_status,
        paymentStatus: fin.paymentStatus,
        agreedAmount: fin.agreedAmount,
        effectiveRevenue: fin.effectiveRevenue,
        netPaid: fin.netPaid,
        balanceDue: fin.balanceDue,
        createdAt: b.created_at,
      };
    })
    .filter((b) => !paymentStatus || b.paymentStatus === paymentStatus)
    .sort((a, b) => b.primaryDate.localeCompare(a.primaryDate));
  res.json({ bookings });
});
