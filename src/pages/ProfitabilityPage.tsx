import React, { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { formatDateDisplay, formatINR } from '../lib/format';
import { ResponsiveTable } from '../components/ResponsiveTable';

interface ProfitabilityResponse {
  range: { startDate: string; endDate: string; label: string };
  venueOperations: {
    revenue: number;
    collected: number;
    expenses: number;
    netProfit: number;
    bookingsCount: number;
    bookings: Array<Record<string, unknown>>;
  };
  homestayOperations: {
    revenue: number;
    collected: number;
    expenses: number;
    netProfit: number;
    bookingsCount: number;
    bookings: Array<Record<string, unknown>>;
  };
  properties: Array<{
    propertyId: string;
    propertyName: string;
    status: string;
    roomsCount: number;
    bookingsCount: number;
    revenue: number;
    collected: number;
    expenses: number;
    netProfit: number;
    marginPct: number;
  }>;
  overall: {
    venueRevenue: number;
    homestayRevenue: number;
    totalRevenue: number;
    venueExpenses: number;
    homestayExpenses: number;
    generalExpenses: number;
    totalExpenses: number;
    netProfit: number;
    marginPct: number;
  };
}

export const ProfitabilityPage: React.FC = () => {
  const [preset, setPreset] = useState<'today' | 'week' | 'month' | 'year' | 'custom'>('month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [viewTab, setViewTab] = useState<'overall' | 'venue' | 'homestay' | 'properties'>('overall');
  const [data, setData] = useState<ProfitabilityResponse | null>(null);

  useEffect(() => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    const q = new URLSearchParams({ preset });
    if (preset === 'custom') {
      q.set('startDate', customStart);
      q.set('endDate', customEnd);
    }
    apiFetch<ProfitabilityResponse>(`/api/analytics/profitability?${q.toString()}`).then(setData);
  }, [preset, customStart, customEnd]);

  return (
    <div className="space-y-6">
      {/* Period Controls */}
      <div className="card-brand flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h2 className="font-display text-base font-bold text-[#252525]">
            Profitability Ledger (Net Profit = Total Revenue − Total Expenses)
          </h2>
          <p className="text-xs text-[#6B655B]">
            Cancelled bookings &amp; refunds are automatically adjusted to retained fees only.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(['today', 'week', 'month', 'year', 'custom'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setPreset(f)}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold capitalize ${
                preset === f ? 'btn-gold' : 'border border-[#DCD3BE] bg-[#FAF8F2] text-[#252525]'
              }`}
            >
              {f === 'custom' ? 'Custom' : f === 'today' ? 'Today' : `This ${f}`}
            </button>
          ))}
          {preset === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} className="rounded-lg border px-2 py-1 text-xs" />
              <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} className="rounded-lg border px-2 py-1 text-xs" />
            </div>
          )}
        </div>
      </div>

      {/* 4 Profitability Views */}
      <div className="tab-row flex flex-wrap gap-2 border-b border-[#E5DEC9] pb-3">
        {[
          { id: 'overall', label: '1. Overall Business' },
          { id: 'venue', label: '2. Venue Operations' },
          { id: 'homestay', label: '3. Homestay Operations' },
          { id: 'properties', label: '4. Individual Properties' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setViewTab(t.id as typeof viewTab)}
            className={`rounded-xl px-4 py-2 text-xs font-semibold ${
              viewTab === t.id ? 'btn-navy' : 'btn-outline'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {!data ? (
        <div className="py-12 text-center text-xs text-[#7A7467]">Calculating ledger...</div>
      ) : (
        <>
          {viewTab === 'overall' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <LedgerCard label="Total Revenue" value={formatINR(data.overall.totalRevenue)} sub={`Margin ${data.overall.marginPct}%`} tone="gold" />
                <LedgerCard label="Total Expenses" value={formatINR(data.overall.totalExpenses)} sub={`General Overhead: ${formatINR(data.overall.generalExpenses)}`} tone="crimson" />
                <LedgerCard label="Overall Net Profit" value={formatINR(data.overall.netProfit)} sub={`${formatDateDisplay(data.range.startDate)} – ${formatDateDisplay(data.range.endDate)}`} tone={data.overall.netProfit >= 0 ? 'navy' : 'crimson'} />
                <LedgerCard label="Net Collected (Venue+HMS)" value={formatINR(data.venueOperations.collected + data.homestayOperations.collected)} sub="Actual net cash inflows" tone="green" />
              </div>

              <div className="card-brand overflow-hidden">
                <ResponsiveTable>
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#E5DEC9] bg-[#EDE6D8]/70 text-[#172438]">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Business Segment</th>
                      <th className="px-4 py-3 font-semibold text-right">Revenue</th>
                      <th className="px-4 py-3 font-semibold text-right">Expenses</th>
                      <th className="px-4 py-3 font-semibold text-right">Net Profit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFE9D8] tabular-nums">
                    <tr>
                      <td className="px-4 py-3 font-semibold">Venue Operations ({data.venueOperations.bookingsCount} bookings)</td>
                      <td className="px-4 py-3 text-right">{formatINR(data.overall.venueRevenue)}</td>
                      <td className="px-4 py-3 text-right text-[#9E3A3A]">{formatINR(data.overall.venueExpenses)}</td>
                      <td className="px-4 py-3 text-right font-bold text-[#1E6B43]">{formatINR(data.venueOperations.netProfit)}</td>
                    </tr>
                    <tr>
                      <td className="px-4 py-3 font-semibold">Homestay Operations ({data.homestayOperations.bookingsCount} stays)</td>
                      <td className="px-4 py-3 text-right">{formatINR(data.overall.homestayRevenue)}</td>
                      <td className="px-4 py-3 text-right text-[#9E3A3A]">{formatINR(data.overall.homestayExpenses)}</td>
                      <td className="px-4 py-3 text-right font-bold text-[#1E6B43]">{formatINR(data.homestayOperations.netProfit)}</td>
                    </tr>
                    <tr>
                      <td className="px-4 py-3 font-semibold">General Business Operations</td>
                      <td className="px-4 py-3 text-right">{formatINR(0)}</td>
                      <td className="px-4 py-3 text-right text-[#9E3A3A]">{formatINR(data.overall.generalExpenses)}</td>
                      <td className="px-4 py-3 text-right font-bold text-[#9E3A3A]">{formatINR(-data.overall.generalExpenses)}</td>
                    </tr>
                    <tr className="border-t-2 border-[#C5A04A] bg-[#172438] font-bold text-white">
                      <td className="px-4 py-3">OVERALL BUSINESS NET</td>
                      <td className="px-4 py-3 text-right">{formatINR(data.overall.totalRevenue)}</td>
                      <td className="px-4 py-3 text-right">{formatINR(data.overall.totalExpenses)}</td>
                      <td className="px-4 py-3 text-right text-[#E7CD8B]">{formatINR(data.overall.netProfit)}</td>
                    </tr>
                  </tbody>
                </table>
                </ResponsiveTable>
              </div>
            </div>
          )}

          {viewTab === 'venue' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <LedgerCard label="Venue Revenue" value={formatINR(data.venueOperations.revenue)} sub={`${data.venueOperations.bookingsCount} active bookings`} tone="gold" />
                <LedgerCard label="Net Collected" value={formatINR(data.venueOperations.collected)} sub="Payments minus refunds" tone="green" />
                <LedgerCard label="Venue Expenses" value={formatINR(data.venueOperations.expenses)} sub="Booking & venue ops" tone="crimson" />
                <LedgerCard label="Venue Net Profit" value={formatINR(data.venueOperations.netProfit)} sub="Revenue − Expenses" tone={data.venueOperations.netProfit >= 0 ? 'navy' : 'crimson'} />
              </div>

              <div className="card-brand overflow-hidden">
                <ResponsiveTable>
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#E5DEC9] bg-[#EDE6D8]/70 text-[#172438]">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Booking ID</th>
                      <th className="px-4 py-3 font-semibold">Event &amp; Customer</th>
                      <th className="px-4 py-3 font-semibold">Date &amp; Slot</th>
                      <th className="px-4 py-3 font-semibold text-right">Effective Revenue</th>
                      <th className="px-4 py-3 font-semibold text-right">Direct Expense</th>
                      <th className="px-4 py-3 font-semibold text-right">Booking Margin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFE9D8] tabular-nums">
                    {data.venueOperations.bookings.map((b) => (
                      <tr key={String(b.id)} className="hover:bg-[#FAF8F2]">
                        <td className="px-4 py-3 font-bold text-[#172438]">{String(b.bookingCode)}</td>
                        <td className="px-4 py-3">{String(b.eventName)} • {String(b.customerName)}</td>
                        <td className="px-4 py-3">{formatDateDisplay(String(b.eventDate))} ({String(b.slot)})</td>
                        <td className="px-4 py-3 text-right">{formatINR(Number(b.effectiveRevenue))}</td>
                        <td className="px-4 py-3 text-right text-[#9E3A3A]">{formatINR(Number(b.directExpense))}</td>
                        <td className="px-4 py-3 text-right font-bold text-[#1E6B43]">{formatINR(Number(b.netMargin))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </ResponsiveTable>
              </div>
            </div>
          )}

          {viewTab === 'homestay' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <LedgerCard label="Homestay Revenue" value={formatINR(data.homestayOperations.revenue)} sub={`${data.homestayOperations.bookingsCount} active stays`} tone="gold" />
                <LedgerCard label="Net Collected" value={formatINR(data.homestayOperations.collected)} sub="Payments minus refunds" tone="green" />
                <LedgerCard label="Homestay & Property Expenses" value={formatINR(data.homestayOperations.expenses)} sub="Direct & property ops" tone="crimson" />
                <LedgerCard label="Homestay Net Profit" value={formatINR(data.homestayOperations.netProfit)} sub="Revenue − Expenses" tone={data.homestayOperations.netProfit >= 0 ? 'navy' : 'crimson'} />
              </div>

              <div className="card-brand overflow-hidden">
                <ResponsiveTable>
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#E5DEC9] bg-[#EDE6D8]/70 text-[#172438]">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Booking ID</th>
                      <th className="px-4 py-3 font-semibold">Property &amp; Guest</th>
                      <th className="px-4 py-3 font-semibold">Stay Dates</th>
                      <th className="px-4 py-3 font-semibold text-right">Effective Revenue</th>
                      <th className="px-4 py-3 font-semibold text-right">Direct Expense</th>
                      <th className="px-4 py-3 font-semibold text-right">Stay Margin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFE9D8] tabular-nums">
                    {data.homestayOperations.bookings.map((b) => (
                      <tr key={String(b.id)} className="hover:bg-[#FAF8F2]">
                        <td className="px-4 py-3 font-bold text-[#172438]">{String(b.bookingCode)}</td>
                        <td className="px-4 py-3">{String(b.propertyName)} • {String(b.customerName)}</td>
                        <td className="px-4 py-3">{formatDateDisplay(String(b.checkInDate))} → {formatDateDisplay(String(b.checkOutDate))}</td>
                        <td className="px-4 py-3 text-right">{formatINR(Number(b.effectiveRevenue))}</td>
                        <td className="px-4 py-3 text-right text-[#9E3A3A]">{formatINR(Number(b.directExpense))}</td>
                        <td className="px-4 py-3 text-right font-bold text-[#1E6B43]">{formatINR(Number(b.netMargin))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </ResponsiveTable>
              </div>
            </div>
          )}

          {viewTab === 'properties' && (
            <div className="card-brand overflow-hidden">
              <ResponsiveTable>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#E5DEC9] bg-[#EDE6D8]/70 text-[#172438]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Property Name</th>
                    <th className="px-4 py-3 font-semibold text-right">Rooms</th>
                    <th className="px-4 py-3 font-semibold text-right">Bookings</th>
                    <th className="px-4 py-3 font-semibold text-right">Revenue</th>
                    <th className="px-4 py-3 font-semibold text-right">Collected</th>
                    <th className="px-4 py-3 font-semibold text-right">Expenses</th>
                    <th className="px-4 py-3 font-semibold text-right">Net Profit</th>
                    <th className="px-4 py-3 font-semibold text-right">Margin %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE9D8] tabular-nums">
                  {data.properties.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-[#7A7467]">
                        No homestay properties configured.
                      </td>
                    </tr>
                  ) : (
                    data.properties.map((p) => (
                      <tr key={p.propertyId} className="hover:bg-[#FAF8F2]">
                        <td className="px-4 py-3 font-semibold text-[#252525]">{p.propertyName}</td>
                        <td className="px-4 py-3 text-right">{p.roomsCount}</td>
                        <td className="px-4 py-3 text-right">{p.bookingsCount}</td>
                        <td className="px-4 py-3 text-right font-medium">{formatINR(p.revenue)}</td>
                        <td className="px-4 py-3 text-right text-[#172438]">{formatINR(p.collected)}</td>
                        <td className="px-4 py-3 text-right text-[#9E3A3A]">{formatINR(p.expenses)}</td>
                        <td className={`px-4 py-3 text-right font-bold ${p.netProfit >= 0 ? 'text-[#1E6B43]' : 'text-[#9E3A3A]'}`}>
                          {formatINR(p.netProfit)}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold">{p.marginPct}%</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
              </ResponsiveTable>
            </div>
          )}
        </>
      )}
    </div>
  );
};

const LedgerCard: React.FC<{ label: string; value: string; sub: string; tone: 'gold' | 'green' | 'crimson' | 'navy' }> = ({
  label,
  value,
  sub,
  tone,
}) => {
  const styles = {
    gold: 'border-[#DFC78B] bg-[#F7F1E1] text-[#6E5212]',
    green: 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1B5E3F]',
    crimson: 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]',
    navy: 'border-[#172438] bg-[#172438] text-white',
  };
  return (
    <div className={`rounded-2xl border p-4 shadow-xs ${styles[tone]}`}>
      <div className="text-[11px] font-medium opacity-80">{label}</div>
      <div className="mt-1 text-lg font-bold tabular-nums">{value}</div>
      <div className={`mt-0.5 text-[11px] ${tone === 'navy' ? 'text-[#DCD4C3]' : 'opacity-70'}`}>{sub}</div>
    </div>
  );
};
