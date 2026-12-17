import { Router } from 'express';
import { z } from 'zod';
import { dateRange, getDb, Row, runInTransaction, searchFilter, where } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { actorOf } from '../services/audit.js';
import { FINANCIAL_FIELDS } from '../services/customers.js';
import { generatePaymentReceiptPdfBuffer } from '../services/exports.js';
import { bookingFinancials, roundMoney, sumMoney } from '../services/finance.js';
import { withNames } from '../services/lookups.js';
import { BookingCategory, recordPaymentInTx, voidPaymentInTx } from '../services/payments.js';
import { todayYmd } from '../utils/dates.js';
import { HttpError, money, optionalDate, optionalText, param, parseBody, paymentMethod, q, qDate, sendPdf } from '../utils/http.js';

export const paymentsRouter = Router();
paymentsRouter.use(authenticateSession);

paymentsRouter.get('/', requirePermission('viewPayments'), async (req, res) => {
  const db = await getDb();
  const project = { ...FINANCIAL_FIELDS, customer_name: 1, created_at: 1 } as const;
  const [payments, venue, homestay] = await Promise.all([
    db.payments.many(
      {
        is_voided: false,
        ...where({
          booking_category: q(req, 'category'),
          payment_method: q(req, 'method'),
          entry_type: q(req, 'entryType'),
          payment_date: dateRange(qDate(req, 'startDate'), qDate(req, 'endDate')),
        }),
        ...searchFilter(q(req, 'search'), ['receipt_number', 'booking_code', 'customer_name', 'transaction_ref']),
      },
      { sort: { payment_date: -1, created_at: -1 } }
    ),
    db.venue_bookings.many({}, { project, sort: { created_at: -1 } }),
    db.homestay_bookings.many({}, { project, sort: { created_at: -1 } }),
  ]);

  const total = (type: string) => sumMoney(payments.filter((p) => p.entry_type === type), (p) => p.amount);
  const totalCollected = total('PAYMENT');
  const totalRefunded = total('REFUND');
  const option = (bookingCategory: BookingCategory) => (b: Row) => {
    const fin = bookingFinancials(b);
    return {
      bookingCategory,
      bookingId: b.id,
      bookingCode: b.booking_code,
      customerName: b.customer_name,
      agreedAmount: fin.effectiveRevenue,
      netPaid: fin.netPaid,
      balanceDue: fin.balanceDue,
      refundableAmount: fin.refundableAmount,
      bookingStatus: b.booking_status,
      paymentStatus: fin.paymentStatus,
    };
  };

  res.json({
    payments: await withNames(db, payments),
    summary: { totalCollected, totalRefunded, netCollected: roundMoney(totalCollected - totalRefunded) },
    // Only bookings that can still take a payment or a refund.
    bookingsSummary: [...venue.map(option('VENUE')), ...homestay.map(option('HOMESTAY'))].filter(
      (b) => b.balanceDue > 0 || b.netPaid > 0
    ),
  });
});

const createPaymentSchema = z.object({
  bookingCategory: z.enum(['VENUE', 'HOMESTAY']),
  bookingId: z.string().min(1),
  entryType: z.enum(['PAYMENT', 'REFUND']).default('PAYMENT'),
  paymentDate: optionalDate,
  amount: money.positive('Amount must be greater than zero'),
  paymentMethod,
  transactionRef: optionalText,
  notes: optionalText,
});

paymentsRouter.post('/', requirePermission('managePayments', 'issueRefunds'), async (req, res) => {
  const d = parseBody(createPaymentSchema, req.body);
  const permission = d.entryType === 'REFUND' ? 'issueRefunds' : 'managePayments';
  if (!req.user!.permissions[permission]) {
    throw new HttpError(403, `You do not have permission to ${d.entryType === 'REFUND' ? 'issue refunds' : 'record payments'}`);
  }
  if (d.paymentDate && d.paymentDate > todayYmd()) throw new HttpError(400, 'Payment date cannot be in the future');
  const db = await getDb();
  const result = await runInTransaction(db, (tx) => recordPaymentInTx(tx, d, actorOf(req)));
  res.status(201).json(result);
});

// Voiding rewrites financial history, so it needs the same trust as issuing refunds.
paymentsRouter.post('/:id/void', requirePermission('issueRefunds'), async (req, res) => {
  const { reason } = parseBody(z.object({ reason: z.string().trim().min(3, 'Enter a reason').max(500) }), req.body);
  const db = await getDb();
  res.json(await runInTransaction(db, (tx) => voidPaymentInTx(tx, param(req, 'id'), reason, actorOf(req))));
});

paymentsRouter.get('/:id/receipt.pdf', requirePermission('viewPayments', 'managePayments'), async (req, res) => {
  const db = await getDb();
  sendPdf(res, await generatePaymentReceiptPdfBuffer(db, param(req, 'id'), req.user!.permissions.viewCustomerContact));
});
