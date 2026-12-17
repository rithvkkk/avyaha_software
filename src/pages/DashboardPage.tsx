import React, { useEffect, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Building2,
  CalendarCheck,
  CalendarClock,
  CreditCard,
  Home,
  IndianRupee,
  Receipt,
  TrendingUp,
} from 'lucide-react';
import { AuthUser } from '@shared/types';
import { apiFetch } from '../lib/api';
import { bookingStatusBadgeClass, formatDateDisplay, formatEnumLabel, formatINR } from '../lib/format';
import { MonthlyFinancialChart, MonthlySeriesPoint, OccupancyTrendChart, VenueVsHomestayChart } from '../components/Charts';
import { CallButton, WhatsAppReminder } from '../components/Contact';
import { HomestayBookingDetailModal, VenueBookingDetailModal } from '../components/BookingModals';

interface DashboardResponse {
  today: string;
  range: { startDate: string; endDate: string; label: string };
  kpis: {
    todaysBookingsCount: number;
    todaysVenueEventsCount: number;
    todaysCheckInsCount: number;
    todaysCheckOutsCount: number;
    availableVenueSlotsToday: number;
    totalVenueSlotsToday: number;
    fullDayBookingsCount: number;
    availableHomestayRoomsToday: number;
    occupiedHomestayRoomsToday: number;
    totalHomestayRooms: number;
    totalBookings: number;
    venueBookingsCount: number;
    homestayBookingsCount: number;
    // Sent only to users with "View Payments Ledger".
    venueRevenue?: number;
    homestayRevenue?: number;
    totalRevenue?: number;
    paymentsCollected?: number;
    outstandingPayments?: number;
    // Sent only to users with "View Profitability Ledger".
    totalExpenses?: number;
    netProfit?: number;
  };
  lists: {
    todaysVenueBookings: Array<Record<string, unknown>>;
    upcomingEvents: Array<Record<string, unknown>>;
    todaysCheckIns: Array<Record<string, unknown>>;
    todaysCheckOuts: Array<Record<string, unknown>>;
    paymentReminders: Array<{
      bookingId: string;
      bookingCode: string;
      category: 'VENUE' | 'HOMESTAY';
      customerName: string;
      assetName: string;
      date: string;
      dueDate: string;
      balanceDue: number;
      phone: string | null;
      overdue: boolean;
    }>;
    venueSlotsTodayDetails: Array<{
      venueId: string;
      venueName: string;
      morningAvailable: boolean;
      eveningAvailable: boolean;
      fullDayAvailable: boolean;
      morningReason?: string;
      eveningReason?: string;
    }>;
  };
  charts: {
    monthlySeries: MonthlySeriesPoint[];
    venueVsHomestay: {
      venueRevenue: number;
      homestayRevenue: number;
      venueBookingsCount: number;
      homestayBookingsCount: number;
    } | null;
    occupancyTrend: Array<{ date: string; label: string; homestayOccupancyPct: number; venueOccupancyPct: number }>;
    expenseBreakdown: Array<{ category: string; label: string; total: number }>;
  };
}

export const DashboardPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [preset, setPreset] = useState<'today' | 'week' | 'month' | 'year' | 'custom'>('month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [chartTab, setChartTab] = useState<'revenue_profit' | 'expenses' | 'bookings'>('revenue_profit');
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedVenueId, setSelectedVenueId] = useState<string | null>(null);
  const [selectedHomestayId, setSelectedHomestayId] = useState<string | null>(null);

  async function loadDashboard() {
    setLoading(true);
    try {
      const params = new URLSearchParams({ preset });
      if (preset === 'custom' && customStart && customEnd) {
        params.set('startDate', customStart);
        params.set('endDate', customEnd);
      }
      const res = await apiFetch<DashboardResponse>(`/api/analytics/dashboard?${params.toString()}`);
      setData(res);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    loadDashboard();
  }, [preset, customStart, customEnd]);

  const k = data?.kpis;
  const { viewPayments, viewProfitability } = user.permissions;

  return (
    <div className="space-y-6">
      {/* Date Filters Bar */}
      <div className="card-brand flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div>
          <h2 className="font-display text-base font-bold text-[#252525]">
            Executive Hospitality Overview
          </h2>
          <p className="mt-0.5 text-xs text-[#6B655B]">
            Active Period: <span className="font-semibold text-[#8B6B1E]">{data?.range.label || 'Loading...'}</span>{' '}
            {data ? `(${formatDateDisplay(data.range.startDate)} – ${formatDateDisplay(data.range.endDate)})` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'today', label: 'Today' },
              { id: 'week', label: 'This Week' },
              { id: 'month', label: 'This Month' },
              { id: 'year', label: 'This Year' },
              { id: 'custom', label: 'Custom Range' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              onClick={() => setPreset(f.id)}
              className={`rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${
                preset === f.id
                  ? 'btn-gold shadow-xs'
                  : 'border border-[#DCD3BE] bg-[#FAF8F2] text-[#252525] hover:border-[#C5A04A]'
              }`}
            >
              {f.label}
            </button>
          ))}
          {preset === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="rounded-lg border px-2.5 py-1 text-xs"
              />
              <span className="text-xs text-[#7A7467]">to</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="rounded-lg border px-2.5 py-1 text-xs"
              />
            </div>
          )}
        </div>
      </div>

      {/* Live Operational Today KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <KpiMiniCard
          title="Today's Bookings"
          value={k ? String(k.todaysBookingsCount) : '—'}
          sub={k ? `${k.todaysVenueEventsCount} Venue • ${k.todaysCheckInsCount} Check-in` : ''}
          icon={CalendarCheck}
          accent="gold"
        />
        <KpiMiniCard
          title="Today's Check-ins"
          value={k ? String(k.todaysCheckInsCount) : '—'}
          sub="Homestay arrivals"
          icon={ArrowDownRight}
          accent="green"
        />
        <KpiMiniCard
          title="Today's Check-outs"
          value={k ? String(k.todaysCheckOutsCount) : '—'}
          sub="Homestay departures"
          icon={ArrowUpRight}
          accent="navy"
        />
        <KpiMiniCard
          title="Available Venue Slots"
          value={k ? `${k.availableVenueSlotsToday} / ${k.totalVenueSlotsToday}` : '—'}
          sub="Morning + Evening today"
          icon={Building2}
          accent="gold"
        />
        <KpiMiniCard
          title="Full-Day Bookings"
          value={k ? String(k.fullDayBookingsCount) : '—'}
          sub="In selected period"
          icon={CalendarClock}
          accent="navy"
        />
        <KpiMiniCard
          title="Available Rooms"
          value={k ? `${k.availableHomestayRoomsToday} / ${k.totalHomestayRooms}` : '—'}
          sub={k ? `${k.occupiedHomestayRoomsToday} occupied today` : ''}
          icon={Home}
          accent="green"
        />
      </div>

      {/* Payment follow-ups */}
      {data && data.lists.paymentReminders.length > 0 && (
        <div className="card-brand p-4 sm:p-5">
          <h3 className="font-display text-base font-bold text-[#252525]">Payments to Follow Up</h3>
          <p className="mb-3 text-xs text-[#6B655B]">Overdue or due in the next 7 days</p>
          <div className="space-y-2">
            {data.lists.paymentReminders.map((r) => (
              <div
                key={r.bookingId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3"
              >
                <button
                  onClick={() => (r.category === 'VENUE' ? setSelectedVenueId : setSelectedHomestayId)(r.bookingId)}
                  className="w-full text-left sm:w-auto sm:flex-1"
                >
                  <div className="text-xs font-semibold text-[#252525]">
                    {r.customerName} • {formatINR(r.balanceDue)}
                  </div>
                  <div className="text-[11px] text-[#6B655B]">
                    {r.bookingCode} • {r.assetName} •{' '}
                    <span className={r.overdue ? 'font-semibold text-[#9E3A3A]' : ''}>
                      {r.overdue ? 'Overdue since' : 'Due'} {formatDateDisplay(r.dueDate)}
                    </span>
                  </div>
                </button>
                <div className="flex gap-2">
                  <CallButton phone={r.phone} />
                  <WhatsAppReminder {...r} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Financial & Volume KPIs */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-6">
        <FinancialCard
          title="Total Bookings"
          value={k ? String(k.totalBookings) : '—'}
          subtitle={k ? `${k.venueBookingsCount} Venue • ${k.homestayBookingsCount} Homestay` : ''}
          icon={CalendarCheck}
          tone="beige"
        />
        {viewPayments && (
          <>
            <FinancialCard
              title="Total Revenue"
              value={k ? formatINR(k.totalRevenue) : '—'}
              subtitle={k ? `Venue ${formatINR(k.venueRevenue)}` : ''}
              icon={IndianRupee}
              tone="gold"
            />
            <FinancialCard
              title="Payments Collected"
              value={k ? formatINR(k.paymentsCollected) : '—'}
              subtitle="Net of refunds in period"
              icon={CreditCard}
              tone="green"
            />
            <FinancialCard
              title="Outstanding Payments"
              value={k ? formatINR(k.outstandingPayments) : '—'}
              subtitle="Total open receivables"
              icon={CreditCard}
              tone="white"
            />
          </>
        )}
        {viewProfitability && (
          <>
            <FinancialCard
              title="Total Expenses"
              value={k ? formatINR(k.totalExpenses) : '—'}
              subtitle="Operational & booking"
              icon={Receipt}
              tone="crimson"
            />
            <FinancialCard
              title="Net Profit"
              value={k ? formatINR(k.netProfit) : '—'}
              subtitle="Total Revenue − Expenses"
              icon={TrendingUp}
              tone="navy"
            />
          </>
        )}
      </div>

      {/* Charts Grid */}
      {viewPayments && (
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        {viewProfitability && (
          <div className="card-brand p-5 xl:col-span-2">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-bold text-[#252525]">
                  Financial &amp; Booking Trends (6 Months)
                </h3>
                <p className="text-xs text-[#6B655B]">Live figures calculated directly from database records</p>
              </div>
              <div className="flex rounded-xl border border-[#DCD3BE] bg-[#FAF8F2] p-0.5 text-xs">
                <button
                  onClick={() => setChartTab('revenue_profit')}
                  className={`rounded-lg px-2.5 py-1 font-medium ${chartTab === 'revenue_profit' ? 'bg-[#172438] text-white shadow-xs' : 'text-[#5C5852]'}`}
                >
                  Revenue &amp; Net Profit
                </button>
                <button
                  onClick={() => setChartTab('expenses')}
                  className={`rounded-lg px-2.5 py-1 font-medium ${chartTab === 'expenses' ? 'bg-[#172438] text-white shadow-xs' : 'text-[#5C5852]'}`}
                >
                  Revenue vs Expenses
                </button>
                <button
                  onClick={() => setChartTab('bookings')}
                  className={`rounded-lg px-2.5 py-1 font-medium ${chartTab === 'bookings' ? 'bg-[#172438] text-white shadow-xs' : 'text-[#5C5852]'}`}
                >
                  Booking Trends
                </button>
              </div>
            </div>
            <MonthlyFinancialChart data={data?.charts.monthlySeries || []} mode={chartTab} />
          </div>
        )}
        <div className="card-brand p-5">
          <h3 className="font-display text-base font-bold text-[#252525]">Venue vs Homestay Revenue</h3>
          <p className="mb-4 text-xs text-[#6B655B]">Segment share for {data?.range.label || 'period'}</p>
          <VenueVsHomestayChart
            venueRevenue={data?.charts.venueVsHomestay?.venueRevenue || 0}
            homestayRevenue={data?.charts.venueVsHomestay?.homestayRevenue || 0}
            venueBookingsCount={data?.charts.venueVsHomestay?.venueBookingsCount || 0}
            homestayBookingsCount={data?.charts.venueVsHomestay?.homestayBookingsCount || 0}
          />
        </div>
      </div>
      )}

      {/* Occupancy Trend + Expense Categories */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card-brand p-5">
          <h3 className="font-display text-base font-bold text-[#252525]">14-Day Occupancy Percentage</h3>
          <p className="mb-4 text-xs text-[#6B655B]">Daily utilisation across Venue slots &amp; Homestay rooms</p>
          <OccupancyTrendChart data={data?.charts.occupancyTrend || []} />
        </div>

        {viewProfitability && (
          <div className="card-brand p-5">
            <h3 className="font-display text-base font-bold text-[#252525]">Expense Breakdown by Category</h3>
            <p className="mb-4 text-xs text-[#6B655B]">Expenses recorded in {data?.range.label || 'selected period'}</p>
            {!data?.charts.expenseBreakdown.length ? (
              <div className="flex h-40 items-center justify-center text-xs text-[#7A7467]">
                No expenses recorded in this date range.
              </div>
            ) : (
              <div className="space-y-3">
                {data.charts.expenseBreakdown.map((item) => {
                  const maxExp = Math.max(1, ...data.charts.expenseBreakdown.map((x) => x.total));
                  const pct = Math.round((item.total / maxExp) * 100);
                  return (
                    <div key={item.category}>
                      <div className="mb-1 flex justify-between text-xs">
                        <span className="font-medium text-[#252525]">{item.label}</span>
                        <span className="font-semibold text-[#172438] tabular-nums">{formatINR(item.total)}</span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[#EDE6D8]">
                        <div className="h-full rounded-full bg-[#9E3A3A]" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Today's Operations Lists */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Today's Venue Slots */}
        <div className="card-brand p-5">
          <h3 className="font-display mb-3 text-base font-bold text-[#252525]">Today's Venue Slot Availability</h3>
          <div className="space-y-3">
            {data?.lists.venueSlotsTodayDetails.map((v) => (
              <div key={v.venueId} className="rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
                <div className="text-xs font-bold text-[#172438]">{v.venueName}</div>
                <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                  <div className={`rounded-lg border px-2.5 py-1.5 ${v.morningAvailable ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]' : 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]'}`}>
                    Morning: <strong>{v.morningAvailable ? 'Available' : 'Occupied'}</strong>
                  </div>
                  <div className={`rounded-lg border px-2.5 py-1.5 ${v.eveningAvailable ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]' : 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]'}`}>
                    Evening: <strong>{v.eveningAvailable ? 'Available' : 'Occupied'}</strong>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Upcoming Events */}
        <div className="card-brand p-5">
          <h3 className="font-display mb-3 text-base font-bold text-[#252525]">Upcoming Venue Events</h3>
          {!data?.lists.upcomingEvents.length ? (
            <p className="py-6 text-center text-xs text-[#7A7467]">No upcoming venue events scheduled.</p>
          ) : (
            <div className="space-y-2.5">
              {data.lists.upcomingEvents.map((ev) => (
                <button
                  key={String(ev.id)}
                  onClick={() => setSelectedVenueId(String(ev.id))}
                  className="flex w-full items-center justify-between rounded-xl border border-[#E5DEC9] bg-[#FAF8F2]/60 p-3 text-left transition hover:border-[#C5A04A] hover:bg-[#FAF8F2]"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-[#252525]">{String(ev.event_name)}</div>
                    <div className="truncate text-[11px] text-[#6B655B]">
                      {String(ev.booking_code)} • {String(ev.customer_name)} • {formatDateDisplay(String(ev.event_date))}
                    </div>
                  </div>
                  <span className={`ml-2 shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${bookingStatusBadgeClass(String(ev.booking_status))}`}>
                    {formatEnumLabel(String(ev.slot))}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Today's Check-ins & Check-outs */}
        <div className="card-brand p-5">
          <h3 className="font-display mb-3 text-base font-bold text-[#252525]">Today's Check-ins &amp; Check-outs</h3>
          <div className="space-y-4">
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#1E6B43]">
                Check-ins ({data?.lists.todaysCheckIns.length || 0})
              </div>
              {!data?.lists.todaysCheckIns.length ? (
                <p className="text-xs text-[#7A7467]">No check-ins scheduled today.</p>
              ) : (
                <div className="space-y-1.5">
                  {data.lists.todaysCheckIns.map((ci) => (
                    <button
                      key={String(ci.id)}
                      onClick={() => setSelectedHomestayId(String(ci.id))}
                      className="flex w-full items-center justify-between rounded-lg border border-[#BFE2CD] bg-[#EAF5EE]/70 px-3 py-2 text-left text-xs hover:bg-[#EAF5EE]"
                    >
                      <span className="font-medium text-[#252525]">{String(ci.customer_name)} ({String(ci.property_name)})</span>
                      <span className="text-[11px] font-semibold text-[#1E6B43]">{String(ci.booking_code)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#172438]">
                Check-outs ({data?.lists.todaysCheckOuts.length || 0})
              </div>
              {!data?.lists.todaysCheckOuts.length ? (
                <p className="text-xs text-[#7A7467]">No check-outs scheduled today.</p>
              ) : (
                <div className="space-y-1.5">
                  {data.lists.todaysCheckOuts.map((co) => (
                    <button
                      key={String(co.id)}
                      onClick={() => setSelectedHomestayId(String(co.id))}
                      className="flex w-full items-center justify-between rounded-lg border border-[#DFD5C0] bg-[#EDE6D8]/70 px-3 py-2 text-left text-xs hover:bg-[#EDE6D8]"
                    >
                      <span className="font-medium text-[#252525]">{String(co.customer_name)} ({String(co.property_name)})</span>
                      <span className="text-[11px] font-semibold text-[#172438]">{String(co.booking_code)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {loading && !data && <div className="text-center text-xs text-[#7A7467]">Syncing live metrics...</div>}

      {selectedVenueId && (
        <VenueBookingDetailModal
          bookingId={selectedVenueId}
          user={user}
          onClose={() => setSelectedVenueId(null)}
          onUpdated={loadDashboard}
        />
      )}
      {selectedHomestayId && (
        <HomestayBookingDetailModal
          bookingId={selectedHomestayId}
          user={user}
          onClose={() => setSelectedHomestayId(null)}
          onUpdated={loadDashboard}
        />
      )}
    </div>
  );
};

const KpiMiniCard: React.FC<{
  title: string;
  value: string;
  sub: string;
  icon: React.ComponentType<{ className?: string }>;
  accent: 'gold' | 'green' | 'navy';
}> = ({ title, value, sub, icon: Icon, accent }) => {
  const colors = {
    gold: 'bg-[#F7F1E1] text-[#8B6B1E] border-[#DFC78B]',
    green: 'bg-[#EAF5EE] text-[#1E6B43] border-[#BFE2CD]',
    navy: 'bg-[#EEF2F7] text-[#172438] border-[#C6D0DF]',
  };
  return (
    <div className="card-brand p-4">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-[#6B655B]">{title}</span>
        <span className={`rounded-lg border p-1.5 ${colors[accent]}`}>
          <Icon className="h-3.5 w-3.5" />
        </span>
      </div>
      <div className="mt-2 text-xl font-bold text-[#252525] tabular-nums">{value}</div>
      <div className="mt-0.5 truncate text-[11px] text-[#7A7467]">{sub}</div>
    </div>
  );
};

const FinancialCard: React.FC<{
  title: string;
  value: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: 'beige' | 'gold' | 'green' | 'white' | 'crimson' | 'navy';
}> = ({ title, value, subtitle, icon: Icon, tone }) => {
  const toneStyles = {
    white: 'border-[#E5DEC9] bg-white text-[#252525]',
    beige: 'border-[#DFD5C0] bg-[#EDE6D8]/80 text-[#252525]',
    gold: 'border-[#DFC78B] bg-[#F7F1E1] text-[#6E5212]',
    green: 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1B5E3F]',
    crimson: 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]',
    navy: 'border-[#172438] bg-[#172438] text-white',
  };
  return (
    <div className={`rounded-2xl border p-4 shadow-xs ${toneStyles[tone]}`}>
      <div className="flex items-center justify-between text-xs font-medium opacity-80">
        <span>{title}</span>
        <Icon className={`h-4 w-4 ${tone === 'navy' ? 'text-[#C5A04A]' : ''}`} />
      </div>
      <div className="mt-2 text-lg font-bold tabular-nums">{value}</div>
      <div className={`mt-0.5 truncate text-[11px] ${tone === 'navy' ? 'text-[#DCD4C3]' : 'opacity-75'}`}>{subtitle}</div>
    </div>
  );
};
