import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { getDb, runInTransaction } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { logActivity } from '../services/audit.js';
import { roundMoney } from '../services/finance.js';
import { nextSequenceCode } from '../services/sequence.js';
import { getSystemSettings } from '../services/settings.js';
import { isValidYmd, nowIso, todayYmd } from '../utils/dates.js';

export const expensesRouter = Router();
expensesRouter.use(authenticateSession);

expensesRouter.get('/', requirePermission('viewExpenses'), (req, res) => {
  const db = getDb();
  const category = req.query.category ? String(req.query.category) : '';
  const scope = req.query.scope ? String(req.query.scope) : '';
  const propertyId = req.query.propertyId ? String(req.query.propertyId) : '';
  const startDate = req.query.startDate ? String(req.query.startDate) : '';
  const endDate = req.query.endDate ? String(req.query.endDate) : '';
  const search = req.query.search ? String(req.query.search).trim() : '';

  const rows = db
    .prepare(
      `SELECT e.*, p.name as property_name, v.name as venue_name,
              vb.booking_code as venue_booking_code, hb.booking_code as homestay_booking_code,
              u.name as created_by_name
       FROM expenses e
       LEFT JOIN properties p ON p.id = e.property_id
       LEFT JOIN venues v ON v.id = e.venue_id
       LEFT JOIN venue_bookings vb ON vb.id = e.venue_booking_id
       LEFT JOIN homestay_bookings hb ON hb.id = e.homestay_booking_id
       LEFT JOIN users u ON u.id = e.created_by
       WHERE (? = '' OR e.category = ?)
         AND (? = '' OR e.scope = ?)
         AND (? = '' OR e.property_id = ?)
         AND (? = '' OR e.expense_date >= ?)
         AND (? = '' OR e.expense_date <= ?)
         AND (? = '' OR e.expense_code LIKE ? OR e.title LIKE ? OR COALESCE(e.vendor_name,'') LIKE ? OR COALESCE(vb.booking_code,'') LIKE ? OR COALESCE(hb.booking_code,'') LIKE ?)
       ORDER BY e.expense_date DESC, e.created_at DESC`
    )
    .all(
      category, category,
      scope, scope,
      propertyId, propertyId,
      startDate, startDate,
      endDate, endDate,
      search, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`
    ) as Array<Record<string, unknown>>;

  const totalAmount = roundMoney(rows.reduce((sum, r) => sum + Number(r.amount || 0), 0));
  res.json({ expenses: rows, totalAmount });
});

const expenseSchema = z.object({
  expenseDate: z.string().refine(isValidYmd, 'Invalid expense date').default(todayYmd()),
  category: z.enum([
    'STAFF',
    'CLEANING',
    'MAINTENANCE',
    'ELECTRICITY',
    'WATER',
    'DECORATION',
    'LAUNDRY',
    'HOUSEKEEPING',
    'REPAIRS',
    'PROPERTY_OPERATIONS',
    'OTHER',
  ]),
  title: z.string().min(2),
  amount: z.coerce.number().positive('Expense amount must be greater than zero'),
  scope: z.enum(['VENUE_BOOKING', 'HOMESTAY_BOOKING', 'PROPERTY', 'VENUE', 'GENERAL']),
  venueId: z.string().optional().nullable(),
  venueBookingId: z.string().optional().nullable(),
  propertyId: z.string().optional().nullable(),
  homestayBookingId: z.string().optional().nullable(),
  paymentMethod: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CARD', 'OTHER']).default('CASH'),
  vendorName: z.string().optional().nullable(),
  referenceNo: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

expensesRouter.post('/', requirePermission('manageExpenses'), (req, res) => {
  const parsed = expenseSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense payload' });
    return;
  }
  const d = parsed.data;
  const db = getDb();
  const actor = { id: req.user!.id, name: req.user!.name, role: req.user!.role };

  const expenseId = runInTransaction(db, (tx) => {
    const settings = getSystemSettings(tx);
    const code = nextSequenceCode(tx, settings.bookingPrefixes.expense || 'EXP', d.expenseDate, 3);
    const id = crypto.randomUUID();
    const now = nowIso();

    let resolvedVenueId = d.venueId || null;
    let resolvedPropertyId = d.propertyId || null;
    if (d.scope === 'VENUE_BOOKING' && d.venueBookingId) {
      const vb = tx.prepare('SELECT venue_id FROM venue_bookings WHERE id = ?').get(d.venueBookingId) as
        | { venue_id: string }
        | undefined;
      if (vb) resolvedVenueId = vb.venue_id;
    }
    if (d.scope === 'HOMESTAY_BOOKING' && d.homestayBookingId) {
      const hb = tx.prepare('SELECT property_id FROM homestay_bookings WHERE id = ?').get(d.homestayBookingId) as
        | { property_id: string }
        | undefined;
      if (hb) resolvedPropertyId = hb.property_id;
    }

    tx.prepare(
      `INSERT INTO expenses (
         id, expense_code, expense_date, category, title, amount, scope,
         venue_id, venue_booking_id, property_id, homestay_booking_id,
         payment_method, vendor_name, reference_no, notes, created_by, updated_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      code,
      d.expenseDate,
      d.category,
      d.title.trim(),
      roundMoney(d.amount),
      d.scope,
      d.scope === 'VENUE' || d.scope === 'VENUE_BOOKING' ? resolvedVenueId : null,
      d.scope === 'VENUE_BOOKING' ? (d.venueBookingId || null) : null,
      d.scope === 'PROPERTY' || d.scope === 'HOMESTAY_BOOKING' ? resolvedPropertyId : null,
      d.scope === 'HOMESTAY_BOOKING' ? (d.homestayBookingId || null) : null,
      d.paymentMethod,
      d.vendorName?.trim() || null,
      d.referenceNo?.trim() || null,
      d.notes?.trim() || null,
      actor.id,
      actor.id,
      now,
      now
    );

    logActivity(
      tx,
      actor,
      'CREATE',
      'EXPENSE',
      id,
      code,
      `Recorded expense ${code} "${d.title.trim()}" for ₹${roundMoney(d.amount).toLocaleString('en-IN')}`
    );
    return id;
  });

  const created = db.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId);
  res.status(201).json({ expense: created });
});

expensesRouter.put('/:id', requirePermission('manageExpenses'), (req, res) => {
  const parsed = expenseSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense update' });
    return;
  }
  const db = getDb();
  const existing = db.prepare('SELECT * FROM expenses WHERE id = ?').get(req.params.id) as
    | Record<string, string | number | null>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Expense not found' });
    return;
  }
  const d = parsed.data;
  const nextScope = d.scope ?? String(existing.scope);

  db.prepare(
    `UPDATE expenses SET
       expense_date = ?, category = ?, title = ?, amount = ?, scope = ?,
       venue_id = ?, venue_booking_id = ?, property_id = ?, homestay_booking_id = ?,
       payment_method = ?, vendor_name = ?, reference_no = ?, notes = ?,
       updated_by = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    d.expenseDate ?? existing.expense_date,
    d.category ?? existing.category,
    d.title?.trim() ?? existing.title,
    d.amount !== undefined ? roundMoney(d.amount) : existing.amount,
    nextScope,
    nextScope === 'VENUE' || nextScope === 'VENUE_BOOKING' ? (d.venueId !== undefined ? d.venueId : existing.venue_id) : null,
    nextScope === 'VENUE_BOOKING' ? (d.venueBookingId !== undefined ? d.venueBookingId : existing.venue_booking_id) : null,
    nextScope === 'PROPERTY' || nextScope === 'HOMESTAY_BOOKING' ? (d.propertyId !== undefined ? d.propertyId : existing.property_id) : null,
    nextScope === 'HOMESTAY_BOOKING' ? (d.homestayBookingId !== undefined ? d.homestayBookingId : existing.homestay_booking_id) : null,
    d.paymentMethod ?? existing.payment_method,
    d.vendorName !== undefined ? (d.vendorName?.trim() || null) : existing.vendor_name,
    d.referenceNo !== undefined ? (d.referenceNo?.trim() || null) : existing.reference_no,
    d.notes !== undefined ? (d.notes?.trim() || null) : existing.notes,
    req.user!.id,
    nowIso(),
    req.params.id
  );

  const updated = db.prepare('SELECT * FROM expenses WHERE id = ?').get(req.params.id);
  res.json({ expense: updated });
});

expensesRouter.delete('/:id', requirePermission('manageExpenses'), (req, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT id, expense_code, title FROM expenses WHERE id = ?').get(req.params.id) as
    | { id: string; expense_code: string; title: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Expense not found' });
    return;
  }
  db.prepare('DELETE FROM expenses WHERE id = ?').run(req.params.id);
  logActivity(
    db,
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'DELETE',
    'EXPENSE',
    existing.id,
    existing.expense_code,
    `Deleted expense ${existing.expense_code} "${existing.title}"`
  );
  res.json({ ok: true });
});
