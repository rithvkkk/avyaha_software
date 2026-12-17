import React, { useEffect, useState } from 'react';
import { Plus, Search, Trash2, X } from 'lucide-react';
import {
  AuthUser,
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_SCOPE_LABELS,
  ExpenseCategory,
  ExpenseScope,
  PAYMENT_METHOD_LABELS,
  PaymentMethod,
} from '@shared/types';
import { useDebounced } from '../lib/hooks';
import { apiFetch } from '../lib/api';
import { formatDateDisplay, formatINR, todayLocalYmd } from '../lib/format';
import { EmptyText } from '../components/EmptyText';
import { ModalOverlay } from '../components/ModalOverlay';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { showError } from '../components/Toaster';

interface ExpenseRow {
  id: string;
  expense_code: string;
  expense_date: string;
  category: ExpenseCategory;
  title: string;
  amount: number;
  scope: ExpenseScope;
  venue_id: string | null;
  venue_booking_id: string | null;
  property_id: string | null;
  homestay_booking_id: string | null;
  property_name: string | null;
  venue_name: string | null;
  venue_booking_code: string | null;
  homestay_booking_code: string | null;
  payment_method: PaymentMethod;
  vendor_name: string | null;
  reference_no: string | null;
  notes: string | null;
}

export const ExpensesPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [totalAmount, setTotalAmount] = useState(0);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [scopeFilter, setScopeFilter] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search);

  const [venues, setVenues] = useState<Array<{ id: string; name: string }>>([]);
  const [properties, setProperties] = useState<Array<{ id: string; name: string }>>([]);
  const [venueBookings, setVenueBookings] = useState<Array<{ id: string; bookingCode: string; eventName: string }>>([]);
  const [homestayBookings, setHomestayBookings] = useState<Array<{ id: string; bookingCode: string; customerName: string }>>([]);

  const [showModal, setShowModal] = useState(false);
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null);
  const [form, setForm] = useState({
    expenseDate: todayLocalYmd(),
    category: 'MAINTENANCE' as ExpenseCategory,
    title: '',
    amount: '',
    scope: 'GENERAL' as ExpenseScope,
    venueId: '',
    venueBookingId: '',
    propertyId: '',
    homestayBookingId: '',
    paymentMethod: 'CASH' as PaymentMethod,
    vendorName: '',
    referenceNo: '',
    notes: '',
  });

  async function load() {
    const q = new URLSearchParams({ category: categoryFilter, scope: scopeFilter, search: debouncedSearch });
    const res = await apiFetch<{ expenses: ExpenseRow[]; totalAmount: number }>(`/api/expenses?${q.toString()}`);
    setExpenses(res.expenses);
    setTotalAmount(res.totalAmount);
  }

  async function loadLinks() {
    const [v, p, vb, hb] = await Promise.all([
      apiFetch<{ venues: Array<{ id: string; name: string }> }>('/api/venues'),
      apiFetch<{ properties: Array<{ id: string; name: string }> }>('/api/homestay/properties'),
      apiFetch<{ bookings: Array<{ id: string; bookingCode: string; eventName: string }> }>('/api/venues/bookings'),
      apiFetch<{ bookings: Array<{ id: string; bookingCode: string; customerName: string }> }>('/api/homestay/bookings'),
    ]);
    setVenues(v.venues);
    setProperties(p.properties);
    setVenueBookings(vb.bookings);
    setHomestayBookings(hb.bookings);
  }

  useEffect(() => {
    load();
  }, [categoryFilter, scopeFilter, debouncedSearch]);

  useEffect(() => {
    loadLinks();
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        expenseDate: form.expenseDate,
        category: form.category,
        title: form.title,
        amount: Number(form.amount),
        scope: form.scope,
        venueId: form.venueId || null,
        venueBookingId: form.venueBookingId || null,
        propertyId: form.propertyId || null,
        homestayBookingId: form.homestayBookingId || null,
        paymentMethod: form.paymentMethod,
        vendorName: form.vendorName || null,
        referenceNo: form.referenceNo || null,
        notes: form.notes || null,
      };
      if (editingExpenseId) {
        await apiFetch(`/api/expenses/${editingExpenseId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/expenses', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setShowModal(false);
      setEditingExpenseId(null);
      setForm({
        expenseDate: todayLocalYmd(),
        category: 'MAINTENANCE',
        title: '',
        amount: '',
        scope: 'GENERAL',
        venueId: '',
        venueBookingId: '',
        propertyId: '',
        homestayBookingId: '',
        paymentMethod: 'CASH',
        vendorName: '',
        referenceNo: '',
        notes: '',
      });
      await load();
    } catch (err: unknown) {
      showError(err, 'Failed to save expense');
    }
  }

  async function handleDelete(id: string) {
    if (!confirm('Delete this expense entry?')) return;
    await apiFetch(`/api/expenses/${id}`, { method: 'DELETE' });
    await load();
  }

  return (
    <div className="space-y-5">
      <div className="card-brand flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#B59652]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search expense ID, description, vendor..."
              className="w-full rounded-lg border border-[#D8CFBC] bg-white py-2 pr-3 pl-9 text-xs"
            />
          </div>
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs">
            <option value="">All Categories</option>
            {Object.entries(EXPENSE_CATEGORY_LABELS).map(([k, lbl]) => (
              <option key={k} value={k}>{lbl}</option>
            ))}
          </select>
          <select value={scopeFilter} onChange={(e) => setScopeFilter(e.target.value)} className="rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs">
            <option value="">All Scopes</option>
            {Object.entries(EXPENSE_SCOPE_LABELS).map(([k, lbl]) => (
              <option key={k} value={k}>{lbl}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-3">
          <div className="rounded-lg border border-[#E8C1C1] bg-[#FBECEC] px-3 py-1.5 text-xs font-semibold text-[#9E3A3A] tabular-nums">
            Filtered Total: {formatINR(totalAmount)}
          </div>
          {user.permissions.manageExpenses && (
            <button
              onClick={() => {
                setEditingExpenseId(null);
                setForm({
                  expenseDate: todayLocalYmd(),
                  category: 'MAINTENANCE',
                  title: '',
                  amount: '',
                  scope: 'GENERAL',
                  venueId: '',
                  venueBookingId: '',
                  propertyId: '',
                  homestayBookingId: '',
                  paymentMethod: 'CASH',
                  vendorName: '',
                  referenceNo: '',
                  notes: '',
                });
                setShowModal(true);
              }}
              className="btn-gold inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
            >
              <Plus className="h-3.5 w-3.5" /> Record Expense
            </button>
          )}
        </div>
      </div>

      <div className="card-brand overflow-hidden">
        <ResponsiveTable>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#C5A04A]/40 bg-[#172438] text-[#FAF8F2]">
              <tr>
                <th className="px-4 py-3 font-semibold">Expense ID</th>
                <th className="px-4 py-3 font-semibold">Date</th>
                <th className="px-4 py-3 font-semibold">Category</th>
                <th className="px-4 py-3 font-semibold">Description & Vendor</th>
                <th className="px-4 py-3 font-semibold">Linked Scope</th>
                <th className="px-4 py-3 font-semibold">Method</th>
                <th className="px-4 py-3 font-semibold text-right">Amount</th>
                {user.permissions.manageExpenses && <th className="px-4 py-3 text-right font-semibold">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFE9DA]">
              {expenses.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-[#78746D]">
                    <EmptyText>No expenses recorded matching the selected filters.</EmptyText>
                  </td>
                </tr>
              ) : (
                expenses.map((e) => (
                  <tr key={e.id} className="hover:bg-[#FAF8F2]">
                    <td className="px-4 py-3 font-bold text-[#172438]">{e.expense_code}</td>
                    <td className="px-4 py-3">{formatDateDisplay(e.expense_date)}</td>
                    <td className="px-4 py-3">
                      <span className="rounded-md bg-[#EDE6D8] px-2 py-0.5 text-[10px] font-semibold text-[#172438]">
                        {EXPENSE_CATEGORY_LABELS[e.category] || e.category}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[#172438]">{e.title}</div>
                      {e.vendor_name && <div className="text-[11px] text-[#6B6860]">Vendor: {e.vendor_name}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-[#252525]">{EXPENSE_SCOPE_LABELS[e.scope]}</div>
                      <div className="text-[11px] text-[#6B6860]">
                        {e.venue_booking_code || e.homestay_booking_code || e.property_name || e.venue_name || 'Operations'}
                      </div>
                    </td>
                    <td className="px-4 py-3">{PAYMENT_METHOD_LABELS[e.payment_method] || e.payment_method}</td>
                    <td className="px-4 py-3 text-right font-bold text-[#9E3A3A] tabular-nums">{formatINR(e.amount)}</td>
                    {user.permissions.manageExpenses && (
                      <td className="px-4 py-3 text-right space-x-2">
                        <button
                          onClick={() => {
                            setEditingExpenseId(e.id);
                            setForm({
                              expenseDate: e.expense_date,
                              category: e.category,
                              title: e.title,
                              amount: String(e.amount),
                              scope: e.scope,
                              venueId: e.venue_id || '',
                              venueBookingId: e.venue_booking_id || '',
                              propertyId: e.property_id || '',
                              homestayBookingId: e.homestay_booking_id || '',
                              paymentMethod: e.payment_method,
                              vendorName: e.vendor_name || '',
                              referenceNo: e.reference_no || '',
                              notes: e.notes || '',
                            });
                            setShowModal(true);
                          }}
                          className="text-xs font-semibold text-[#967730] hover:underline"
                        >
                          Edit
                        </button>
                        <button onClick={() => handleDelete(e.id)} className="text-[#9E3A3A] hover:text-[#7D2B2B] align-middle" aria-label="Delete">
                          <Trash2 className="h-4 w-4 inline" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </ResponsiveTable>
      </div>

      {showModal && (
        <ModalOverlay onClose={() => setShowModal(false)}>
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-[#C5A04A]/40 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#C5A04A]/30 bg-[#172438] px-5 py-4 text-white">
              <h3 className="font-display text-base font-semibold">{editingExpenseId ? 'Edit Expense' : 'Record Expense'}</h3>
              <button onClick={() => setShowModal(false)} className="rounded-lg p-1 text-[#C5A04A] hover:bg-white/10" aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <form onSubmit={handleSave} className="grid gap-3 p-5 sm:grid-cols-2 text-xs">
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Expense Date *</label>
                <input type="date" required value={form.expenseDate} onChange={(e) => setForm({ ...form, expenseDate: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Category *</label>
                <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as ExpenseCategory })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                  {Object.entries(EXPENSE_CATEGORY_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>{lbl}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block font-medium text-[#252525]">Title / Description *</label>
                <input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Floral Stage Decoration / AC Servicing" className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Amount (₹) *</label>
                <input type="number" required min="0.01" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Payment Method</label>
                <select value={form.paymentMethod} onChange={(e) => setForm({ ...form, paymentMethod: e.target.value as PaymentMethod })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                  {Object.entries(PAYMENT_METHOD_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>{lbl}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block font-medium text-[#252525]">Link Expense To *</label>
                <select value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value as ExpenseScope })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                  {Object.entries(EXPENSE_SCOPE_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>{lbl}</option>
                  ))}
                </select>
              </div>

              {form.scope === 'VENUE_BOOKING' && (
                <div className="sm:col-span-2">
                  <label className="mb-1 block font-medium text-[#252525]">Select Venue Booking</label>
                  <select required value={form.venueBookingId} onChange={(e) => setForm({ ...form, venueBookingId: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                    <option value="">Select booking...</option>
                    {venueBookings.map((vb) => (
                      <option key={vb.id} value={vb.id}>{vb.bookingCode} — {vb.eventName}</option>
                    ))}
                  </select>
                </div>
              )}

              {form.scope === 'HOMESTAY_BOOKING' && (
                <div className="sm:col-span-2">
                  <label className="mb-1 block font-medium text-[#252525]">Select Homestay Booking</label>
                  <select required value={form.homestayBookingId} onChange={(e) => setForm({ ...form, homestayBookingId: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                    <option value="">Select booking...</option>
                    {homestayBookings.map((hb) => (
                      <option key={hb.id} value={hb.id}>{hb.bookingCode} — {hb.customerName}</option>
                    ))}
                  </select>
                </div>
              )}

              {form.scope === 'PROPERTY' && (
                <div className="sm:col-span-2">
                  <label className="mb-1 block font-medium text-[#252525]">Select Property</label>
                  <select required value={form.propertyId} onChange={(e) => setForm({ ...form, propertyId: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                    <option value="">Select property...</option>
                    {properties.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
              )}

              {form.scope === 'VENUE' && (
                <div className="sm:col-span-2">
                  <label className="mb-1 block font-medium text-[#252525]">Select Venue</label>
                  <select required value={form.venueId} onChange={(e) => setForm({ ...form, venueId: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                    <option value="">Select venue...</option>
                    {venues.map((v) => (
                      <option key={v.id} value={v.id}>{v.name}</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="mb-1 block font-medium text-[#252525]">Vendor Name</label>
                <input value={form.vendorName} onChange={(e) => setForm({ ...form, vendorName: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Bill / Ref No</label>
                <input value={form.referenceNo} onChange={(e) => setForm({ ...form, referenceNo: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>

              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="btn-outline px-4 py-2">Cancel</button>
                <button type="submit" className="btn-gold px-4 py-2">Save Expense</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}
    </div>
  );
};
