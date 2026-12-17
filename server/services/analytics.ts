import { EXPENSE_CATEGORY_LABELS, ExpenseCategory, PermissionKey } from '../../shared/types.js';
import { dateRange, Db, Row } from '../db/connection.js';
import { addDaysYmd, eachDateInclusiveYmd, todayYmd } from '../utils/dates.js';
import { FINANCIAL_FIELDS } from './customers.js';
import { bookingFinancials, roundMoney, sumMoney } from './finance.js';
import { ROOM_HOLDING } from './homestayAvailability.js';
import { withNames } from './lookups.js';
import { getSystemSettings } from './settings.js';
import { getVenueDateAvailability } from './venueAvailability.js';

export interface Range {
  startDate: string;
  endDate: string;
  label: string;
}

const revenueOf = (bookings: Row[]) => sumMoney(bookings, (b) => bookingFinancials(b).effectiveRevenue);
const notCancelled = (b: Row) => b.booking_status !== 'CANCELLED';

export async function sumExpenses(db: Db, filter: Row): Promise<number> {
  const [row] = await db.expenses.aggregate([
    { $match: filter },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]);
  return roundMoney(row?.total ?? 0);
}

/** Bookings where the customer may still owe money. */
export async function bookingsWithBalance(db: Db) {
  const unpaid = (priceField: string) => ({
    $expr: { $lt: [{ $subtract: ['$total_paid', '$total_refunded'] }, `$${priceField}`] },
  });
  const [venue, homestay] = await Promise.all([
    db.venue_bookings.many(unpaid('agreed_amount'), { sort: { event_date: 1 } }),
    db.homestay_bookings.many(unpaid('agreed_price'), { sort: { check_in_date: 1 } }),
  ]);
  const owing = (b: Row) => bookingFinancials(b).balanceDue > 0;
  return { venue: venue.filter(owing), homestay: homestay.filter(owing) };
}

// ---------------------------------------------------------------------------
// Homestay occupancy
// ---------------------------------------------------------------------------

/**
 * "Entire Property" is a way to sell all the rooms together, not an extra room, so it is only
 * counted when a property has no individual rooms of its own.
 */
export function countableRooms(rooms: Row[]): Row[] {
  const withRooms = new Set(rooms.filter((r) => !r.is_entire_property).map((r) => r.property_id));
  return rooms.filter((r) => !r.is_entire_property || !withRooms.has(r.property_id));
}

export function isRoomOccupied(room: Row, date: string, bookings: Row[]): boolean {
  return bookings.some(
    (b) =>
      b.property_id === room.property_id &&
      b.check_in_date <= date &&
      b.check_out_date > date &&
      (b.rooms as Row[]).some((r) => r.room_id === room.id || r.is_entire_property)
  );
}

export async function staysBetween(db: Db, startDate: string, endDate: string): Promise<Row[]> {
  return db.homestay_bookings.many({
    booking_status: ROOM_HOLDING,
    check_in_date: { $lte: endDate },
    check_out_date: { $gte: startDate },
  });
}

export async function activeCountableRooms(db: Db, propertyId = ''): Promise<Row[]> {
  const properties = await db.properties.many(
    { status: 'ACTIVE', ...(propertyId ? { _id: propertyId } : {}) },
    { project: { name: 1 } }
  );
  const rooms = await db.rooms.many({
    property_id: { $in: properties.map((p) => p.id) },
    status: { $ne: 'INACTIVE' },
  });
  return countableRooms(rooms);
}

/** Room counts for one day, used by the main and the homestay dashboards. */
export async function roomSnapshot(db: Db, date: string, propertyId = '') {
  const [rooms, stays, blocks] = await Promise.all([
    activeCountableRooms(db, propertyId),
    staysBetween(db, date, date),
    db.blocked_dates.many({
      target_type: { $in: ['PROPERTY', 'ROOM'] },
      start_date: { $lte: date },
      end_date: { $gte: date },
    }),
  ]);
  let occupied = 0;
  let available = 0;
  for (const room of rooms) {
    const blocked = blocks.some((b) =>
      b.target_type === 'PROPERTY' ? b.property_id === room.property_id : b.room_id === room.id
    );
    if (isRoomOccupied(room, date, stays)) occupied++;
    else if (room.status === 'AVAILABLE' && !blocked) available++;
  }
  return { total: rooms.length, occupied, available };
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function lastMonths(endYm: string, count: number) {
  const [y, m] = endYm.split('-').map(Number);
  return Array.from({ length: count }, (_, i) => {
    const first = new Date(Date.UTC(y, m - count + i, 1));
    return {
      month: first.toISOString().slice(0, 7),
      label: first.toLocaleString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' }),
    };
  });
}

async function buildMonthlySeries(db: Db, endYm: string) {
  const months = lastMonths(endYm, 6);
  const range = dateRange(`${months[0].month}-01`, `${months.at(-1)!.month}-31`);
  const [venue, homestay, expenses] = await Promise.all([
    db.venue_bookings.many({ event_date: range }, { project: { ...FINANCIAL_FIELDS, event_date: 1 } }),
    db.homestay_bookings.many({ check_in_date: range }, { project: { ...FINANCIAL_FIELDS, check_in_date: 1 } }),
    db.expenses.many({ expense_date: range }, { project: { amount: 1, expense_date: 1 } }),
  ]);
  return months.map(({ month, label }) => {
    const v = venue.filter((b) => b.event_date.startsWith(month));
    const h = homestay.filter((b) => b.check_in_date.startsWith(month));
    const venueRevenue = revenueOf(v);
    const homestayRevenue = revenueOf(h);
    const totalRevenue = roundMoney(venueRevenue + homestayRevenue);
    const spent = sumMoney(expenses.filter((e) => e.expense_date.startsWith(month)), (e) => e.amount);
    return {
      month,
      label,
      venueRevenue,
      homestayRevenue,
      totalRevenue,
      expenses: spent,
      netProfit: roundMoney(totalRevenue - spent),
      bookingsCount: v.filter(notCancelled).length + h.filter(notCancelled).length,
    };
  });
}

async function buildOccupancyTrend(db: Db, today: string, activeVenues: number) {
  const start = addDaysYmd(today, -13);
  const [rooms, stays, events] = await Promise.all([
    activeCountableRooms(db),
    staysBetween(db, start, today),
    db.venue_bookings.many({ event_date: dateRange(start, today), booking_status: { $nin: ['CANCELLED', 'NO_SHOW'] } }),
  ]);
  const pct = (used: number, total: number) => (total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0);
  return eachDateInclusiveYmd(start, today).map((d) => ({
    date: d,
    label: d.slice(5),
    homestayOccupancyPct: pct(rooms.filter((r) => isRoomOccupied(r, d, stays)).length, rooms.length),
    venueOccupancyPct: pct(
      events.filter((e) => e.event_date === d).reduce((n, e) => n + (e.slot === 'FULL_DAY' ? 2 : 1), 0),
      activeVenues * 2
    ),
  }));
}

/** Payments that are overdue or due within a week, for follow-up calls and WhatsApp reminders. */
async function buildPaymentReminders(db: Db, today: string, canViewContact: boolean) {
  const { venue, homestay } = await bookingsWithBalance(db);
  const limit = addDaysYmd(today, 7);
  const rows = await withNames(db, [...venue, ...homestay]);
  return rows
    .map((b) => {
      const isVenue = Boolean(b.event_date);
      return {
        bookingId: b.id,
        bookingCode: b.booking_code,
        category: isVenue ? 'VENUE' : 'HOMESTAY',
        customerName: b.customer_name,
        assetName: b.venue_name ?? b.property_name,
        date: b.event_date ?? b.check_in_date,
        dueDate: b.payment_due_date || b.event_date || b.check_in_date,
        balanceDue: bookingFinancials(b).balanceDue,
        phone: canViewContact ? (b.primary_phone ?? b.mobile_number) : null,
      };
    })
    .filter((r) => r.dueDate <= limit)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .slice(0, 25)
    .map((r) => ({ ...r, overdue: r.dueDate < today }));
}

export async function getDashboardAnalytics(db: Db, range: Range, permissions: Record<PermissionKey, boolean>) {
  const today = todayYmd();
  const within = dateRange(range.startDate, range.endDate);
  const activeVenues = await db.venues.many({ is_active: 1 }, { sort: { name: 1 } });

  const [availability, todaysEvents, upcoming, checkIns, checkOuts, rooms, venueInRange, homestayInRange] =
    await Promise.all([
      Promise.all(activeVenues.map((v) => getVenueDateAvailability(db, v.id, today))),
      db.venue_bookings.many({ event_date: today, booking_status: { $ne: 'CANCELLED' } }, { sort: { created_at: -1 } }),
      db.venue_bookings.many(
        { event_date: { $gte: today }, booking_status: 'CONFIRMED' },
        { sort: { event_date: 1 }, limit: 10 }
      ),
      db.homestay_bookings.many({ check_in_date: today, booking_status: ROOM_HOLDING }, { sort: { created_at: -1 } }),
      db.homestay_bookings.many({ check_out_date: today, booking_status: ROOM_HOLDING }, { sort: { created_at: -1 } }),
      roomSnapshot(db, today),
      db.venue_bookings.many({ event_date: within }, { project: { ...FINANCIAL_FIELDS, booking_type: 1 } }),
      db.homestay_bookings.many({ check_in_date: within }, { project: FINANCIAL_FIELDS }),
    ]);

  const activeVenueBookings = venueInRange.filter(notCancelled);
  const homestayBookingsCount = homestayInRange.filter(notCancelled).length;
  const occupancyTrend = await buildOccupancyTrend(db, today, activeVenues.length);

  // Bookings carry prices, so each list is cut down to what the dashboard actually shows.
  const eventCard = (b: Row) => ({
    id: b.id,
    booking_code: b.booking_code,
    customer_name: b.customer_name,
    event_name: b.event_name,
    event_type: b.event_type,
    event_date: b.event_date,
    slot: b.slot,
    booking_type: b.booking_type,
    guest_count: b.guest_count,
    booking_status: b.booking_status,
    venue_name: b.venue_name,
  });
  const stayCard = (b: Row) => ({
    id: b.id,
    booking_code: b.booking_code,
    customer_name: b.customer_name,
    check_in_date: b.check_in_date,
    check_out_date: b.check_out_date,
    nights: b.nights,
    booking_status: b.booking_status,
    property_name: b.property_name,
  });

  const canSeeMoney = permissions.viewPayments;
  const canSeeProfit = permissions.viewProfitability;
  const venueRevenue = revenueOf(venueInRange);
  const homestayRevenue = revenueOf(homestayInRange);
  const totalRevenue = roundMoney(venueRevenue + homestayRevenue);

  let money = {};
  let reminders: Awaited<ReturnType<typeof buildPaymentReminders>> = [];
  if (canSeeMoney) {
    const [payments, owing, due] = await Promise.all([
      db.payments.many(
        { payment_date: within, is_voided: false },
        { project: { amount: 1, entry_type: 1 } }
      ),
      bookingsWithBalance(db),
      buildPaymentReminders(db, today, permissions.viewCustomerContact),
    ]);
    reminders = due;
    money = {
      venueRevenue,
      homestayRevenue,
      totalRevenue,
      paymentsCollected: sumMoney(payments, (p) => (p.entry_type === 'REFUND' ? -p.amount : p.amount)),
      outstandingPayments: sumMoney([...owing.venue, ...owing.homestay], (b) => bookingFinancials(b).balanceDue),
    };
  }

  let profit = {};
  let monthlySeries: Awaited<ReturnType<typeof buildMonthlySeries>> = [];
  let expenseBreakdown: Array<{ category: string; label: string; total: number }> = [];
  if (canSeeProfit) {
    const [totalExpenses, series, byCategory] = await Promise.all([
      sumExpenses(db, { expense_date: within }),
      buildMonthlySeries(db, range.endDate.slice(0, 7)),
      db.expenses.aggregate([
        { $match: { expense_date: within } },
        { $group: { _id: '$category', total: { $sum: '$amount' } } },
        { $sort: { total: -1 } },
      ]),
    ]);
    monthlySeries = series;
    expenseBreakdown = byCategory.map((r) => ({
      category: r.id,
      label: EXPENSE_CATEGORY_LABELS[r.id as ExpenseCategory] || r.id,
      total: roundMoney(r.total),
    }));
    profit = { totalExpenses, netProfit: roundMoney(totalRevenue - totalExpenses) };
  }

  return {
    today,
    range,
    kpis: {
      todaysBookingsCount: todaysEvents.length + checkIns.length,
      todaysVenueEventsCount: todaysEvents.length,
      todaysCheckInsCount: checkIns.length,
      todaysCheckOutsCount: checkOuts.length,
      availableVenueSlotsToday: availability.reduce(
        (n, a) => n + Number(a.morning.available) + Number(a.evening.available),
        0
      ),
      totalVenueSlotsToday: activeVenues.length * 2,
      fullDayBookingsCount: activeVenueBookings.filter((b) => b.booking_type === 'FULL_DAY').length,
      availableHomestayRoomsToday: rooms.available,
      occupiedHomestayRoomsToday: rooms.occupied,
      totalHomestayRooms: rooms.total,
      totalBookings: activeVenueBookings.length + homestayBookingsCount,
      venueBookingsCount: activeVenueBookings.length,
      homestayBookingsCount,
      ...money,
      ...profit,
    },
    lists: {
      todaysVenueBookings: (await withNames(db, todaysEvents)).map(eventCard),
      upcomingEvents: (await withNames(db, upcoming)).map(eventCard),
      todaysCheckIns: (await withNames(db, checkIns)).map(stayCard),
      todaysCheckOuts: (await withNames(db, checkOuts)).map(stayCard),
      paymentReminders: reminders,
      venueSlotsTodayDetails: activeVenues.map((v, i) => ({
        venueId: v.id,
        venueName: v.name,
        morningAvailable: availability[i].morning.available,
        eveningAvailable: availability[i].evening.available,
        fullDayAvailable: availability[i].fullDay.available,
        morningReason: availability[i].morning.reason,
        eveningReason: availability[i].evening.reason,
      })),
    },
    charts: {
      monthlySeries,
      venueVsHomestay: canSeeMoney
        ? {
            venueRevenue,
            homestayRevenue,
            venueBookingsCount: activeVenueBookings.length,
            homestayBookingsCount,
          }
        : null,
      occupancyTrend,
      expenseBreakdown,
    },
  };
}

// ---------------------------------------------------------------------------
// Profitability
// ---------------------------------------------------------------------------

export async function getProfitabilityAnalytics(db: Db, range: Range) {
  const within = dateRange(range.startDate, range.endDate);
  const [venueRaw, homestayRaw, expenses, properties, allRooms] = await Promise.all([
    db.venue_bookings.many({ event_date: within }, { sort: { event_date: -1 } }),
    db.homestay_bookings.many({ check_in_date: within }, { sort: { check_in_date: -1 } }),
    db.expenses.many({ expense_date: within }),
    db.properties.many({}, { sort: { name: 1 } }),
    db.rooms.many(),
  ]);
  const [venueBookings, homestayBookings, linked] = await Promise.all([
    withNames(db, venueRaw),
    withNames(db, homestayRaw),
    // A booking's own costs count towards its margin even when paid in another period.
    db.expenses.many({
      $or: [
        { venue_booking_id: { $in: venueRaw.map((b) => b.id) } },
        { homestay_booking_id: { $in: homestayRaw.map((b) => b.id) } },
      ],
    }),
  ]);
  const directBy = Map.groupBy(linked, (e) => e.venue_booking_id ?? e.homestay_booking_id);

  const financialRow = (b: Row) => {
    const fin = bookingFinancials(b);
    const directExpense = sumMoney(directBy.get(b.id) ?? [], (e) => e.amount);
    return {
      id: b.id,
      bookingCode: b.booking_code,
      customerName: b.customer_name,
      bookingStatus: b.booking_status,
      effectiveRevenue: fin.effectiveRevenue,
      netPaid: fin.netPaid,
      directExpense,
      netMargin: roundMoney(fin.effectiveRevenue - directExpense),
    };
  };
  const venueRows = venueBookings.map((b) => ({
    ...financialRow(b),
    venueName: b.venue_name,
    eventName: b.event_name,
    eventDate: b.event_date,
    slot: b.slot,
  }));
  const homestayRows = homestayBookings.map((b) => ({
    ...financialRow(b),
    propertyId: b.property_id,
    propertyName: b.property_name,
    checkInDate: b.check_in_date,
    checkOutDate: b.check_out_date,
    nights: b.nights,
  }));

  const expensesIn = (...scopes: string[]) => sumMoney(expenses.filter((e) => scopes.includes(e.scope)), (e) => e.amount);
  const marginPct = (profit: number, revenue: number) => (revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 : 0);
  const active = (rows: Array<{ bookingStatus: string }>) => rows.filter((r) => r.bookingStatus !== 'CANCELLED').length;
  const summarise = <T extends { effectiveRevenue: number; netPaid: number; bookingStatus: string }>(rows: T[], cost: number) => {
    const revenue = sumMoney(rows, (r) => r.effectiveRevenue);
    return {
      revenue,
      collected: sumMoney(rows, (r) => r.netPaid),
      expenses: cost,
      netProfit: roundMoney(revenue - cost),
      bookingsCount: active(rows),
      bookings: rows,
    };
  };

  const venueOperations = summarise(venueRows, expensesIn('VENUE', 'VENUE_BOOKING'));
  const homestayOperations = summarise(homestayRows, expensesIn('PROPERTY', 'HOMESTAY_BOOKING'));
  const generalExpenses = expensesIn('GENERAL');
  const totalRevenue = roundMoney(venueOperations.revenue + homestayOperations.revenue);
  const totalExpenses = roundMoney(venueOperations.expenses + homestayOperations.expenses + generalExpenses);
  const netProfit = roundMoney(totalRevenue - totalExpenses);
  const rooms = countableRooms(allRooms);

  return {
    range,
    venueOperations,
    homestayOperations,
    properties: properties.map((p) => {
      const s = summarise(
        homestayRows.filter((b) => b.propertyId === p.id),
        sumMoney(expenses.filter((e) => e.property_id === p.id), (e) => e.amount)
      );
      return {
        propertyId: p.id as string,
        propertyName: p.name as string,
        status: p.status as string,
        roomsCount: rooms.filter((r) => r.property_id === p.id).length,
        bookingsCount: s.bookingsCount,
        revenue: s.revenue,
        collected: s.collected,
        expenses: s.expenses,
        netProfit: s.netProfit,
        marginPct: marginPct(s.netProfit, s.revenue),
      };
    }),
    overall: {
      venueRevenue: venueOperations.revenue,
      homestayRevenue: homestayOperations.revenue,
      totalRevenue,
      venueExpenses: venueOperations.expenses,
      homestayExpenses: homestayOperations.expenses,
      generalExpenses,
      totalExpenses,
      netProfit,
      marginPct: marginPct(netProfit, totalRevenue),
    },
  };
}
