import React, { useEffect, useState } from 'react';
import {
  BedDouble,
  Building,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Home,
  Lock,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AuthUser, COMMON_FACILITIES, PAYMENT_METHOD_LABELS, PaymentMethod } from '@shared/types';
import { useDebounced } from '../lib/hooks';
import { apiFetch, saveBooking, uploadFiles } from '../lib/api';
import {
  addDaysLocalYmd,
  bookingStatusBadgeClass,
  formatDateDisplay,
  formatEnumLabel,
  formatINR,
  paymentStatusBadgeClass,
  todayLocalYmd,
} from '../lib/format';
import { HomestayBookingDetail, HomestayBookingDetailModal } from '../components/BookingModals';
import { EmptyText } from '../components/EmptyText';
import { ModalOverlay } from '../components/ModalOverlay';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { showError } from '../components/Toaster';

interface PropertyItem {
  id: string;
  name: string;
  address: string;
  contactNumber: string;
  description: string | null;
  photos: string[];
  totalRoomsConfigured: number;
  actualRoomsCount: number;
  maxGuestCapacity: number;
  facilities: string[];
  checkInTime: string;
  checkOutTime: string;
  basePrice: number;
  weekendPrice: number;
  seasonalPricing: Array<{ name: string; startDate: string; endDate: string; mode: 'FIXED' | 'MULTIPLIER'; value: number }>;
  allowSameDayTurnover: boolean | null;
  effectiveSameDayTurnover: boolean;
  status: 'ACTIVE' | 'INACTIVE';
}

interface RoomCategory {
  id: string;
  name: string;
  description: string | null;
  is_system: number;
  is_entire_property: number;
}

interface RoomItem {
  id: string;
  propertyId: string;
  propertyName?: string;
  roomNumber: string;
  categoryId: string;
  categoryName: string;
  isEntireProperty: boolean;
  capacity: number;
  bedsCount: number;
  facilities: string[];
  photos: string[];
  pricePerNight: number;
  weekendPricePerNight: number | null;
  additionalGuestCharge: number;
  status: 'AVAILABLE' | 'MAINTENANCE' | 'BLOCKED' | 'INACTIVE';
  available?: boolean;
  conflictReason?: string | null;
}

interface HomestayKpis {
  totalProperties: number;
  totalRooms: number;
  availableRooms: number;
  occupiedRooms: number;
  todaysCheckIns: number;
  todaysCheckOuts: number;
  upcomingReservations: number;
  occupancyPct: number;
  totalRevenue: number;
  outstandingPayments: number;
}

interface CalendarCell {
  status: 'AVAILABLE' | 'RESERVED' | 'OCCUPIED' | 'BLOCKED' | 'MAINTENANCE';
  isCheckIn: boolean;
  isCheckOut: boolean;
  bookingId?: string;
  bookingCode?: string;
  customerName?: string;
  bookingStatus?: string;
  reason?: string;
}

interface QuoteResult {
  nights: number;
  roomSubtotal: number;
  additionalGuestTotal: number;
  extraCharges: Array<{ label: string; amount: number }>;
  extraChargesTotal: number;
  discountAmount: number;
  calculatedTotal: number;
  perRoomBreakdown: Array<{
    roomId: string;
    roomNumber: string;
    categoryName: string;
    avgNightlyRate: number;
    subtotal: number;
    nightlyRates: Array<{ date: string; rate: number; tag: string }>;
  }>;
}

export const HomestayManagementPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [tab, setTab] = useState<'overview' | 'book' | 'bookings' | 'properties'>('overview');
  const [kpis, setKpis] = useState<HomestayKpis | null>(null);
  const [properties, setProperties] = useState<PropertyItem[]>([]);
  const [rooms, setRooms] = useState<RoomItem[]>([]);
  const [categories, setCategories] = useState<RoomCategory[]>([]);
  const [bookings, setBookings] = useState<HomestayBookingDetail[]>([]);

  // Calendar state
  const [calPropertyId, setCalPropertyId] = useState('');
  const [calView, setCalView] = useState<'month' | 'week' | 'day'>('week');
  const [calAnchor, setCalAnchor] = useState(todayLocalYmd());
  const [calDates, setCalDates] = useState<string[]>([]);
  const [calMatrix, setCalMatrix] = useState<Array<{ room: RoomItem; cells: Record<string, CalendarCell> }>>([]);

  // Bookings list filters
  const [bkSearch, setBkSearch] = useState('');
  const debouncedBkSearch = useDebounced(bkSearch);
  const [bkStatus, setBkStatus] = useState('');
  const [bkPropertyId, setBkPropertyId] = useState('');
  const [detailBookingId, setDetailBookingId] = useState<string | null>(null);

  // New Booking Form State
  const [bPropertyId, setBPropertyId] = useState('');
  const [bCheckIn, setBCheckIn] = useState(todayLocalYmd());
  const [bCheckOut, setBCheckOut] = useState(addDaysLocalYmd(todayLocalYmd(), 2));
  const [availRooms, setAvailRooms] = useState<RoomItem[]>([]);
  const [selectedRoomIds, setSelectedRoomIds] = useState<string[]>([]);
  const [quote, setQuote] = useState<QuoteResult | null>(null);
  const [quoteError, setQuoteError] = useState('');
  const [extraCharges, setExtraCharges] = useState<Array<{ label: string; amount: string }>>([]);
  const [customerFoundBadge, setCustomerFoundBadge] = useState<string | null>(null);
  const [bMsg, setBMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [bBusy, setBBusy] = useState(false);

  const [bForm, setBForm] = useState({
    customerName: '',
    mobileNumber: '',
    alternateNumber: '',
    email: '',
    address: '',
    adults: '2',
    children: '0',
    additionalGuests: '0',
    specialRequests: '',
    discountAmount: '0',
    discountReason: '',
    agreedPriceOverride: '',
    advanceAmount: '0',
    advancePaymentMethod: 'UPI' as PaymentMethod,
    advanceTransactionRef: '',
    paymentDueDate: '',
    bookingNotes: '',
  });

  // Modals for Property, Room, Category, Block Dates
  const [showPropModal, setShowPropModal] = useState(false);
  const [editingProp, setEditingProp] = useState<PropertyItem | null>(null);
  const [propForm, setPropForm] = useState({
    name: '',
    address: '',
    contactNumber: '',
    description: '',
    totalRoomsConfigured: '4',
    maxGuestCapacity: '12',
    facilities: ['Wi-Fi', 'Parking'] as string[],
    checkInTime: '14:00',
    checkOutTime: '11:00',
    basePrice: '3500',
    weekendPrice: '4500',
    seasonalPricing: [] as Array<{ name: string; startDate: string; endDate: string; mode: 'FIXED' | 'MULTIPLIER'; value: number }>,
    allowSameDayTurnover: 'default' as 'default' | 'true' | 'false',
    status: 'ACTIVE' as 'ACTIVE' | 'INACTIVE',
  });

  const [showRoomModal, setShowRoomModal] = useState(false);
  const [editingRoom, setEditingRoom] = useState<RoomItem | null>(null);
  const [roomForm, setRoomForm] = useState({
    propertyId: '',
    roomNumber: '',
    categoryId: '',
    capacity: '2',
    bedsCount: '1',
    facilities: ['Wi-Fi', 'Air Conditioning'] as string[],
    pricePerNight: '3500',
    weekendPricePerNight: '',
    additionalGuestCharge: '500',
    status: 'AVAILABLE' as 'AVAILABLE' | 'MAINTENANCE' | 'BLOCKED' | 'INACTIVE',
  });

  const [showCatModal, setShowCatModal] = useState(false);
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catEntire, setCatEntire] = useState(false);

  const [showBlockModal, setShowBlockModal] = useState(false);
  const [blockForm, setBlockForm] = useState({
    targetType: 'ROOM' as 'PROPERTY' | 'ROOM',
    propertyId: '',
    roomId: '',
    startDate: todayLocalYmd(),
    endDate: todayLocalYmd(),
    reason: '',
  });

  async function loadCore() {
    const [dashRes, propRes, roomRes, catRes] = await Promise.all([
      apiFetch<{ kpis: HomestayKpis }>('/api/homestay/dashboard'),
      apiFetch<{ properties: PropertyItem[] }>('/api/homestay/properties'),
      apiFetch<{ rooms: RoomItem[] }>('/api/homestay/rooms'),
      apiFetch<{ categories: RoomCategory[] }>('/api/homestay/categories'),
    ]);
    setKpis(dashRes.kpis);
    setProperties(propRes.properties);
    setRooms(roomRes.rooms);
    setCategories(catRes.categories);

    if (!bPropertyId && propRes.properties.length > 0) {
      const active = propRes.properties.find((p) => p.status === 'ACTIVE') || propRes.properties[0];
      setBPropertyId(active.id);
    }
    if (!roomForm.categoryId && catRes.categories.length > 0) {
      setRoomForm((f) => ({ ...f, categoryId: catRes.categories[0].id }));
    }
  }

  async function loadCalendar() {
    let startDate = calAnchor;
    let endDate = calAnchor;
    if (calView === 'week') {
      endDate = addDaysLocalYmd(calAnchor, 13);
    } else if (calView === 'month') {
      const ym = calAnchor.slice(0, 7);
      const [y, m] = ym.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      startDate = `${ym}-01`;
      endDate = `${ym}-${String(lastDay).padStart(2, '0')}`;
    }
    const q = new URLSearchParams({ startDate, endDate });
    if (calPropertyId) q.set('propertyId', calPropertyId);
    const res = await apiFetch<{
      dates: string[];
      matrix: Array<{ room: RoomItem; cells: Record<string, CalendarCell> }>;
    }>(`/api/homestay/calendar?${q.toString()}`);
    setCalDates(res.dates);
    setCalMatrix(res.matrix);
  }

  async function loadBookings() {
    const q = new URLSearchParams();
    if (bkPropertyId) q.set('propertyId', bkPropertyId);
    if (bkStatus) q.set('status', bkStatus);
    if (debouncedBkSearch) q.set('search', debouncedBkSearch);
    const res = await apiFetch<{ bookings: HomestayBookingDetail[] }>(`/api/homestay/bookings?${q.toString()}`);
    setBookings(res.bookings);
  }

  useEffect(() => {
    loadCore();
  }, []);

  useEffect(() => {
    loadCalendar();
  }, [calPropertyId, calView, calAnchor]);

  useEffect(() => {
    loadBookings();
  }, [bkPropertyId, bkStatus, debouncedBkSearch]);

  // Check available rooms for booking form dates
  useEffect(() => {
    if (!bPropertyId || !bCheckIn || !bCheckOut || bCheckOut <= bCheckIn) {
      setAvailRooms([]);
      return;
    }
    apiFetch<{ rooms: RoomItem[] }>(
      `/api/homestay/availability?propertyId=${bPropertyId}&checkInDate=${bCheckIn}&checkOutDate=${bCheckOut}`
    )
      .then((res) => {
        setAvailRooms(res.rooms);
        setSelectedRoomIds((prev) =>
          prev.filter((id) => res.rooms.some((r) => r.id === id && r.available))
        );
      })
      .catch(() => setAvailRooms([]));
  }, [bPropertyId, bCheckIn, bCheckOut]);

  // Recalculate price breakdown quote before confirmation
  useEffect(() => {
    if (!bPropertyId || selectedRoomIds.length === 0 || !bCheckIn || !bCheckOut || bCheckOut <= bCheckIn) {
      setQuote(null);
      setQuoteError('');
      return;
    }
    apiFetch<{ quote: QuoteResult }>('/api/homestay/quote', {
      method: 'POST',
      body: JSON.stringify({
        propertyId: bPropertyId,
        roomIds: selectedRoomIds,
        checkInDate: bCheckIn,
        checkOutDate: bCheckOut,
        additionalGuests: Number(bForm.additionalGuests || 0),
        extraCharges: extraCharges
          .filter((c) => c.label.trim() && Number(c.amount) > 0)
          .map((c) => ({ label: c.label.trim(), amount: Number(c.amount) })),
        discountAmount: Number(bForm.discountAmount || 0),
      }),
    })
      .then((res) => {
        setQuote(res.quote);
        setQuoteError('');
      })
      .catch((err) => {
        setQuote(null);
        setQuoteError(err instanceof Error ? err.message : 'Unable to calculate price');
      });
  }, [bPropertyId, selectedRoomIds, bCheckIn, bCheckOut, bForm.additionalGuests, bForm.discountAmount, extraCharges]);

  async function handlePhoneBlur() {
    const clean = bForm.mobileNumber.replace(/\D/g, '');
    if (clean.length < 7) {
      setCustomerFoundBadge(null);
      return;
    }
    try {
      const res = await apiFetch<{
        customer: { name: string; alternatePhone: string | null; email: string | null; address: string | null } | null;
      }>(`/api/customers/lookup?phone=${encodeURIComponent(bForm.mobileNumber)}`);
      if (res.customer) {
        setCustomerFoundBadge(`Existing customer matched: ${res.customer.name}`);
        setBForm((f) => ({
          ...f,
          customerName: res.customer!.name,
          alternateNumber: res.customer!.alternatePhone || f.alternateNumber,
          email: res.customer!.email || f.email,
          address: res.customer!.address || f.address,
        }));
      } else {
        setCustomerFoundBadge(null);
      }
    } catch {
      // ignore
    }
  }

  async function handleConfirmHomestayBooking(e: React.FormEvent) {
    e.preventDefault();
    setBMsg(null);
    if (selectedRoomIds.length === 0) {
      setBMsg({ type: 'err', text: 'Please select at least one available room.' });
      return;
    }
    setBBusy(true);
    try {
      const parsedExtras = extraCharges
        .filter((c) => c.label.trim() && Number(c.amount) > 0)
        .map((c) => ({ label: c.label.trim(), amount: Number(c.amount) }));

      const res = await saveBooking<{ booking: HomestayBookingDetail }>('/api/homestay/bookings', 'POST', {
          customerName: bForm.customerName,
          mobileNumber: bForm.mobileNumber,
          alternateNumber: bForm.alternateNumber || null,
          email: bForm.email || null,
          address: bForm.address || null,
          propertyId: bPropertyId,
          roomIds: selectedRoomIds,
          checkInDate: bCheckIn,
          checkOutDate: bCheckOut,
          adults: Number(bForm.adults || 1),
          children: Number(bForm.children || 0),
          additionalGuests: Number(bForm.additionalGuests || 0),
          specialRequests: bForm.specialRequests || null,
          extraCharges: parsedExtras,
          discountAmount: Number(bForm.discountAmount || 0),
          discountReason: bForm.discountReason || null,
          agreedPrice: bForm.agreedPriceOverride ? Number(bForm.agreedPriceOverride) : undefined,
          advanceAmount: Number(bForm.advanceAmount || 0),
          advancePaymentMethod: bForm.advancePaymentMethod,
          advanceTransactionRef: bForm.advanceTransactionRef || null,
          paymentDueDate: bForm.paymentDueDate || null,
          bookingNotes: bForm.bookingNotes || null,
      });
      setBMsg({
        type: 'ok',
        text: `Homestay booking ${res.booking.bookingCode} confirmed for ${res.booking.nights} night(s)!`,
      });
      setSelectedRoomIds([]);
      setExtraCharges([]);
      setCustomerFoundBadge(null);
      setBForm({
        customerName: '',
        mobileNumber: '',
        alternateNumber: '',
        email: '',
        address: '',
        adults: '2',
        children: '0',
        additionalGuests: '0',
        specialRequests: '',
        discountAmount: '0',
        discountReason: '',
        agreedPriceOverride: '',
        advanceAmount: '0',
        advancePaymentMethod: 'UPI',
        advanceTransactionRef: '',
        paymentDueDate: '',
        bookingNotes: '',
      });
      await Promise.all([loadCore(), loadCalendar(), loadBookings()]);
    } catch (err: unknown) {
      setBMsg({ type: 'err', text: err instanceof Error ? err.message : 'Reservation failed' });
    } finally {
      setBBusy(false);
    }
  }

  async function saveProperty(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      name: propForm.name,
      address: propForm.address,
      contactNumber: propForm.contactNumber,
      description: propForm.description,
      totalRoomsConfigured: Number(propForm.totalRoomsConfigured),
      maxGuestCapacity: Number(propForm.maxGuestCapacity),
      facilities: propForm.facilities,
      checkInTime: propForm.checkInTime,
      checkOutTime: propForm.checkOutTime,
      basePrice: Number(propForm.basePrice),
      weekendPrice: Number(propForm.weekendPrice),
      seasonalPricing: propForm.seasonalPricing,
      allowSameDayTurnover:
        propForm.allowSameDayTurnover === 'default'
          ? null
          : propForm.allowSameDayTurnover === 'true',
      status: propForm.status,
    };
    try {
      if (editingProp) {
        await apiFetch(`/api/homestay/properties/${editingProp.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/homestay/properties', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setShowPropModal(false);
      setEditingProp(null);
      await loadCore();
    } catch (err: unknown) {
      showError(err, 'Failed to save property');
    }
  }

  async function saveRoom(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      propertyId: roomForm.propertyId,
      roomNumber: roomForm.roomNumber,
      categoryId: roomForm.categoryId,
      capacity: Number(roomForm.capacity),
      bedsCount: Number(roomForm.bedsCount),
      facilities: roomForm.facilities,
      pricePerNight: Number(roomForm.pricePerNight),
      weekendPricePerNight: roomForm.weekendPricePerNight ? Number(roomForm.weekendPricePerNight) : null,
      additionalGuestCharge: Number(roomForm.additionalGuestCharge || 0),
      status: roomForm.status,
    };
    try {
      if (editingRoom) {
        await apiFetch(`/api/homestay/rooms/${editingRoom.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/homestay/rooms', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setShowRoomModal(false);
      setEditingRoom(null);
      await Promise.all([loadCore(), loadCalendar()]);
    } catch (err: unknown) {
      showError(err, 'Failed to save room');
    }
  }

  async function uploadPropertyPhotos(propId: string, files: FileList | null) {
    if (!files?.length) return;
    await uploadFiles(`/api/homestay/properties/${propId}/photos`, 'photos', files);
    await loadCore();
  }

  async function uploadRoomPhotos(roomId: string, files: FileList | null) {
    if (!files?.length) return;
    await uploadFiles(`/api/homestay/rooms/${roomId}/photos`, 'photos', files);
    await loadCore();
  }

  async function addCustomCategory(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/homestay/categories', {
        method: 'POST',
        body: JSON.stringify({ name: catName, description: catDesc, isEntireProperty: catEntire }),
      });
      setCatName('');
      setCatDesc('');
      setCatEntire(false);
      setShowCatModal(false);
      await loadCore();
    } catch (err: unknown) {
      showError(err, 'Failed to add category');
    }
  }

  async function saveBlockDates(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/calendar/blocked-dates', {
        method: 'POST',
        body: JSON.stringify({
          targetType: blockForm.targetType,
          propertyId: blockForm.propertyId,
          roomId: blockForm.targetType === 'ROOM' ? blockForm.roomId : null,
          startDate: blockForm.startDate,
          endDate: blockForm.endDate,
          reason: blockForm.reason,
        }),
      });
      setShowBlockModal(false);
      await loadCalendar();
    } catch (err: unknown) {
      showError(err, 'Failed to block dates');
    }
  }

  function cellColorClass(status: CalendarCell['status']): string {
    switch (status) {
      case 'AVAILABLE':
        return 'bg-[#EAF5EE] text-[#1E6B43] border-[#BFE2CD] hover:bg-[#DCEFE3]';
      case 'RESERVED':
        return 'bg-[#F7F1E1] text-[#8B6B1E] border-[#DFC27E] hover:bg-[#EFE4C7]';
      case 'OCCUPIED':
        return 'bg-[#1B5E3F] text-white border-[#1B5E3F] hover:bg-[#154A31]';
      case 'BLOCKED':
      case 'MAINTENANCE':
        return 'bg-[#F4F4F2] text-[#5C5C59] border-[#D6D4CE]';
      default:
        return 'bg-[#FAF8F2]';
    }
  }

  return (
    <div className="space-y-6">
      {/* Homestay Dashboard KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StatBox label="Total Properties" value={kpis ? String(kpis.totalProperties) : '—'} />
        <StatBox label="Total Rooms" value={kpis ? String(kpis.totalRooms) : '—'} />
        <StatBox label="Available / Occupied" value={kpis ? `${kpis.availableRooms} / ${kpis.occupiedRooms}` : '—'} tone="emerald" />
        <StatBox label="Today Check-in / Out" value={kpis ? `${kpis.todaysCheckIns} / ${kpis.todaysCheckOuts}` : '—'} tone="sky" />
        <StatBox label="Occupancy %" value={kpis ? `${kpis.occupancyPct}%` : '—'} tone="indigo" />
        <StatBox label="Upcoming Reservations" value={kpis ? String(kpis.upcomingReservations) : '—'} />
        {user.permissions.viewPayments && (
          <>
            <StatBox label="Homestay Revenue" value={kpis ? formatINR(kpis.totalRevenue) : '—'} tone="emerald" />
            <StatBox label="Outstanding Payments" value={kpis ? formatINR(kpis.outstandingPayments) : '—'} tone="rose" />
          </>
        )}
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DEC9] pb-3">
        <div className="tab-row flex flex-wrap gap-2">
          {[
            { id: 'overview', label: 'Availability' },
            { id: 'book', label: 'New Booking' },
            { id: 'bookings', label: `Reservations (${bookings.length})` },
            { id: 'properties', label: `Properties & Rooms (${properties.length})` },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id as typeof tab)}
              className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
                tab === t.id
                  ? 'bg-[#172438] text-[#C5A04A] border border-[#C5A04A]/50 shadow-xs'
                  : 'border border-[#E5DEC9] bg-white text-[#252525] hover:bg-[#FAF8F2]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          {user.permissions.manageProperties && (
            <button
              onClick={() => {
                setEditingProp(null);
                setPropForm({
                  name: '',
                  address: '',
                  contactNumber: '',
                  description: '',
                  totalRoomsConfigured: '4',
                  maxGuestCapacity: '12',
                  facilities: ['Wi-Fi', 'Parking'],
                  checkInTime: '14:00',
                  checkOutTime: '11:00',
                  basePrice: '3500',
                  weekendPrice: '4500',
                  seasonalPricing: [],
                  allowSameDayTurnover: 'default',
                  status: 'ACTIVE',
                });
                setShowPropModal(true);
              }}
              className="btn-outline inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
            >
              <Plus className="h-3.5 w-3.5 text-[#B59652]" /> Add Property
            </button>
          )}
          {user.permissions.manageHomestayBookings && properties.length > 0 && (
            <button
              onClick={() => {
                setBlockForm({
                  targetType: 'ROOM',
                  propertyId: properties[0]?.id || '',
                  roomId: rooms[0]?.id || '',
                  startDate: todayLocalYmd(),
                  endDate: todayLocalYmd(),
                  reason: '',
                });
                setShowBlockModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFC27E] bg-[#F5E9CC] px-3 py-1.5 text-xs font-semibold text-[#7D5E18] hover:bg-[#EEDCAE]"
            >
              <Lock className="h-3.5 w-3.5" /> Block Room / Property
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: Availability Calendar */}
      {tab === 'overview' && (
        <div className="space-y-4">
          <div className="card-brand flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setCalAnchor(addDaysLocalYmd(calAnchor, calView === 'day' ? -1 : -7))}
                className="btn-outline p-1.5"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                onClick={() => setCalAnchor(todayLocalYmd())}
                className="btn-outline px-3 py-1.5 text-xs"
              >
                Today
              </button>
              <button
                onClick={() => setCalAnchor(addDaysLocalYmd(calAnchor, calView === 'day' ? 1 : 7))}
                className="btn-outline p-1.5"
              >
                <ChevronRight className="h-4 w-4" />
              </button>

              <select
                value={calPropertyId}
                onChange={(e) => setCalPropertyId(e.target.value)}
                className="rounded-lg border border-[#D8CFBC] bg-white px-3 py-1.5 text-xs"
              >
                <option value="">All Homestay Properties</option>
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex flex-wrap gap-2 text-[10px] font-semibold">
                <span className="rounded border border-[#BFE2CD] bg-[#EAF5EE] px-2 py-0.5 text-[#1E6B43]">Available</span>
                <span className="rounded border border-[#DFC27E] bg-[#F7F1E1] px-2 py-0.5 text-[#8B6B1E]">Reserved</span>
                <span className="rounded border border-[#1B5E3F] bg-[#1B5E3F] px-2 py-0.5 text-white">Occupied (Checked-In)</span>
                <span className="rounded border border-[#D6D4CE] bg-[#F4F4F2] px-2 py-0.5 text-[#5C5C59]">Blocked / Maint.</span>
              </div>

              <div className="flex rounded-lg border border-[#E5DEC9] bg-[#FAF8F2] p-0.5 text-xs">
                {(['month', 'week', 'day'] as const).map((v) => (
                  <button
                    key={v}
                    onClick={() => setCalView(v)}
                    className={`rounded-md px-2.5 py-1 font-semibold capitalize transition ${
                      calView === v ? 'bg-[#172438] text-[#C5A04A] shadow-xs' : 'text-[#6B6860] hover:text-[#172438]'
                    }`}
                  >
                    {v === 'day' ? 'daily' : `${v}ly`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="card-brand overflow-hidden">
            {calMatrix.length === 0 ? (
              <div className="p-10 text-center text-xs text-[#6B6860]">
                <EmptyText>No properties or rooms configured yet. Go to <strong>Properties & Rooms</strong> or click <strong>Add Property</strong> to get started.</EmptyText>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-[#C5A04A]/40 bg-[#172438] text-[#FAF8F2]">
                      <th className="sticky left-0 z-10 min-w-[110px] sm:min-w-[165px] border-r border-[#C5A04A]/30 bg-[#172438] px-3 py-2.5 font-semibold text-[#FAF8F2]">
                        Property / Room
                      </th>
                      {calDates.map((d) => (
                        <th key={d} className="min-w-[82px] border-r border-[#243652] px-2 py-2 text-center font-semibold text-[#FAF8F2]">
                          <div>{d.slice(8)}/{d.slice(5, 7)}</div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFE9DA]">
                    {calMatrix.map(({ room, cells }) => (
                      <tr key={room.id}>
                        <td className="sticky left-0 z-10 border-r border-[#E5DEC9] bg-[#FAF8F2] px-3 py-2">
                          <div className="font-semibold text-[#172438]">Room {room.roomNumber}</div>
                          <div className="text-[10px] text-[#6B6860]">{room.propertyName} • {room.categoryName}</div>
                        </td>
                        {calDates.map((d) => {
                          const cell = cells[d];
                          if (!cell) return <td key={d} className="border-r border-[#EFE9DA] p-1" />;
                          return (
                            <td key={d} className="border-r border-[#EFE9DA] p-1">
                              <button
                                onClick={() => {
                                  if (cell.bookingId) {
                                    setDetailBookingId(cell.bookingId);
                                  } else if (cell.status === 'AVAILABLE') {
                                    setBPropertyId(room.propertyId);
                                    setBCheckIn(d);
                                    setBCheckOut(addDaysLocalYmd(d, 1));
                                    setSelectedRoomIds([room.id]);
                                    setTab('book');
                                  }
                                }}
                                title={cell.reason || cell.customerName || 'Available — click to book'}
                                className={`w-full rounded border px-1.5 py-1.5 text-left transition ${cellColorClass(cell.status)}`}
                              >
                                <div className="truncate font-semibold">
                                  {cell.status === 'AVAILABLE'
                                    ? 'Avail'
                                    : cell.customerName || cell.status}
                                </div>
                                <div className="mt-0.5 flex items-center gap-1 text-[9px]">
                                  {cell.isCheckIn && <span className="rounded bg-[#172438] px-1 text-[#C5A04A] font-semibold">IN</span>}
                                  {cell.isCheckOut && <span className="rounded bg-[#EDE6D8] border border-[#D8CFBC] px-1 text-[#252525] font-semibold">OUT</span>}
                                  {cell.bookingCode && <span className="truncate opacity-80">{cell.bookingCode}</span>}
                                </div>
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: New Homestay Booking */}
      {tab === 'book' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <form onSubmit={handleConfirmHomestayBooking} className="card-brand space-y-5 p-4 sm:p-6 lg:col-span-2">
            <h3 className="font-display text-lg font-bold text-[#172438]">Create Homestay Reservation</h3>

            {bMsg && (
              <div
                className={`rounded-xl border px-4 py-3 text-xs font-medium ${
                  bMsg.type === 'ok'
                    ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]'
                    : 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]'
                }`}
              >
                {bMsg.text}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Mobile Number *</label>
                <input
                  required
                  type="tel" value={bForm.mobileNumber}
                  onChange={(e) => setBForm({ ...bForm, mobileNumber: e.target.value })}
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
                  value={bForm.customerName}
                  onChange={(e) => setBForm({ ...bForm, customerName: e.target.value })}
                  className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Alternate Number</label>
                <input type="tel" value={bForm.alternateNumber} onChange={(e) => setBForm({ ...bForm, alternateNumber: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm" />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Email</label>
                <input type="email" value={bForm.email} onChange={(e) => setBForm({ ...bForm, email: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm" />
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-[#252525]">Address</label>
                <input value={bForm.address} onChange={(e) => setBForm({ ...bForm, address: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm" />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Select Property *</label>
                <select
                  required
                  value={bPropertyId}
                  onChange={(e) => {
                    setBPropertyId(e.target.value);
                    setSelectedRoomIds([]);
                  }}
                  className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm"
                >
                  {properties.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.status})</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Check-in Date *</label>
                  <input type="date" required value={bCheckIn} onChange={(e) => setBCheckIn(e.target.value)} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-2 text-xs" />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Check-out Date *</label>
                  <input type="date" required value={bCheckOut} onChange={(e) => setBCheckOut(e.target.value)} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-2 text-xs" />
                </div>
              </div>
            </div>

            {/* Room Selection (Multi-room support!) */}
            <div>
              <label className="mb-2 block text-xs font-semibold text-[#172438]">
                Select Room(s) — Multi-Room Reservations Supported
              </label>
              {availRooms.length === 0 ? (
                <div className="rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-4 text-xs text-[#6B6860]">
                  No rooms configured for this property or check-out must be after check-in.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {availRooms.map((r) => {
                    const checked = selectedRoomIds.includes(r.id);
                    return (
                      <label
                        key={r.id}
                        className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-xs transition ${
                          !r.available
                            ? 'border-[#E8C1C1] bg-[#FBECEC]/70 opacity-80 cursor-not-allowed'
                            : checked
                            ? 'border-[#C5A04A] bg-[#FAF6EA] ring-1 ring-[#C5A04A]/40'
                            : 'border-[#E5DEC9] bg-white hover:border-[#C5A04A]/60'
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={!r.available}
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedRoomIds([...selectedRoomIds, r.id]);
                            else setSelectedRoomIds(selectedRoomIds.filter((id) => id !== r.id));
                          }}
                          className="mt-0.5 accent-[#C5A04A]"
                        />
                        <div className="flex-1">
                          <div className="flex items-center justify-between font-semibold text-[#172438]">
                            <span>Room {r.roomNumber} ({r.categoryName})</span>
                            <span className="tabular-nums text-[#967730]">{formatINR(r.pricePerNight)}/night</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#6B6860]">
                            Cap: {r.capacity} • Beds: {r.bedsCount} • Extra guest: {formatINR(r.additionalGuestCharge)}/night
                          </div>
                          {!r.available && r.conflictReason && (
                            <div className="mt-1 text-[11px] font-medium text-[#9E3A3A]">{r.conflictReason}</div>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Adults</label>
                <input type="number" min={1} value={bForm.adults} onChange={(e) => setBForm({ ...bForm, adults: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Children</label>
                <input type="number" min={0} value={bForm.children} onChange={(e) => setBForm({ ...bForm, children: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Additional Guests</label>
                <input type="number" min={0} value={bForm.additionalGuests} onChange={(e) => setBForm({ ...bForm, additionalGuests: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm" />
              </div>
            </div>

            {/* Optional Extra Charges & Discounts */}
            <div className="space-y-2 rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#172438]">Optional Extra Charges & Discounts</span>
                <button
                  type="button"
                  onClick={() => setExtraCharges([...extraCharges, { label: '', amount: '' }])}
                  className="btn-outline inline-flex items-center gap-1 px-2.5 py-1 text-[11px]"
                >
                  <Plus className="h-3 w-3 text-[#B59652]" /> Add Charge
                </button>
              </div>
              {extraCharges.map((ec, i) => (
                <div key={i} className="flex gap-2">
                  <input
                    placeholder="Label (e.g. Bonfire, Breakfast)"
                    value={ec.label}
                    onChange={(e) => {
                      const next = [...extraCharges];
                      next[i].label = e.target.value;
                      setExtraCharges(next);
                    }}
                    className="min-w-0 flex-1 rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="number"
                    min="0"
                    placeholder="Amount ₹"
                    value={ec.amount}
                    onChange={(e) => {
                      const next = [...extraCharges];
                      next[i].amount = e.target.value;
                      setExtraCharges(next);
                    }}
                    className="w-24 rounded-lg border sm:w-32 border-[#D8CFBC] bg-white px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    aria-label="Remove charge"
                    onClick={() => setExtraCharges(extraCharges.filter((_, idx) => idx !== i))}
                    className="text-[#9E3A3A] hover:text-[#7D2B2B]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
              <div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#252525]">Discount (₹)</label>
                  <input type="number" min="0" disabled={!user.permissions.setPrices} value={bForm.discountAmount} onChange={(e) => setBForm({ ...bForm, discountAmount: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-1.5 text-xs" />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#252525]">Agreed Price Override (₹, optional)</label>
                  <input type="number" min="0" placeholder="Leave blank to use calculated total" disabled={!user.permissions.setPrices} value={bForm.agreedPriceOverride} onChange={(e) => setBForm({ ...bForm, agreedPriceOverride: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-1.5 text-xs" />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {user.permissions.managePayments && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Advance Amount (₹)</label>
                  <input type="number" min="0" value={bForm.advanceAmount} onChange={(e) => setBForm({ ...bForm, advanceAmount: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm" />
                </div>
              )}
              {user.permissions.managePayments && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#252525]">Payment Method</label>
                  <select value={bForm.advancePaymentMethod} onChange={(e) => setBForm({ ...bForm, advancePaymentMethod: e.target.value as PaymentMethod })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm">
                    {Object.entries(PAYMENT_METHOD_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>{lbl}</option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Payment Due Date</label>
                <input type="date" value={bForm.paymentDueDate} onChange={(e) => setBForm({ ...bForm, paymentDueDate: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-sm" />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Special Requests</label>
                <textarea rows={2} value={bForm.specialRequests} onChange={(e) => setBForm({ ...bForm, specialRequests: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#252525]">Booking Notes</label>
                <textarea rows={2} value={bForm.bookingNotes} onChange={(e) => setBForm({ ...bForm, bookingNotes: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs" />
              </div>
            </div>

            <div className="flex justify-end border-t border-[#E5DEC9] pt-4">
              <button
                type="submit"
                disabled={bBusy || selectedRoomIds.length === 0 || !quote}
                className="btn-gold px-6 py-2.5 text-sm disabled:opacity-50"
              >
                {bBusy ? 'Confirming...' : 'Confirm Homestay Reservation'}
              </button>
            </div>
          </form>

          {/* Complete Price Breakdown Card */}
          <div className="space-y-4">
            <div className="card-brand sticky top-20 p-5">
              <h4 className="font-display text-base font-bold text-[#172438]">Booking Price Breakdown</h4>
              <p className="mb-4 text-xs text-[#6B6860]">Live calculation before confirmation</p>

              {quoteError && (
                <div className="rounded-lg border border-[#E8C1C1] bg-[#FBECEC] p-3 text-xs text-[#9E3A3A]">
                  {quoteError}
                </div>
              )}

              {!quote ? (
                <p className="py-8 text-center text-xs text-[#78746D]">
                  Select check-in, check-out, and at least one room to preview pricing breakdown.
                </p>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="flex justify-between rounded-lg border border-[#E5DEC9] bg-[#FAF8F2] px-3 py-2">
                    <span className="font-medium text-[#6B6860]">Number of Nights</span>
                    <span className="font-bold text-[#172438] tabular-nums">{quote.nights} Night(s)</span>
                  </div>

                  <div className="space-y-2 border-b border-[#E5DEC9] pb-3">
                    {quote.perRoomBreakdown.map((rb) => (
                      <div key={rb.roomId} className="space-y-1">
                        <div className="flex justify-between font-medium text-[#172438]">
                          <span>Room {rb.roomNumber} ({rb.categoryName})</span>
                          <span className="tabular-nums">{formatINR(rb.subtotal)}</span>
                        </div>
                        <div className="text-[11px] text-[#6B6860] tabular-nums">
                          {quote.nights} × avg {formatINR(rb.avgNightlyRate)}/night
                        </div>
                      </div>
                    ))}
                  </div>

                  {quote.additionalGuestTotal > 0 && (
                    <div className="flex justify-between">
                      <span className="text-[#6B6860]">Additional Guests</span>
                      <span className="font-medium tabular-nums">{formatINR(quote.additionalGuestTotal)}</span>
                    </div>
                  )}

                  {quote.extraCharges.map((ec, i) => (
                    <div key={i} className="flex justify-between">
                      <span className="text-[#6B6860]">{ec.label}</span>
                      <span className="font-medium tabular-nums">{formatINR(ec.amount)}</span>
                    </div>
                  ))}

                  {quote.discountAmount > 0 && (
                    <div className="flex justify-between text-[#1E6B43]">
                      <span>Discount</span>
                      <span className="font-medium tabular-nums">-{formatINR(quote.discountAmount)}</span>
                    </div>
                  )}

                  <div className="flex justify-between border-t border-[#E5DEC9] pt-3 text-sm font-bold text-[#172438]">
                    <span>Final Payable Total</span>
                    <span className="tabular-nums text-[#967730]">
                      {formatINR(bForm.agreedPriceOverride ? Number(bForm.agreedPriceOverride) : quote.calculatedTotal)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Homestay Reservations List */}
      {tab === 'bookings' && (
        <div className="space-y-4">
          <div className="card-brand flex flex-wrap items-center gap-3 p-4">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#B59652]" />
              <input
                value={bkSearch}
                onChange={(e) => setBkSearch(e.target.value)}
                placeholder="Search booking code, guest, mobile, property..."
                className="w-full rounded-lg border border-[#D8CFBC] bg-white py-2 pr-3 pl-9 text-xs"
              />
            </div>
            <select value={bkPropertyId} onChange={(e) => setBkPropertyId(e.target.value)} className="rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs">
              <option value="">All Properties</option>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <select value={bkStatus} onChange={(e) => setBkStatus(e.target.value)} className="rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs">
              <option value="">All Statuses</option>
              <option value="CONFIRMED">Confirmed</option>
              <option value="UPCOMING">Upcoming</option>
              <option value="CHECKED_IN">Checked In</option>
              <option value="CHECKED_OUT">Checked Out</option>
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
                    <th className="px-4 py-3 font-semibold">Guest</th>
                    <th className="px-4 py-3 font-semibold">Property & Rooms</th>
                    <th className="px-4 py-3 font-semibold">Check-in → Out</th>
                    <th className="px-4 py-3 font-semibold">Booking / Payment</th>
                    <th className="px-4 py-3 font-semibold text-right">Total</th>
                    <th className="px-4 py-3 font-semibold text-right">Balance</th>
                    <th className="px-4 py-3 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE9DA]">
                  {bookings.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-[#78746D]"><EmptyText>No homestay reservations found.</EmptyText></td>
                    </tr>
                  ) : (
                    bookings.map((b) => (
                      <tr key={b.id} className="hover:bg-[#FAF8F2]">
                        <td className="px-4 py-3 font-bold text-[#172438]">{b.bookingCode}</td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[#172438]">{b.customerName}</div>
                          <div className="text-[11px] text-[#6B6860]">{b.mobileNumber}</div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-[#172438]">{b.propertyName}</div>
                          <div className="text-[11px] text-[#6B6860]">
                            {b.rooms.map((r) => `Rm ${r.roomNumber}`).join(', ')}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div>{formatDateDisplay(b.checkInDate)} → {formatDateDisplay(b.checkOutDate)}</div>
                          <div className="text-[11px] text-[#6B6860]">{b.nights} Night(s)</div>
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

      {/* TAB 4: Properties, Rooms & Custom Categories */}
      {tab === 'properties' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-lg font-bold text-[#172438]">Homestay Properties & Rooms Inventory</h3>
              <p className="text-xs text-[#6B6860]">Configure multi-property details, actual property photographs, room categories, and dynamic rates</p>
            </div>
            {user.permissions.manageProperties && (
              <div className="flex gap-2">
                <button
                  onClick={() => setShowCatModal(true)}
                  className="btn-outline inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                >
                  <Plus className="h-3.5 w-3.5 text-[#B59652]" /> Add Room Category
                </button>
              </div>
            )}
          </div>

          {properties.length === 0 ? (
            <div className="card-brand border-dashed p-10 text-center">
              <Home className="mx-auto h-8 w-8 text-[#C5A04A]" />
              <p className="mt-2 text-sm font-semibold text-[#172438]"><EmptyText>No homestay properties added yet</EmptyText></p>
              <p className="mt-1 text-xs text-[#6B6860]">Click "Add Property" above to configure your first homestay property and its rooms.</p>
            </div>
          ) : (
            <div className="space-y-6">
              {properties.map((prop) => {
                const propRooms = rooms.filter((r) => r.propertyId === prop.id);
                return (
                  <div key={prop.id} className="card-brand overflow-hidden">
                    <div className="border-b border-[#EFE9DA] bg-[#FAF8F2] p-5">
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="font-display text-lg font-bold text-[#172438]">{prop.name}</h4>
                            <span
                              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                                prop.status === 'ACTIVE'
                                  ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]'
                                  : 'border-[#D6D4CE] bg-[#F4F4F2] text-[#5C5C59]'
                              }`}
                            >
                              {prop.status}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-[#6B6860]">
                            {prop.address} • {prop.contactNumber} • Check-in {prop.checkInTime} / Check-out {prop.checkOutTime}
                          </p>
                          <p className="mt-1 text-xs text-[#252525]">
                            Base: <strong className="text-[#172438]">{formatINR(prop.basePrice)}</strong> • Weekend: <strong className="text-[#172438]">{formatINR(prop.weekendPrice)}</strong> • Max Guests: <strong className="text-[#172438]">{prop.maxGuestCapacity}</strong> • Same-day turnover: <strong className="text-[#172438]">{prop.effectiveSameDayTurnover ? 'Allowed' : '1-day Buffer'}</strong>
                          </p>
                          {prop.facilities.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {prop.facilities.map((f) => (
                                <span key={f} className="rounded-md border border-[#E5DEC9] bg-white px-2 py-0.5 text-[10px] font-medium text-[#252525]">
                                  {f}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        {user.permissions.manageProperties && (
                          <div className="flex flex-wrap gap-2">
                            <label className="btn-outline inline-flex cursor-pointer items-center gap-1 px-2.5 py-1.5 text-xs">
                              <Upload className="h-3.5 w-3.5 text-[#B59652]" /> Photos ({prop.photos.length})
                              <input type="file" multiple accept="image/*" className="hidden" onChange={(e) => uploadPropertyPhotos(prop.id, e.target.files)} />
                            </label>
                            <button
                              onClick={() => {
                                setEditingProp(prop);
                                setPropForm({
                                  name: prop.name,
                                  address: prop.address,
                                  contactNumber: prop.contactNumber,
                                  description: prop.description || '',
                                  totalRoomsConfigured: String(prop.totalRoomsConfigured),
                                  maxGuestCapacity: String(prop.maxGuestCapacity),
                                  facilities: prop.facilities,
                                  checkInTime: prop.checkInTime,
                                  checkOutTime: prop.checkOutTime,
                                  basePrice: String(prop.basePrice),
                                  weekendPrice: String(prop.weekendPrice),
                                  seasonalPricing: prop.seasonalPricing as typeof propForm.seasonalPricing,
                                  allowSameDayTurnover:
                                    prop.allowSameDayTurnover === null
                                      ? 'default'
                                      : prop.allowSameDayTurnover
                                      ? 'true'
                                      : 'false',
                                  status: prop.status,
                                });
                                setShowPropModal(true);
                              }}
                              className="btn-outline px-3 py-1.5 text-xs"
                            >
                              Edit Property
                            </button>
                            <button
                              onClick={() => {
                                setEditingRoom(null);
                                setRoomForm({
                                  propertyId: prop.id,
                                  roomNumber: '',
                                  categoryId: categories[0]?.id || '',
                                  capacity: '2',
                                  bedsCount: '1',
                                  facilities: ['Wi-Fi', 'Air Conditioning'],
                                  pricePerNight: String(prop.basePrice || 3000),
                                  weekendPricePerNight: prop.weekendPrice ? String(prop.weekendPrice) : '',
                                  additionalGuestCharge: '500',
                                  status: 'AVAILABLE',
                                });
                                setShowRoomModal(true);
                              }}
                              className="btn-navy inline-flex items-center gap-1 px-3 py-1.5 text-xs"
                            >
                              <Plus className="h-3.5 w-3.5 text-[#C5A04A]" /> Add Room
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="p-5 space-y-4">
                      {prop.photos.length > 0 && (
                        <div className="flex gap-2.5 overflow-x-auto pb-1">
                          {prop.photos.map((url) => (
                            <img key={url} src={url} alt={prop.name} className="h-24 w-36 shrink-0 rounded-xl object-cover border border-[#E5DEC9]" />
                          ))}
                        </div>
                      )}

                      {/* Rooms under this property */}
                      <div>
                        <div className="mb-2.5 text-xs font-semibold text-[#172438]">Rooms ({propRooms.length})</div>
                        {propRooms.length === 0 ? (
                          <p className="text-xs text-[#78746D]">No rooms added to this property yet.</p>
                        ) : (
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            {propRooms.map((rm) => (
                              <div key={rm.id} className="rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3.5 text-xs space-y-2">
                                <div className="flex items-center justify-between">
                                  <div className="font-bold text-[#172438]">
                                    <BedDouble className="mr-1 inline h-3.5 w-3.5 text-[#B59652]" />
                                    Room {rm.roomNumber}
                                  </div>
                                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${rm.status === 'AVAILABLE' ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]' : 'border-[#D6D4CE] bg-[#F4F4F2] text-[#5C5C59]'}`}>
                                    {rm.status}
                                  </span>
                                </div>
                                <div className="text-[#6B6860]">{rm.categoryName} • Cap {rm.capacity} • {rm.bedsCount} Bed(s)</div>
                                <div className="font-semibold text-[#172438] tabular-nums">
                                  {formatINR(rm.pricePerNight)}/night
                                  {rm.weekendPricePerNight ? ` (Wknd ${formatINR(rm.weekendPricePerNight)})` : ''}
                                </div>
                                {rm.photos.length > 0 && (
                                  <div className="flex gap-1.5 overflow-x-auto">
                                    {rm.photos.map((url) => (
                                      <img key={url} src={url} alt={rm.roomNumber} className="h-12 w-16 rounded-lg object-cover border border-[#E5DEC9]" />
                                    ))}
                                  </div>
                                )}
                                {user.permissions.manageProperties && (
                                  <div className="flex items-center justify-between pt-1">
                                    <label className="cursor-pointer text-[11px] font-semibold text-[#967730] hover:underline">
                                      + Upload Photo
                                      <input type="file" multiple accept="image/*" className="hidden" onChange={(e) => uploadRoomPhotos(rm.id, e.target.files)} />
                                    </label>
                                    <button
                                      onClick={() => {
                                        setEditingRoom(rm);
                                        setRoomForm({
                                          propertyId: rm.propertyId,
                                          roomNumber: rm.roomNumber,
                                          categoryId: rm.categoryId,
                                          capacity: String(rm.capacity),
                                          bedsCount: String(rm.bedsCount),
                                          facilities: rm.facilities,
                                          pricePerNight: String(rm.pricePerNight),
                                          weekendPricePerNight: rm.weekendPricePerNight ? String(rm.weekendPricePerNight) : '',
                                          additionalGuestCharge: String(rm.additionalGuestCharge),
                                          status: rm.status,
                                        });
                                        setShowRoomModal(true);
                                      }}
                                      className="text-[11px] font-semibold text-[#172438] hover:underline"
                                    >
                                      Edit Room
                                    </button>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Property Create/Edit Modal */}
      {showPropModal && (
        <ModalOverlay onClose={() => setShowPropModal(false)}>
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#C5A04A]/40 bg-white shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[#C5A04A]/30 bg-[#172438] px-6 py-4 text-white">
              <h3 className="font-display text-base font-semibold">{editingProp ? 'Edit Homestay Property' : 'Add Homestay Property'}</h3>
              <button onClick={() => setShowPropModal(false)} className="rounded-lg p-1 text-[#C5A04A] hover:bg-white/10" aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <form onSubmit={saveProperty} className="grid gap-3 p-6 sm:grid-cols-2 text-xs">
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Property Name *</label>
                <input required value={propForm.name} onChange={(e) => setPropForm({ ...propForm, name: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Contact Number *</label>
                <input required type="tel" value={propForm.contactNumber} onChange={(e) => setPropForm({ ...propForm, contactNumber: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block font-medium text-[#252525]">Address *</label>
                <input required value={propForm.address} onChange={(e) => setPropForm({ ...propForm, address: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block font-medium text-[#252525]">Description</label>
                <textarea rows={2} value={propForm.description} onChange={(e) => setPropForm({ ...propForm, description: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Number of Rooms</label>
                <input type="number" min={0} value={propForm.totalRoomsConfigured} onChange={(e) => setPropForm({ ...propForm, totalRoomsConfigured: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Max Guest Capacity</label>
                <input type="number" min={1} value={propForm.maxGuestCapacity} onChange={(e) => setPropForm({ ...propForm, maxGuestCapacity: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Check-in Time</label>
                <input type="time" value={propForm.checkInTime} onChange={(e) => setPropForm({ ...propForm, checkInTime: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Check-out Time</label>
                <input type="time" value={propForm.checkOutTime} onChange={(e) => setPropForm({ ...propForm, checkOutTime: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Base Nightly Price (₹)</label>
                <input type="number" min={0} value={propForm.basePrice} onChange={(e) => setPropForm({ ...propForm, basePrice: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Weekend Nightly Price (₹)</label>
                <input type="number" min={0} value={propForm.weekendPrice} onChange={(e) => setPropForm({ ...propForm, weekendPrice: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Turnover Policy Override</label>
                <select value={propForm.allowSameDayTurnover} onChange={(e) => setPropForm({ ...propForm, allowSameDayTurnover: e.target.value as 'default' | 'true' | 'false' })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                  <option value="default">Use Global Setting</option>
                  <option value="true">Allow Same-Day Check-in on Check-out Date</option>
                  <option value="false">Require 1-Day Turnover Buffer</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Status</label>
                <select value={propForm.status} onChange={(e) => setPropForm({ ...propForm, status: e.target.value as 'ACTIVE' | 'INACTIVE' })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                  <option value="ACTIVE">Active</option>
                  <option value="INACTIVE">Inactive</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1.5 block font-medium text-[#252525]">Available Facilities</label>
                <div className="flex flex-wrap gap-2">
                  {COMMON_FACILITIES.map((fac) => {
                    const has = propForm.facilities.includes(fac);
                    return (
                      <button
                        key={fac}
                        type="button"
                        onClick={() =>
                          setPropForm({
                            ...propForm,
                            facilities: has
                              ? propForm.facilities.filter((x) => x !== fac)
                              : [...propForm.facilities, fac],
                          })
                        }
                        className={`rounded-full border px-2.5 py-1 text-[11px] transition ${
                          has ? 'border-[#C5A04A] bg-[#F7F1E1] text-[#8B6B1E] font-semibold' : 'border-[#D8CFBC] text-[#6B6860] hover:bg-[#FAF8F2]'
                        }`}
                      >
                        {fac}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="sm:col-span-2 space-y-2 rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#172438]">Seasonal Pricing Rules</span>
                  <button
                    type="button"
                    onClick={() =>
                      setPropForm({
                        ...propForm,
                        seasonalPricing: [
                          ...propForm.seasonalPricing,
                          { name: 'Peak Season', startDate: todayLocalYmd(), endDate: addDaysLocalYmd(todayLocalYmd(), 7), mode: 'MULTIPLIER', value: 1.25 },
                        ],
                      })
                    }
                    className="btn-outline inline-flex items-center gap-1 px-2 py-1 text-[11px]"
                  >
                    <Plus className="h-3 w-3 text-[#B59652]" /> Add Season
                  </button>
                </div>
                {propForm.seasonalPricing.map((sp, idx) => (
                  <div key={idx} className="grid grid-cols-2 gap-2 sm:grid-cols-5 items-center">
                    <input
                      placeholder="Season name"
                      value={sp.name}
                      onChange={(e) => {
                        const next = [...propForm.seasonalPricing];
                        next[idx] = { ...next[idx], name: e.target.value };
                        setPropForm({ ...propForm, seasonalPricing: next });
                      }}
                      className="rounded border border-[#D8CFBC] bg-white px-2 py-1"
                    />
                    <input
                      type="date"
                      value={sp.startDate}
                      onChange={(e) => {
                        const next = [...propForm.seasonalPricing];
                        next[idx] = { ...next[idx], startDate: e.target.value };
                        setPropForm({ ...propForm, seasonalPricing: next });
                      }}
                      className="rounded border border-[#D8CFBC] bg-white px-2 py-1"
                    />
                    <input
                      type="date"
                      value={sp.endDate}
                      onChange={(e) => {
                        const next = [...propForm.seasonalPricing];
                        next[idx] = { ...next[idx], endDate: e.target.value };
                        setPropForm({ ...propForm, seasonalPricing: next });
                      }}
                      className="rounded border border-[#D8CFBC] bg-white px-2 py-1"
                    />
                    <select
                      value={sp.mode}
                      onChange={(e) => {
                        const next = [...propForm.seasonalPricing];
                        next[idx] = { ...next[idx], mode: e.target.value as 'FIXED' | 'MULTIPLIER' };
                        setPropForm({ ...propForm, seasonalPricing: next });
                      }}
                      className="rounded border border-[#D8CFBC] bg-white px-2 py-1"
                    >
                      <option value="MULTIPLIER">Multiplier (×)</option>
                      <option value="FIXED">Fixed ₹</option>
                    </select>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        step="0.05"
                        value={sp.value}
                        onChange={(e) => {
                          const next = [...propForm.seasonalPricing];
                          next[idx] = { ...next[idx], value: Number(e.target.value) };
                          setPropForm({ ...propForm, seasonalPricing: next });
                        }}
                        className="w-full rounded border border-[#D8CFBC] bg-white px-2 py-1"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setPropForm({
                            ...propForm,
                            seasonalPricing: propForm.seasonalPricing.filter((_, i) => i !== idx),
                          })
                        }
                        className="text-[#9E3A3A] hover:text-[#7D2B2B]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="sm:col-span-2 flex justify-end gap-2 pt-3 border-t border-[#E5DEC9]">
                <button type="button" onClick={() => setShowPropModal(false)} className="btn-outline px-4 py-2">Cancel</button>
                <button type="submit" className="btn-gold px-4 py-2">Save Property</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* Room Create/Edit Modal */}
      {showRoomModal && (
        <ModalOverlay onClose={() => setShowRoomModal(false)}>
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-[#C5A04A]/40 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#C5A04A]/30 bg-[#172438] px-5 py-4 text-white">
              <h3 className="font-display text-base font-semibold">{editingRoom ? 'Edit Room' : 'Add Room'}</h3>
              <button onClick={() => setShowRoomModal(false)} className="rounded-lg p-1 text-[#C5A04A] hover:bg-white/10" aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <form onSubmit={saveRoom} className="grid gap-3 p-5 sm:grid-cols-2 text-xs">
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Room Number / Name *</label>
                <input required value={roomForm.roomNumber} onChange={(e) => setRoomForm({ ...roomForm, roomNumber: e.target.value })} placeholder="e.g. 101 or Garden Villa" className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Room Category *</label>
                <select value={roomForm.categoryId} onChange={(e) => setRoomForm({ ...roomForm, categoryId: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Room Capacity</label>
                <input type="number" min={1} value={roomForm.capacity} onChange={(e) => setRoomForm({ ...roomForm, capacity: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Number of Beds</label>
                <input type="number" min={1} value={roomForm.bedsCount} onChange={(e) => setRoomForm({ ...roomForm, bedsCount: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Price Per Night (₹) *</label>
                <input type="number" min={0} required value={roomForm.pricePerNight} onChange={(e) => setRoomForm({ ...roomForm, pricePerNight: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Weekend Rate (₹, optional)</label>
                <input type="number" min={0} value={roomForm.weekendPricePerNight} onChange={(e) => setRoomForm({ ...roomForm, weekendPricePerNight: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Extra Guest Charge (₹/night)</label>
                <input type="number" min={0} value={roomForm.additionalGuestCharge} onChange={(e) => setRoomForm({ ...roomForm, additionalGuestCharge: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Availability Status</label>
                <select value={roomForm.status} onChange={(e) => setRoomForm({ ...roomForm, status: e.target.value as typeof roomForm.status })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                  <option value="AVAILABLE">Available</option>
                  <option value="MAINTENANCE">Maintenance</option>
                  <option value="BLOCKED">Blocked</option>
                  <option value="INACTIVE">Inactive</option>
                </select>
              </div>
              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowRoomModal(false)} className="btn-outline px-4 py-2">Cancel</button>
                <button type="submit" className="btn-gold px-4 py-2">Save Room</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* Custom Category Modal */}
      {showCatModal && (
        <ModalOverlay onClose={() => setShowCatModal(false)}>
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#C5A04A]/40 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#C5A04A]/30 bg-[#172438] px-5 py-4 text-white">
              <h3 className="font-display text-base font-semibold">Add Custom Room Category</h3>
              <button onClick={() => setShowCatModal(false)} className="rounded-lg p-1 text-[#C5A04A] hover:bg-white/10" aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <form onSubmit={addCustomCategory} className="space-y-3 p-5 text-xs">
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Category Name *</label>
                <input required value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="e.g. Honeymoon Cottage" className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Description</label>
                <input value={catDesc} onChange={(e) => setCatDesc(e.target.value)} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <label className="flex items-center gap-2 text-[#252525]">
                <input type="checkbox" checked={catEntire} onChange={(e) => setCatEntire(e.target.checked)} className="accent-[#C5A04A]" />
                <span>Entire Property Exclusive Category (blocks all rooms when booked)</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowCatModal(false)} className="btn-outline px-4 py-2">Cancel</button>
                <button type="submit" className="btn-gold px-4 py-2">Create Category</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* Block Property / Room Modal */}
      {showBlockModal && (
        <ModalOverlay onClose={() => setShowBlockModal(false)}>
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#C5A04A]/40 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#C5A04A]/30 bg-[#172438] px-5 py-4 text-white">
              <h3 className="font-display text-base font-semibold">Block Homestay Dates</h3>
              <button onClick={() => setShowBlockModal(false)} className="rounded-lg p-1 text-[#C5A04A] hover:bg-white/10" aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <form onSubmit={saveBlockDates} className="space-y-3 p-5 text-xs">
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Scope</label>
                <select value={blockForm.targetType} onChange={(e) => setBlockForm({ ...blockForm, targetType: e.target.value as 'PROPERTY' | 'ROOM' })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                  <option value="ROOM">Specific Room</option>
                  <option value="PROPERTY">Entire Property</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Property</label>
                <select value={blockForm.propertyId} onChange={(e) => setBlockForm({ ...blockForm, propertyId: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                  {properties.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              {blockForm.targetType === 'ROOM' && (
                <div>
                  <label className="mb-1 block font-medium text-[#252525]">Room</label>
                  <select value={blockForm.roomId} onChange={(e) => setBlockForm({ ...blockForm, roomId: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                    {rooms.filter((r) => r.propertyId === blockForm.propertyId).map((r) => (
                      <option key={r.id} value={r.id}>Room {r.roomNumber} ({r.categoryName})</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block font-medium text-[#252525]">Start Date</label>
                  <input type="date" required value={blockForm.startDate} onChange={(e) => setBlockForm({ ...blockForm, startDate: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[#252525]">End Date</label>
                  <input type="date" required value={blockForm.endDate} onChange={(e) => setBlockForm({ ...blockForm, endDate: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Reason *</label>
                <input required value={blockForm.reason} onChange={(e) => setBlockForm({ ...blockForm, reason: e.target.value })} placeholder="Renovation / Owner Stay" className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowBlockModal(false)} className="btn-outline px-4 py-2">Cancel</button>
                <button type="submit" className="btn-navy px-4 py-2">Confirm Block</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {detailBookingId && (
        <HomestayBookingDetailModal
          bookingId={detailBookingId}
          user={user}
          onClose={() => setDetailBookingId(null)}
          onUpdated={() => {
            loadCore();
            loadCalendar();
            loadBookings();
          }}
        />
      )}
    </div>
  );
};

const StatBox: React.FC<{ label: string; value: string; tone?: 'slate' | 'emerald' | 'sky' | 'indigo' | 'rose' }> = ({
  label,
  value,
  tone = 'slate',
}) => {
  const styles: Record<string, string> = {
    slate: 'border-[#E5DEC9] bg-white text-[#172438]',
    emerald: 'border-[#BFE2CD] bg-[#EAF5EE]/70 text-[#1E6B43]',
    sky: 'border-[#DFC27E] bg-[#F7F1E1]/80 text-[#8B6B1E]',
    indigo: 'border-[#C5A04A]/40 bg-[#172438] text-[#FAF8F2]',
    rose: 'border-[#E8C1C1] bg-[#FBECEC]/80 text-[#9E3A3A]',
  };
  return (
    <div className={`rounded-2xl border p-4 shadow-xs ${styles[tone]}`}>
      <div className={`text-[11px] font-medium ${tone === 'indigo' ? 'text-[#C5A04A]' : 'opacity-80'}`}>{label}</div>
      <div className="mt-1 text-lg font-bold tabular-nums">{value}</div>
    </div>
  );
};
