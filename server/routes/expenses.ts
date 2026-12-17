import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { dateRange, Db, getDb, Row, runInTransaction, searchFilter, where } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { actorOf, logActivity } from '../services/audit.js';
import { roundMoney, sumMoney } from '../services/finance.js';
import { withNames } from '../services/lookups.js';
import { nextSequenceCode } from '../services/sequence.js';
import { getSystemSettings } from '../services/settings.js';
import { nowIso, todayYmd } from '../utils/dates.js';
import { HttpError, money, optionalText, param, parseBody, paymentMethod, q, qDate, ymd } from '../utils/http.js';

export const expensesRouter = Router();
expensesRouter.use(authenticateSession);

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** Adds the booking codes that the expense list shows next to each entry. */
async function withLinks(db: Db, rows: Row[]): Promise<Row[]> {
  const codes = async (store: Db['venue_bookings'], field: string) => {
    const ids = rows.map((r) => r[field]).filter(Boolean);
    const found = ids.length ? await store.many({ _id: { $in: ids } }, { project: { booking_code: 1 } }) : [];
    return new Map(found.map((b) => [b.id, b.booking_code]));
  };
  const [venue, homestay, named] = await Promise.all([
    codes(db.venue_bookings, 'venue_booking_id'),
    codes(db.homestay_bookings, 'homestay_booking_id'),
    withNames(db, rows),
  ]);
  return named.map((r) => ({
    ...r,
    venue_booking_code: venue.get(r.venue_booking_id) ?? null,
    homestay_booking_code: homestay.get(r.homestay_booking_id) ?? null,
  }));
}

expensesRouter.get('/', requirePermission('viewExpenses'), async (req, res) => {
  const db = await getDb();
  const search = q(req, 'search');
  const bookingIds = async (store: Db['venue_bookings']) =>
    search ? (await store.many(searchFilter(search, ['booking_code']), { project: { booking_code: 1 } })).map((b) => b.id) : [];
  const text = searchFilter(search, ['expense_code', 'title', 'vendor_name']);
  const rows = await db.expenses.many(
    {
      ...where({
        category: q(req, 'category'),
        scope: q(req, 'scope'),
        property_id: q(req, 'propertyId'),
        expense_date: dateRange(qDate(req, 'startDate'), qDate(req, 'endDate')),
      }),
      ...(search
        ? {
            $or: [
              ...text.$or,
              { venue_booking_id: { $in: await bookingIds(db.venue_bookings) } },
              { homestay_booking_id: { $in: await bookingIds(db.homestay_bookings) } },
            ],
          }
        : {}),
    },
    { sort: { expense_date: -1, created_at: -1 } }
  );
  res.json({ expenses: await withLinks(db, rows), totalAmount: sumMoney(rows, (r) => r.amount) });
});

const expenseFields = z.object({
  expenseDate: ymd('expense date'),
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
  title: z.string().trim().min(2).max(300),
  amount: money.positive('Expense amount must be greater than zero'),
  scope: z.enum(['VENUE_BOOKING', 'HOMESTAY_BOOKING', 'PROPERTY', 'VENUE', 'GENERAL']),
  venueId: optionalText,
  venueBookingId: optionalText,
  propertyId: optionalText,
  homestayBookingId: optionalText,
  paymentMethod,
  vendorName: optionalText,
  referenceNo: optionalText,
  notes: optionalText,
});
const createExpenseSchema = expenseFields.extend({
  expenseDate: ymd('expense date').optional(),
  paymentMethod: paymentMethod.default('CASH'),
});

type Links = Pick<z.infer<typeof expenseFields>, 'scope' | 'venueId' | 'venueBookingId' | 'propertyId' | 'homestayBookingId'>;

/** Keeps only the link that belongs to the chosen scope and checks that it exists. */
async function resolveLinks(db: Db, d: Links) {
  const links = {
    venue_id: null as string | null,
    venue_booking_id: null as string | null,
    property_id: null as string | null,
    homestay_booking_id: null as string | null,
  };
  const find = async (store: Db['venues'], id: string | null | undefined, label: string) => {
    const row = await store.get(id);
    if (!row) throw new HttpError(400, `Select the ${label} this expense belongs to`);
    return row;
  };
  if (d.scope === 'VENUE') links.venue_id = (await find(db.venues, d.venueId, 'venue')).id;
  if (d.scope === 'PROPERTY') links.property_id = (await find(db.properties, d.propertyId, 'property')).id;
  if (d.scope === 'VENUE_BOOKING') {
    const booking = await find(db.venue_bookings, d.venueBookingId, 'venue booking');
    links.venue_booking_id = booking.id;
    links.venue_id = booking.venue_id;
  }
  if (d.scope === 'HOMESTAY_BOOKING') {
    const booking = await find(db.homestay_bookings, d.homestayBookingId, 'homestay booking');
    links.homestay_booking_id = booking.id;
    links.property_id = booking.property_id;
  }
  return links;
}

expensesRouter.post('/', requirePermission('manageExpenses'), async (req, res) => {
  const d = parseBody(createExpenseSchema, req.body);
  const db = await getDb();
  const actor = actorOf(req);
  const expense = await runInTransaction(db, async (tx) => {
    const settings = await getSystemSettings(tx);
    const expenseDate = d.expenseDate ?? todayYmd();
    const now = nowIso();
    const row = {
      id: crypto.randomUUID(),
      expense_code: await nextSequenceCode(tx, settings.bookingPrefixes.expense, expenseDate),
      expense_date: expenseDate,
      category: d.category,
      title: d.title,
      amount: roundMoney(d.amount),
      scope: d.scope,
      ...(await resolveLinks(tx, d)),
      payment_method: d.paymentMethod,
      vendor_name: d.vendorName || null,
      reference_no: d.referenceNo || null,
      notes: d.notes || null,
      created_by: actor.id,
      updated_by: actor.id,
      created_at: now,
      updated_at: now,
    };
    await tx.expenses.insert(row);
    await logActivity(
      tx,
      actor,
      'CREATE',
      'EXPENSE',
      row.id,
      row.expense_code,
      `Recorded expense ${row.expense_code} "${row.title}" for ${rupees(row.amount)}`
    );
    return row;
  });
  res.status(201).json({ expense });
});

expensesRouter.put('/:id', requirePermission('manageExpenses'), async (req, res) => {
  const d = parseBody(expenseFields.partial(), req.body);
  const db = await getDb();
  const existing = await db.expenses.get(param(req, 'id'));
  if (!existing) throw new HttpError(404, 'Expense not found');

  const updated = {
    expense_date: d.expenseDate ?? existing.expense_date,
    category: d.category ?? existing.category,
    title: d.title ?? existing.title,
    amount: d.amount !== undefined ? roundMoney(d.amount) : existing.amount,
    scope: d.scope ?? existing.scope,
    ...(await resolveLinks(db, {
      scope: d.scope ?? existing.scope,
      venueId: d.venueId ?? existing.venue_id,
      venueBookingId: d.venueBookingId ?? existing.venue_booking_id,
      propertyId: d.propertyId ?? existing.property_id,
      homestayBookingId: d.homestayBookingId ?? existing.homestay_booking_id,
    })),
    payment_method: d.paymentMethod ?? existing.payment_method,
    vendor_name: d.vendorName !== undefined ? d.vendorName || null : existing.vendor_name,
    reference_no: d.referenceNo !== undefined ? d.referenceNo || null : existing.reference_no,
    notes: d.notes !== undefined ? d.notes || null : existing.notes,
    updated_by: req.user!.id,
    updated_at: nowIso(),
  };
  await db.expenses.patch(existing.id, updated);
  await logActivity(
    db,
    actorOf(req),
    'UPDATE',
    'EXPENSE',
    existing.id,
    existing.expense_code,
    `Updated expense ${existing.expense_code} "${updated.title}" (${rupees(existing.amount)} → ${rupees(updated.amount)})`
  );
  res.json({ expense: { ...existing, ...updated } });
});

expensesRouter.delete('/:id', requirePermission('manageExpenses'), async (req, res) => {
  const db = await getDb();
  const existing = await db.expenses.get(param(req, 'id'));
  if (!existing) throw new HttpError(404, 'Expense not found');
  await db.expenses.remove({ _id: existing.id });
  await logActivity(
    db,
    actorOf(req),
    'DELETE',
    'EXPENSE',
    existing.id,
    existing.expense_code,
    `Deleted expense ${existing.expense_code} "${existing.title}" (${rupees(existing.amount)})`
  );
  res.json({ ok: true });
});
