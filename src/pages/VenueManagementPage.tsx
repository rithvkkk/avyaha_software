import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Lock,
  Plus,
  Search,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { AuthUser, EVENT_TYPES, PAYMENT_METHOD_LABELS, PaymentMethod } from '@shared/types';
import { useDebounced } from '../lib/hooks';
import { apiFetch, DOCUMENT_TYPES, saveBooking, uploadFiles } from '../lib/api';
import {
  bookingStatusBadgeClass,
  formatDateDisplay,
  formatEnumLabel,
  formatINR,
  paymentStatusBadgeClass,
  todayLocalYmd,
} from '../lib/format';
import { VenueBookingDetail, VenueBookingDetailModal } from '../components/BookingModals';
import { EmptyText } from '../components/EmptyText';
import { ModalOverlay } from '../components/ModalOverlay';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { showError } from '../components/Toaster';

interface Venue {
  id: string;
  name: string;
  code: string;
  address: string | null;
  capacity: number;
  morning_base_price: number;
  evening_base_price: number;
  full_day_base_price: number;
  is_active: number;
}

interface VenueAvailability {
  venueId: string;
  date: string;
  morning: { available: boolean; reason?: string; bookingCode?: string; customerName?: string; eventName?: string };
  evening: { available: boolean; reason?: string; bookingCode?: string; customerName?: string; eventName?: string };
  fullDay: { available: boolean; reason?: string };
  slotsConfig: {
    morningStart: string;
    morningEnd: string;
    eveningStart: string;
    eveningEnd: string;
    fullDayStart: string;
    fullDayEnd: string;
  };
}

export const VenueManagementPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [tab, setTab] = useState<'half_day' | 'full_day' | 'management'>('half_day');
  const [venues, setVenues] = useState<Venue[]>([]);
  const [selectedVenueId, setSelectedVenueId] = useState('');
  const [eventDate, setEventDate] = useState(todayLocalYmd());
  const [availability, setAvailability] = useState<VenueAvailability | null>(null);
  const [bookings, setBookings] = useState<VenueBookingDetail[]>([]);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search);
  const [statusFilter, setStatusFilter] = useState('');
  const [slotFilter, setSlotFilter] = useState('');

  const [selectedSlot, setSelectedSlot] = useState<'MORNING' | 'EVENING'>('MORNING');
  const [customerFoundBadge, setCustomerFoundBadge] = useState<string | null>(null);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [formMsg, setFormMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [detailBookingId, setDetailBookingId] = useState<string | null>(null);
  const [showVenueModal, setShowVenueModal] = useState(false);
  const [editingVenueId, setEditingVenueId] = useState<string | null>(null);
  const [showBlockModal, setShowBlockModal] = useState(false);

  const [form, setForm] = useState({
    customerName: '',
    primaryPhone: '',
    alternatePhone: '',
    email: '',
    address: '',
    eventName: '',
    eventType: EVENT_TYPES[0],
    guestCount: '150',
    agreedAmount: '',
    advanceAmount: '0',
    advancePaymentMethod: 'UPI' as PaymentMethod,
    advanceTransactionRef: '',
    paymentDueDate: '',
    specialInstructions: '',
    internalNotes: '',
  });

  const [newVenue, setNewVenue] = useState({
    name: '',
    code: 'VEN',
    address: '',
    capacity: '500',
    morningBasePrice: '45000',
    eveningBasePrice: '55000',
    fullDayBasePrice: '90000',
  });

  const [blockForm, setBlockForm] = useState({
    startDate: todayLocalYmd(),
    endDate: todayLocalYmd(),
    slot: 'FULL_DAY' as 'MORNING' | 'EVENING' | 'FULL_DAY',
    reason: '',
  });

  async function loadVenues() {
    const res = await apiFetch<{ venues: Venue[] }>('/api/venues');
    setVenues(res.venues);
    if (!selectedVenueId && res.venues.length > 0) {
      const firstActive = res.venues.find((v) => v.is_active === 1) || res.venues[0];
      setSelectedVenueId(firstActive.id);
    }
  }

  async function loadAvailability(vId: string, dt: string) {
    if (!vId || !dt) return;
    const res = await apiFetch<{ availability: VenueAvailability; venue: Venue }>(
      `/api/venues/${vId}/availability?date=${dt}`
    );
    setAvailability(res.availability);

    // Pre-populate suggested agreed amount when switching tabs/venues if blank
    if (!form.agreedAmount) {
      const suggested =
        tab === 'full_day'
          ? res.venue.full_day_base_price
          : selectedSlot === 'MORNING'
          ? res.venue.morning_base_price
          : res.venue.evening_base_price;
      if (suggested > 0) setForm((f) => ({ ...f, agreedAmount: String(suggested) }));
    }
  }

  async function loadBookings() {
    const q = new URLSearchParams();
    if (debouncedSearch) q.set('search', debouncedSearch);
    if (statusFilter) q.set('status', statusFilter);
    if (slotFilter) q.set('slot', slotFilter);
    const res = await apiFetch<{ bookings: VenueBookingDetail[] }>(`/api/venues/bookings?${q.toString()}`);
    setBookings(res.bookings);
  }

  useEffect(() => {
    loadVenues();
  }, []);

  useEffect(() => {
    if (selectedVenueId && eventDate) {
      loadAvailability(selectedVenueId, eventDate);
    }
  }, [selectedVenueId, eventDate, tab]);

  useEffect(() => {
    loadBookings();
  }, [debouncedSearch, statusFilter, slotFilter]);

  useEffect(() => {
    const venue = venues.find((v) => v.id === selectedVenueId);
    if (!venue) return;
    const price =
      tab === 'full_day'
        ? venue.full_day_base_price
        : selectedSlot === 'MORNING'
        ? venue.morning_base_price
        : venue.evening_base_price;
    if (price > 0) {
      setForm((f) => ({ ...f, agreedAmount: String(price) }));
    }
  }, [tab, selectedSlot, selectedVenueId]);

  async function handlePhoneBlur() {
    const clean = form.primaryPhone.replace(/\D/g, '');
    if (clean.length < 7) {
      setCustomerFoundBadge(null);
      return;
    }
    try {
      const res = await apiFetch<{
        customer: {
          name: string;
          phone: string;
          alternatePhone: string | null;
          email: string | null;
          address: string | null;
        } | null;
      }>(`/api/customers/lookup?phone=${encodeURIComponent(form.primaryPhone)}`);
      if (res.customer) {
        setCustomerFoundBadge(`Existing customer detected: ${res.customer.name}`);
        setForm((f) => ({
          ...f,
          customerName: res.customer!.name,
          alternatePhone: res.customer!.alternatePhone || f.alternatePhone,
          email: res.customer!.email || f.email,
          address: res.customer!.address || f.address,
        }));
      } else {
        setCustomerFoundBadge(null);
      }
    } catch {
      // ignore lookup error
    }
  }

  async function handleCreateBooking(e: React.FormEvent) {
    e.preventDefault();
    setFormMsg(null);
    setBusy(true);
    try {
      const bookingType = tab === 'full_day' ? 'FULL_DAY' : 'HALF_DAY';
      const slot = tab === 'full_day' ? 'FULL_DAY' : selectedSlot;

      const created = await saveBooking<{ booking: VenueBookingDetail }>('/api/venues/bookings', 'POST', {
          venueId: selectedVenueId,
          customerName: form.customerName,
          primaryPhone: form.primaryPhone,
          alternatePhone: form.alternatePhone || null,
          email: form.email || null,
          address: form.address || null,
          eventName: form.eventName,
          eventType: form.eventType,
          eventDate,
          bookingType,
          slot,
          guestCount: Number(form.guestCount || 50),
          agreedAmount: Number(form.agreedAmount || 0),
          advanceAmount: Number(form.advanceAmount || 0),
          advancePaymentMethod: form.advancePaymentMethod,
          advanceTransactionRef: form.advanceTransactionRef || null,
          paymentDueDate: form.paymentDueDate || null,
          specialInstructions: form.specialInstructions || null,
          internalNotes: form.internalNotes || null,
      });

      let uploadError = '';
      try {
        await uploadFiles(`/api/venues/bookings/${created.booking.id}/documents`, 'files', pendingFiles);
      } catch (err) {
        // The booking itself is saved; only the documents need another try.
        uploadError = ` Documents were not all uploaded (${err instanceof Error ? err.message : 'upload failed'}). Add them from the booking.`;
      }

      setFormMsg({
        type: 'ok',
        text: `Booking ${created.booking.bookingCode} confirmed for ${formatDateDisplay(eventDate)} (${formatEnumLabel(slot)}).${uploadError}`,
      });
      setForm((f) => ({
        ...f,
        customerName: '',
        primaryPhone: '',
        alternatePhone: '',
        email: '',
        address: '',
        eventName: '',
        advanceAmount: '0',
        advanceTransactionRef: '',
        specialInstructions: '',
        internalNotes: '',
      }));
      setPendingFiles([]);
      setCustomerFoundBadge(null);
      await Promise.all([loadAvailability(selectedVenueId, eventDate), loadBookings()]);
    } catch (err: unknown) {
      setFormMsg({ type: 'err', text: err instanceof Error ? err.message : 'Booking failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveVenue(e: React.FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        name: newVenue.name,
        code: newVenue.code,
        address: newVenue.address,
        capacity: Number(newVenue.capacity),
        morningBasePrice: Number(newVenue.morningBasePrice),
        eveningBasePrice: Number(newVenue.eveningBasePrice),
        fullDayBasePrice: Number(newVenue.fullDayBasePrice),
      };
      const res = editingVenueId
        ? await apiFetch<{ venue: Venue }>(`/api/venues/${editingVenueId}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          })
        : await apiFetch<{ venue: Venue }>('/api/venues', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
      setShowVenueModal(false);
      setEditingVenueId(null);
      setNewVenue({ name: '', code: 'VEN', address: '', capacity: '500', morningBasePrice: '45000', eveningBasePrice: '55000', fullDayBasePrice: '90000' });
      await loadVenues();
      setSelectedVenueId(res.venue.id);
    } catch (err: unknown) {
      showError(err, 'Failed to save venue');
    }
  }

  async function handleBlockDates(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/calendar/blocked-dates', {
        method: 'POST',
        body: JSON.stringify({
          targetType: 'VENUE',
          venueId: selectedVenueId,
          startDate: blockForm.startDate,
          endDate: blockForm.endDate,
          slot: blockForm.slot,
          reason: blockForm.reason,
        }),
      });
      setShowBlockModal(false);
      setBlockForm({ startDate: todayLocalYmd(), endDate: todayLocalYmd(), slot: 'FULL_DAY', reason: '' });
      await loadAvailability(selectedVenueId, eventDate);
    } catch (err: unknown) {
      showError(err, 'Failed to block venue dates');
    }
  }

  const slotBlockedForForm =
    tab === 'full_day'
      ? !availability?.fullDay.available
      : selectedSlot === 'MORNING'
      ? !availability?.morning.available
      : !availability?.evening.available;

  return (
    <div className="space-y-6">
      {/* Top Venue Header & Action Controls */}
      <div className="card-brand flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#172438]">
            <Building2 className="h-4 w-4 text-[#C5A04A]" />
            <span>Active Venue:</span>
          </div>
          <select
            value={selectedVenueId}
            onChange={(e) => setSelectedVenueId(e.target.value)}
            className="w-full rounded-lg border border-[#D8CFBC] bg-[#FAF8F2] px-3 py-1.5 text-sm font-medium sm:w-auto text-[#172438]"
          >
            {venues.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} (Cap: {v.capacity})
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(user.permissions.manageProperties || user.permissions.manageSettings) && (
            <>
              {selectedVenueId && (
                <button
                  onClick={() => {
                    const v = venues.find((x) => x.id === selectedVenueId);
                    if (!v) return;
                    setEditingVenueId(v.id);
                    setNewVenue({
                      name: v.name,
                      code: v.code,
                      address: v.address || '',
                      capacity: String(v.capacity),
                      morningBasePrice: String(v.morning_base_price),
                      eveningBasePrice: String(v.evening_base_price),
                      fullDayBasePrice: String(v.full_day_base_price),
                    });
                    setShowVenueModal(true);
                  }}
                  className="btn-outline inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                >
                  Edit Venue
                </button>
              )}
              <button
                onClick={() => {
                  setEditingVenueId(null);
                  setNewVenue({ name: '', code: 'VEN', address: '', capacity: '500', morningBasePrice: '45000', eveningBasePrice: '55000', fullDayBasePrice: '90000' });
                  setShowVenueModal(true);
                }}
                className="btn-outline inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
              >
                <Plus className="h-3.5 w-3.5 text-[#B59652]" /> Add Venue
              </button>
            </>
          )}
          {user.permissions.manageVenueBookings && (
            <button
              onClick={() => setShowBlockModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFC27E] bg-[#F5E9CC] px-3 py-1.5 text-xs font-semibold text-[#7D5E18] hover:bg-[#EEDCAE]"
            >
              <Lock className="h-3.5 w-3.5" /> Block Dates
            </button>
          )}
        </div>
      </div>

      {/* Three Booking Tabs: 1. Half Day, 2. Full Day, 3. Booking Management */}
      <div className="tab-row flex flex-wrap gap-2 border-b border-[#E5DEC9] pb-3">
        <button
          onClick={() => {
            setTab('half_day');
            setFormMsg(null);
          }}
          className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
            tab === 'half_day'
              ? 'bg-[#172438] text-[#C5A04A] border border-[#C5A04A]/50 shadow-xs'
              : 'bg-white text-[#252525] border border-[#E5DEC9] hover:bg-[#FAF8F2]'
          }`}
        >
          1. Half Day
        </button>
        <button
          onClick={() => {
            setTab('full_day');
            setFormMsg(null);
          }}
          className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
            tab === 'full_day'
              ? 'bg-[#172438] text-[#C5A04A] border border-[#C5A04A]/50 shadow-xs'
              : 'bg-white text-[#252525] border border-[#E5DEC9] hover:bg-[#FAF8F2]'
          }`}
        >
          2. Full Day
        </button>
        <button
          onClick={() => {
            setTab('management');
            setFormMsg(null);
          }}
          className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
            tab === 'management'
              ? 'bg-[#172438] text-[#C5A04A] border border-[#C5A04A]/50 shadow-xs'
              : 'bg-white text-[#252525] border border-[#E5DEC9] hover:bg-[#FAF8F2]'
          }`}
        >
          3. Bookings ({bookings.length})
        </button>
      </div>

      {/* Tabs 1 & 2: Half Day & Full Day Booking Creation */}
      {(tab === 'half_day' || tab === 'full_day') && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Left Column: Live Date & Slot Availability Checker */}
          <div className="space-y-4">
            <div className="card-brand p-5">
              <label className="mb-1.5 flex items-center gap-2 text-xs font-semibold text-[#172438]">
                <Calendar className="h-4 w-4 text-[#C5A04A]" />
                Select Event Date
              </label>
              <input
                type="date"
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
                className="w-full rounded-xl border border-[#D8CFBC] bg-white px-3 py-2 text-sm font-medium text-[#172438]"
              />

              {availability && (
                <div className="mt-4 space-y-3">
                  <div className="text-xs font-semibold text-[#252525]">
                    Slot Availability on {formatDateDisplay(availability.date)}
                  </div>

                  {/* Morning Slot Card */}
                  <button
                    type="button"
                    disabled={tab === 'full_day' || !availability.morning.available}
                    onClick={() => setSelectedSlot('MORNING')}
                    className={`w-full rounded-xl border p-3.5 text-left transition ${
                      !availability.morning.available
                        ? 'border-[#E8C1C1] bg-[#FBECEC]/80 opacity-90 cursor-not-allowed'
                        : tab === 'half_day' && selectedSlot === 'MORNING'
                        ? 'border-[#C5A04A] bg-[#FAF6EA] ring-2 ring-[#C5A04A]/25'
                        : 'border-[#BFE2CD] bg-[#EAF5EE]/50 hover:border-[#C5A04A]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[#172438]">Morning Slot</span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          availability.morning.available
                            ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]'
                            : 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]'
                        }`}
                      >
                        {availability.morning.available ? 'Available' : 'Occupied'}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#6B6860]">
                      <Clock className="h-3 w-3 text-[#B59652]" />
                      {availability.slotsConfig.morningStart} – {availability.slotsConfig.morningEnd}
                    </div>
                    {!availability.morning.available && (
                      <div className="mt-1.5 text-[11px] font-medium text-[#9E3A3A]">
                        {availability.morning.reason}
                      </div>
                    )}
                  </button>

                  {/* Evening Slot Card */}
                  <button
                    type="button"
                    disabled={tab === 'full_day' || !availability.evening.available}
                    onClick={() => setSelectedSlot('EVENING')}
                    className={`w-full rounded-xl border p-3.5 text-left transition ${
                      !availability.evening.available
                        ? 'border-[#E8C1C1] bg-[#FBECEC]/80 opacity-90 cursor-not-allowed'
                        : tab === 'half_day' && selectedSlot === 'EVENING'
                        ? 'border-[#C5A04A] bg-[#FAF6EA] ring-2 ring-[#C5A04A]/25'
                        : 'border-[#BFE2CD] bg-[#EAF5EE]/50 hover:border-[#C5A04A]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[#172438]">Evening Slot</span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          availability.evening.available
                            ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]'
                            : 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]'
                        }`}
                      >
                        {availability.evening.available ? 'Available' : 'Occupied'}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#6B6860]">
                      <Clock className="h-3 w-3 text-[#B59652]" />
                      {availability.slotsConfig.eveningStart} – {availability.slotsConfig.eveningEnd}
                    </div>
                    {!availability.evening.available && (
                      <div className="mt-1.5 text-[11px] font-medium text-[#9E3A3A]">
                        {availability.evening.reason}
                      </div>
                    )}
                  </button>

                  {/* Full Day Status Summary */}
                  {tab === 'full_day' && (
                    <div
                      className={`rounded-xl border p-3.5 text-xs ${
                        availability.fullDay.available
                          ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]'
                          : 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-bold">
                        {availability.fullDay.available ? (
                          <CheckCircle2 className="h-4 w-4 text-[#1E6B43]" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-[#9E3A3A]" />
                        )}
                        Full Day ({availability.slotsConfig.fullDayStart} – {availability.slotsConfig.fullDayEnd})
                      </div>
                      <p className="mt-1 text-[11px]">
                        {availability.fullDay.available
                          ? 'Both Morning & Evening slots are free. Confirming Full Day will reserve both slots.'
                          : availability.fullDay.reason}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Complete Booking Form */}
          <div className="card-brand p-6 lg:col-span-2">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg font-bold text-[#172438]">
                  {tab === 'full_day'
                    ? 'New Full-Day Venue Booking'
                    : `New Half-Day Booking (${selectedSlot === 'MORNING' ? 'Morning Slot' : 'Evening Slot'})`}
                </h3>
                <p className="text-xs text-[#6B6860]">
                  Unique ID (e.g. VEN-2026-001) generated atomically upon confirmation
                </p>
              </div>
            </div>

            {formMsg && (
              <div
                className={`mb-4 rounded-xl border px-4 py-3 text-xs font-medium ${
                  formMsg.type === 'ok'
                    ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]'
                    : 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]'
                }`}
              >
                {formMsg.text}
              </div>
            )}

            {!user.permissions.manageVenueBookings ? (
              <div className="rounded-xl border border-[#DFC27E] bg-[#F5E9CC]/50 p-4 text-xs text-[#7D5E18]">
                Your role does not have permission to create venue bookings.
              </div>
            ) : (
              <form onSubmit={handleCreateBooking} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Primary Contact Number *</label>
                  <input
                    required
                    type="tel" value={form.primaryPhone}
                    onChange={(e) => setForm({ ...form, primaryPhone: e.target.value })}
                    onBlur={handlePhoneBlur}
                    placeholder="+91 98765 43210"
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                  {customerFoundBadge && (
                    <div className="mt-1 flex items-center gap-1 text-[11px] font-medium text-[#1E6B43]">
                      <Sparkles className="h-3 w-3 text-[#C5A04A]" /> {customerFoundBadge}
                    </div>
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Customer Name *</label>
                  <input
                    required
                    value={form.customerName}
                    onChange={(e) => setForm({ ...form, customerName: e.target.value })}
                    placeholder="Full name"
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Alternate Contact Number</label>
                  <input
                    type="tel" value={form.alternatePhone}
                    onChange={(e) => setForm({ ...form, alternatePhone: e.target.value })}
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Email</label>
                  <input
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Address</label>
                  <input
                    value={form.address}
                    onChange={(e) => setForm({ ...form, address: e.target.value })}
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Event Name *</label>
                  <input
                    required
                    value={form.eventName}
                    onChange={(e) => setForm({ ...form, eventName: e.target.value })}
                    placeholder="e.g. Sharma Wedding Reception"
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Event Type *</label>
                  <select
                    value={form.eventType}
                    onChange={(e) => setForm({ ...form, eventType: e.target.value })}
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  >
                    {EVENT_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Guest Count *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={form.guestCount}
                    onChange={(e) => setForm({ ...form, guestCount: e.target.value })}
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Agreed Booking Amount (₹) *</label>
                  <input
                    type="number"
                    required
                    min={0}
                    step="0.01"
                    readOnly={!user.permissions.setPrices}
                    value={form.agreedAmount}
                    onChange={(e) => setForm({ ...form, agreedAmount: e.target.value })}
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                </div>

                {user.permissions.managePayments && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Advance Payment (₹)</label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={form.advanceAmount}
                      onChange={(e) => setForm({ ...form, advanceAmount: e.target.value })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                    />
                  </div>
                )}

                {user.permissions.managePayments && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Advance Payment Method</label>
                    <select
                      value={form.advancePaymentMethod}
                      onChange={(e) => setForm({ ...form, advancePaymentMethod: e.target.value as PaymentMethod })}
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                    >
                      {Object.entries(PAYMENT_METHOD_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>{lbl}</option>
                      ))}
                    </select>
                  </div>
                )}

                {user.permissions.managePayments && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#252525]">Advance Transaction Ref</label>
                    <input
                      value={form.advanceTransactionRef}
                      onChange={(e) => setForm({ ...form, advanceTransactionRef: e.target.value })}
                      placeholder="Optional UTR / Ref"
                      className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Payment Due Date</label>
                  <input
                    type="date"
                    value={form.paymentDueDate}
                    onChange={(e) => setForm({ ...form, paymentDueDate: e.target.value })}
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Special Instructions</label>
                  <textarea
                    rows={2}
                    value={form.specialInstructions}
                    onChange={(e) => setForm({ ...form, specialInstructions: e.target.value })}
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Internal Notes</label>
                  <textarea
                    rows={2}
                    value={form.internalNotes}
                    onChange={(e) => setForm({ ...form, internalNotes: e.target.value })}
                    className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Upload Documents (ID / Contract / Layout)</label>
                  <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-[#C5A04A]/60 bg-[#FAF8F2] px-4 py-3 text-xs font-medium text-[#6B6860] hover:bg-[#EDE6D8]/60">
                    <Upload className="h-4 w-4 text-[#B59652]" />
                    {pendingFiles.length > 0
                      ? `${pendingFiles.length} file(s) selected: ${pendingFiles.map((f) => f.name).join(', ')}`
                      : 'Click to attach PDF, DOCX, or Image files'}
                    <input
                      type="file"
                      multiple
                      accept={DOCUMENT_TYPES}
                      className="sr-only"
                      onChange={(e) => setPendingFiles(Array.from(e.target.files || []))}
                    />
                  </label>
                </div>

                <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3 border-t border-[#E5DEC9] pt-4">
                  <div className="text-xs text-[#6B6860] tabular-nums">
                    Balance after advance:{' '}
                    <strong className="text-[#172438]">
                      {formatINR(Math.max(0, Number(form.agreedAmount || 0) - Number(form.advanceAmount || 0)))}
                    </strong>
                  </div>
                  <button
                    type="submit"
                    disabled={busy || slotBlockedForForm}
                    className="btn-gold px-5 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busy
                      ? 'Confirming...'
                      : slotBlockedForForm
                      ? 'Selected Slot Unavailable'
                      : 'Confirm Venue Booking'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Booking Management */}
      {tab === 'management' && (
        <div className="space-y-4">
          <div className="card-brand flex flex-wrap items-center gap-3 p-4">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#B59652]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search booking ID, customer, mobile, event..."
                className="w-full rounded-lg border border-[#D8CFBC] bg-white py-2 pr-3 pl-9 text-xs"
              />
            </div>
            <select
              value={slotFilter}
              onChange={(e) => setSlotFilter(e.target.value)}
              className="rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
            >
              <option value="">All Slots</option>
              <option value="MORNING">Morning Slot</option>
              <option value="EVENING">Evening Slot</option>
              <option value="FULL_DAY">Full Day</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs"
            >
              <option value="">All Statuses</option>
              <option value="CONFIRMED">Confirmed</option>
              <option value="COMPLETED">Completed</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="NO_SHOW">No Show</option>
            </select>
          </div>

          <div className="card-brand overflow-hidden">
            <ResponsiveTable>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#C5A04A]/40 bg-[#172438] text-[#FAF8F2]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Booking ID</th>
                    <th className="px-4 py-3 font-semibold">Event & Customer</th>
                    <th className="px-4 py-3 font-semibold">Venue</th>
                    <th className="px-4 py-3 font-semibold">Date & Slot</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Agreed</th>
                    <th className="px-4 py-3 font-semibold text-right">Balance</th>
                    <th className="px-4 py-3 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE9DA]">
                  {bookings.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-[#78746D]">
                        <EmptyText>No venue bookings found.</EmptyText>
                      </td>
                    </tr>
                  ) : (
                    bookings.map((b) => (
                      <tr key={b.id} className="hover:bg-[#FAF8F2]">
                        <td className="px-4 py-3 font-bold text-[#172438]">{b.bookingCode}</td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[#172438]">{b.eventName}</div>
                          <div className="text-[11px] text-[#6B6860]">
                            {b.customerName} • {b.primaryPhone}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-[#252525]">{b.venueName}</td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-[#172438]">{formatDateDisplay(b.eventDate)}</div>
                          <div className="text-[11px] text-[#6B6860]">
                            {formatEnumLabel(b.slot)} ({b.startTime}–{b.endTime})
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-col items-end gap-1 md:items-start">
                            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${bookingStatusBadgeClass(b.bookingStatus)}`}>
                              {formatEnumLabel(b.bookingStatus)}
                            </span>
                            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${paymentStatusBadgeClass(b.paymentStatus)}`}>
                              {formatEnumLabel(b.paymentStatus)}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-[#172438] tabular-nums">{formatINR(b.effectiveRevenue)}</td>
                        <td className="px-4 py-3 text-right font-semibold text-[#9E3A3A] tabular-nums">{formatINR(b.balanceDue)}</td>
                        <td className="px-4 py-3 text-right">
                          <button
                            onClick={() => setDetailBookingId(b.id)}
                            className="btn-outline px-3 py-1 text-xs"
                          >
                            Manage
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </ResponsiveTable>
          </div>
        </div>
      )}

      {/* Detail Modal */}
      {detailBookingId && (
        <VenueBookingDetailModal
          bookingId={detailBookingId}
          user={user}
          onClose={() => setDetailBookingId(null)}
          onUpdated={() => {
            loadBookings();
            if (selectedVenueId && eventDate) loadAvailability(selectedVenueId, eventDate);
          }}
        />
      )}

      {/* Add Venue Modal */}
      {showVenueModal && (
        <ModalOverlay onClose={() => setShowVenueModal(false)}>
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#C5A04A]/40 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#C5A04A]/30 bg-[#172438] px-5 py-4 text-white">
              <h3 className="font-display text-base font-semibold">{editingVenueId ? 'Edit Venue Details' : 'Add New Venue'}</h3>
              <button onClick={() => setShowVenueModal(false)} className="rounded-lg p-1 text-[#C5A04A] hover:bg-white/10" aria-label="Close">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSaveVenue} className="space-y-3 p-5">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Venue Name *</label>
                <input required value={newVenue.name} onChange={(e) => setNewVenue({ ...newVenue, name: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2 text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Short Code</label>
                  <input required value={newVenue.code} onChange={(e) => setNewVenue({ ...newVenue, code: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Guest Capacity</label>
                  <input type="number" required value={newVenue.capacity} onChange={(e) => setNewVenue({ ...newVenue, capacity: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2 text-sm" />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Address</label>
                <input value={newVenue.address} onChange={(e) => setNewVenue({ ...newVenue, address: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2 text-sm" />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#252525]">Morning ₹</label>
                  <input type="number" value={newVenue.morningBasePrice} onChange={(e) => setNewVenue({ ...newVenue, morningBasePrice: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-2.5 py-1.5 text-xs" />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#252525]">Evening ₹</label>
                  <input type="number" value={newVenue.eveningBasePrice} onChange={(e) => setNewVenue({ ...newVenue, eveningBasePrice: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-2.5 py-1.5 text-xs" />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#252525]">Full Day ₹</label>
                  <input type="number" value={newVenue.fullDayBasePrice} onChange={(e) => setNewVenue({ ...newVenue, fullDayBasePrice: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-2.5 py-1.5 text-xs" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowVenueModal(false)} className="btn-outline px-4 py-2 text-xs">Cancel</button>
                <button type="submit" className="btn-gold px-4 py-2 text-xs">
                  {editingVenueId ? 'Save Changes' : 'Create Venue'}
                </button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* Block Dates Modal */}
      {showBlockModal && (
        <ModalOverlay onClose={() => setShowBlockModal(false)}>
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#C5A04A]/40 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#C5A04A]/30 bg-[#172438] px-5 py-4 text-white">
              <h3 className="font-display text-base font-semibold">Block Venue Dates</h3>
              <button onClick={() => setShowBlockModal(false)} className="rounded-lg p-1 text-[#C5A04A] hover:bg-white/10" aria-label="Close">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleBlockDates} className="space-y-3 p-5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Start Date</label>
                  <input type="date" required value={blockForm.startDate} onChange={(e) => setBlockForm({ ...blockForm, startDate: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2 text-xs" />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">End Date</label>
                  <input type="date" required value={blockForm.endDate} onChange={(e) => setBlockForm({ ...blockForm, endDate: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2 text-xs" />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Slot to Block</label>
                <select value={blockForm.slot} onChange={(e) => setBlockForm({ ...blockForm, slot: e.target.value as 'MORNING' | 'EVENING' | 'FULL_DAY' })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs">
                  <option value="FULL_DAY">Full Day (Both Slots)</option>
                  <option value="MORNING">Morning Only</option>
                  <option value="EVENING">Evening Only</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Reason *</label>
                <input required value={blockForm.reason} onChange={(e) => setBlockForm({ ...blockForm, reason: e.target.value })} placeholder="Maintenance / Private Hold" className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2 text-xs" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowBlockModal(false)} className="btn-outline px-4 py-2 text-xs">Cancel</button>
                <button type="submit" className="btn-navy px-4 py-2 text-xs">Block Dates</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}
    </div>
  );
};
