import { DatabaseSync } from 'node:sqlite';
import { EXPENSE_CATEGORY_LABELS, ExpenseCategory, PAYMENT_METHOD_LABELS, PaymentMethod, ReportType } from '../../shared/types.js';
import { addDaysYmd, diffDaysYmd, eachDateInclusiveYmd, formatInr, nowIso, todayYmd } from '../utils/dates.js';
import { computeBookingFinancials, getPaymentTotalsForBooking, roundMoney } from './finance.js';
import { getOccupiedRoomIdsOnDate, getProfitabilityAnalytics } from './analytics.js';
import { maskEmail, maskPhone } from '../utils/crypto.js';

export interface ReportPayload {
  reportType: ReportType;
  title: string;
  subtitle: string;
  generatedAt: string;
  summary: Array<{ label: string; value: string }>;
  columns: Array<{ key: string; label: string; align?: 'left' | 'right'; isCurrency?: boolean }>;
  rows: Array<Record<string, string | number>>;
}

export function buildReportData(
  db: DatabaseSync,
  reportType: ReportType,
  params: {
    startDate: string;
    endDate: string;
    propertyId?: string;
    venueId?: string;
    canViewContact?: boolean;
  }
): ReportPayload {
  const { startDate, endDate, propertyId, venueId } = params;
  const canViewContact = params.canViewContact !== false;
  const generatedAt = nowIso();

  switch (reportType) {
    case 'daily_bookings':
    case 'weekly_bookings':
    case 'monthly_bookings': {
      const labelMap = {
        daily_bookings: 'Daily Bookings Report',
        weekly_bookings: 'Weekly Bookings Report',
        monthly_bookings: 'Monthly Bookings Report',
      };
      const vbs = db
        .prepare(
          `SELECT vb.*, v.name as venue_name
           FROM venue_bookings vb
           JOIN venues v ON v.id = vb.venue_id
           WHERE vb.event_date BETWEEN ? AND ?
             ${venueId ? 'AND vb.venue_id = ?' : ''}
           ORDER BY vb.event_date ASC`
        )
        .all(...(venueId ? [startDate, endDate, venueId] : [startDate, endDate])) as Array<Record<string, unknown>>;

      const hbs = db
        .prepare(
          `SELECT hb.*, p.name as property_name
           FROM homestay_bookings hb
           JOIN properties p ON p.id = hb.property_id
           WHERE hb.check_in_date BETWEEN ? AND ?
             ${propertyId ? 'AND hb.property_id = ?' : ''}
           ORDER BY hb.check_in_date ASC`
        )
        .all(...(propertyId ? [startDate, endDate, propertyId] : [startDate, endDate])) as Array<Record<string, unknown>>;

      const rows: Array<Record<string, string | number>> = [];
      let totalValue = 0;
      let totalPaid = 0;
      let totalBal = 0;

      for (const vb of vbs) {
        const totals = getPaymentTotalsForBooking(db, 'VENUE', String(vb.id));
        const fin = computeBookingFinancials({
          agreedAmount: Number(vb.agreed_amount),
          bookingStatus: String(vb.booking_status),
          cancellationFee: Number(vb.cancellation_fee || 0),
          totalPaid: totals.totalPaid,
          totalRefunded: totals.totalRefunded,
        });
        totalValue = roundMoney(totalValue + fin.effectiveRevenue);
        totalPaid = roundMoney(totalPaid + fin.netPaid);
        totalBal = roundMoney(totalBal + fin.balanceDue);
        rows.push({
          bookingCode: String(vb.booking_code),
          category: 'Venue',
          asset: String(vb.venue_name),
          customer: String(vb.customer_name),
          contact: canViewContact ? String(vb.primary_phone) : maskPhone(String(vb.primary_phone)),
          dates: `${vb.event_date} (${vb.slot})`,
          status: String(vb.booking_status),
          amount: fin.effectiveRevenue,
          paid: fin.netPaid,
          balance: fin.balanceDue,
        });
      }

      for (const hb of hbs) {
        const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', String(hb.id));
        const fin = computeBookingFinancials({
          agreedAmount: Number(hb.agreed_price),
          bookingStatus: String(hb.booking_status),
          cancellationFee: Number(hb.cancellation_fee || 0),
          totalPaid: totals.totalPaid,
          totalRefunded: totals.totalRefunded,
        });
        totalValue = roundMoney(totalValue + fin.effectiveRevenue);
        totalPaid = roundMoney(totalPaid + fin.netPaid);
        totalBal = roundMoney(totalBal + fin.balanceDue);
        rows.push({
          bookingCode: String(hb.booking_code),
          category: 'Homestay',
          asset: String(hb.property_name),
          customer: String(hb.customer_name),
          contact: canViewContact ? String(hb.mobile_number) : maskPhone(String(hb.mobile_number)),
          dates: `${hb.check_in_date} -> ${hb.check_out_date} (${hb.nights}N)`,
          status: String(hb.booking_status),
          amount: fin.effectiveRevenue,
          paid: fin.netPaid,
          balance: fin.balanceDue,
        });
      }

      return {
        reportType,
        title: labelMap[reportType],
        subtitle: `Period: ${startDate} to ${endDate}`,
        generatedAt,
        summary: [
          { label: 'Total Bookings', value: String(rows.length) },
          { label: 'Effective Booking Value', value: formatInr(totalValue) },
          { label: 'Net Paid', value: formatInr(totalPaid) },
          { label: 'Balance Due', value: formatInr(totalBal) },
        ],
        columns: [
          { key: 'bookingCode', label: 'Booking ID' },
          { key: 'category', label: 'Module' },
          { key: 'asset', label: 'Venue / Property' },
          { key: 'customer', label: 'Customer' },
          { key: 'contact', label: 'Mobile' },
          { key: 'dates', label: 'Schedule / Slot' },
          { key: 'status', label: 'Status' },
          { key: 'amount', label: 'Effective Amount', align: 'right', isCurrency: true },
          { key: 'paid', label: 'Net Paid', align: 'right', isCurrency: true },
          { key: 'balance', label: 'Balance', align: 'right', isCurrency: true },
        ],
        rows,
      };
    }

    case 'venue_half_vs_full': {
      const days = Math.max(1, diffDaysYmd(startDate, endDate) + 1);
      const venues = db
        .prepare(`SELECT id, name FROM venues ${venueId ? 'WHERE id = ?' : ''} ORDER BY name ASC`)
        .all(...(venueId ? [venueId] : [])) as Array<{ id: string; name: string }>;

      const rows = venues.map((v) => {
        const stats = db
          .prepare(
            `SELECT
               SUM(CASE WHEN booking_type = 'HALF_DAY' AND booking_status != 'CANCELLED' THEN 1 ELSE 0 END) as half_cnt,
               SUM(CASE WHEN booking_type = 'FULL_DAY' AND booking_status != 'CANCELLED' THEN 1 ELSE 0 END) as full_cnt,
               COALESCE(SUM(CASE WHEN booking_type = 'HALF_DAY' AND booking_status != 'CANCELLED' THEN agreed_amount ELSE 0 END), 0) as half_rev,
               COALESCE(SUM(CASE WHEN booking_type = 'FULL_DAY' AND booking_status != 'CANCELLED' THEN agreed_amount ELSE 0 END), 0) as full_rev
             FROM venue_bookings
             WHERE venue_id = ? AND event_date BETWEEN ? AND ?`
          )
          .get(v.id, startDate, endDate) as {
          half_cnt: number;
          full_cnt: number;
          half_rev: number;
          full_rev: number;
        };
        const halfCnt = stats?.half_cnt ?? 0;
        const fullCnt = stats?.full_cnt ?? 0;
        const occupiedSlots = halfCnt + fullCnt * 2;
        const totalSlots = days * 2;
        return {
          venueName: v.name,
          totalAvailableSlots: totalSlots,
          halfDayBookings: halfCnt,
          fullDayBookings: fullCnt,
          utilizationPct: `${Math.min(100, Math.round((occupiedSlots / totalSlots) * 1000) / 10)}%`,
          halfDayRevenue: roundMoney(stats?.half_rev ?? 0),
          fullDayRevenue: roundMoney(stats?.full_rev ?? 0),
          totalRevenue: roundMoney((stats?.half_rev ?? 0) + (stats?.full_rev ?? 0)),
        };
      });

      return {
        reportType,
        title: 'Full-Day vs Half-Day Venue Utilisation',
        subtitle: `Period: ${startDate} to ${endDate} (${days} days)`,
        generatedAt,
        summary: [
          { label: 'Venues Analysed', value: String(rows.length) },
          { label: 'Half-Day Bookings', value: String(rows.reduce((s, r) => s + Number(r.halfDayBookings), 0)) },
          { label: 'Full-Day Bookings', value: String(rows.reduce((s, r) => s + Number(r.fullDayBookings), 0)) },
          { label: 'Total Revenue', value: formatInr(rows.reduce((s, r) => s + Number(r.totalRevenue), 0)) },
        ],
        columns: [
          { key: 'venueName', label: 'Venue' },
          { key: 'totalAvailableSlots', label: 'Total Half-Slots', align: 'right' },
          { key: 'halfDayBookings', label: 'Half-Day Bookings', align: 'right' },
          { key: 'fullDayBookings', label: 'Full-Day Bookings', align: 'right' },
          { key: 'utilizationPct', label: 'Slot Utilisation', align: 'right' },
          { key: 'halfDayRevenue', label: 'Half-Day Revenue', align: 'right', isCurrency: true },
          { key: 'fullDayRevenue', label: 'Full-Day Revenue', align: 'right', isCurrency: true },
          { key: 'totalRevenue', label: 'Total Revenue', align: 'right', isCurrency: true },
        ],
        rows,
      };
    }

    case 'venue_morning_vs_evening': {
      const days = Math.max(1, diffDaysYmd(startDate, endDate) + 1);
      const venues = db
        .prepare(`SELECT id, name FROM venues ${venueId ? 'WHERE id = ?' : ''} ORDER BY name ASC`)
        .all(...(venueId ? [venueId] : [])) as Array<{ id: string; name: string }>;

      const rows = venues.map((v) => {
        const bks = db
          .prepare(
            `SELECT slot, agreed_amount
             FROM venue_bookings
             WHERE venue_id = ? AND event_date BETWEEN ? AND ? AND booking_status != 'CANCELLED'`
          )
          .all(v.id, startDate, endDate) as Array<{ slot: string; agreed_amount: number }>;

        let morningOnly = 0;
        let eveningOnly = 0;
        let fullDay = 0;
        let morningRev = 0;
        let eveningRev = 0;
        let fullDayRev = 0;
        for (const b of bks) {
          if (b.slot === 'MORNING') {
            morningOnly++;
            morningRev = roundMoney(morningRev + b.agreed_amount);
          } else if (b.slot === 'EVENING') {
            eveningOnly++;
            eveningRev = roundMoney(eveningRev + b.agreed_amount);
          } else {
            fullDay++;
            fullDayRev = roundMoney(fullDayRev + b.agreed_amount);
          }
        }
        return {
          venueName: v.name,
          daysInRange: days,
          morningOccupied: morningOnly + fullDay,
          eveningOccupied: eveningOnly + fullDay,
          morningUtilPct: `${Math.min(100, Math.round(((morningOnly + fullDay) / days) * 1000) / 10)}%`,
          eveningUtilPct: `${Math.min(100, Math.round(((eveningOnly + fullDay) / days) * 1000) / 10)}%`,
          morningRevenue: morningRev,
          eveningRevenue: eveningRev,
          fullDayRevenue: fullDayRev,
        };
      });

      return {
        reportType,
        title: 'Morning vs Evening Slot Utilisation',
        subtitle: `Period: ${startDate} to ${endDate}`,
        generatedAt,
        summary: [
          { label: 'Morning Slot Occurrences', value: String(rows.reduce((s, r) => s + Number(r.morningOccupied), 0)) },
          { label: 'Evening Slot Occurrences', value: String(rows.reduce((s, r) => s + Number(r.eveningOccupied), 0)) },
          { label: 'Morning-Only Revenue', value: formatInr(rows.reduce((s, r) => s + Number(r.morningRevenue), 0)) },
          { label: 'Evening-Only Revenue', value: formatInr(rows.reduce((s, r) => s + Number(r.eveningRevenue), 0)) },
        ],
        columns: [
          { key: 'venueName', label: 'Venue' },
          { key: 'daysInRange', label: 'Days', align: 'right' },
          { key: 'morningOccupied', label: 'Morning Occ.', align: 'right' },
          { key: 'morningUtilPct', label: 'Morning %', align: 'right' },
          { key: 'eveningOccupied', label: 'Evening Occ.', align: 'right' },
          { key: 'eveningUtilPct', label: 'Evening %', align: 'right' },
          { key: 'morningRevenue', label: 'Morning Rev', align: 'right', isCurrency: true },
          { key: 'eveningRevenue', label: 'Evening Rev', align: 'right', isCurrency: true },
          { key: 'fullDayRevenue', label: 'Full Day Rev', align: 'right', isCurrency: true },
        ],
        rows,
      };
    }

    case 'homestay_occupancy': {
      const properties = db
        .prepare(`SELECT id, name FROM properties ${propertyId ? 'WHERE id = ?' : ''} ORDER BY name ASC`)
        .all(...(propertyId ? [propertyId] : [])) as Array<{ id: string; name: string }>;

      const dates = eachDateInclusiveYmd(startDate, endDate);
      const rows = properties.map((p) => {
        const propRooms = db
          .prepare(`SELECT id FROM rooms WHERE property_id = ? AND status != 'INACTIVE'`)
          .all(p.id) as Array<{ id: string }>;
        const roomSet = new Set(propRooms.map((r) => r.id));
        const totalRoomNights = roomSet.size * dates.length;
        let occupiedRoomNights = 0;

        for (const d of dates) {
          const occ = getOccupiedRoomIdsOnDate(db, d);
          for (const rid of roomSet) {
            if (occ.has(rid)) occupiedRoomNights++;
          }
        }

        const occupancyPct =
          totalRoomNights > 0 ? Math.round((occupiedRoomNights / totalRoomNights) * 1000) / 10 : 0;

        return {
          propertyName: p.name,
          activeRooms: roomSet.size,
          days: dates.length,
          availableRoomNights: totalRoomNights,
          occupiedRoomNights,
          occupancyPct: `${occupancyPct}%`,
        };
      });

      const totalAvail = rows.reduce((s, r) => s + Number(r.availableRoomNights), 0);
      const totalOcc = rows.reduce((s, r) => s + Number(r.occupiedRoomNights), 0);

      return {
        reportType,
        title: 'Homestay Occupancy Report',
        subtitle: `Period: ${startDate} to ${endDate}`,
        generatedAt,
        summary: [
          { label: 'Total Room-Nights', value: String(totalAvail) },
          { label: 'Occupied Room-Nights', value: String(totalOcc) },
          {
            label: 'Average Occupancy',
            value: `${totalAvail > 0 ? Math.round((totalOcc / totalAvail) * 1000) / 10 : 0}%`,
          },
        ],
        columns: [
          { key: 'propertyName', label: 'Property' },
          { key: 'activeRooms', label: 'Rooms', align: 'right' },
          { key: 'days', label: 'Days', align: 'right' },
          { key: 'availableRoomNights', label: 'Total Room-Nights', align: 'right' },
          { key: 'occupiedRoomNights', label: 'Occupied Room-Nights', align: 'right' },
          { key: 'occupancyPct', label: 'Occupancy %', align: 'right' },
        ],
        rows,
      };
    }

    case 'room_wise_revenue': {
      const rooms = db
        .prepare(
          `SELECT r.id, r.room_number, r.category_name, r.price_per_night, p.name as property_name
           FROM rooms r
           JOIN properties p ON p.id = r.property_id
           ${propertyId ? 'WHERE r.property_id = ?' : ''}
           ORDER BY p.name ASC, r.room_number ASC`
        )
        .all(...(propertyId ? [propertyId] : [])) as Array<{
        id: string;
        room_number: string;
        category_name: string;
        price_per_night: number;
        property_name: string;
      }>;

      const rows = rooms.map((r) => {
        const stats = db
          .prepare(
            `SELECT COUNT(DISTINCT hb.id) as bookings_cnt,
                    COALESCE(SUM(hb.nights), 0) as nights_cnt,
                    COALESCE(SUM(hbr.subtotal), 0) as room_rev
             FROM homestay_booking_rooms hbr
             JOIN homestay_bookings hb ON hb.id = hbr.homestay_booking_id
             WHERE hbr.room_id = ?
               AND hb.check_in_date BETWEEN ? AND ?
               AND hb.booking_status != 'CANCELLED'`
          )
          .get(r.id, startDate, endDate) as { bookings_cnt: number; nights_cnt: number; room_rev: number };
        return {
          propertyName: r.property_name,
          roomNumber: r.room_number,
          category: r.category_name,
          baseRate: roundMoney(r.price_per_night),
          bookingsCount: stats?.bookings_cnt ?? 0,
          nightsSold: stats?.nights_cnt ?? 0,
          revenue: roundMoney(stats?.room_rev ?? 0),
        };
      });

      return {
        reportType,
        title: 'Room-Wise Revenue Report',
        subtitle: `Period: ${startDate} to ${endDate}`,
        generatedAt,
        summary: [
          { label: 'Total Rooms', value: String(rows.length) },
          { label: 'Nights Sold', value: String(rows.reduce((s, r) => s + Number(r.nightsSold), 0)) },
          { label: 'Total Room Revenue', value: formatInr(rows.reduce((s, r) => s + Number(r.revenue), 0)) },
        ],
        columns: [
          { key: 'propertyName', label: 'Property' },
          { key: 'roomNumber', label: 'Room' },
          { key: 'category', label: 'Category' },
          { key: 'baseRate', label: 'Nightly Rate', align: 'right', isCurrency: true },
          { key: 'bookingsCount', label: 'Bookings', align: 'right' },
          { key: 'nightsSold', label: 'Nights Sold', align: 'right' },
          { key: 'revenue', label: 'Room Revenue', align: 'right', isCurrency: true },
        ],
        rows,
      };
    }

    case 'property_wise_revenue': {
      const prof = getProfitabilityAnalytics(db, { startDate, endDate, label: `${startDate} to ${endDate}` });
      const rows = prof.properties.map((p) => ({
        propertyName: p.propertyName,
        status: p.status,
        roomsCount: p.roomsCount,
        bookingsCount: p.bookingsCount,
        revenue: p.revenue,
        collected: p.collected,
        expenses: p.expenses,
        netProfit: p.netProfit,
      }));
      return {
        reportType,
        title: 'Property-Wise Revenue & Profit Report',
        subtitle: `Period: ${startDate} to ${endDate}`,
        generatedAt,
        summary: [
          { label: 'Properties', value: String(rows.length) },
          { label: 'Homestay Revenue', value: formatInr(rows.reduce((s, r) => s + Number(r.revenue), 0)) },
          { label: 'Property Expenses', value: formatInr(rows.reduce((s, r) => s + Number(r.expenses), 0)) },
          { label: 'Net Property Profit', value: formatInr(rows.reduce((s, r) => s + Number(r.netProfit), 0)) },
        ],
        columns: [
          { key: 'propertyName', label: 'Property' },
          { key: 'status', label: 'Status' },
          { key: 'roomsCount', label: 'Rooms', align: 'right' },
          { key: 'bookingsCount', label: 'Bookings', align: 'right' },
          { key: 'revenue', label: 'Revenue', align: 'right', isCurrency: true },
          { key: 'collected', label: 'Collected', align: 'right', isCurrency: true },
          { key: 'expenses', label: 'Expenses', align: 'right', isCurrency: true },
          { key: 'netProfit', label: 'Net Profit', align: 'right', isCurrency: true },
        ],
        rows,
      };
    }

    case 'customer_booking_history': {
      const customers = db.prepare('SELECT * FROM customers ORDER BY name ASC').all() as Array<{
        id: string;
        name: string;
        phone: string;
        email: string | null;
      }>;
      const rows: Array<Record<string, string | number>> = [];
      for (const c of customers) {
        const vbs = db
          .prepare('SELECT id, agreed_amount, booking_status, cancellation_fee FROM venue_bookings WHERE customer_id = ?')
          .all(c.id) as Array<{ id: string; agreed_amount: number; booking_status: string; cancellation_fee: number }>;
        const hbs = db
          .prepare('SELECT id, agreed_price, booking_status, cancellation_fee FROM homestay_bookings WHERE customer_id = ?')
          .all(c.id) as Array<{ id: string; agreed_price: number; booking_status: string; cancellation_fee: number }>;

        let totalBilled = 0;
        let totalPaid = 0;
        let balance = 0;
        for (const vb of vbs) {
          const totals = getPaymentTotalsForBooking(db, 'VENUE', vb.id);
          const fin = computeBookingFinancials({
            agreedAmount: vb.agreed_amount,
            bookingStatus: vb.booking_status,
            cancellationFee: vb.cancellation_fee,
            totalPaid: totals.totalPaid,
            totalRefunded: totals.totalRefunded,
          });
          totalBilled += fin.effectiveRevenue;
          totalPaid += fin.netPaid;
          balance += fin.balanceDue;
        }
        for (const hb of hbs) {
          const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', hb.id);
          const fin = computeBookingFinancials({
            agreedAmount: hb.agreed_price,
            bookingStatus: hb.booking_status,
            cancellationFee: hb.cancellation_fee,
            totalPaid: totals.totalPaid,
            totalRefunded: totals.totalRefunded,
          });
          totalBilled += fin.effectiveRevenue;
          totalPaid += fin.netPaid;
          balance += fin.balanceDue;
        }

        rows.push({
          name: c.name,
          phone: canViewContact ? c.phone : maskPhone(c.phone),
          email: canViewContact ? (c.email || '-') : maskEmail(c.email),
          venueBookings: vbs.length,
          homestayBookings: hbs.length,
          totalBilled: roundMoney(totalBilled),
          totalPaid: roundMoney(totalPaid),
          outstanding: roundMoney(balance),
        });
      }

      return {
        reportType,
        title: 'Customer Booking History & Spend',
        subtitle: 'All registered customers and cumulative transaction history',
        generatedAt,
        summary: [
          { label: 'Total Customers', value: String(rows.length) },
          { label: 'Cumulative Billed', value: formatInr(rows.reduce((s, r) => s + Number(r.totalBilled), 0)) },
          { label: 'Total Collected', value: formatInr(rows.reduce((s, r) => s + Number(r.totalPaid), 0)) },
          { label: 'Total Outstanding', value: formatInr(rows.reduce((s, r) => s + Number(r.outstanding), 0)) },
        ],
        columns: [
          { key: 'name', label: 'Customer' },
          { key: 'phone', label: 'Mobile' },
          { key: 'email', label: 'Email' },
          { key: 'venueBookings', label: 'Venue', align: 'right' },
          { key: 'homestayBookings', label: 'Homestay', align: 'right' },
          { key: 'totalBilled', label: 'Total Billed', align: 'right', isCurrency: true },
          { key: 'totalPaid', label: 'Total Paid', align: 'right', isCurrency: true },
          { key: 'outstanding', label: 'Outstanding', align: 'right', isCurrency: true },
        ],
        rows,
      };
    }

    case 'outstanding_payments': {
      const rows: Array<Record<string, string | number>> = [];
      const vbs = db
        .prepare(
          `SELECT vb.*, v.name as venue_name FROM venue_bookings vb JOIN venues v ON v.id = vb.venue_id ORDER BY vb.event_date ASC`
        )
        .all() as Array<Record<string, unknown>>;
      for (const vb of vbs) {
        const totals = getPaymentTotalsForBooking(db, 'VENUE', String(vb.id));
        const fin = computeBookingFinancials({
          agreedAmount: Number(vb.agreed_amount),
          bookingStatus: String(vb.booking_status),
          cancellationFee: Number(vb.cancellation_fee || 0),
          totalPaid: totals.totalPaid,
          totalRefunded: totals.totalRefunded,
        });
        if (fin.balanceDue > 0.01) {
          rows.push({
            bookingCode: String(vb.booking_code),
            category: 'Venue',
            asset: String(vb.venue_name),
            customer: String(vb.customer_name),
            mobile: canViewContact ? String(vb.primary_phone) : maskPhone(String(vb.primary_phone)),
            dueDate: String(vb.payment_due_date || vb.event_date),
            totalAmount: fin.effectiveRevenue,
            netPaid: fin.netPaid,
            balanceDue: fin.balanceDue,
          });
        }
      }

      const hbs = db
        .prepare(
          `SELECT hb.*, p.name as property_name FROM homestay_bookings hb JOIN properties p ON p.id = hb.property_id ORDER BY hb.check_in_date ASC`
        )
        .all() as Array<Record<string, unknown>>;
      for (const hb of hbs) {
        const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', String(hb.id));
        const fin = computeBookingFinancials({
          agreedAmount: Number(hb.agreed_price),
          bookingStatus: String(hb.booking_status),
          cancellationFee: Number(hb.cancellation_fee || 0),
          totalPaid: totals.totalPaid,
          totalRefunded: totals.totalRefunded,
        });
        if (fin.balanceDue > 0.01) {
          rows.push({
            bookingCode: String(hb.booking_code),
            category: 'Homestay',
            asset: String(hb.property_name),
            customer: String(hb.customer_name),
            mobile: canViewContact ? String(hb.mobile_number) : maskPhone(String(hb.mobile_number)),
            dueDate: String(hb.payment_due_date || hb.check_in_date),
            totalAmount: fin.effectiveRevenue,
            netPaid: fin.netPaid,
            balanceDue: fin.balanceDue,
          });
        }
      }

      return {
        reportType,
        title: 'Outstanding Payments Report',
        subtitle: 'All bookings with pending receivable balances',
        generatedAt,
        summary: [
          { label: 'Pending Bookings', value: String(rows.length) },
          { label: 'Total Receivable', value: formatInr(rows.reduce((s, r) => s + Number(r.balanceDue), 0)) },
        ],
        columns: [
          { key: 'bookingCode', label: 'Booking ID' },
          { key: 'category', label: 'Module' },
          { key: 'asset', label: 'Venue / Property' },
          { key: 'customer', label: 'Customer' },
          { key: 'mobile', label: 'Mobile' },
          { key: 'dueDate', label: 'Due Date' },
          { key: 'totalAmount', label: 'Total Amount', align: 'right', isCurrency: true },
          { key: 'netPaid', label: 'Net Paid', align: 'right', isCurrency: true },
          { key: 'balanceDue', label: 'Balance Due', align: 'right', isCurrency: true },
        ],
        rows,
      };
    }

    case 'payment_collection_history': {
      const payments = db
        .prepare(
          `SELECT * FROM payments
           WHERE payment_date BETWEEN ? AND ? AND is_voided = 0
           ORDER BY payment_date DESC, created_at DESC`
        )
        .all(startDate, endDate) as Array<{
        receipt_number: string;
        payment_date: string;
        booking_code: string;
        booking_category: string;
        customer_name: string;
        entry_type: string;
        payment_method: PaymentMethod;
        transaction_ref: string | null;
        amount: number;
      }>;

      let grossCollected = 0;
      let refunds = 0;
      const rows = payments.map((p) => {
        if (p.entry_type === 'REFUND') refunds = roundMoney(refunds + p.amount);
        else grossCollected = roundMoney(grossCollected + p.amount);
        return {
          receiptNumber: p.receipt_number,
          paymentDate: p.payment_date,
          bookingCode: p.booking_code,
          category: p.booking_category === 'VENUE' ? 'Venue' : 'Homestay',
          customerName: p.customer_name,
          entryType: p.entry_type,
          method: PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method,
          transactionRef: p.transaction_ref || '-',
          amount: p.entry_type === 'REFUND' ? -p.amount : p.amount,
        };
      });

      return {
        reportType,
        title: 'Payment Collection & Refund History',
        subtitle: `Period: ${startDate} to ${endDate}`,
        generatedAt,
        summary: [
          { label: 'Transactions', value: String(rows.length) },
          { label: 'Gross Collected', value: formatInr(grossCollected) },
          { label: 'Refunds Issued', value: formatInr(refunds) },
          { label: 'Net Collected', value: formatInr(roundMoney(grossCollected - refunds)) },
        ],
        columns: [
          { key: 'receiptNumber', label: 'Receipt #' },
          { key: 'paymentDate', label: 'Date' },
          { key: 'bookingCode', label: 'Booking ID' },
          { key: 'category', label: 'Category' },
          { key: 'customerName', label: 'Customer' },
          { key: 'entryType', label: 'Type' },
          { key: 'method', label: 'Method' },
          { key: 'transactionRef', label: 'Reference' },
          { key: 'amount', label: 'Amount', align: 'right', isCurrency: true },
        ],
        rows,
      };
    }

    case 'expenses': {
      const expenses = db
        .prepare(
          `SELECT e.*, p.name as property_name, v.name as venue_name
           FROM expenses e
           LEFT JOIN properties p ON p.id = e.property_id
           LEFT JOIN venues v ON v.id = e.venue_id
           WHERE e.expense_date BETWEEN ? AND ?
           ORDER BY e.expense_date DESC`
        )
        .all(startDate, endDate) as Array<{
        expense_code: string;
        expense_date: string;
        category: ExpenseCategory;
        title: string;
        scope: string;
        property_name: string | null;
        venue_name: string | null;
        vendor_name: string | null;
        payment_method: PaymentMethod;
        amount: number;
      }>;

      const rows = expenses.map((e) => ({
        expenseCode: e.expense_code,
        expenseDate: e.expense_date,
        category: EXPENSE_CATEGORY_LABELS[e.category] || e.category,
        title: e.title,
        scope: e.scope,
        linkedTo: e.property_name || e.venue_name || 'Business / Booking',
        vendor: e.vendor_name || '-',
        method: PAYMENT_METHOD_LABELS[e.payment_method] || e.payment_method,
        amount: roundMoney(e.amount),
      }));

      return {
        reportType,
        title: 'Operational & Booking Expenses Report',
        subtitle: `Period: ${startDate} to ${endDate}`,
        generatedAt,
        summary: [
          { label: 'Expense Entries', value: String(rows.length) },
          { label: 'Total Expenses', value: formatInr(rows.reduce((s, r) => s + Number(r.amount), 0)) },
        ],
        columns: [
          { key: 'expenseCode', label: 'Expense ID' },
          { key: 'expenseDate', label: 'Date' },
          { key: 'category', label: 'Category' },
          { key: 'title', label: 'Description' },
          { key: 'scope', label: 'Scope' },
          { key: 'linkedTo', label: 'Linked Entity' },
          { key: 'vendor', label: 'Vendor' },
          { key: 'method', label: 'Method' },
          { key: 'amount', label: 'Amount', align: 'right', isCurrency: true },
        ],
        rows,
      };
    }

    case 'net_profit': {
      const prof = getProfitabilityAnalytics(db, { startDate, endDate, label: `${startDate} to ${endDate}` });
      const rows = [
        {
          segment: 'Venue Operations',
          bookings: prof.venueOperations.bookingsCount,
          revenue: prof.venueOperations.revenue,
          collected: prof.venueOperations.collected,
          expenses: prof.venueOperations.expenses,
          netProfit: prof.venueOperations.netProfit,
        },
        {
          segment: 'Homestay Operations',
          bookings: prof.homestayOperations.bookingsCount,
          revenue: prof.homestayOperations.revenue,
          collected: prof.homestayOperations.collected,
          expenses: prof.homestayOperations.expenses,
          netProfit: prof.homestayOperations.netProfit,
        },
        ...prof.properties.map((p) => ({
          segment: `Property: ${p.propertyName}`,
          bookings: p.bookingsCount,
          revenue: p.revenue,
          collected: p.collected,
          expenses: p.expenses,
          netProfit: p.netProfit,
        })),
        {
          segment: 'General Business Overhead',
          bookings: 0,
          revenue: 0,
          collected: 0,
          expenses: prof.overall.generalExpenses,
          netProfit: -prof.overall.generalExpenses,
        },
        {
          segment: 'OVERALL BUSINESS NET',
          bookings: prof.venueOperations.bookingsCount + prof.homestayOperations.bookingsCount,
          revenue: prof.overall.totalRevenue,
          collected: roundMoney(prof.venueOperations.collected + prof.homestayOperations.collected),
          expenses: prof.overall.totalExpenses,
          netProfit: prof.overall.netProfit,
        },
      ];

      return {
        reportType,
        title: 'Net Profitability Report',
        subtitle: `Period: ${startDate} to ${endDate}`,
        generatedAt,
        summary: [
          { label: 'Total Revenue', value: formatInr(prof.overall.totalRevenue) },
          { label: 'Total Expenses', value: formatInr(prof.overall.totalExpenses) },
          { label: 'Net Profit', value: formatInr(prof.overall.netProfit) },
          { label: 'Profit Margin', value: `${prof.overall.marginPct}%` },
        ],
        columns: [
          { key: 'segment', label: 'Segment / Property' },
          { key: 'bookings', label: 'Bookings', align: 'right' },
          { key: 'revenue', label: 'Revenue', align: 'right', isCurrency: true },
          { key: 'collected', label: 'Net Collected', align: 'right', isCurrency: true },
          { key: 'expenses', label: 'Expenses', align: 'right', isCurrency: true },
          { key: 'netProfit', label: 'Net Profit', align: 'right', isCurrency: true },
        ],
        rows,
      };
    }

    case 'cancelled_bookings': {
      const rows: Array<Record<string, string | number>> = [];
      const cvbs = db
        .prepare(
          `SELECT vb.*, v.name as venue_name FROM venue_bookings vb JOIN venues v ON v.id = vb.venue_id
           WHERE vb.booking_status = 'CANCELLED' AND vb.event_date BETWEEN ? AND ?`
        )
        .all(startDate, endDate) as Array<Record<string, unknown>>;

      for (const vb of cvbs) {
        const totals = getPaymentTotalsForBooking(db, 'VENUE', String(vb.id));
        rows.push({
          bookingCode: String(vb.booking_code),
          category: 'Venue',
          asset: String(vb.venue_name),
          customerName: String(vb.customer_name),
          scheduleDate: String(vb.event_date),
          originalAmount: roundMoney(Number(vb.agreed_amount)),
          cancellationFee: roundMoney(Number(vb.cancellation_fee || 0)),
          paidBeforeCancel: totals.totalPaid,
          refunded: totals.totalRefunded,
          reason: String(vb.cancellation_reason || '-'),
        });
      }

      const chbs = db
        .prepare(
          `SELECT hb.*, p.name as property_name FROM homestay_bookings hb JOIN properties p ON p.id = hb.property_id
           WHERE hb.booking_status = 'CANCELLED' AND hb.check_in_date BETWEEN ? AND ?`
        )
        .all(startDate, endDate) as Array<Record<string, unknown>>;

      for (const hb of chbs) {
        const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', String(hb.id));
        rows.push({
          bookingCode: String(hb.booking_code),
          category: 'Homestay',
          asset: String(hb.property_name),
          customerName: String(hb.customer_name),
          scheduleDate: `${hb.check_in_date} -> ${hb.check_out_date}`,
          originalAmount: roundMoney(Number(hb.agreed_price)),
          cancellationFee: roundMoney(Number(hb.cancellation_fee || 0)),
          paidBeforeCancel: totals.totalPaid,
          refunded: totals.totalRefunded,
          reason: String(hb.cancellation_reason || '-'),
        });
      }

      return {
        reportType,
        title: 'Cancelled Bookings & Refunds Report',
        subtitle: `Period: ${startDate} to ${endDate}`,
        generatedAt,
        summary: [
          { label: 'Cancelled Bookings', value: String(rows.length) },
          { label: 'Retained Fees', value: formatInr(rows.reduce((s, r) => s + Number(r.cancellationFee), 0)) },
          { label: 'Total Refunded', value: formatInr(rows.reduce((s, r) => s + Number(r.refunded), 0)) },
        ],
        columns: [
          { key: 'bookingCode', label: 'Booking ID' },
          { key: 'category', label: 'Module' },
          { key: 'asset', label: 'Venue / Property' },
          { key: 'customerName', label: 'Customer' },
          { key: 'scheduleDate', label: 'Scheduled Date' },
          { key: 'originalAmount', label: 'Original Amount', align: 'right', isCurrency: true },
          { key: 'cancellationFee', label: 'Retained Fee', align: 'right', isCurrency: true },
          { key: 'paidBeforeCancel', label: 'Paid', align: 'right', isCurrency: true },
          { key: 'refunded', label: 'Refunded', align: 'right', isCurrency: true },
          { key: 'reason', label: 'Reason' },
        ],
        rows,
      };
    }

    default: {
      throw new Error(`Unsupported report type: ${reportType}`);
    }
  }
}

export function resolveReportDates(
  reportType: ReportType,
  startDate?: string,
  endDate?: string
): { startDate: string; endDate: string } {
  const today = todayYmd();
  if (startDate && endDate) return { startDate, endDate };
  if (reportType === 'daily_bookings') return { startDate: today, endDate: today };
  if (reportType === 'weekly_bookings') return { startDate: addDaysYmd(today, -6), endDate: today };
  const ym = today.slice(0, 7);
  const [y, m] = ym.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { startDate: `${ym}-01`, endDate: `${ym}-${String(lastDay).padStart(2, '0')}` };
}
