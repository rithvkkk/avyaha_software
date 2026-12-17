import { DatabaseSync } from 'node:sqlite';
import { EXPENSE_CATEGORY_LABELS, ExpenseCategory } from '../../shared/types.js';
import {
  addDaysYmd,
  diffDaysYmd,
  eachDateInclusiveYmd,
  todayYmd,
} from '../utils/dates.js';
import {
  computeBookingFinancials,
  getPaymentTotalsForBooking,
  roundMoney,
} from './finance.js';
import { getVenueDateAvailability } from './venueAvailability.js';

export function getDashboardAnalytics(
  db: DatabaseSync,
  range: { startDate: string; endDate: string; label: string }
) {
  const today = todayYmd();

  // 1. Active venues & today's slot availability
  const activeVenues = db
    .prepare('SELECT id, name, code FROM venues WHERE is_active = 1 ORDER BY name ASC')
    .all() as Array<{ id: string; name: string; code: string }>;

  let totalVenueSlotsToday = 0;
  let availableVenueSlotsToday = 0;
  const venueSlotsTodayDetails = activeVenues.map((v) => {
    const avail = getVenueDateAvailability(db, v.id, today);
    totalVenueSlotsToday += 2;
    if (avail.morning.available) availableVenueSlotsToday += 1;
    if (avail.evening.available) availableVenueSlotsToday += 1;
    return {
      venueId: v.id,
      venueName: v.name,
      morningAvailable: avail.morning.available,
      eveningAvailable: avail.evening.available,
      fullDayAvailable: avail.fullDay.available,
      morningReason: avail.morning.reason,
      eveningReason: avail.evening.reason,
    };
  });

  // 2. Today's bookings & upcoming events
  const todaysVenueBookings = db
    .prepare(
      `SELECT vb.id, vb.booking_code, vb.customer_name, vb.event_name, vb.event_type,
              vb.event_date, vb.slot, vb.booking_type, vb.agreed_amount, vb.booking_status,
              v.name as venue_name
       FROM venue_bookings vb
       JOIN venues v ON v.id = vb.venue_id
       WHERE vb.event_date = ? AND vb.booking_status != 'CANCELLED'
       ORDER BY vb.created_at DESC`
    )
    .all(today) as Array<Record<string, unknown>>;

  const upcomingEvents = db
    .prepare(
      `SELECT vb.id, vb.booking_code, vb.customer_name, vb.event_name, vb.event_type,
              vb.event_date, vb.slot, vb.booking_type, vb.guest_count, vb.agreed_amount,
              vb.booking_status, v.name as venue_name
       FROM venue_bookings vb
       JOIN venues v ON v.id = vb.venue_id
       WHERE vb.event_date >= ? AND vb.booking_status NOT IN ('CANCELLED','COMPLETED','NO_SHOW')
       ORDER BY vb.event_date ASC
       LIMIT 10`
    )
    .all(today) as Array<Record<string, unknown>>;

  const todaysCheckIns = db
    .prepare(
      `SELECT hb.id, hb.booking_code, hb.customer_name, hb.check_in_date, hb.check_out_date,
              hb.nights, hb.booking_status, p.name as property_name
       FROM homestay_bookings hb
       JOIN properties p ON p.id = hb.property_id
       WHERE hb.check_in_date = ? AND hb.booking_status NOT IN ('CANCELLED','NO_SHOW')
       ORDER BY hb.created_at DESC`
    )
    .all(today) as Array<Record<string, unknown>>;

  const todaysCheckOuts = db
    .prepare(
      `SELECT hb.id, hb.booking_code, hb.customer_name, hb.check_in_date, hb.check_out_date,
              hb.nights, hb.booking_status, p.name as property_name
       FROM homestay_bookings hb
       JOIN properties p ON p.id = hb.property_id
       WHERE hb.check_out_date = ? AND hb.booking_status NOT IN ('CANCELLED','NO_SHOW')
       ORDER BY hb.created_at DESC`
    )
    .all(today) as Array<Record<string, unknown>>;

  // 3. Today's homestay room occupancy
  const activeRooms = db
    .prepare(
      `SELECT r.id, r.property_id, r.status, rc.is_entire_property
       FROM rooms r
       JOIN properties p ON p.id = r.property_id
       JOIN room_categories rc ON rc.id = r.category_id
       WHERE p.status = 'ACTIVE' AND r.status != 'INACTIVE'`
    )
    .all() as Array<{ id: string; property_id: string; status: string; is_entire_property: number }>;

  const occupiedRoomIdsToday = getOccupiedRoomIdsOnDate(db, today);
  const blockedRoomIdsToday = getBlockedRoomIdsOnDate(db, today);

  let availableHomestayRoomsToday = 0;
  let occupiedHomestayRoomsToday = 0;
  for (const r of activeRooms) {
    if (occupiedRoomIdsToday.has(r.id)) {
      occupiedHomestayRoomsToday++;
    } else if (r.status === 'AVAILABLE' && !blockedRoomIdsToday.has(r.id)) {
      availableHomestayRoomsToday++;
    }
  }

  // 4. Period Metrics (within range.startDate..range.endDate)
  const venueBookingsInRange = db
    .prepare(
      `SELECT * FROM venue_bookings
       WHERE event_date BETWEEN ? AND ?`
    )
    .all(range.startDate, range.endDate) as Array<{
    id: string;
    event_date: string;
    booking_type: string;
    booking_status: string;
    agreed_amount: number;
    cancellation_fee: number;
  }>;

  const homestayBookingsInRange = db
    .prepare(
      `SELECT * FROM homestay_bookings
       WHERE check_in_date BETWEEN ? AND ?`
    )
    .all(range.startDate, range.endDate) as Array<{
    id: string;
    check_in_date: string;
    booking_status: string;
    agreed_price: number;
    cancellation_fee: number;
  }>;

  let venueRevenue = 0;
  let venueBookingsCount = 0;
  let fullDayBookingsCount = 0;

  for (const vb of venueBookingsInRange) {
    const totals = getPaymentTotalsForBooking(db, 'VENUE', vb.id);
    const fin = computeBookingFinancials({
      agreedAmount: vb.agreed_amount,
      bookingStatus: vb.booking_status,
      cancellationFee: vb.cancellation_fee,
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    venueRevenue = roundMoney(venueRevenue + fin.effectiveRevenue);
    if (vb.booking_status !== 'CANCELLED') {
      venueBookingsCount++;
      if (vb.booking_type === 'FULL_DAY') fullDayBookingsCount++;
    }
  }

  let homestayRevenue = 0;
  let homestayBookingsCount = 0;
  for (const hb of homestayBookingsInRange) {
    const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', hb.id);
    const fin = computeBookingFinancials({
      agreedAmount: hb.agreed_price,
      bookingStatus: hb.booking_status,
      cancellationFee: hb.cancellation_fee,
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    homestayRevenue = roundMoney(homestayRevenue + fin.effectiveRevenue);
    if (hb.booking_status !== 'CANCELLED') {
      homestayBookingsCount++;
    }
  }

  const totalRevenue = roundMoney(venueRevenue + homestayRevenue);

  // Payments collected in range (net of refunds in range)
  const paymentSumRow = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN entry_type = 'PAYMENT' THEN amount ELSE -amount END), 0) as net_collected
       FROM payments
       WHERE payment_date BETWEEN ? AND ? AND is_voided = 0`
    )
    .get(range.startDate, range.endDate) as { net_collected: number };
  const paymentsCollected = roundMoney(paymentSumRow?.net_collected ?? 0);

  // Total current outstanding payments across ALL bookings (real receivable snapshot)
  const outstandingPayments = computeTotalOutstandingReceivables(db);

  // Expenses in range
  const expenseSumRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as total_expenses
       FROM expenses
       WHERE expense_date BETWEEN ? AND ?`
    )
    .get(range.startDate, range.endDate) as { total_expenses: number };
  const totalExpenses = roundMoney(expenseSumRow?.total_expenses ?? 0);

  const netProfit = roundMoney(totalRevenue - totalExpenses);

  // 5. Charts data from live DB
  const monthlySeries = buildMonthlySeries(db, range.endDate.slice(0, 7), 6);
  const expenseBreakdown = buildExpenseBreakdown(db, range.startDate, range.endDate);
  const occupancyTrend = buildOccupancyTrend(db, activeRooms.length, Math.max(1, activeVenues.length * 2));

  return {
    today,
    range,
    kpis: {
      todaysBookingsCount: todaysVenueBookings.length + todaysCheckIns.length,
      todaysVenueEventsCount: todaysVenueBookings.length,
      todaysCheckInsCount: todaysCheckIns.length,
      todaysCheckOutsCount: todaysCheckOuts.length,
      availableVenueSlotsToday,
      totalVenueSlotsToday,
      fullDayBookingsCount,
      availableHomestayRoomsToday,
      occupiedHomestayRoomsToday,
      totalHomestayRooms: activeRooms.length,
      totalBookings: venueBookingsCount + homestayBookingsCount,
      venueBookingsCount,
      homestayBookingsCount,
      venueRevenue,
      homestayRevenue,
      totalRevenue,
      paymentsCollected,
      outstandingPayments,
      totalExpenses,
      netProfit,
    },
    lists: {
      todaysVenueBookings,
      upcomingEvents,
      todaysCheckIns,
      todaysCheckOuts,
      venueSlotsTodayDetails,
    },
    charts: {
      monthlySeries,
      venueVsHomestay: {
        venueRevenue,
        homestayRevenue,
        venueBookingsCount,
        homestayBookingsCount,
      },
      occupancyTrend,
      expenseBreakdown,
    },
  };
}

export function getOccupiedRoomIdsOnDate(db: DatabaseSync, dateYmd: string): Set<string> {
  const occupied = new Set<string>();
  const rows = db
    .prepare(
      `SELECT hb.property_id, hbr.room_id, rc.is_entire_property
       FROM homestay_bookings hb
       JOIN homestay_booking_rooms hbr ON hbr.homestay_booking_id = hb.id
       JOIN rooms r ON r.id = hbr.room_id
       JOIN room_categories rc ON rc.id = r.category_id
       WHERE hb.check_in_date <= ? AND hb.check_out_date > ?
         AND hb.booking_status NOT IN ('CANCELLED', 'NO_SHOW')`
    )
    .all(dateYmd, dateYmd) as Array<{
    property_id: string;
    room_id: string;
    is_entire_property: number;
  }>;

  const entirePropertyIds = new Set<string>();
  for (const row of rows) {
    occupied.add(row.room_id);
    if (row.is_entire_property === 1) {
      entirePropertyIds.add(row.property_id);
    }
  }

  if (entirePropertyIds.size > 0) {
    for (const propId of entirePropertyIds) {
      const propRooms = db
        .prepare('SELECT id FROM rooms WHERE property_id = ?')
        .all(propId) as Array<{ id: string }>;
      for (const pr of propRooms) {
        occupied.add(pr.id);
      }
    }
  }

  return occupied;
}

export function getBlockedRoomIdsOnDate(db: DatabaseSync, dateYmd: string): Set<string> {
  const blocked = new Set<string>();
  const propBlocks = db
    .prepare(
      `SELECT property_id FROM blocked_dates
       WHERE target_type = 'PROPERTY' AND start_date <= ? AND end_date >= ?`
    )
    .all(dateYmd, dateYmd) as Array<{ property_id: string }>;
  for (const pb of propBlocks) {
    const rooms = db
      .prepare('SELECT id FROM rooms WHERE property_id = ?')
      .all(pb.property_id) as Array<{ id: string }>;
    for (const r of rooms) blocked.add(r.id);
  }

  const roomBlocks = db
    .prepare(
      `SELECT room_id FROM blocked_dates
       WHERE target_type = 'ROOM' AND start_date <= ? AND end_date >= ?`
    )
    .all(dateYmd, dateYmd) as Array<{ room_id: string }>;
  for (const rb of roomBlocks) {
    if (rb.room_id) blocked.add(rb.room_id);
  }
  return blocked;
}

export function computeTotalOutstandingReceivables(db: DatabaseSync): number {
  let outstanding = 0;

  const vbs = db
    .prepare('SELECT id, agreed_amount, booking_status, cancellation_fee FROM venue_bookings')
    .all() as Array<{ id: string; agreed_amount: number; booking_status: string; cancellation_fee: number }>;
  for (const vb of vbs) {
    const totals = getPaymentTotalsForBooking(db, 'VENUE', vb.id);
    const fin = computeBookingFinancials({
      agreedAmount: vb.agreed_amount,
      bookingStatus: vb.booking_status,
      cancellationFee: vb.cancellation_fee,
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    outstanding = roundMoney(outstanding + fin.balanceDue);
  }

  const hbs = db
    .prepare('SELECT id, agreed_price, booking_status, cancellation_fee FROM homestay_bookings')
    .all() as Array<{ id: string; agreed_price: number; booking_status: string; cancellation_fee: number }>;
  for (const hb of hbs) {
    const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', hb.id);
    const fin = computeBookingFinancials({
      agreedAmount: hb.agreed_price,
      bookingStatus: hb.booking_status,
      cancellationFee: hb.cancellation_fee,
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    outstanding = roundMoney(outstanding + fin.balanceDue);
  }

  return outstanding;
}

function buildMonthlySeries(db: DatabaseSync, endYm: string, monthsBack: number) {
  const [endY, endM] = endYm.split('-').map(Number);
  const result: Array<{
    month: string;
    label: string;
    venueRevenue: number;
    homestayRevenue: number;
    totalRevenue: number;
    expenses: number;
    netProfit: number;
    bookingsCount: number;
  }> = [];

  for (let i = monthsBack - 1; i >= 0; i--) {
    const dt = new Date(Date.UTC(endY, endM - 1 - i, 1));
    const ym = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
    const lastDay = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
    const start = `${ym}-01`;
    const end = `${ym}-${String(lastDay).padStart(2, '0')}`;
    const label = dt.toLocaleString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });

    const vbs = db
      .prepare('SELECT id, agreed_amount, booking_status, cancellation_fee FROM venue_bookings WHERE event_date BETWEEN ? AND ?')
      .all(start, end) as Array<{ id: string; agreed_amount: number; booking_status: string; cancellation_fee: number }>;
    let venueRevenue = 0;
    let bookingsCount = 0;
    for (const vb of vbs) {
      const totals = getPaymentTotalsForBooking(db, 'VENUE', vb.id);
      venueRevenue = roundMoney(
        venueRevenue +
          computeBookingFinancials({
            agreedAmount: vb.agreed_amount,
            bookingStatus: vb.booking_status,
            cancellationFee: vb.cancellation_fee,
            totalPaid: totals.totalPaid,
            totalRefunded: totals.totalRefunded,
          }).effectiveRevenue
      );
      if (vb.booking_status !== 'CANCELLED') bookingsCount++;
    }

    const hbs = db
      .prepare('SELECT id, agreed_price, booking_status, cancellation_fee FROM homestay_bookings WHERE check_in_date BETWEEN ? AND ?')
      .all(start, end) as Array<{ id: string; agreed_price: number; booking_status: string; cancellation_fee: number }>;
    let homestayRevenue = 0;
    for (const hb of hbs) {
      const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', hb.id);
      homestayRevenue = roundMoney(
        homestayRevenue +
          computeBookingFinancials({
            agreedAmount: hb.agreed_price,
            bookingStatus: hb.booking_status,
            cancellationFee: hb.cancellation_fee,
            totalPaid: totals.totalPaid,
            totalRefunded: totals.totalRefunded,
          }).effectiveRevenue
      );
      if (hb.booking_status !== 'CANCELLED') bookingsCount++;
    }

    const expRow = db
      .prepare('SELECT COALESCE(SUM(amount), 0) as total FROM expenses WHERE expense_date BETWEEN ? AND ?')
      .get(start, end) as { total: number };
    const expenses = roundMoney(expRow?.total ?? 0);
    const totalRevenue = roundMoney(venueRevenue + homestayRevenue);

    result.push({
      month: ym,
      label,
      venueRevenue,
      homestayRevenue,
      totalRevenue,
      expenses,
      netProfit: roundMoney(totalRevenue - expenses),
      bookingsCount,
    });
  }

  return result;
}

function buildExpenseBreakdown(db: DatabaseSync, startDate: string, endDate: string) {
  const rows = db
    .prepare(
      `SELECT category, COALESCE(SUM(amount), 0) as total
       FROM expenses
       WHERE expense_date BETWEEN ? AND ?
       GROUP BY category
       ORDER BY total DESC`
    )
    .all(startDate, endDate) as Array<{ category: ExpenseCategory; total: number }>;

  return rows.map((r) => ({
    category: r.category,
    label: EXPENSE_CATEGORY_LABELS[r.category] || r.category,
    total: roundMoney(r.total),
  }));
}

function buildOccupancyTrend(db: DatabaseSync, totalRooms: number, totalVenueSlots: number) {
  const today = todayYmd();
  const start = addDaysYmd(today, -13);
  const days = eachDateInclusiveYmd(start, today);

  return days.map((d) => {
    const occRooms = totalRooms > 0 ? getOccupiedRoomIdsOnDate(db, d).size : 0;
    const homestayOccupancyPct = totalRooms > 0 ? Math.min(100, Math.round((occRooms / totalRooms) * 100)) : 0;

    const slotCountRow = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN slot = 'FULL_DAY' THEN 2 ELSE 1 END), 0) as used_slots
         FROM venue_bookings
         WHERE event_date = ? AND booking_status != 'CANCELLED'`
      )
      .get(d) as { used_slots: number };
    const venueOccupancyPct =
      totalVenueSlots > 0
        ? Math.min(100, Math.round(((slotCountRow?.used_slots ?? 0) / totalVenueSlots) * 100))
        : 0;

    return {
      date: d,
      label: d.slice(5),
      homestayOccupancyPct,
      venueOccupancyPct,
    };
  });
}

export function getProfitabilityAnalytics(
  db: DatabaseSync,
  range: { startDate: string; endDate: string; label: string }
) {
  // 1. Venue Operations
  const vbs = db
    .prepare(
      `SELECT vb.*, v.name as venue_name
       FROM venue_bookings vb
       JOIN venues v ON v.id = vb.venue_id
       WHERE vb.event_date BETWEEN ? AND ?
       ORDER BY vb.event_date DESC`
    )
    .all(range.startDate, range.endDate) as Array<{
    id: string;
    booking_code: string;
    venue_id: string;
    venue_name: string;
    customer_name: string;
    event_name: string;
    event_date: string;
    slot: string;
    agreed_amount: number;
    booking_status: string;
    cancellation_fee: number;
  }>;

  let venueRevenue = 0;
  let venueCollected = 0;
  const venueRows = vbs.map((vb) => {
    const totals = getPaymentTotalsForBooking(db, 'VENUE', vb.id);
    const fin = computeBookingFinancials({
      agreedAmount: vb.agreed_amount,
      bookingStatus: vb.booking_status,
      cancellationFee: vb.cancellation_fee,
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    const expRow = db
      .prepare('SELECT COALESCE(SUM(amount), 0) as total FROM expenses WHERE venue_booking_id = ?')
      .get(vb.id) as { total: number };
    const directExpense = roundMoney(expRow?.total ?? 0);
    venueRevenue = roundMoney(venueRevenue + fin.effectiveRevenue);
    venueCollected = roundMoney(venueCollected + fin.netPaid);
    return {
      id: vb.id,
      bookingCode: vb.booking_code,
      venueName: vb.venue_name,
      customerName: vb.customer_name,
      eventName: vb.event_name,
      eventDate: vb.event_date,
      slot: vb.slot,
      bookingStatus: vb.booking_status,
      effectiveRevenue: fin.effectiveRevenue,
      netPaid: fin.netPaid,
      directExpense,
      netMargin: roundMoney(fin.effectiveRevenue - directExpense),
    };
  });

  const venueOpsExpRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as total
       FROM expenses
       WHERE expense_date BETWEEN ? AND ?
         AND scope IN ('VENUE', 'VENUE_BOOKING')`
    )
    .get(range.startDate, range.endDate) as { total: number };
  const venueTotalExpenses = roundMoney(venueOpsExpRow?.total ?? 0);

  // 2. Homestay Operations
  const hbs = db
    .prepare(
      `SELECT hb.*, p.name as property_name
       FROM homestay_bookings hb
       JOIN properties p ON p.id = hb.property_id
       WHERE hb.check_in_date BETWEEN ? AND ?
       ORDER BY hb.check_in_date DESC`
    )
    .all(range.startDate, range.endDate) as Array<{
    id: string;
    booking_code: string;
    property_id: string;
    property_name: string;
    customer_name: string;
    check_in_date: string;
    check_out_date: string;
    nights: number;
    agreed_price: number;
    booking_status: string;
    cancellation_fee: number;
  }>;

  let homestayRevenue = 0;
  let homestayCollected = 0;
  const homestayRows = hbs.map((hb) => {
    const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', hb.id);
    const fin = computeBookingFinancials({
      agreedAmount: hb.agreed_price,
      bookingStatus: hb.booking_status,
      cancellationFee: hb.cancellation_fee,
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    const expRow = db
      .prepare('SELECT COALESCE(SUM(amount), 0) as total FROM expenses WHERE homestay_booking_id = ?')
      .get(hb.id) as { total: number };
    const directExpense = roundMoney(expRow?.total ?? 0);
    homestayRevenue = roundMoney(homestayRevenue + fin.effectiveRevenue);
    homestayCollected = roundMoney(homestayCollected + fin.netPaid);
    return {
      id: hb.id,
      bookingCode: hb.booking_code,
      propertyId: hb.property_id,
      propertyName: hb.property_name,
      customerName: hb.customer_name,
      checkInDate: hb.check_in_date,
      checkOutDate: hb.check_out_date,
      nights: hb.nights,
      bookingStatus: hb.booking_status,
      effectiveRevenue: fin.effectiveRevenue,
      netPaid: fin.netPaid,
      directExpense,
      netMargin: roundMoney(fin.effectiveRevenue - directExpense),
    };
  });

  const homestayOpsExpRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as total
       FROM expenses
       WHERE expense_date BETWEEN ? AND ?
         AND scope IN ('PROPERTY', 'HOMESTAY_BOOKING')`
    )
    .get(range.startDate, range.endDate) as { total: number };
  const homestayTotalExpenses = roundMoney(homestayOpsExpRow?.total ?? 0);

  // 3. Individual Properties Profitability
  const properties = db
    .prepare('SELECT id, name, status FROM properties ORDER BY name ASC')
    .all() as Array<{ id: string; name: string; status: string }>;

  const propertyProfitability = properties.map((p) => {
    const pBookings = homestayRows.filter((b) => b.propertyId === p.id);
    const revenue = roundMoney(pBookings.reduce((s, b) => s + b.effectiveRevenue, 0));
    const collected = roundMoney(pBookings.reduce((s, b) => s + b.netPaid, 0));
    const propExpRow = db
      .prepare(
        `SELECT COALESCE(SUM(e.amount), 0) as total
         FROM expenses e
         LEFT JOIN homestay_bookings hb ON hb.id = e.homestay_booking_id
         WHERE e.expense_date BETWEEN ? AND ?
           AND (e.property_id = ? OR hb.property_id = ?)`
      )
      .get(range.startDate, range.endDate, p.id, p.id) as { total: number };
    const expenses = roundMoney(propExpRow?.total ?? 0);
    const netProfit = roundMoney(revenue - expenses);
    const roomsCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM rooms WHERE property_id = ?').get(p.id) as { cnt: number }
    ).cnt;
    return {
      propertyId: p.id,
      propertyName: p.name,
      status: p.status,
      roomsCount,
      bookingsCount: pBookings.filter((b) => b.bookingStatus !== 'CANCELLED').length,
      revenue,
      collected,
      expenses,
      netProfit,
      marginPct: revenue > 0 ? Math.round((netProfit / revenue) * 1000) / 10 : 0,
    };
  });

  // 4. General business expenses & overall summary
  const generalExpRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as total
       FROM expenses
       WHERE expense_date BETWEEN ? AND ? AND scope = 'GENERAL'`
    )
    .get(range.startDate, range.endDate) as { total: number };
  const generalExpenses = roundMoney(generalExpRow?.total ?? 0);

  const overallRevenue = roundMoney(venueRevenue + homestayRevenue);
  const overallExpenses = roundMoney(venueTotalExpenses + homestayTotalExpenses + generalExpenses);
  const overallNetProfit = roundMoney(overallRevenue - overallExpenses);

  return {
    range,
    venueOperations: {
      revenue: venueRevenue,
      collected: venueCollected,
      expenses: venueTotalExpenses,
      netProfit: roundMoney(venueRevenue - venueTotalExpenses),
      bookingsCount: venueRows.filter((b) => b.bookingStatus !== 'CANCELLED').length,
      bookings: venueRows,
    },
    homestayOperations: {
      revenue: homestayRevenue,
      collected: homestayCollected,
      expenses: homestayTotalExpenses,
      netProfit: roundMoney(homestayRevenue - homestayTotalExpenses),
      bookingsCount: homestayRows.filter((b) => b.bookingStatus !== 'CANCELLED').length,
      bookings: homestayRows,
    },
    properties: propertyProfitability,
    overall: {
      venueRevenue,
      homestayRevenue,
      totalRevenue: overallRevenue,
      venueExpenses: venueTotalExpenses,
      homestayExpenses: homestayTotalExpenses,
      generalExpenses,
      totalExpenses: overallExpenses,
      netProfit: overallNetProfit,
      marginPct: overallRevenue > 0 ? Math.round((overallNetProfit / overallRevenue) * 1000) / 10 : 0,
    },
  };
}
