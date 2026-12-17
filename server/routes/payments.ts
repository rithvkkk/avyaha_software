import { Router } from 'express';
import { z } from 'zod';
import { PaymentMethod } from '../../shared/types.js';
import { getDb, runInTransaction } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { generatePaymentReceiptPdfBuffer } from '../services/exports.js';
import { computeBookingFinancials, getPaymentTotalsForBooking, roundMoney } from '../services/finance.js';
import { HttpError, recordPaymentInTx } from '../services/payments.js';
import { isValidYmd } from '../utils/dates.js';

export const paymentsRouter = Router();
paymentsRouter.use(authenticateSession);

paymentsRouter.get('/', requirePermission('viewPayments'), (req, res) => {
  const db = getDb();
  const category = req.query.category ? String(req.query.category) : '';
  const method = req.query.method ? String(req.query.method) : '';
  const entryType = req.query.entryType ? String(req.query.entryType) : '';
  const startDate = req.query.startDate ? String(req.query.startDate) : '';
  const endDate = req.query.endDate ? String(req.query.endDate) : '';
  const search = req.query.search ? String(req.query.search).trim() : '';

  const rows = db
    .prepare(
      `SELECT p.*, u.name as created_by_name
       FROM payments p
       LEFT JOIN users u ON u.id = p.created_by
       WHERE p.is_voided = 0
         AND (? = '' OR p.booking_category = ?)
         AND (? = '' OR p.payment_method = ?)
         AND (? = '' OR p.entry_type = ?)
         AND (? = '' OR p.payment_date >= ?)
         AND (? = '' OR p.payment_date <= ?)
         AND (? = '' OR p.receipt_number LIKE ? OR p.booking_code LIKE ? OR p.customer_name LIKE ? OR COALESCE(p.transaction_ref,'') LIKE ?)
       ORDER BY p.payment_date DESC, p.created_at DESC`
    )
    .all(
      category, category,
      method, method,
      entryType, entryType,
      startDate, startDate,
      endDate, endDate,
      search, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`
    ) as Array<Record<string, unknown>>;

  let totalCollected = 0;
  let totalRefunded = 0;
  for (const r of rows) {
    if (r.entry_type === 'REFUND') totalRefunded = roundMoney(totalRefunded + Number(r.amount));
    else totalCollected = roundMoney(totalCollected + Number(r.amount));
  }

  // Also return bookings with outstanding balances or refundable balances so the Record Payment modal is always accurate
  const openBookings: Array<{
    bookingCategory: 'VENUE' | 'HOMESTAY';
    bookingId: string;
    bookingCode: string;
    customerName: string;
    agreedAmount: number;
    netPaid: number;
    balanceDue: number;
    refundableAmount: number;
    bookingStatus: string;
    paymentStatus: string;
  }> = [];

  const vbs = db
    .prepare('SELECT id, booking_code, customer_name, agreed_amount, booking_status, cancellation_fee FROM venue_bookings ORDER BY created_at DESC')
    .all() as Array<{ id: string; booking_code: string; customer_name: string; agreed_amount: number; booking_status: string; cancellation_fee: number }>;
  for (const vb of vbs) {
    const totals = getPaymentTotalsForBooking(db, 'VENUE', vb.id);
    const fin = computeBookingFinancials({
      agreedAmount: vb.agreed_amount,
      bookingStatus: vb.booking_status,
      cancellationFee: vb.cancellation_fee,
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    openBookings.push({
      bookingCategory: 'VENUE',
      bookingId: vb.id,
      bookingCode: vb.booking_code,
      customerName: vb.customer_name,
      agreedAmount: fin.effectiveRevenue,
      netPaid: fin.netPaid,
      balanceDue: fin.balanceDue,
      refundableAmount: fin.refundableAmount,
      bookingStatus: vb.booking_status,
      paymentStatus: fin.paymentStatus,
    });
  }

  const hbs = db
    .prepare('SELECT id, booking_code, customer_name, agreed_price, booking_status, cancellation_fee FROM homestay_bookings ORDER BY created_at DESC')
    .all() as Array<{ id: string; booking_code: string; customer_name: string; agreed_price: number; booking_status: string; cancellation_fee: number }>;
  for (const hb of hbs) {
    const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', hb.id);
    const fin = computeBookingFinancials({
      agreedAmount: hb.agreed_price,
      bookingStatus: hb.booking_status,
      cancellationFee: hb.cancellation_fee,
      totalPaid: totals.totalPaid,
      totalRefunded: totals.totalRefunded,
    });
    openBookings.push({
      bookingCategory: 'HOMESTAY',
      bookingId: hb.id,
      bookingCode: hb.booking_code,
      customerName: hb.customer_name,
      agreedAmount: fin.effectiveRevenue,
      netPaid: fin.netPaid,
      balanceDue: fin.balanceDue,
      refundableAmount: fin.refundableAmount,
      bookingStatus: hb.booking_status,
      paymentStatus: fin.paymentStatus,
    });
  }

  res.json({
    payments: rows,
    summary: {
      totalCollected,
      totalRefunded,
      netCollected: roundMoney(totalCollected - totalRefunded),
    },
    bookingsSummary: openBookings,
  });
});

const createPaymentSchema = z.object({
  bookingCategory: z.enum(['VENUE', 'HOMESTAY']),
  bookingId: z.string().min(1),
  entryType: z.enum(['PAYMENT', 'REFUND']).default('PAYMENT'),
  paymentDate: z.string().refine(isValidYmd, 'Invalid payment date').optional(),
  amount: z.coerce.number().positive('Amount must be greater than zero'),
  paymentMethod: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CARD', 'OTHER']),
  transactionRef: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

paymentsRouter.post('/', requirePermission('managePayments', 'issueRefunds'), (req, res) => {
  const parsed = createPaymentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid payment entry' });
    return;
  }
  const d = parsed.data;
  if (d.entryType === 'REFUND' && !req.user!.permissions.issueRefunds) {
    res.status(403).json({ error: 'You do not have permission to issue refunds' });
    return;
  }
  if (d.entryType === 'PAYMENT' && !req.user!.permissions.managePayments) {
    res.status(403).json({ error: 'You do not have permission to record payments' });
    return;
  }

  const db = getDb();
  const actor = { id: req.user!.id, name: req.user!.name, role: req.user!.role };

  try {
    const result = runInTransaction(db, (tx) =>
      recordPaymentInTx(
        tx,
        {
          bookingCategory: d.bookingCategory,
          bookingId: d.bookingId,
          entryType: d.entryType,
          paymentDate: d.paymentDate,
          amount: d.amount,
          paymentMethod: d.paymentMethod as PaymentMethod,
          transactionRef: d.transactionRef,
          notes: d.notes,
        },
        actor
      )
    );
    res.status(201).json(result);
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Duplicate transaction reference detected' });
      return;
    }
    throw err;
  }
});

paymentsRouter.get('/:id/receipt.pdf', requirePermission('viewPayments', 'managePayments'), async (req, res) => {
  const db = getDb();
  try {
    const { buffer, filename } = await generatePaymentReceiptPdfBuffer(db, req.params.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});
