import { Router } from 'express';
import { ReportType } from '../../shared/types.js';
import { getDb } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { getDashboardAnalytics, getProfitabilityAnalytics } from '../services/analytics.js';
import { generateReportExcelBuffer, generateReportPdfBuffer } from '../services/exports.js';
import { buildReportData, resolveReportDates } from '../services/reports.js';
import { getSystemSettings } from '../services/settings.js';
import { resolveDateFilterRange } from '../utils/dates.js';

export const analyticsRouter = Router();
analyticsRouter.use(authenticateSession);

analyticsRouter.get('/dashboard', requirePermission('viewDashboard'), (req, res) => {
  const db = getDb();
  const preset = req.query.preset ? String(req.query.preset) : 'month';
  const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
  const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
  const range = resolveDateFilterRange(preset, startDate, endDate);
  const data = getDashboardAnalytics(db, range);
  res.json(data);
});

analyticsRouter.get('/profitability', requirePermission('viewProfitability'), (req, res) => {
  const db = getDb();
  const preset = req.query.preset ? String(req.query.preset) : 'month';
  const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
  const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
  const range = resolveDateFilterRange(preset, startDate, endDate);
  const data = getProfitabilityAnalytics(db, range);
  res.json(data);
});

const VALID_REPORT_TYPES: ReportType[] = [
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

analyticsRouter.get('/reports/:type', requirePermission('viewReports'), (req, res) => {
  const reportType = req.params.type as ReportType;
  if (!VALID_REPORT_TYPES.includes(reportType)) {
    res.status(400).json({ error: 'Unknown report type' });
    return;
  }
  const db = getDb();
  const { startDate, endDate } = resolveReportDates(
    reportType,
    req.query.startDate ? String(req.query.startDate) : undefined,
    req.query.endDate ? String(req.query.endDate) : undefined
  );

  const report = buildReportData(db, reportType, {
    startDate,
    endDate,
    propertyId: req.query.propertyId ? String(req.query.propertyId) : undefined,
    venueId: req.query.venueId ? String(req.query.venueId) : undefined,
    canViewContact: req.user!.permissions.viewCustomerContact,
  });

  res.json({ report, startDate, endDate });
});

analyticsRouter.get('/reports/:type/export', requirePermission('exportReports'), async (req, res) => {
  const reportType = req.params.type as ReportType;
  const format = String(req.query.format || 'pdf').toLowerCase();
  if (!VALID_REPORT_TYPES.includes(reportType)) {
    res.status(400).json({ error: 'Unknown report type' });
    return;
  }
  if (!['pdf', 'xlsx'].includes(format)) {
    res.status(400).json({ error: 'Format must be pdf or xlsx' });
    return;
  }

  const db = getDb();
  const { startDate, endDate } = resolveReportDates(
    reportType,
    req.query.startDate ? String(req.query.startDate) : undefined,
    req.query.endDate ? String(req.query.endDate) : undefined
  );
  const report = buildReportData(db, reportType, {
    startDate,
    endDate,
    propertyId: req.query.propertyId ? String(req.query.propertyId) : undefined,
    venueId: req.query.venueId ? String(req.query.venueId) : undefined,
    canViewContact: req.user!.permissions.viewCustomerContact,
  });
  const settings = getSystemSettings(db);

  if (format === 'pdf') {
    const buffer = await generateReportPdfBuffer(report, settings);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${reportType}-${startDate}-to-${endDate}.pdf"`);
    res.send(buffer);
    return;
  }

  const buffer = await generateReportExcelBuffer(report, settings);
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', `attachment; filename="${reportType}-${startDate}-to-${endDate}.xlsx"`);
  res.send(buffer);
});
