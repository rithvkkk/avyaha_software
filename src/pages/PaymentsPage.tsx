import React, { useEffect, useState } from 'react';
import { Download, Plus, Search, X } from 'lucide-react';
import { AuthUser, PAYMENT_METHOD_LABELS, PaymentMethod } from '@shared/types';
import { apiFetch, downloadFileFromApi } from '../lib/api';
import { formatDateDisplay, formatINR, todayLocalYmd } from '../lib/format';

interface PaymentRow {
  id: string;
  receipt_number: string;
  booking_category: 'VENUE' | 'HOMESTAY';
  booking_code: string;
  customer_name: string;
  entry_type: 'PAYMENT' | 'REFUND';
  payment_date: string;
  amount: number;
  payment_method: PaymentMethod;
  transaction_ref: string | null;
  notes: string | null;
  created_by_name: string | null;
}

interface BookingOption {
  bookingCategory: 'VENUE' | 'HOMESTAY';
  bookingId: string;
  bookingCode: string;
  customerName: string;
  agreedAmount: number;
  netPaid: number;
  balanceDue: number;
  refundableAmount: number;
  bookingStatus: string;
}

export const PaymentsPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [summary, setSummary] = useState({ totalCollected: 0, totalRefunded: 0, netCollected: 0 });
  const [bookingsSummary, setBookingsSummary] = useState<BookingOption[]>([]);
  const [category, setCategory] = useState('');
  const [method, setMethod] = useState('');
  const [entryType, setEntryType] = useState('');
  const [search, setSearch] = useState('');

  const [showModal, setShowModal] = useState(false);
  const [selectedKey, setSelectedKey] = useState('');
  const [form, setForm] = useState({
    entryType: 'PAYMENT' as 'PAYMENT' | 'REFUND',
    paymentDate: todayLocalYmd(),
    amount: '',
    paymentMethod: 'UPI' as PaymentMethod,
    transactionRef: '',
    notes: '',
  });
  const [formErr, setFormErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    const q = new URLSearchParams({ category, method, entryType, search });
    const res = await apiFetch<{
      payments: PaymentRow[];
      summary: { totalCollected: number; totalRefunded: number; netCollected: number };
      bookingsSummary: BookingOption[];
    }>(`/api/payments?${q.toString()}`);
    setPayments(res.payments);
    setSummary(res.summary);
    setBookingsSummary(res.bookingsSummary);
  }

  useEffect(() => {
    load();
  }, [category, method, entryType, search]);

  const totalOutstanding = bookingsSummary.reduce((s, b) => s + b.balanceDue, 0);
  const selectedBooking = bookingsSummary.find((b) => `${b.bookingCategory}:${b.bookingId}` === selectedKey);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedBooking) {
      setFormErr('Please select a booking.');
      return;
    }
    setFormErr('');
    setBusy(true);
    try {
      await apiFetch('/api/payments', {
        method: 'POST',
        body: JSON.stringify({
          bookingCategory: selectedBooking.bookingCategory,
          bookingId: selectedBooking.bookingId,
          entryType: form.entryType,
          paymentDate: form.paymentDate,
          amount: Number(form.amount),
          paymentMethod: form.paymentMethod,
          transactionRef: form.transactionRef || null,
          notes: form.notes || null,
        }),
      });
      setShowModal(false);
      setSelectedKey('');
      setForm({
        entryType: 'PAYMENT',
        paymentDate: todayLocalYmd(),
        amount: '',
        paymentMethod: 'UPI',
        transactionRef: '',
        notes: '',
      });
      await load();
    } catch (err: unknown) {
      setFormErr(err instanceof Error ? err.message : 'Failed to record transaction');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl border border-[#BFE2CD] bg-[#EAF5EE] p-4 shadow-xs">
          <div className="text-[11px] font-medium text-[#1E6B43]">Gross Collected</div>
          <div className="mt-1 text-lg font-bold text-[#1B5E3F] tabular-nums">{formatINR(summary.totalCollected)}</div>
        </div>
        <div className="rounded-2xl border border-[#E8C1C1] bg-[#FBECEC] p-4 shadow-xs">
          <div className="text-[11px] font-medium text-[#9E3A3A]">Refunds Issued</div>
          <div className="mt-1 text-lg font-bold text-[#9E3A3A] tabular-nums">{formatINR(summary.totalRefunded)}</div>
        </div>
        <div className="rounded-2xl border border-[#172438] bg-[#172438] p-4 text-white shadow-xs">
          <div className="text-[11px] font-medium text-[#DCD4C3]">Net Payments Collected</div>
          <div className="mt-1 text-lg font-bold text-[#E7CD8B] tabular-nums">{formatINR(summary.netCollected)}</div>
        </div>
        <div className="rounded-2xl border border-[#DFC78B] bg-[#F7F1E1] p-4 shadow-xs">
          <div className="text-[11px] font-medium text-[#8B6B1E]">Open Receivables</div>
          <div className="mt-1 text-lg font-bold text-[#6E5212] tabular-nums">{formatINR(totalOutstanding)}</div>
        </div>
      </div>

      <div className="card-brand flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#9A8F7A]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Receipt #, Booking ID, customer, transaction ref..."
              className="w-full rounded-lg border py-2 pr-3 pl-9 text-xs"
            />
          </div>
          <select value={category} onChange={(e) => setCategory(e.target.value)} className="rounded-lg border px-3 py-2 text-xs">
            <option value="">All Categories</option>
            <option value="VENUE">Venue</option>
            <option value="HOMESTAY">Homestay</option>
          </select>
          <select value={method} onChange={(e) => setMethod(e.target.value)} className="rounded-lg border px-3 py-2 text-xs">
            <option value="">All Methods</option>
            {Object.entries(PAYMENT_METHOD_LABELS).map(([k, lbl]) => (
              <option key={k} value={k}>{lbl}</option>
            ))}
          </select>
          <select value={entryType} onChange={(e) => setEntryType(e.target.value)} className="rounded-lg border px-3 py-2 text-xs">
            <option value="">Payments &amp; Refunds</option>
            <option value="PAYMENT">Payments Only</option>
            <option value="REFUND">Refunds Only</option>
          </select>
        </div>

        {(user.permissions.managePayments || user.permissions.issueRefunds) && (
          <button
            onClick={() => {
              setFormErr('');
              setShowModal(true);
            }}
            className="btn-gold inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs"
          >
            <Plus className="h-3.5 w-3.5" /> Record Payment / Refund
          </button>
        )}
      </div>

      <div className="card-brand overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#E5DEC9] bg-[#EDE6D8]/70 text-[#172438]">
              <tr>
                <th className="px-4 py-3 font-semibold">Receipt #</th>
                <th className="px-4 py-3 font-semibold">Date</th>
                <th className="px-4 py-3 font-semibold">Booking ID</th>
                <th className="px-4 py-3 font-semibold">Customer</th>
                <th className="px-4 py-3 font-semibold">Type &amp; Method</th>
                <th className="px-4 py-3 font-semibold">Reference</th>
                <th className="px-4 py-3 font-semibold text-right">Amount</th>
                <th className="px-4 py-3 font-semibold text-right">PDF Receipt</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFE9D8]">
              {payments.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-[#7A7467]">
                    No payment transactions recorded yet.
                  </td>
                </tr>
              ) : (
                payments.map((p) => (
                  <tr key={p.id} className="hover:bg-[#FAF8F2]">
                    <td className="px-4 py-3 font-bold text-[#172438]">{p.receipt_number}</td>
                    <td className="px-4 py-3">{formatDateDisplay(p.payment_date)}</td>
                    <td className="px-4 py-3">
                      <span className="font-semibold text-[#252525]">{p.booking_code}</span>
                      <span className="ml-1.5 rounded border border-[#DFD5C0] bg-[#EDE6D8] px-1.5 py-0.5 text-[10px] text-[#5C5852]">
                        {p.booking_category}
                      </span>
                    </td>
                    <td className="px-4 py-3">{p.customer_name}</td>
                    <td className="px-4 py-3">
                      <span className={`font-semibold ${p.entry_type === 'REFUND' ? 'text-[#9E3A3A]' : 'text-[#1E6B43]'}`}>
                        {p.entry_type}
                      </span>{' '}
                      • {PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}
                    </td>
                    <td className="px-4 py-3 text-[#7A7467]">{p.transaction_ref || '-'}</td>
                    <td className={`px-4 py-3 text-right font-bold tabular-nums ${p.entry_type === 'REFUND' ? 'text-[#9E3A3A]' : 'text-[#252525]'}`}>
                      {p.entry_type === 'REFUND' ? '-' : ''}{formatINR(p.amount)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => downloadFileFromApi(`/api/payments/${p.id}/receipt.pdf`, `${p.receipt_number}.pdf`)}
                        className="btn-outline inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs"
                      >
                        <Download className="h-3.5 w-3.5 text-[#B59652]" /> Receipt
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#172438]/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-[#E5DEC9] bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#252525]">Record Payment Instalment / Refund</h3>
              <button onClick={() => setShowModal(false)} className="rounded-lg p-1 text-[#7A7467]"><X className="h-5 w-5" /></button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-3 p-5 text-xs">
              {formErr && (
                <div className="rounded-lg border border-[#E6B8B8] bg-[#FBECEC] px-3 py-2 font-medium text-[#9E3A3A]">
                  {formErr}
                </div>
              )}
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Select Booking *</label>
                <select
                  required
                  value={selectedKey}
                  onChange={(e) => {
                    setSelectedKey(e.target.value);
                    const found = bookingsSummary.find((b) => `${b.bookingCategory}:${b.bookingId}` === e.target.value);
                    if (found) {
                      setForm((f) => ({
                        ...f,
                        amount: String(f.entryType === 'REFUND' ? found.netPaid : found.balanceDue || ''),
                      }));
                    }
                  }}
                  className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2"
                >
                  <option value="">Choose a booking...</option>
                  {bookingsSummary.map((b) => (
                    <option key={`${b.bookingCategory}:${b.bookingId}`} value={`${b.bookingCategory}:${b.bookingId}`}>
                      {b.bookingCode} — {b.customerName} (Balance: {formatINR(b.balanceDue)}, Paid: {formatINR(b.netPaid)})
                    </option>
                  ))}
                </select>
              </div>

              {selectedBooking && (
                <div className="grid grid-cols-3 gap-2 rounded-lg border border-[#E5DEC9] bg-[#FAF8F2] p-2.5 text-[11px] tabular-nums">
                  <div>Effective: <strong className="text-[#172438]">{formatINR(selectedBooking.agreedAmount)}</strong></div>
                  <div>Net Paid: <strong className="text-[#1B5E3F]">{formatINR(selectedBooking.netPaid)}</strong></div>
                  <div>Balance Due: <strong className="text-[#9E3A3A]">{formatINR(selectedBooking.balanceDue)}</strong></div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-[#252525]">Transaction Type</label>
                  <select
                    value={form.entryType}
                    onChange={(e) => setForm({ ...form, entryType: e.target.value as 'PAYMENT' | 'REFUND' })}
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2"
                  >
                    {user.permissions.managePayments && <option value="PAYMENT">Payment</option>}
                    {user.permissions.issueRefunds && <option value="REFUND">Refund</option>}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[#252525]">Date *</label>
                  <input type="date" required value={form.paymentDate} onChange={(e) => setForm({ ...form, paymentDate: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-[#252525]">Amount (₹) *</label>
                  <input type="number" required min="0.01" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[#252525]">Method *</label>
                  <select value={form.paymentMethod} onChange={(e) => setForm({ ...form, paymentMethod: e.target.value as PaymentMethod })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                    {Object.entries(PAYMENT_METHOD_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>{lbl}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-[#252525]">Transaction Reference (Unique for UPI/Bank/Card)</label>
                <input value={form.transactionRef} onChange={(e) => setForm({ ...form, transactionRef: e.target.value })} placeholder="UTR / Cheque / Auth Code" className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>

              <div>
                <label className="mb-1 block font-medium text-[#252525]">Notes</label>
                <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="btn-outline px-4 py-2">Cancel</button>
                <button type="submit" disabled={busy} className="btn-gold px-4 py-2">
                  {busy ? 'Saving...' : 'Confirm & Generate Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
