import { EXPENSE_CATEGORY_LABELS, ExpenseCategory, PAYMENT_METHOD_LABELS, PaymentMethod, ReportType } from '../../shared/types.js';
import { dateRange, Db, Row, where } from '../db/connection.js';
import { maskEmail, maskPhone } from '../utils/crypto.js';
import { addDaysYmd, diffDaysYmd, eachDateInclusiveYmd, formatInr, isValidYmd, nowIso, todayYmd } from '../utils/dates.js';
import { HttpError } from '../utils/http.js';
import {
  bookingsWithBalance,
  countableRooms,
  getProfitabilityAnalytics,
  isRoomOccupied,
  staysBetween,
} from './analytics.js';
import { FINANCIAL_FIELDS, spendTotals } from './customers.js';
import { bookingFinancials, roundMoney, sumMoney } from './finance.js';
import { withNames } from './lookups.js';

export interface ReportPayload {
  reportType: ReportType;
  title: string;
  subtitle: string;
  generatedAt: string;
  summary: Array<{ label: string; value: string }>;
  columns: Array<{ key: string; label: string; align?: 'left' | 'right'; isCurrency?: boolean }>;
  rows: Array<Record<string, string | number>>;
}

export async function buildReportData(
  db: Db,
  reportType: ReportType,
  params: {
    startDate: string;
    endDate: string;
    propertyId?: string;
    venueId?: string;
    canViewContact?: boolean;
  }
): Promise<ReportPayload> {
  const { startDate, endDate, propertyId, venueId } = params;
  const canViewContact = params.canViewContact !== false;
  const generatedAt = nowIso();
  const within = dateRange(startDate, endDate);
  const phone = (value: string) => (canViewContact ? value : maskPhone(value));

  switch (reportType) {
    case 'daily_bookings':
    case 'weekly_bookings':
    case 'monthly_bookings': {
      const labelMap = {
        daily_bookings: 'Daily Bookings Report',
        weekly_bookings: 'Weekly Bookings Report',
        monthly_bookings: 'Monthly Bookings Report',
      };
      const [venue, homestay] = await Promise.all([
        db.venue_bookings
          .many(where({ event_date: within, venue_id: venueId }), { sort: { event_date: 1 } })
          .then((r) => withNames(db, r)),
        db.homestay_bookings
          .many(where({ check_in_date: within, property_id: propertyId }), { sort: { check_in_date: 1 } })
          .then((r) => withNames(db, r)),
      ]);
      const row = (b: Row, category: string, asset: string, contact: string, dates: string) => {
        const fin = bookingFinancials(b);
        return {
          bookingCode: b.booking_code,
          category,
          asset,
          customer: b.customer_name,
          contact: phone(contact),
          dates,
          status: b.booking_status,
          amount: fin.effectiveRevenue,
          paid: fin.netPaid,
          balance: fin.balanceDue,
        };
      };
      const rows = [
        ...venue.map((b) => row(b, 'Venue', b.venue_name, b.primary_phone, `${b.event_date} (${b.slot})`)),
        ...homestay.map((b) =>
          row(b, 'Homestay', b.property_name, b.mobile_number, `${b.check_in_date} -> ${b.check_out_date} (${b.nights}N)`)
        ),
      ];

      return {
        reportType,
        title: labelMap[reportType],
        subtitle: `Period: ${startDate} to ${endDate}`,
        generatedAt,
        summary: [
          { label: 'Total Bookings', value: String(rows.length) },
          { label: 'Effective Booking Value', value: formatInr(sumMoney(rows, (r) => r.amount)) },
          { label: 'Net Paid', value: formatInr(sumMoney(rows, (r) => r.paid)) },
          { label: 'Balance Due', value: formatInr(sumMoney(rows, (r) => r.balance)) },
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
      const [venues, bookings] = await Promise.all([
        db.venues.many(where({ _id: venueId }), { sort: { name: 1 } }),
        db.venue_bookings.many({ event_date: within, booking_status: { $ne: 'CANCELLED' } }),
      ]);
      const revenue = (list: Row[]) => sumMoney(list, (b) => bookingFinancials(b).effectiveRevenue);

      const rows = venues.map((v) => {
        const half = bookings.filter((b) => b.venue_id === v.id && b.booking_type === 'HALF_DAY');
        const full = bookings.filter((b) => b.venue_id === v.id && b.booking_type === 'FULL_DAY');
        const totalSlots = days * 2;
        return {
          venueName: v.name,
          totalAvailableSlots: totalSlots,
          halfDayBookings: half.length,
          fullDayBookings: full.length,
          utilizationPct: `${Math.min(100, Math.round(((half.length + full.length * 2) / totalSlots) * 1000) / 10)}%`,
          halfDayRevenue: revenue(half),
          fullDayRevenue: revenue(full),
          totalRevenue: revenue([...half, ...full]),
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
      const [venues, bookings] = await Promise.all([
        db.venues.many(where({ _id: venueId }), { sort: { name: 1 } }),
        db.venue_bookings.many({ event_date: within, booking_status: { $ne: 'CANCELLED' } }),
      ]);
      const revenue = (list: Row[]) => sumMoney(list, (b) => bookingFinancials(b).effectiveRevenue);

      const pct = (used: number) => `${Math.min(100, Math.round((used / days) * 1000) / 10)}%`;
      const rows = venues.map((v) => {
        const inSlot = (slot: string) => bookings.filter((b) => b.venue_id === v.id && b.slot === slot);
        const [morning, evening, full] = [inSlot('MORNING'), inSlot('EVENING'), inSlot('FULL_DAY')];
        return {
          venueName: v.name,
          daysInRange: days,
          morningOccupied: morning.length + full.length,
          eveningOccupied: evening.length + full.length,
          morningUtilPct: pct(morning.length + full.length),
          eveningUtilPct: pct(evening.length + full.length),
          morningRevenue: revenue(morning),
          eveningRevenue: revenue(evening),
          fullDayRevenue: revenue(full),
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
      const [properties, allRooms, stays] = await Promise.all([
        db.properties.many(where({ _id: propertyId }), { sort: { name: 1 } }),
        db.rooms.many({ status: { $ne: 'INACTIVE' } }),
        staysBetween(db, startDate, endDate),
      ]);
      const dates = eachDateInclusiveYmd(startDate, endDate);
      const rooms = countableRooms(allRooms);
      const rows = properties.map((p) => {
        const own = rooms.filter((r) => r.property_id === p.id);
        const available = own.length * dates.length;
        const occupied = own.reduce((n, r) => n + dates.filter((d) => isRoomOccupied(r, d, stays)).length, 0);
        return {
          propertyName: p.name,
          activeRooms: own.length,
          days: dates.length,
          availableRoomNights: available,
          occupiedRoomNights: occupied,
          occupancyPct: `${available > 0 ? Math.round((occupied / available) * 1000) / 10 : 0}%`,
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
      const [rooms, bookings] = await Promise.all([
        db.rooms.many(where({ property_id: propertyId }), { sort: { room_number: 1 } }).then((r) => withNames(db, r)),
        db.homestay_bookings.many({ check_in_date: within, booking_status: { $nin: ['CANCELLED', 'NO_SHOW'] } }),
      ]);
      const rows = rooms
        .sort((x, y) => String(x.property_name).localeCompare(String(y.property_name)))
        .map((r) => {
          const own = bookings.flatMap((b) =>
            (b.rooms as Row[]).filter((x) => x.room_id === r.id).map((x) => ({ nights: b.nights, subtotal: x.subtotal }))
          );
          return {
            propertyName: r.property_name,
            roomNumber: r.room_number,
            category: r.category_name,
            baseRate: roundMoney(r.price_per_night),
            bookingsCount: own.length,
            nightsSold: own.reduce((n, b) => n + b.nights, 0),
            revenue: sumMoney(own, (b) => b.subtotal),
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
      const prof = await getProfitabilityAnalytics(db, { startDate, endDate, label: `${startDate} to ${endDate}` });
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
      const [customers, venue, homestay] = await Promise.all([
        db.customers.many({}, { sort: { name: 1 } }),
        db.venue_bookings.many({}, { project: FINANCIAL_FIELDS }),
        db.homestay_bookings.many({}, { project: FINANCIAL_FIELDS }),
      ]);
      const venueBy = Map.groupBy(venue, (b) => b.customer_id);
      const homestayBy = Map.groupBy(homestay, (b) => b.customer_id);
      const rows = customers.map((c) => {
        const v = venueBy.get(c.id) ?? [];
        const h = homestayBy.get(c.id) ?? [];
        const totals = spendTotals([...v, ...h]);
        return {
          name: c.name,
          phone: phone(c.phone),
          email: canViewContact ? c.email || '-' : maskEmail(c.email),
          venueBookings: v.length,
          homestayBookings: h.length,
          totalBilled: totals.totalBilled,
          totalPaid: totals.totalSpent,
          outstanding: totals.outstandingBalance,
        };
      });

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
      const owing = await bookingsWithBalance(db);
      const named = await withNames(db, [...owing.venue, ...owing.homestay]);
      const rows = named.map((b) => {
        const fin = bookingFinancials(b);
        return {
          bookingCode: b.booking_code,
          category: b.event_date ? 'Venue' : 'Homestay',
          asset: b.venue_name ?? b.property_name,
          customer: b.customer_name,
          mobile: phone(b.primary_phone ?? b.mobile_number),
          dueDate: b.payment_due_date || b.event_date || b.check_in_date,
          totalAmount: fin.effectiveRevenue,
          netPaid: fin.netPaid,
          balanceDue: fin.balanceDue,
        };
      });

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
      const payments = await db.payments.many(
        { payment_date: within, is_voided: false },
        { sort: { payment_date: -1, created_at: -1 } }
      );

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
          method: PAYMENT_METHOD_LABELS[p.payment_method as PaymentMethod] || p.payment_method,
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
      const expenses = await withNames(
        db,
        await db.expenses.many({ expense_date: within }, { sort: { expense_date: -1 } })
      );

      const rows = expenses.map((e) => ({
        expenseCode: e.expense_code,
        expenseDate: e.expense_date,
        category: EXPENSE_CATEGORY_LABELS[e.category as ExpenseCategory] || e.category,
        title: e.title,
        scope: e.scope,
        linkedTo: e.property_name || e.venue_name || 'Business / Booking',
        vendor: e.vendor_name || '-',
        method: PAYMENT_METHOD_LABELS[e.payment_method as PaymentMethod] || e.payment_method,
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
      const prof = await getProfitabilityAnalytics(db, { startDate, endDate, label: `${startDate} to ${endDate}` });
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
      const [venue, homestay] = await Promise.all([
        db.venue_bookings.many({ booking_status: 'CANCELLED', event_date: within }),
        db.homestay_bookings.many({ booking_status: 'CANCELLED', check_in_date: within }),
      ]);
      const rows = (await withNames(db, [...venue, ...homestay])).map((b) => {
        const fin = bookingFinancials(b);
        return {
          bookingCode: b.booking_code,
          category: b.event_date ? 'Venue' : 'Homestay',
          asset: b.venue_name ?? b.property_name,
          customerName: b.customer_name,
          scheduleDate: b.event_date ?? `${b.check_in_date} -> ${b.check_out_date}`,
          originalAmount: fin.agreedAmount,
          cancellationFee: fin.effectiveRevenue,
          paidBeforeCancel: fin.totalPaid,
          refunded: fin.totalRefunded,
          reason: b.cancellation_reason || '-',
        };
      });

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
  if (startDate || endDate) {
    // These values end up in database queries and download file names, so they must be real dates.
    if (!startDate || !endDate || !isValidYmd(startDate) || !isValidYmd(endDate)) {
      throw new HttpError(400, 'Choose a valid start and end date');
    }
    if (endDate < startDate) throw new HttpError(400, 'End date must be on or after the start date');
    if (diffDaysYmd(startDate, endDate) > 1100) throw new HttpError(400, 'Reports can cover at most three years');
    return { startDate, endDate };
  }
  if (reportType === 'daily_bookings') return { startDate: today, endDate: today };
  if (reportType === 'weekly_bookings') return { startDate: addDaysYmd(today, -6), endDate: today };
  const ym = today.slice(0, 7);
  const [y, m] = ym.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { startDate: `${ym}-01`, endDate: `${ym}-${String(lastDay).padStart(2, '0')}` };
}
