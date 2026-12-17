import React, { useEffect, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Download,
  FileText,
  Paperclip,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { AuthUser, EVENT_TYPES, PAYMENT_METHOD_LABELS, PaymentMethod } from '@shared/types';
import { apiFetch, downloadFileFromApi } from '../lib/api';
import {
  bookingStatusBadgeClass,
  formatDateDisplay,
  formatEnumLabel,
  formatINR,
  paymentStatusBadgeClass,
  todayLocalYmd,
} from '../lib/format';

interface PaymentRecord {
  id: string;
  receipt_number: string;
  entry_type: 'PAYMENT' | 'REFUND';
  payment_date: string;
  amount: number;
  payment_method: PaymentMethod;
  transaction_ref: string | null;
  notes: string | null;
}

export interface VenueBookingDetail {
  id: string;
  bookingCode: string;
  venueId: string;
  venueName: string;
  customerId: string;
  customerName: string;
  primaryPhone: string;
  alternatePhone: string | null;
  email: string | null;
  address: string | null;
  eventName: string;
  eventType: string;
  eventDate: string;
  bookingType: 'HALF_DAY' | 'FULL_DAY';
  slot: 'MORNING' | 'EVENING' | 'FULL_DAY';
  startTime: string;
  endTime: string;
  guestCount: number;
  agreedAmount: number;
  effectiveRevenue: number;
  totalPaid: number;
  totalRefunded: number;
  netPaid: number;
  balanceDue: number;
  refundableAmount: number;
  paymentStatus: string;
  paymentDueDate: string | null;
  specialInstructions: string | null;
  internalNotes: string | null;
  bookingStatus: string;
  cancellationFee: number;
  cancellationReason: string | null;
  createdByName: string | null;
  updatedByName: string | null;
  cancelledByName: string | null;
  documents: Array<{ id: string; originalName: string; url: string; sizeBytes: number }>;
  payments: PaymentRecord[];
}

export const VenueBookingDetailModal: React.FC<{
  bookingId: string;
  user: AuthUser;
  onClose: () => void;
  onUpdated: () => void;
}> = ({ bookingId, user, onClose, onUpdated }) => {
  const [booking, setBooking] = useState<VenueBookingDetail | null>(null);
  const [venues, setVenues] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<'view' | 'edit' | 'payment' | 'cancel'>('view');
  const [busy, setBusy] = useState(false);

  // Edit state
  const [editForm, setEditForm] = useState({
    venueId: '',
    customerName: '',
    primaryPhone: '',
    eventName: '',
    eventType: '',
    eventDate: '',
    slot: 'MORNING' as 'MORNING' | 'EVENING' | 'FULL_DAY',
    guestCount: 50,
    agreedAmount: 0,
    paymentDueDate: '',
    specialInstructions: '',
    internalNotes: '',
  });

  // Payment state
  const [payForm, setPayForm] = useState({
    entryType: 'PAYMENT' as 'PAYMENT' | 'REFUND',
    paymentDate: todayLocalYmd(),
    amount: '',
    paymentMethod: 'UPI' as PaymentMethod,
    transactionRef: '',
    notes: '',
  });

  // Cancel state
  const [cancelForm, setCancelForm] = useState({
    cancellationFee: '0',
    cancellationReason: 'Cancelled by customer request',
    refundAmount: '0',
    refundMethod: 'BANK_TRANSFER' as PaymentMethod,
    refundTransactionRef: '',
  });

  async function load() {
    setLoading(true);
    setError('');
    try {
      const [bRes, vRes] = await Promise.all([
        apiFetch<{ booking: VenueBookingDetail }>(`/api/venues/bookings/${bookingId}`),
        apiFetch<{ venues: Array<{ id: string; name: string }> }>('/api/venues'),
      ]);
      setBooking(bRes.booking);
      setVenues(vRes.venues);
      setEditForm({
        venueId: bRes.booking.venueId,
        customerName: bRes.booking.customerName,
        primaryPhone: bRes.booking.primaryPhone,
        eventName: bRes.booking.eventName,
        eventType: bRes.booking.eventType,
        eventDate: bRes.booking.eventDate,
        slot: bRes.booking.slot,
        guestCount: bRes.booking.guestCount,
        agreedAmount: bRes.booking.agreedAmount,
        paymentDueDate: bRes.booking.paymentDueDate || '',
        specialInstructions: bRes.booking.specialInstructions || '',
        internalNotes: bRes.booking.internalNotes || '',
      });
      setPayForm((p) => ({
        ...p,
        entryType: bRes.booking.bookingStatus === 'CANCELLED' && bRes.booking.refundableAmount > 0 ? 'REFUND' : 'PAYMENT',
        amount:
          bRes.booking.bookingStatus === 'CANCELLED' && bRes.booking.refundableAmount > 0
            ? String(bRes.booking.refundableAmount)
            : String(bRes.booking.balanceDue || ''),
      }));
      setCancelForm((c) => ({
        ...c,
        refundAmount: String(bRes.booking.netPaid || 0),
      }));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load booking');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [bookingId]);

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/venues/bookings/${bookingId}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...editForm,
          bookingType: editForm.slot === 'FULL_DAY' ? 'FULL_DAY' : 'HALF_DAY',
          paymentDueDate: editForm.paymentDueDate || null,
        }),
      });
      await load();
      setMode('view');
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/payments', {
        method: 'POST',
        body: JSON.stringify({
          bookingCategory: 'VENUE',
          bookingId,
          entryType: payForm.entryType,
          paymentDate: payForm.paymentDate,
          amount: Number(payForm.amount),
          paymentMethod: payForm.paymentMethod,
          transactionRef: payForm.transactionRef || null,
          notes: payForm.notes || null,
        }),
      });
      await load();
      setMode('view');
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Payment failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelBooking(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/venues/bookings/${bookingId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({
          cancellationFee: Number(cancelForm.cancellationFee || 0),
          cancellationReason: cancelForm.cancellationReason,
          refundAmount: Number(cancelForm.refundAmount || 0),
          refundMethod: cancelForm.refundMethod,
          refundTransactionRef: cancelForm.refundTransactionRef || null,
        }),
      });
      await load();
      setMode('view');
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cancellation failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleStatusChange(status: 'COMPLETED' | 'NO_SHOW' | 'CONFIRMED') {
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/venues/bookings/${bookingId}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      await load();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleDocUpload(files: FileList | null) {
    if (!files || !files.length) return;
    const fd = new FormData();
    Array.from(files).forEach((f) => fd.append('files', f));
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/venues/bookings/${bookingId}/documents`, {
        method: 'POST',
        body: fd,
      });
      await load();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteDoc(docId: string) {
    setBusy(true);
    try {
      await apiFetch(`/api/venues/bookings/${bookingId}/documents/${docId}`, { method: 'DELETE' });
      await load();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#172438]/65 p-3 sm:p-6">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#E5DEC9] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b-2 border-[#C5A04A] bg-[#172438] px-6 py-4 text-white">
          <div className="flex items-center gap-3">
            <img src="/brand/avyaha-lotus.png" alt="" className="h-8 w-8 shrink-0 object-contain" />
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-display text-base font-bold tracking-wide">{booking?.bookingCode || 'Loading...'}</span>
                {booking && (
                  <>
                    <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${bookingStatusBadgeClass(booking.bookingStatus)}`}>
                      {formatEnumLabel(booking.bookingStatus)}
                    </span>
                    <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${paymentStatusBadgeClass(booking.paymentStatus)}`}>
                      {formatEnumLabel(booking.paymentStatus)}
                    </span>
                  </>
                )}
              </div>
              {booking && (
                <p className="mt-0.5 text-xs text-[#DCD4C3]">
                  {booking.venueName} • {formatDateDisplay(booking.eventDate)} ({formatEnumLabel(booking.slot)} {booking.startTime}–{booking.endTime})
                </p>
              )}
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-[#DCD4C3] hover:bg-white/10 hover:text-white">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {error && (
            <div className="mb-4 rounded-xl border border-[#E8C1C1] bg-[#FBECEC] px-3.5 py-2.5 text-xs font-medium text-[#9E3A3A]">
              {error}
            </div>
          )}

          {loading || !booking ? (
            <div className="py-12 text-center text-sm text-[#7A7467]">Loading booking details...</div>
          ) : (
            <div className="space-y-6">
              {/* Action toolbar */}
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => setMode('view')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                    mode === 'view' ? 'btn-navy' : 'btn-outline'
                  }`}
                >
                  Overview
                </button>
                <button
                  onClick={() => downloadFileFromApi(`/api/venues/bookings/${booking.id}/confirmation.pdf`, `${booking.bookingCode}-confirmation.pdf`)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFC78B] bg-[#F7F1E1] px-3 py-1.5 text-xs font-semibold text-[#8B6B1E] hover:bg-[#EDE6D8]"
                >
                  <Download className="h-3.5 w-3.5" /> Confirmation &amp; Invoice PDF
                </button>
                {user.permissions.manageVenueBookings && (
                  <button
                    onClick={() => setMode('edit')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
                      mode === 'edit' ? 'btn-navy' : 'btn-outline'
                    }`}
                  >
                    <CalendarClock className="h-3.5 w-3.5" /> Edit / Reschedule
                  </button>
                )}
                {(user.permissions.managePayments || user.permissions.issueRefunds) && (
                  <button
                    onClick={() => setMode('payment')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
                      mode === 'payment' ? 'btn-gold' : 'border border-[#DFC78B] bg-white text-[#8B6B1E] hover:bg-[#FAF8F2]'
                    }`}
                  >
                    <CreditCard className="h-3.5 w-3.5" /> Record Payment / Refund
                  </button>
                )}
                {user.permissions.manageVenueBookings && booking.bookingStatus !== 'CANCELLED' && (
                  <>
                    {booking.bookingStatus !== 'COMPLETED' && (
                      <button
                        disabled={busy}
                        onClick={() => handleStatusChange('COMPLETED')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#BFE2CD] bg-[#EAF5EE] px-3 py-1.5 text-xs font-medium text-[#1E6B43] hover:bg-[#D9EFE2]"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Mark Completed
                      </button>
                    )}
                    <button
                      onClick={() => setMode('cancel')}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
                        mode === 'cancel' ? 'bg-[#9E3A3A] text-white' : 'border border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A] hover:bg-[#F7DCDC]'
                      }`}
                    >
                      <XCircle className="h-3.5 w-3.5" /> Cancel Booking
                    </button>
                  </>
                )}
              </div>

              {mode === 'edit' && (
                <form onSubmit={handleSaveEdit} className="grid gap-3 rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Venue</label>
                    <select
                      value={editForm.venueId}
                      onChange={(e) => setEditForm({ ...editForm, venueId: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    >
                      {venues.map((v) => (
                        <option key={v.id} value={v.id}>{v.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Event Date</label>
                    <input
                      type="date"
                      required
                      value={editForm.eventDate}
                      onChange={(e) => setEditForm({ ...editForm, eventDate: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Slot</label>
                    <select
                      value={editForm.slot}
                      onChange={(e) => setEditForm({ ...editForm, slot: e.target.value as 'MORNING' | 'EVENING' | 'FULL_DAY' })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    >
                      <option value="MORNING">Morning Slot (Half Day)</option>
                      <option value="EVENING">Evening Slot (Half Day)</option>
                      <option value="FULL_DAY">Full Day</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Event Name</label>
                    <input
                      required
                      value={editForm.eventName}
                      onChange={(e) => setEditForm({ ...editForm, eventName: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Event Type</label>
                    <select
                      value={editForm.eventType}
                      onChange={(e) => setEditForm({ ...editForm, eventType: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    >
                      {EVENT_TYPES.map((t) => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Guest Count</label>
                    <input
                      type="number"
                      min={1}
                      value={editForm.guestCount}
                      onChange={(e) => setEditForm({ ...editForm, guestCount: Number(e.target.value) })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Agreed Amount (₹)</label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={editForm.agreedAmount}
                      onChange={(e) => setEditForm({ ...editForm, agreedAmount: Number(e.target.value) })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Payment Due Date</label>
                    <input
                      type="date"
                      value={editForm.paymentDueDate}
                      onChange={(e) => setEditForm({ ...editForm, paymentDueDate: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Special Instructions</label>
                    <textarea
                      rows={2}
                      value={editForm.specialInstructions}
                      onChange={(e) => setEditForm({ ...editForm, specialInstructions: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2 flex justify-end gap-2">
                    <button type="button" onClick={() => setMode('view')} className="btn-outline px-3 py-1.5 text-xs">
                      Cancel
                    </button>
                    <button type="submit" disabled={busy} className="btn-navy px-4 py-1.5 text-xs">
                      {busy ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </form>
              )}

              {mode === 'payment' && (
                <form onSubmit={handleRecordPayment} className="grid gap-3 rounded-xl border border-[#DFC27E] bg-[#FAF6EA] p-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Transaction Type</label>
                    <select
                      value={payForm.entryType}
                      onChange={(e) => setPayForm({ ...payForm, entryType: e.target.value as 'PAYMENT' | 'REFUND' })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    >
                      {user.permissions.managePayments && <option value="PAYMENT">Payment Received</option>}
                      {user.permissions.issueRefunds && <option value="REFUND">Refund Issued</option>}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Payment Date</label>
                    <input
                      type="date"
                      required
                      value={payForm.paymentDate}
                      onChange={(e) => setPayForm({ ...payForm, paymentDate: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">
                      Amount (₹) {payForm.entryType === 'PAYMENT' ? `(Max: ${formatINR(booking.balanceDue)})` : `(Max: ${formatINR(booking.netPaid)})`}
                    </label>
                    <input
                      type="number"
                      required
                      min="0.01"
                      step="0.01"
                      value={payForm.amount}
                      onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Method</label>
                    <select
                      value={payForm.paymentMethod}
                      onChange={(e) => setPayForm({ ...payForm, paymentMethod: e.target.value as PaymentMethod })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    >
                      {Object.entries(PAYMENT_METHOD_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>{lbl}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Transaction Reference</label>
                    <input
                      value={payForm.transactionRef}
                      onChange={(e) => setPayForm({ ...payForm, transactionRef: e.target.value })}
                      placeholder="UTR / Cheque / Card Ref"
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Notes</label>
                    <input
                      value={payForm.notes}
                      onChange={(e) => setPayForm({ ...payForm, notes: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2 flex justify-end gap-2">
                    <button type="button" onClick={() => setMode('view')} className="btn-outline px-3 py-1.5 text-xs">
                      Cancel
                    </button>
                    <button type="submit" disabled={busy} className="btn-gold px-4 py-1.5 text-xs">
                      {busy ? 'Recording...' : 'Confirm Entry'}
                    </button>
                  </div>
                </form>
              )}

              {mode === 'cancel' && (
                <form onSubmit={handleCancelBooking} className="grid gap-3 rounded-xl border border-[#E8C1C1] bg-[#FBECEC]/70 p-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Retained Cancellation Fee (₹)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={cancelForm.cancellationFee}
                      onChange={(e) => {
                        const fee = Number(e.target.value || 0);
                        const suggestedRefund = Math.max(0, booking.netPaid - fee);
                        setCancelForm({ ...cancelForm, cancellationFee: e.target.value, refundAmount: String(suggestedRefund) });
                      }}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">
                      Immediate Refund (₹) (Net Paid: {formatINR(booking.netPaid)})
                    </label>
                    <input
                      type="number"
                      min="0"
                      max={booking.netPaid}
                      step="0.01"
                      value={cancelForm.refundAmount}
                      onChange={(e) => setCancelForm({ ...cancelForm, refundAmount: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Refund Method</label>
                    <select
                      value={cancelForm.refundMethod}
                      onChange={(e) => setCancelForm({ ...cancelForm, refundMethod: e.target.value as PaymentMethod })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    >
                      {Object.entries(PAYMENT_METHOD_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>{lbl}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Cancellation Reason</label>
                    <input
                      required
                      value={cancelForm.cancellationReason}
                      onChange={(e) => setCancelForm({ ...cancelForm, cancellationReason: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2 flex justify-end gap-2">
                    <button type="button" onClick={() => setMode('view')} className="btn-outline px-3 py-1.5 text-xs">
                      Back
                    </button>
                    <button type="submit" disabled={busy} className="rounded-lg bg-[#9E3A3A] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#822E2E]">
                      {busy ? 'Cancelling...' : 'Confirm Cancellation & Release Slot'}
                    </button>
                  </div>
                </form>
              )}

              {/* Financial KPIs */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
                  <div className="text-[11px] text-[#6B6860]">Agreed Amount</div>
                  <div className="mt-0.5 text-sm font-bold text-[#172438] tabular-nums">{formatINR(booking.agreedAmount)}</div>
                </div>
                <div className="rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
                  <div className="text-[11px] text-[#6B6860]">Effective Revenue</div>
                  <div className="mt-0.5 text-sm font-bold text-[#172438] tabular-nums">{formatINR(booking.effectiveRevenue)}</div>
                </div>
                <div className="rounded-xl border border-[#BFE2CD] bg-[#EAF5EE] p-3">
                  <div className="text-[11px] text-[#1E6B43]">Net Paid</div>
                  <div className="mt-0.5 text-sm font-bold text-[#1B5E3F] tabular-nums">{formatINR(booking.netPaid)}</div>
                </div>
                <div className="rounded-xl border border-[#E8C1C1] bg-[#FBECEC] p-3">
                  <div className="text-[11px] text-[#9E3A3A]">Balance Due</div>
                  <div className="mt-0.5 text-sm font-bold text-[#9E3A3A] tabular-nums">{formatINR(booking.balanceDue)}</div>
                </div>
              </div>

              {/* Customer & Event Info */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-[#E5DEC9] bg-white p-4 text-xs space-y-1.5">
                  <div className="font-semibold text-[#172438]">Customer Details</div>
                  <div>Name: <strong>{booking.customerName}</strong></div>
                  <div>Primary Contact: <strong>{booking.primaryPhone}</strong></div>
                  {booking.alternatePhone && <div>Alternate: {booking.alternatePhone}</div>}
                  {booking.email && <div>Email: {booking.email}</div>}
                  {booking.address && <div>Address: {booking.address}</div>}
                </div>
                <div className="rounded-xl border border-[#E5DEC9] bg-white p-4 text-xs space-y-1.5">
                  <div className="font-semibold text-[#172438]">Event & Notes</div>
                  <div>Event: <strong>{booking.eventName}</strong> ({booking.eventType})</div>
                  <div>Guests: <strong>{booking.guestCount}</strong></div>
                  <div>Due Date: {formatDateDisplay(booking.paymentDueDate)}</div>
                  {booking.specialInstructions && <div>Instructions: {booking.specialInstructions}</div>}
                  {booking.internalNotes && <div>Internal Notes: {booking.internalNotes}</div>}
                  {booking.cancellationReason && <div className="text-[#9E3A3A]">Cancel Reason: {booking.cancellationReason}</div>}
                  <div className="pt-1 text-[11px] text-[#78746D]">
                    Created by: {booking.createdByName || 'System'}
                    {booking.updatedByName ? ` • Updated by: ${booking.updatedByName}` : ''}
                  </div>
                </div>
              </div>

              {/* Documents */}
              <div className="rounded-xl border border-[#E5DEC9] bg-white p-4">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#172438]">
                    <Paperclip className="h-4 w-4 text-[#B59652]" />
                    Uploaded Documents ({booking.documents.length})
                  </div>
                  {user.permissions.manageVenueBookings && (
                    <label className="btn-outline inline-flex cursor-pointer items-center gap-1.5 px-2.5 py-1 text-xs">
                      <Upload className="h-3.5 w-3.5" />
                      Upload File
                      <input type="file" multiple className="hidden" onChange={(e) => handleDocUpload(e.target.files)} />
                    </label>
                  )}
                </div>
                {booking.documents.length === 0 ? (
                  <p className="text-xs text-[#78746D]">No documents attached yet.</p>
                ) : (
                  <div className="space-y-2">
                    {booking.documents.map((doc) => (
                      <div key={doc.id} className="flex items-center justify-between rounded-lg border border-[#EFE9DA] bg-[#FAF8F2] px-3 py-2 text-xs">
                        <a href={doc.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 font-medium text-[#172438] hover:text-[#967730] hover:underline">
                          <FileText className="h-3.5 w-3.5 text-[#B59652]" />
                          {doc.originalName} ({Math.round(doc.sizeBytes / 1024)} KB)
                        </a>
                        {user.permissions.manageVenueBookings && (
                          <button onClick={() => handleDeleteDoc(doc.id)} className="text-[#9E3A3A] hover:text-[#7D2B2B]">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Payment History */}
              <div className="rounded-xl border border-[#E5DEC9] bg-white p-4">
                <div className="mb-3 text-xs font-semibold text-[#172438]">
                  Payment Instalment History ({booking.payments.length})
                </div>
                {booking.payments.length === 0 ? (
                  <p className="text-xs text-[#78746D]">No payments recorded yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#E5DEC9] text-[#6B6860]">
                        <tr>
                          <th className="py-2 pr-3">Receipt #</th>
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3">Type</th>
                          <th className="py-2 pr-3">Method</th>
                          <th className="py-2 pr-3 text-right">Amount</th>
                          <th className="py-2 text-right">Receipt</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EFE9DA]">
                        {booking.payments.map((p) => (
                          <tr key={p.id}>
                            <td className="py-2 pr-3 font-medium text-[#172438]">{p.receipt_number}</td>
                            <td className="py-2 pr-3">{formatDateDisplay(p.payment_date)}</td>
                            <td className="py-2 pr-3">
                              <span className={p.entry_type === 'REFUND' ? 'font-medium text-[#9E3A3A]' : 'font-medium text-[#1E6B43]'}>
                                {p.entry_type}
                              </span>
                            </td>
                            <td className="py-2 pr-3">{PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}</td>
                            <td className="py-2 pr-3 text-right font-semibold tabular-nums">
                              {p.entry_type === 'REFUND' ? '-' : ''}{formatINR(p.amount)}
                            </td>
                            <td className="py-2 text-right">
                              <button
                                onClick={() => downloadFileFromApi(`/api/payments/${p.id}/receipt.pdf`, `${p.receipt_number}.pdf`)}
                                className="btn-outline inline-flex items-center gap-1 px-2 py-0.5 text-[11px]"
                              >
                                <Download className="h-3 w-3" /> PDF
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export interface HomestayBookingDetail {
  id: string;
  bookingCode: string;
  propertyId: string;
  propertyName: string;
  customerId: string;
  customerName: string;
  mobileNumber: string;
  alternateNumber: string | null;
  email: string | null;
  address: string | null;
  checkInDate: string;
  checkOutDate: string;
  nights: number;
  adults: number;
  children: number;
  additionalGuests: number;
  specialRequests: string | null;
  roomSubtotal: number;
  additionalGuestTotal: number;
  extraCharges: Array<{ label: string; amount: number }>;
  extraChargesTotal: number;
  discountAmount: number;
  discountReason: string | null;
  calculatedTotal: number;
  agreedPrice: number;
  effectiveRevenue: number;
  totalPaid: number;
  totalRefunded: number;
  netPaid: number;
  balanceDue: number;
  refundableAmount: number;
  paymentStatus: string;
  paymentDueDate: string | null;
  bookingNotes: string | null;
  bookingStatus: string;
  cancellationFee: number;
  cancellationReason: string | null;
  createdByName: string | null;
  updatedByName: string | null;
  rooms: Array<{
    roomId: string;
    roomNumber: string;
    categoryName: string;
    nightlyRate: number;
    subtotal: number;
  }>;
  payments: PaymentRecord[];
}

export const HomestayBookingDetailModal: React.FC<{
  bookingId: string;
  user: AuthUser;
  onClose: () => void;
  onUpdated: () => void;
}> = ({ bookingId, user, onClose, onUpdated }) => {
  const [booking, setBooking] = useState<HomestayBookingDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<'view' | 'edit' | 'payment' | 'cancel'>('view');
  const [busy, setBusy] = useState(false);

  const [editForm, setEditForm] = useState({
    checkInDate: '',
    checkOutDate: '',
    adults: 2,
    children: 0,
    additionalGuests: 0,
    discountAmount: 0,
    agreedPrice: 0,
    specialRequests: '',
    bookingNotes: '',
  });

  const [payForm, setPayForm] = useState({
    entryType: 'PAYMENT' as 'PAYMENT' | 'REFUND',
    paymentDate: todayLocalYmd(),
    amount: '',
    paymentMethod: 'UPI' as PaymentMethod,
    transactionRef: '',
    notes: '',
  });

  const [cancelForm, setCancelForm] = useState({
    cancellationFee: '0',
    cancellationReason: 'Cancelled by guest',
    refundAmount: '0',
    refundMethod: 'BANK_TRANSFER' as PaymentMethod,
  });

  async function load() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ booking: HomestayBookingDetail }>(`/api/homestay/bookings/${bookingId}`);
      setBooking(res.booking);
      setEditForm({
        checkInDate: res.booking.checkInDate,
        checkOutDate: res.booking.checkOutDate,
        adults: res.booking.adults,
        children: res.booking.children,
        additionalGuests: res.booking.additionalGuests,
        discountAmount: res.booking.discountAmount,
        agreedPrice: res.booking.agreedPrice,
        specialRequests: res.booking.specialRequests || '',
        bookingNotes: res.booking.bookingNotes || '',
      });
      setPayForm((p) => ({
        ...p,
        entryType: res.booking.bookingStatus === 'CANCELLED' && res.booking.refundableAmount > 0 ? 'REFUND' : 'PAYMENT',
        amount:
          res.booking.bookingStatus === 'CANCELLED' && res.booking.refundableAmount > 0
            ? String(res.booking.refundableAmount)
            : String(res.booking.balanceDue || ''),
      }));
      setCancelForm((c) => ({ ...c, refundAmount: String(res.booking.netPaid || 0) }));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load homestay booking');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [bookingId]);

  async function handleStatusTransition(status: string, extra?: Record<string, unknown>) {
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/homestay/bookings/${bookingId}/status`, {
        method: 'POST',
        body: JSON.stringify({ status, ...extra }),
      });
      await load();
      setMode('view');
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleEditSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/homestay/bookings/${bookingId}`, {
        method: 'PUT',
        body: JSON.stringify(editForm),
      });
      await load();
      setMode('view');
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update booking');
    } finally {
      setBusy(false);
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/payments', {
        method: 'POST',
        body: JSON.stringify({
          bookingCategory: 'HOMESTAY',
          bookingId,
          entryType: payForm.entryType,
          paymentDate: payForm.paymentDate,
          amount: Number(payForm.amount),
          paymentMethod: payForm.paymentMethod,
          transactionRef: payForm.transactionRef || null,
          notes: payForm.notes || null,
        }),
      });
      await load();
      setMode('view');
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Payment error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#172438]/65 p-3 sm:p-6">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#E5DEC9] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b-2 border-[#C5A04A] bg-[#172438] px-6 py-4 text-white">
          <div className="flex items-center gap-3">
            <img src="/brand/avyaha-lotus.png" alt="" className="h-8 w-8 shrink-0 object-contain" />
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-display text-base font-bold tracking-wide">{booking?.bookingCode || 'Loading...'}</span>
                {booking && (
                  <>
                    <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${bookingStatusBadgeClass(booking.bookingStatus)}`}>
                      {formatEnumLabel(booking.bookingStatus)}
                    </span>
                    <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${paymentStatusBadgeClass(booking.paymentStatus)}`}>
                      {formatEnumLabel(booking.paymentStatus)}
                    </span>
                  </>
                )}
              </div>
              {booking && (
                <p className="mt-0.5 text-xs text-[#DCD4C3]">
                  {booking.propertyName} • {formatDateDisplay(booking.checkInDate)} → {formatDateDisplay(booking.checkOutDate)} ({booking.nights} Night{booking.nights > 1 ? 's' : ''})
                </p>
              )}
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-[#DCD4C3] hover:bg-white/10 hover:text-white">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {error && (
            <div className="mb-4 rounded-xl border border-[#E8C1C1] bg-[#FBECEC] px-3.5 py-2.5 text-xs font-medium text-[#9E3A3A]">
              {error}
            </div>
          )}

          {loading || !booking ? (
            <div className="py-12 text-center text-sm text-[#7A7467]">Loading reservation...</div>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => setMode('view')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${mode === 'view' ? 'btn-navy' : 'btn-outline'}`}
                >
                  Overview
                </button>
                <button
                  onClick={() => downloadFileFromApi(`/api/homestay/bookings/${booking.id}/confirmation.pdf`, `${booking.bookingCode}-confirmation.pdf`)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFC78B] bg-[#F7F1E1] px-3 py-1.5 text-xs font-semibold text-[#8B6B1E] hover:bg-[#EDE6D8]"
                >
                  <Download className="h-3.5 w-3.5" /> Confirmation &amp; Invoice PDF
                </button>
                {user.permissions.manageHomestayBookings && (
                  <button
                    onClick={() => setMode('edit')}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium ${mode === 'edit' ? 'btn-navy' : 'btn-outline'}`}
                  >
                    Edit / Reschedule
                  </button>
                )}
                {(user.permissions.managePayments || user.permissions.issueRefunds) && (
                  <button
                    onClick={() => setMode('payment')}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium ${mode === 'payment' ? 'btn-gold' : 'border border-[#DFC78B] bg-white text-[#8B6B1E] hover:bg-[#FAF8F2]'}`}
                  >
                    Record Payment / Refund
                  </button>
                )}
                {user.permissions.manageHomestayBookings && !['CANCELLED', 'CHECKED_OUT'].includes(booking.bookingStatus) && (
                  <>
                    {booking.bookingStatus !== 'CHECKED_IN' && (
                      <button
                        disabled={busy}
                        onClick={() => handleStatusTransition('CHECKED_IN')}
                        className="rounded-lg border border-[#14472F] bg-[#1B5E3F] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#164D34]"
                      >
                        Check In Guest
                      </button>
                    )}
                    {booking.bookingStatus === 'CHECKED_IN' && (
                      <button
                        disabled={busy}
                        onClick={() => handleStatusTransition('CHECKED_OUT')}
                        className="rounded-lg border border-[#CFCFC9] bg-[#E9E8E4] px-3 py-1.5 text-xs font-semibold text-[#252525] hover:bg-[#DCDAD3]"
                      >
                        Check Out Guest
                      </button>
                    )}
                    <button
                      disabled={busy}
                      onClick={() => handleStatusTransition('NO_SHOW')}
                      className="rounded-lg border border-[#DFC27E] bg-[#F5E9CC] px-3 py-1.5 text-xs font-medium text-[#7D5E18] hover:bg-[#EEDCAE]"
                    >
                      No Show
                    </button>
                    <button
                      onClick={() => setMode('cancel')}
                      className="rounded-lg border border-[#E8C1C1] bg-[#FBECEC] px-3 py-1.5 text-xs font-medium text-[#9E3A3A] hover:bg-[#F7DCDC]"
                    >
                      Cancel Stay
                    </button>
                  </>
                )}
              </div>

              {mode === 'edit' && (
                <form onSubmit={handleEditSave} className="grid gap-3 rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Check-in Date</label>
                    <input type="date" required value={editForm.checkInDate} onChange={(e) => setEditForm({ ...editForm, checkInDate: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Check-out Date</label>
                    <input type="date" required value={editForm.checkOutDate} onChange={(e) => setEditForm({ ...editForm, checkOutDate: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Adults</label>
                    <input type="number" min={1} value={editForm.adults} onChange={(e) => setEditForm({ ...editForm, adults: Number(e.target.value) })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Additional Guests</label>
                    <input type="number" min={0} value={editForm.additionalGuests} onChange={(e) => setEditForm({ ...editForm, additionalGuests: Number(e.target.value) })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Discount (₹)</label>
                    <input type="number" min={0} value={editForm.discountAmount} onChange={(e) => setEditForm({ ...editForm, discountAmount: Number(e.target.value) })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Agreed Price (₹)</label>
                    <input type="number" min={0} value={editForm.agreedPrice} onChange={(e) => setEditForm({ ...editForm, agreedPrice: Number(e.target.value) })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div className="sm:col-span-2 flex justify-end gap-2">
                    <button type="button" onClick={() => setMode('view')} className="btn-outline px-3 py-1.5 text-xs">Cancel</button>
                    <button type="submit" disabled={busy} className="btn-navy px-4 py-1.5 text-xs">
                      {busy ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </form>
              )}

              {mode === 'payment' && (
                <form onSubmit={handleRecordPayment} className="grid gap-3 rounded-xl border border-[#DFC27E] bg-[#FAF6EA] p-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Entry Type</label>
                    <select value={payForm.entryType} onChange={(e) => setPayForm({ ...payForm, entryType: e.target.value as 'PAYMENT' | 'REFUND' })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs">
                      {user.permissions.managePayments && <option value="PAYMENT">Payment Received</option>}
                      {user.permissions.issueRefunds && <option value="REFUND">Refund Issued</option>}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Payment Date</label>
                    <input type="date" required value={payForm.paymentDate} onChange={(e) => setPayForm({ ...payForm, paymentDate: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Amount (₹)</label>
                    <input type="number" required min="0.01" step="0.01" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Method</label>
                    <select value={payForm.paymentMethod} onChange={(e) => setPayForm({ ...payForm, paymentMethod: e.target.value as PaymentMethod })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs">
                      {Object.entries(PAYMENT_METHOD_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>{lbl}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Transaction Reference</label>
                    <input value={payForm.transactionRef} onChange={(e) => setPayForm({ ...payForm, transactionRef: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Notes</label>
                    <input value={payForm.notes} onChange={(e) => setPayForm({ ...payForm, notes: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div className="sm:col-span-2 flex justify-end gap-2">
                    <button type="button" onClick={() => setMode('view')} className="btn-outline px-3 py-1.5 text-xs">Cancel</button>
                    <button type="submit" disabled={busy} className="btn-gold px-4 py-1.5 text-xs">Confirm Entry</button>
                  </div>
                </form>
              )}

              {mode === 'cancel' && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleStatusTransition('CANCELLED', {
                      cancellationFee: Number(cancelForm.cancellationFee || 0),
                      cancellationReason: cancelForm.cancellationReason,
                      refundAmount: Number(cancelForm.refundAmount || 0),
                      refundMethod: cancelForm.refundMethod,
                    });
                  }}
                  className="grid gap-3 rounded-xl border border-[#E8C1C1] bg-[#FBECEC]/70 p-4 sm:grid-cols-2"
                >
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Cancellation Fee (₹)</label>
                    <input
                      type="number"
                      min="0"
                      value={cancelForm.cancellationFee}
                      onChange={(e) => {
                        const fee = Number(e.target.value || 0);
                        setCancelForm({ ...cancelForm, cancellationFee: e.target.value, refundAmount: String(Math.max(0, booking.netPaid - fee)) });
                      }}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Immediate Refund (₹)</label>
                    <input type="number" min="0" max={booking.netPaid} value={cancelForm.refundAmount} onChange={(e) => setCancelForm({ ...cancelForm, refundAmount: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Reason</label>
                    <input required value={cancelForm.cancellationReason} onChange={(e) => setCancelForm({ ...cancelForm, cancellationReason: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
                  </div>
                  <div className="sm:col-span-2 flex justify-end gap-2">
                    <button type="button" onClick={() => setMode('view')} className="btn-outline px-3 py-1.5 text-xs">Back</button>
                    <button type="submit" disabled={busy} className="rounded-lg bg-[#9E3A3A] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#822E2E]">Cancel Stay & Release Rooms</button>
                  </div>
                </form>
              )}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
                  <div className="text-[11px] text-[#6B6860]">Agreed Price</div>
                  <div className="mt-0.5 text-sm font-bold text-[#172438] tabular-nums">{formatINR(booking.agreedPrice)}</div>
                </div>
                <div className="rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
                  <div className="text-[11px] text-[#6B6860]">Effective Revenue</div>
                  <div className="mt-0.5 text-sm font-bold text-[#172438] tabular-nums">{formatINR(booking.effectiveRevenue)}</div>
                </div>
                <div className="rounded-xl border border-[#BFE2CD] bg-[#EAF5EE] p-3">
                  <div className="text-[11px] text-[#1E6B43]">Net Paid</div>
                  <div className="mt-0.5 text-sm font-bold text-[#1B5E3F] tabular-nums">{formatINR(booking.netPaid)}</div>
                </div>
                <div className="rounded-xl border border-[#E8C1C1] bg-[#FBECEC] p-3">
                  <div className="text-[11px] text-[#9E3A3A]">Balance Due</div>
                  <div className="mt-0.5 text-sm font-bold text-[#9E3A3A] tabular-nums">{formatINR(booking.balanceDue)}</div>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-[#E5DEC9] bg-white p-4 text-xs space-y-1.5">
                  <div className="font-semibold text-[#172438]">Guest & Stay Details</div>
                  <div>Guest: <strong>{booking.customerName}</strong></div>
                  <div>Mobile: <strong>{booking.mobileNumber}</strong></div>
                  {booking.email && <div>Email: {booking.email}</div>}
                  <div>Party: {booking.adults} Adults, {booking.children} Children, {booking.additionalGuests} Extra Guests</div>
                  {booking.specialRequests && <div>Requests: {booking.specialRequests}</div>}
                  {booking.bookingNotes && <div>Notes: {booking.bookingNotes}</div>}
                </div>
                <div className="rounded-xl border border-[#E5DEC9] bg-white p-4 text-xs space-y-1.5">
                  <div className="font-semibold text-[#172438]">Price Breakdown</div>
                  {booking.rooms.map((rm) => (
                    <div key={rm.roomId} className="flex justify-between">
                      <span>Room {rm.roomNumber} ({rm.categoryName})</span>
                      <span className="font-medium tabular-nums">{formatINR(rm.subtotal)}</span>
                    </div>
                  ))}
                  {booking.additionalGuestTotal > 0 && (
                    <div className="flex justify-between">
                      <span>Additional Guests</span>
                      <span className="tabular-nums">{formatINR(booking.additionalGuestTotal)}</span>
                    </div>
                  )}
                  {booking.extraCharges.map((ec, i) => (
                    <div key={i} className="flex justify-between">
                      <span>{ec.label}</span>
                      <span className="tabular-nums">{formatINR(ec.amount)}</span>
                    </div>
                  ))}
                  {booking.discountAmount > 0 && (
                    <div className="flex justify-between text-[#1E6B43]">
                      <span>Discount {booking.discountReason ? `(${booking.discountReason})` : ''}</span>
                      <span className="tabular-nums">-{formatINR(booking.discountAmount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-[#E5DEC9] pt-1.5 font-bold text-[#172438]">
                    <span>Agreed Total</span>
                    <span className="tabular-nums">{formatINR(booking.agreedPrice)}</span>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[#E5DEC9] bg-white p-4">
                <div className="mb-3 text-xs font-semibold text-[#172438]">Payment History ({booking.payments.length})</div>
                {booking.payments.length === 0 ? (
                  <p className="text-xs text-[#78746D]">No payments recorded yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#E5DEC9] text-[#6B6860]">
                        <tr>
                          <th className="py-2 pr-3">Receipt #</th>
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3">Type</th>
                          <th className="py-2 pr-3">Method</th>
                          <th className="py-2 pr-3 text-right">Amount</th>
                          <th className="py-2 text-right">Receipt</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EFE9DA]">
                        {booking.payments.map((p) => (
                          <tr key={p.id}>
                            <td className="py-2 pr-3 font-medium text-[#172438]">{p.receipt_number}</td>
                            <td className="py-2 pr-3">{formatDateDisplay(p.payment_date)}</td>
                            <td className="py-2 pr-3">
                              <span className={p.entry_type === 'REFUND' ? 'font-medium text-[#9E3A3A]' : 'font-medium text-[#1E6B43]'}>
                                {p.entry_type}
                              </span>
                            </td>
                            <td className="py-2 pr-3">{PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}</td>
                            <td className="py-2 pr-3 text-right font-semibold tabular-nums">
                              {p.entry_type === 'REFUND' ? '-' : ''}{formatINR(p.amount)}
                            </td>
                            <td className="py-2 text-right">
                              <button
                                onClick={() => downloadFileFromApi(`/api/payments/${p.id}/receipt.pdf`, `${p.receipt_number}.pdf`)}
                                className="btn-outline inline-flex items-center gap-1 px-2 py-0.5 text-[11px]"
                              >
                                <Download className="h-3 w-3" /> PDF
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
