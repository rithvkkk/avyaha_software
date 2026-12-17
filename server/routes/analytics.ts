import { Request, Router } from 'express';
import { REPORT_EXTRA_PERMISSION, ReportType } from '../../shared/types.js';
import { getDb } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { getDashboardAnalytics, getProfitabilityAnalytics } from '../services/analytics.js';
import { generateReportExcelBuffer, generateReportPdfBuffer } from '../services/exports.js';
import { buildReportData, resolveReportDates } from '../services/reports.js';
import { getSystemSettings } from '../services/settings.js';
import { resolveDateFilterRange } from '../utils/dates.js';
import { HttpError, param, q, qDate, sendPdf } from '../utils/http.js';

export const analyticsRouter = Router();
analyticsRouter.use(authenticateSession);

const rangeOf = (req: Request) =>
  resolveDateFilterRange(q(req, 'preset') || 'month', qDate(req, 'startDate'), qDate(req, 'endDate'));

analyticsRouter.get('/dashboard', requirePermission('viewDashboard'), async (req, res) => {
  res.json(await getDashboardAnalytics(await getDb(), rangeOf(req), req.user!.permissions));
});

analyticsRouter.get('/profitability', requirePermission('viewProfitability'), async (req, res) => {
  res.json(await getProfitabilityAnalytics(await getDb(), rangeOf(req)));
});

const REPORT_TYPES: ReportType[] = [
  'daily_bookings',
  'weekly_bookings',
  'monthly_bookings',
  'venue_half_vs_full',
  'venue_morning_vs_evening',
  'homestay_occupancy',
  'room_wise_revenue',
  'property_wise_revenue',
  'customer_booking_history',
  'outstanding_payments',
  'payment_collection_history',
  'expenses',
  'net_profit',
  'cancelled_bookings',
];

async function loadReport(req: Request) {
  const type = param(req, 'type') as ReportType;
  if (!REPORT_TYPES.includes(type)) throw new HttpError(400, 'Unknown report type');
  const extra = REPORT_EXTRA_PERMISSION[type];
  if (extra && !req.user!.permissions[extra]) throw new HttpError(403, 'You do not have permission to view this report');
  const { startDate, endDate } = resolveReportDates(type, q(req, 'startDate'), q(req, 'endDate'));
  const report = await buildReportData(await getDb(), type, {
    startDate,
    endDate,
    propertyId: q(req, 'propertyId') || undefined,
    venueId: q(req, 'venueId') || undefined,
    canViewContact: req.user!.permissions.viewCustomerContact,
  });
  return { report, startDate, endDate, filename: `${type}-${startDate}-to-${endDate}` };
}

analyticsRouter.get('/reports/:type', requirePermission('viewReports'), async (req, res) => {
  const { report, startDate, endDate } = await loadReport(req);
  res.json({ report, startDate, endDate });
});

analyticsRouter.get('/reports/:type/export', requirePermission('exportReports'), async (req, res) => {
  const format = q(req, 'format').toLowerCase() || 'pdf';
  if (!['pdf', 'xlsx'].includes(format)) throw new HttpError(400, 'Format must be pdf or xlsx');
  const { report, filename } = await loadReport(req);
  const settings = await getSystemSettings(await getDb());
  if (format === 'pdf') {
    sendPdf(res, { buffer: await generateReportPdfBuffer(report, settings), filename: `${filename}.pdf` });
    return;
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
  res.send(await generateReportExcelBuffer(report, settings));
});
