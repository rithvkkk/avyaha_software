import React, { useState } from 'react';
import { formatINR } from '../lib/format';

export interface MonthlySeriesPoint {
  month: string;
  label: string;
  venueRevenue: number;
  homestayRevenue: number;
  totalRevenue: number;
  expenses: number;
  netProfit: number;
  bookingsCount: number;
}

export const MonthlyFinancialChart: React.FC<{
  data: MonthlySeriesPoint[];
  mode: 'revenue_profit' | 'expenses' | 'bookings';
}> = ({ data, mode }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (!data.length) {
    return <div className="flex h-56 items-center justify-center text-xs text-[#7A7467]">No monthly data yet</div>;
  }

  const maxVal = Math.max(
    1,
    ...data.map((d) =>
      mode === 'bookings'
        ? d.bookingsCount
        : mode === 'expenses'
        ? Math.max(d.expenses, d.totalRevenue)
        : Math.max(d.totalRevenue, Math.abs(d.netProfit))
    )
  );

  const width = 560;
  const height = 220;
  const padL = 54;
  const padR = 16;
  const padT = 18;
  const padB = 32;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const slotW = innerW / data.length;

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full overflow-visible">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + innerH * (1 - t);
          const v = Math.round(maxVal * t);
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#E5DEC9" strokeDasharray="3 3" />
              <text x={padL - 8} y={y + 3} textAnchor="end" className="fill-[#7A7467] text-[9px] tabular-nums">
                {mode === 'bookings'
                  ? v
                  : v >= 100000
                  ? `₹${(v / 100000).toFixed(1)}L`
                  : v >= 1000
                  ? `₹${(v / 1000).toFixed(0)}k`
                  : `₹${v}`}
              </text>
            </g>
          );
        })}

        {data.map((d, i) => {
          const cx = padL + i * slotW + slotW / 2;
          const barW = Math.min(26, slotW * 0.34);

          if (mode === 'bookings') {
            const h = (d.bookingsCount / maxVal) * innerH;
            return (
              <g
                key={d.month}
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
                className="cursor-pointer"
              >
                <rect
                  x={cx - barW / 2}
                  y={padT + innerH - h}
                  width={barW}
                  height={Math.max(2, h)}
                  rx={4}
                  fill="#C5A04A"
                  className="transition-opacity hover:opacity-85"
                />
                <text x={cx} y={height - 10} textAnchor="middle" className="fill-[#5C5852] text-[10px]">
                  {d.label}
                </text>
              </g>
            );
          }

          if (mode === 'expenses') {
            const revH = (d.totalRevenue / maxVal) * innerH;
            const expH = (d.expenses / maxVal) * innerH;
            return (
              <g
                key={d.month}
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
                className="cursor-pointer"
              >
                <rect
                  x={cx - barW - 2}
                  y={padT + innerH - revH}
                  width={barW}
                  height={Math.max(2, revH)}
                  rx={4}
                  fill="#C5A04A"
                />
                <rect
                  x={cx + 2}
                  y={padT + innerH - expH}
                  width={barW}
                  height={Math.max(2, expH)}
                  rx={4}
                  fill="#9E3A3A"
                />
                <text x={cx} y={height - 10} textAnchor="middle" className="fill-[#5C5852] text-[10px]">
                  {d.label}
                </text>
              </g>
            );
          }

          const revH = (d.totalRevenue / maxVal) * innerH;
          const profH = (Math.max(0, d.netProfit) / maxVal) * innerH;
          return (
            <g
              key={d.month}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={cx - barW - 2}
                y={padT + innerH - revH}
                width={barW}
                height={Math.max(2, revH)}
                rx={4}
                fill="#172438"
              />
              <rect
                x={cx + 2}
                y={padT + innerH - profH}
                width={barW}
                height={Math.max(2, profH)}
                rx={4}
                fill={d.netProfit >= 0 ? '#C5A04A' : '#9E3A3A'}
              />
              <text x={cx} y={height - 10} textAnchor="middle" className="fill-[#5C5852] text-[10px]">
                {d.label}
              </text>
            </g>
          );
        })}
      </svg>

      {hoverIdx !== null && data[hoverIdx] && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] px-3 py-2 text-xs">
          <span className="font-semibold text-[#172438]">{data[hoverIdx].label}</span>
          <div className="flex flex-wrap gap-3 tabular-nums">
            <span className="text-[#252525]">Revenue: <strong>{formatINR(data[hoverIdx].totalRevenue)}</strong></span>
            <span className="text-[#9E3A3A]">Expenses: <strong>{formatINR(data[hoverIdx].expenses)}</strong></span>
            <span className={data[hoverIdx].netProfit >= 0 ? 'text-[#1E6B43]' : 'text-[#9E3A3A]'}>
              Net Profit: <strong>{formatINR(data[hoverIdx].netProfit)}</strong>
            </span>
            <span className="text-[#8B6B1E]">Bookings: <strong>{data[hoverIdx].bookingsCount}</strong></span>
          </div>
        </div>
      )}
    </div>
  );
};

export const VenueVsHomestayChart: React.FC<{
  venueRevenue: number;
  homestayRevenue: number;
  venueBookingsCount: number;
  homestayBookingsCount: number;
}> = ({ venueRevenue, homestayRevenue, venueBookingsCount, homestayBookingsCount }) => {
  const total = venueRevenue + homestayRevenue;
  const venuePct = total > 0 ? Math.round((venueRevenue / total) * 1000) / 10 : 0;
  const homestayPct = total > 0 ? Math.round((homestayRevenue / total) * 1000) / 10 : 0;

  const r = 48;
  const c = 2 * Math.PI * r;
  const venueArc = total > 0 ? (venueRevenue / total) * c : 0;

  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row">
      <div className="relative flex h-36 w-36 shrink-0 items-center justify-center">
        <svg viewBox="0 0 120 120" className="h-36 w-36 -rotate-90">
          <circle cx="60" cy="60" r={r} fill="none" stroke="#EDE6D8" strokeWidth="14" />
          {total > 0 && (
            <>
              <circle
                cx="60"
                cy="60"
                r={r}
                fill="none"
                stroke="#172438"
                strokeWidth="14"
                strokeDasharray={`${c} ${c}`}
              />
              <circle
                cx="60"
                cy="60"
                r={r}
                fill="none"
                stroke="#C5A04A"
                strokeWidth="14"
                strokeDasharray={`${venueArc} ${c}`}
              />
            </>
          )}
        </svg>
        <div className="absolute text-center">
          <div className="text-[10px] font-medium uppercase text-[#7A7467]">Total</div>
          <div className="text-xs font-bold text-[#252525] tabular-nums">{formatINR(total)}</div>
        </div>
      </div>

      <div className="w-full flex-1 space-y-3">
        <div className="rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-2 font-medium text-[#252525]">
              <span className="h-2.5 w-2.5 rounded-full bg-[#C5A04A]" />
              Venue Operations ({venueBookingsCount})
            </span>
            <span className="font-semibold text-[#8B6B1E] tabular-nums">{venuePct}%</span>
          </div>
          <div className="mt-1 text-sm font-bold text-[#252525] tabular-nums">{formatINR(venueRevenue)}</div>
        </div>

        <div className="rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-2 font-medium text-[#252525]">
              <span className="h-2.5 w-2.5 rounded-full bg-[#172438]" />
              Homestay Operations ({homestayBookingsCount})
            </span>
            <span className="font-semibold text-[#172438] tabular-nums">{homestayPct}%</span>
          </div>
          <div className="mt-1 text-sm font-bold text-[#252525] tabular-nums">{formatINR(homestayRevenue)}</div>
        </div>
      </div>
    </div>
  );
};

export const OccupancyTrendChart: React.FC<{
  data: Array<{ date: string; label: string; homestayOccupancyPct: number; venueOccupancyPct: number }>;
}> = ({ data }) => {
  if (!data.length) {
    return <div className="flex h-44 items-center justify-center text-xs text-[#7A7467]">No occupancy data</div>;
  }

  const width = 540;
  const height = 180;
  const padL = 36;
  const padR = 12;
  const padT = 14;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const pointsHomestay = data
    .map((d, i) => {
      const x = padL + (i / Math.max(1, data.length - 1)) * innerW;
      const y = padT + innerH * (1 - d.homestayOccupancyPct / 100);
      return `${x},${y}`;
    })
    .join(' ');

  const pointsVenue = data
    .map((d, i) => {
      const x = padL + (i / Math.max(1, data.length - 1)) * innerW;
      const y = padT + innerH * (1 - d.venueOccupancyPct / 100);
      return `${x},${y}`;
    })
    .join(' ');

  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full overflow-visible">
        {[0, 50, 100].map((pct) => {
          const y = padT + innerH * (1 - pct / 100);
          return (
            <g key={pct}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#E5DEC9" strokeDasharray="3 3" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="fill-[#7A7467] text-[9px] tabular-nums">
                {pct}%
              </text>
            </g>
          );
        })}

        <polyline fill="none" stroke="#172438" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" points={pointsHomestay} />
        <polyline fill="none" stroke="#C5A04A" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" points={pointsVenue} />

        {data.map((d, i) => {
          const x = padL + (i / Math.max(1, data.length - 1)) * innerW;
          const yh = padT + innerH * (1 - d.homestayOccupancyPct / 100);
          const yv = padT + innerH * (1 - d.venueOccupancyPct / 100);
          return (
            <g key={d.date}>
              <circle cx={x} cy={yh} r={3} fill="#172438" />
              <circle cx={x} cy={yv} r={3} fill="#C5A04A" />
              {i % 2 === 0 && (
                <text x={x} y={height - 8} textAnchor="middle" className="fill-[#7A7467] text-[9px]">
                  {d.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="mt-2 flex items-center gap-4 text-xs text-[#5C5852]">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#C5A04A]" /> Venue Slots %
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#172438]" /> Homestay Rooms %
        </span>
      </div>
    </div>
  );
};
