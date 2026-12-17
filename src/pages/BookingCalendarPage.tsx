import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Lock, Search, Trash2 } from 'lucide-react';
import { AuthUser } from '@shared/types';
import { useDebounced, useIsPhone } from '../lib/hooks';
import { apiFetch } from '../lib/api';
import { addDaysLocalYmd, formatDateDisplay, formatEnumLabel, formatINR, todayLocalYmd } from '../lib/format';
import { EmptyText } from '../components/EmptyText';
import { HomestayBookingDetailModal, VenueBookingDetailModal } from '../components/BookingModals';

interface CalendarEvent {
  id: string;
  bookingId: string;
  category: 'VENUE' | 'HOMESTAY';
  bookingCode: string;
  title: string;
  assetName: string;
  customerName: string;
  phone: string;
  eventType?: string;
  date: string;
  startDate: string;
  endDate: string;
  slot?: string;
  bookingStatus: string;
  paymentStatus: string;
  agreedAmount: number;
  balanceDue: number;
  kind: string;
}

interface BlockedDateRow {
  id: string;
  target_type: string;
  venue_name: string | null;
  property_name: string | null;
  room_number: string | null;
  start_date: string;
  end_date: string;
  slot: string | null;
  reason: string;
}

export const BookingCalendarPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [view, setView] = useState<'month' | 'week' | 'day'>('month');
  const [anchorDate, setAnchorDate] = useState(todayLocalYmd());
  const [selectedDay, setSelectedDay] = useState(todayLocalYmd());
  const isPhone = useIsPhone();
  const [filter, setFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [blockedDates, setBlockedDates] = useState<BlockedDateRow[]>([]);
  const [selectedVenueId, setSelectedVenueId] = useState<string | null>(null);
  const [selectedHomestayId, setSelectedHomestayId] = useState<string | null>(null);

  function computeWindow() {
    if (view === 'day') {
      return { startDate: anchorDate, endDate: anchorDate };
    }
    if (view === 'week') {
      const [y, m, d] = anchorDate.split('-').map(Number);
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      const diff = dow === 0 ? -6 : 1 - dow;
      const start = addDaysLocalYmd(anchorDate, diff);
      return { startDate: start, endDate: addDaysLocalYmd(start, 6) };
    }
    const ym = anchorDate.slice(0, 7);
    const [y, m] = ym.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return {
      startDate: `${ym}-01`,
      endDate: `${ym}-${String(lastDay).padStart(2, '0')}`,
    };
  }

  async function loadCalendar() {
    const { startDate, endDate } = computeWindow();
    const q = new URLSearchParams({ startDate, endDate, filter, search: debouncedSearch });
    const res = await apiFetch<{ events: CalendarEvent[]; blockedDates: BlockedDateRow[] }>(
      `/api/calendar?${q.toString()}`
    );
    setEvents(res.events);
    setBlockedDates(res.blockedDates);
  }

  useEffect(() => {
    loadCalendar();
  }, [view, anchorDate, filter, debouncedSearch]);

  function stepAnchor(dir: -1 | 1) {
    if (view === 'day') setAnchorDate(addDaysLocalYmd(anchorDate, dir));
    else if (view === 'week') setAnchorDate(addDaysLocalYmd(anchorDate, dir * 7));
    else {
      const [y, m] = anchorDate.slice(0, 7).split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1 + dir, 1));
      setAnchorDate(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-01`);
    }
  }

  /**
   * Section 6 Status Distinctions:
   * - Confirmed: Champagne Gold
   * - Checked-in: Deep Green
   * - Checked-out: Neutral Grey
   * - Cancelled: Muted Red
   * - Morning / Evening / Full-day clearly distinguished
   */
  function eventBadgeColor(ev: CalendarEvent): string {
    if (ev.bookingStatus === 'CANCELLED') {
      return 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]';
    }
    if (ev.bookingStatus === 'CHECKED_IN') {
      return 'border-[#14472F] bg-[#1B5E3F] text-white';
    }
    if (ev.bookingStatus === 'CHECKED_OUT' || ev.bookingStatus === 'COMPLETED') {
      return 'border-[#CFCFC9] bg-[#E9E8E4] text-[#4A4A47]';
    }
    if (ev.category === 'VENUE') {
      if (ev.kind === 'FULL_DAY') return 'border-[#C5A04A] bg-[#F7F1E1] text-[#6E5212] font-semibold';
      if (ev.kind === 'MORNING') return 'border-[#DFC78B] bg-[#FAF2DE] text-[#8B6B1E]';
      return 'border-[#BFCAD9] bg-[#EEF2F7] text-[#172438]';
    }
    if (ev.kind === 'CHECK_IN') return 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]';
    if (ev.kind === 'CHECK_OUT') return 'border-[#CFCFC9] bg-[#E9E8E4] text-[#4A4A47]';
    return 'border-[#DFC78B] bg-[#F7F1E1] text-[#8B6B1E]';
  }

  function openEvent(ev: CalendarEvent) {
    if (ev.category === 'VENUE') setSelectedVenueId(ev.bookingId);
    else setSelectedHomestayId(ev.bookingId);
  }

  async function removeBlockedDate(id: string) {
    if (!confirm('Unblock these dates?')) return;
    await apiFetch(`/api/calendar/blocked-dates/${id}`, { method: 'DELETE' });
    loadCalendar();
  }

  const { startDate, endDate } = computeWindow();

  const eventsOn = (d: string) =>
    events.filter((ev) => (ev.kind === 'HOMESTAY_STAY' ? ev.startDate <= d && ev.endDate > d : ev.date === d));
  const blocksOn = (d: string) => blockedDates.filter((b) => b.start_date <= d && b.end_date >= d);
  // After moving to another month or week, show a day that is actually on screen.
  const openDay = selectedDay >= startDate && selectedDay <= endDate ? selectedDay : startDate;

  const gridDates: string[] = [];
  if (view === 'month') {
    const [y, m] = startDate.split('-').map(Number);
    const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const padStart = firstDow === 0 ? 6 : firstDow - 1;
    const gridStart = addDaysLocalYmd(startDate, -padStart);
    for (let i = 0; i < 42; i++) {
      const d = addDaysLocalYmd(gridStart, i);
      gridDates.push(d);
      if (i >= 34 && d >= endDate && i % 7 === 6) break;
    }
  } else if (view === 'week') {
    for (let i = 0; i < 7; i++) gridDates.push(addDaysLocalYmd(startDate, i));
  } else {
    gridDates.push(startDate);
  }

  const filters = [
    { id: 'ALL', label: 'All Bookings' },
    { id: 'VENUE', label: 'Venue Bookings' },
    { id: 'HOMESTAY', label: 'Homestay Bookings' },
    { id: 'HALF_DAY', label: 'Half Day' },
    { id: 'FULL_DAY', label: 'Full Day' },
    { id: 'MORNING', label: 'Morning' },
    { id: 'EVENING', label: 'Evening' },
    { id: 'CHECK_IN', label: 'Check-in' },
    { id: 'CHECK_OUT', label: 'Check-out' },
  ];

  const renderEvents = (list: CalendarEvent[]) => (
    <div className="space-y-2.5">
      {list.map((ev) => (
        <button
          key={ev.id}
          onClick={() => openEvent(ev)}
          className={`flex w-full items-center justify-between gap-3 rounded-xl border p-3.5 text-left transition hover:opacity-90 ${eventBadgeColor(ev)}`}
        >
          <div>
            <div className="text-xs font-bold">{ev.bookingCode} • {ev.title}</div>
            <div className="mt-0.5 text-[11px] opacity-85">
              {ev.assetName} • {ev.category === 'VENUE' ? formatEnumLabel(ev.slot || '') : `${ev.startDate} → ${ev.endDate}`} • {ev.phone}
            </div>
          </div>
          <div className="text-right text-xs tabular-nums">
            <div className="font-bold">{formatINR(ev.agreedAmount)}</div>
            <div className="text-[11px]">Due: {formatINR(ev.balanceDue)}</div>
          </div>
        </button>
      ))}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Controls Bar */}
      <div className="card-brand space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button onClick={() => stepAnchor(-1)} className="btn-outline rounded-lg p-1.5" aria-label="Previous">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              onClick={() => setAnchorDate(todayLocalYmd())}
              className="btn-outline rounded-lg px-3 py-1.5 text-xs"
            >
              Today
            </button>
            <button onClick={() => stepAnchor(1)} className="btn-outline rounded-lg p-1.5" aria-label="Next">
              <ChevronRight className="h-4 w-4" />
            </button>
            <span className="font-display ml-2 text-base font-bold text-[#252525]">
              {view === 'month'
                ? new Date(`${startDate}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
                : `${formatDateDisplay(startDate)} – ${formatDateDisplay(endDate)}`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-auto">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[#9A8F7A]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Customer, mobile, ID, venue, property, event..."
                className="w-full rounded-lg border sm:w-64 py-1.5 pr-3 pl-8 text-xs"
              />
            </div>

            <div className="flex rounded-xl border border-[#DCD3BE] bg-[#FAF8F2] p-0.5 text-xs">
              {(['month', 'week', 'day'] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  className={`rounded-lg px-3 py-1 font-medium capitalize ${
                    view === v ? 'bg-[#172438] text-white shadow-xs' : 'text-[#5C5852]'
                  }`}
                >
                  {v === 'day' ? 'daily' : `${v}ly`}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* All 9 required Calendar Filters + Legend */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="tab-row flex flex-wrap gap-1.5">
            {filters.map((f) => (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  filter === f.id
                    ? 'btn-gold'
                    : 'border border-[#DCD3BE] bg-[#FAF8F2] text-[#252525] hover:border-[#C5A04A]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="hidden flex-wrap items-center gap-1.5 text-[10px] font-semibold md:flex">
            <span className="rounded border border-[#DFC78B] bg-[#F7F1E1] px-2 py-0.5 text-[#8B6B1E]">Confirmed / Full Day</span>
            <span className="rounded border border-[#BFCAD9] bg-[#EEF2F7] px-2 py-0.5 text-[#172438]">Evening</span>
            <span className="rounded border border-[#14472F] bg-[#1B5E3F] px-2 py-0.5 text-white">Checked-in</span>
            <span className="rounded border border-[#CFCFC9] bg-[#E9E8E4] px-2 py-0.5 text-[#4A4A47]">Checked-out</span>
            <span className="rounded border border-[#DCDCD7] bg-[#F4F4F2] px-2 py-0.5 text-[#5C5C59]">Blocked</span>
          </div>
        </div>
      </div>

      {/* Calendar View */}
      {view === 'day' ? (
        <div className="card-brand p-5">
          <h3 className="font-display mb-3 text-base font-bold text-[#252525]">
            Schedule for {formatDateDisplay(anchorDate)} ({events.length} entries)
          </h3>
          {events.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#7A7467]"><EmptyText>No matching bookings on this date.</EmptyText></p>
          ) : (
            renderEvents(events)
          )}
        </div>
      ) : isPhone ? (
        <>
          <div className="card-brand p-2">
            <div className="grid grid-cols-7 text-center text-[11px] font-semibold text-[#7A7467]">
              {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
                <div key={i} className="py-1.5">{d}</div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {gridDates.map((d) => {
                const inWindow = d >= startDate && d <= endDate;
                const count = eventsOn(d).length;
                const blocked = blocksOn(d).length > 0;
                return (
                  <button
                    key={d}
                    disabled={!inWindow}
                    onClick={() => setSelectedDay(d)}
                    aria-pressed={d === openDay}
                    aria-label={`${formatDateDisplay(d)}, ${count} booking${count === 1 ? '' : 's'}${blocked ? ', blocked' : ''}`}
                    className={`flex h-12 flex-col items-center justify-center rounded-lg text-sm font-semibold disabled:opacity-25 ${
                      d === openDay
                        ? 'bg-[#172438] text-white'
                        : d === todayLocalYmd()
                        ? 'bg-[#F7F1E1] text-[#8B6B1E]'
                        : blocked
                        ? 'bg-[#E9E8E4] text-[#4A4A47]'
                        : 'text-[#252525]'
                    }`}
                  >
                    {Number(d.slice(8))}
                    <span className="flex h-1.5 gap-0.5">
                      {Array.from({ length: Math.min(count, 3) }, (_, i) => (
                        <span key={i} className="h-1.5 w-1.5 rounded-full bg-[#C5A04A]" />
                      ))}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <h3 className="font-display mb-2 text-base font-bold text-[#252525]">
              {formatDateDisplay(openDay)} ({eventsOn(openDay).length})
            </h3>
            {eventsOn(openDay).length === 0 ? (
              <p className="card-brand py-6 text-center text-xs text-[#7A7467]"><EmptyText>No bookings on this day.</EmptyText></p>
            ) : (
              renderEvents(eventsOn(openDay))
            )}
          </div>
        </>
      ) : (
        <div className="card-brand overflow-hidden">
          <div className="grid grid-cols-7 border-b border-[#E5DEC9] bg-[#EDE6D8]/70 text-center text-[11px] font-semibold text-[#172438]">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
              <div key={d} className="py-2.5">{d}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 divide-x divide-y divide-[#E5DEC9]">
            {gridDates.map((d) => {
              const inMonth = view === 'week' || d.slice(0, 7) === anchorDate.slice(0, 7);
              const dayEvents = eventsOn(d);
              const dayBlocks = blocksOn(d);
              const isToday = d === todayLocalYmd();

              return (
                <div
                  key={d}
                  className={`min-h-[115px] p-1.5 ${inMonth ? 'bg-white' : 'bg-[#F4F4F2]/80 opacity-65'}`}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-semibold ${
                        isToday ? 'bg-[#C5A04A] text-white' : 'text-[#252525]'
                      }`}
                    >
                      {Number(d.slice(8))}
                    </span>
                    {dayBlocks.length > 0 && (
                      <span
                        title={dayBlocks.map((b) => b.reason).join(', ')}
                        className="rounded border border-[#DCDCD7] bg-[#F4F4F2] px-1.5 py-0.5 text-[9px] font-semibold text-[#5C5C59]"
                      >
                        Blocked
                      </span>
                    )}
                  </div>
                  <div className="space-y-1">
                    {dayEvents.map((ev) => (
                      <button
                        key={`${d}-${ev.id}`}
                        onClick={() => openEvent(ev)}
                        className={`block w-full truncate rounded border px-1.5 py-0.5 text-left text-[10px] font-medium ${eventBadgeColor(ev)}`}
                        title={`${ev.bookingCode}: ${ev.title} (${ev.assetName})`}
                      >
                        {ev.category === 'VENUE' ? `[${ev.kind === 'FULL_DAY' ? 'FD' : ev.kind === 'MORNING' ? 'AM' : 'PM'}] ` : ''}
                        {ev.customerName} • {ev.bookingCode}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Active Blocked Dates List */}
      {blockedDates.length > 0 && (
        <div className="card-brand p-4">
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-[#252525]">
            <Lock className="h-3.5 w-3.5 text-[#B59652]" />
            Blocked Dates in Current Window ({blockedDates.length})
          </div>
          <div className="space-y-1.5">
            {blockedDates.map((b) => (
              <div key={b.id} className="flex items-center justify-between rounded-lg border border-[#DCDCD7] bg-[#F4F4F2] px-3 py-2 text-xs">
                <span>
                  <strong>{b.venue_name || b.property_name}{b.room_number ? ` (Room ${b.room_number})` : ''}</strong>
                  {' '}• {formatDateDisplay(b.start_date)} to {formatDateDisplay(b.end_date)}
                  {b.slot ? ` (${formatEnumLabel(b.slot)})` : ''} — {b.reason}
                </span>
                {(user.permissions.manageVenueBookings || user.permissions.manageHomestayBookings) && (
                  <button onClick={() => removeBlockedDate(b.id)} className="text-[#9E3A3A] hover:opacity-75" aria-label="Delete">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {selectedVenueId && (
        <VenueBookingDetailModal
          bookingId={selectedVenueId}
          user={user}
          onClose={() => setSelectedVenueId(null)}
          onUpdated={loadCalendar}
        />
      )}
      {selectedHomestayId && (
        <HomestayBookingDetailModal
          bookingId={selectedHomestayId}
          user={user}
          onClose={() => setSelectedHomestayId(null)}
          onUpdated={loadCalendar}
        />
      )}
    </div>
  );
};
