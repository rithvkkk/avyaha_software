import React, { useEffect, useState } from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { AuthUser, REPORT_EXTRA_PERMISSION, ReportType } from '@shared/types';
import { apiFetch, downloadFileFromApi } from '../lib/api';
import { addDaysLocalYmd, formatINR, todayLocalYmd } from '../lib/format';
import { ResponsiveTable } from '../components/ResponsiveTable';

interface ReportPayload {
  reportType: ReportType;
  title: string;
  subtitle: string;
  generatedAt: string;
  summary: Array<{ label: string; value: string }>;
  columns: Array<{ key: string; label: string; align?: 'left' | 'right'; isCurrency?: boolean }>;
  rows: Array<Record<string, string | number>>;
}

const REPORT_CATALOG: Array<{ id: ReportType; label: string; group: 'Bookings' | 'Utilisation & Rooms' | 'Financial' }> = [
  { id: 'daily_bookings', label: 'Daily Bookings', group: 'Bookings' },
  { id: 'weekly_bookings', label: 'Weekly Bookings', group: 'Bookings' },
  { id: 'monthly_bookings', label: 'Monthly Bookings', group: 'Bookings' },
  { id: 'cancelled_bookings', label: 'Cancelled Bookings', group: 'Bookings' },
  { id: 'venue_half_vs_full', label: 'Full-Day vs Half-Day Utilisation', group: 'Utilisation & Rooms' },
  { id: 'venue_morning_vs_evening', label: 'Morning vs Evening Utilisation', group: 'Utilisation & Rooms' },
  { id: 'homestay_occupancy', label: 'Homestay Occupancy', group: 'Utilisation & Rooms' },
  { id: 'room_wise_revenue', label: 'Room-wise Revenue', group: 'Utilisation & Rooms' },
  { id: 'property_wise_revenue', label: 'Property-wise Revenue', group: 'Utilisation & Rooms' },
  { id: 'customer_booking_history', label: 'Customer Booking History', group: 'Financial' },
  { id: 'outstanding_payments', label: 'Outstanding Payments', group: 'Financial' },
  { id: 'payment_collection_history', label: 'Payment Collection History', group: 'Financial' },
  { id: 'expenses', label: 'Expenses', group: 'Financial' },
  { id: 'net_profit', label: 'Net Profit', group: 'Financial' },
];

export const ReportsPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const today = todayLocalYmd();
  const [selectedReport, setSelectedReport] = useState<ReportType>('monthly_bookings');
  const [startDate, setStartDate] = useState(`${today.slice(0, 7)}-01`);
  const [endDate, setEndDate] = useState(today);
  const [propertyId, setPropertyId] = useState('');
  const [venueId, setVenueId] = useState('');
  const [properties, setProperties] = useState<Array<{ id: string; name: string }>>([]);
  const [venues, setVenues] = useState<Array<{ id: string; name: string }>>([]);
  const [report, setReport] = useState<ReportPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const catalog = REPORT_CATALOG.filter((r) => {
    const extra = REPORT_EXTRA_PERMISSION[r.id];
    return !extra || user.permissions[extra];
  });

  useEffect(() => {
    Promise.all([
      apiFetch<{ properties: Array<{ id: string; name: string }> }>('/api/homestay/properties'),
      apiFetch<{ venues: Array<{ id: string; name: string }> }>('/api/venues'),
    ]).then(([p, v]) => {
      setProperties(p.properties);
      setVenues(v.venues);
    });
  }, []);

  function applyReportDatePreset(id: ReportType) {
    setSelectedReport(id);
    if (id === 'daily_bookings') {
      setStartDate(today);
      setEndDate(today);
    } else if (id === 'weekly_bookings') {
      setStartDate(addDaysLocalYmd(today, -6));
      setEndDate(today);
    } else if (id === 'monthly_bookings') {
      const ym = today.slice(0, 7);
      const [y, m] = ym.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      setStartDate(`${ym}-01`);
      setEndDate(`${ym}-${String(lastDay).padStart(2, '0')}`);
    }
  }

  async function loadReport() {
    if (!startDate || !endDate) return;
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams({ startDate, endDate });
      if (propertyId) q.set('propertyId', propertyId);
      if (venueId) q.set('venueId', venueId);
      const res = await apiFetch<{ report: ReportPayload }>(
        `/api/analytics/reports/${selectedReport}?${q.toString()}`
      );
      setReport(res.report);
    } catch (err) {
      setReport(null);
      setError(err instanceof Error ? err.message : 'Failed to load the report');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadReport();
  }, [selectedReport, startDate, endDate, propertyId, venueId]);

  function exportReport(format: 'pdf' | 'xlsx') {
    const q = new URLSearchParams({ startDate, endDate, format });
    if (propertyId) q.set('propertyId', propertyId);
    if (venueId) q.set('venueId', venueId);
    downloadFileFromApi(
      `/api/analytics/reports/${selectedReport}/export?${q.toString()}`,
      `${selectedReport}-${startDate}.${format}`
    );
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-4">
      {/* Left: 14 Reports Selector */}
      <label className="card-brand block p-4 text-xs font-semibold text-[#172438] lg:hidden">
        <span className="mb-1.5 block">Report</span>
        <select
          value={selectedReport}
          onChange={(e) => applyReportDatePreset(e.target.value as ReportType)}
          className="w-full rounded-lg border px-3 py-2"
        >
          {catalog.map((r) => (
            <option key={r.id} value={r.id}>{r.label}</option>
          ))}
        </select>
      </label>
      <div className="card-brand hidden space-y-4 p-4 lg:block">
        <h3 className="font-display text-base font-bold text-[#172438]">Report Catalog ({catalog.length})</h3>
        {(['Bookings', 'Utilisation & Rooms', 'Financial'] as const).map((group) => (
          <div key={group}>
            <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-[#967730]">
              {group}
            </div>
            <div className="space-y-1">
              {catalog.filter((r) => r.group === group).map((r) => (
                <button
                  key={r.id}
                  onClick={() => applyReportDatePreset(r.id)}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-medium transition ${
                    selectedReport === r.id
                      ? 'bg-[#172438] text-[#C5A04A] border border-[#C5A04A]/50 shadow-xs'
                      : 'text-[#252525] hover:bg-[#FAF8F2]'
                  }`}
                >
                  <span>{r.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Right: Filter Bar + Preview + PDF/Excel Download */}
      <div className="space-y-4 lg:col-span-3">
        <div className="card-brand flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-1.5" />
            <span className="text-[#78746D]">to</span>
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-1.5" />
            <select value={venueId} onChange={(e) => setVenueId(e.target.value)} className="rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-1.5">
              <option value="">All Venues</option>
              {venues.map((v) => (
                <option key={v.id} value={v.id}>{v.name}</option>
              ))}
            </select>
            <select value={propertyId} onChange={(e) => setPropertyId(e.target.value)} className="rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-1.5">
              <option value="">All Properties</option>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>

          {user.permissions.exportReports && (
            <div className="flex items-center gap-2">
              <button
                onClick={() => exportReport('pdf')}
                className="btn-navy inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
              >
                <FileText className="h-3.5 w-3.5 text-[#C5A04A]" /> Download PDF
              </button>
              <button
                onClick={() => exportReport('xlsx')}
                className="btn-gold inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" /> Download Excel
              </button>
            </div>
          )}
        </div>

        {error && (
          <div className="rounded-xl border border-[#E8C1C1] bg-[#FBECEC] px-4 py-3 text-xs font-medium text-[#9E3A3A]">{error}</div>
        )}

        {report && (
          <div className="card-brand space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-lg font-bold text-[#172438]">{report.title}</h3>
                <p className="text-xs text-[#6B6860]">{report.subtitle}</p>
              </div>
              {loading && <span className="text-xs text-[#967730]">Refreshing...</span>}
            </div>

            {report.summary.length > 0 && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {report.summary.map((s) => (
                  <div key={s.label} className="rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
                    <div className="text-[11px] text-[#6B6860]">{s.label}</div>
                    <div className="mt-0.5 text-sm font-bold text-[#172438] tabular-nums">{s.value}</div>
                  </div>
                ))}
              </div>
            )}

            <ResponsiveTable className="rounded-xl border border-[#E5DEC9]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#C5A04A]/40 bg-[#172438] text-[#FAF8F2]">
                  <tr>
                    {report.columns.map((col) => (
                      <th key={col.key} className={`px-3 py-2.5 font-semibold ${col.align === 'right' ? 'text-right' : ''}`}>
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE9DA]">
                  {report.rows.length === 0 ? (
                    <tr>
                      <td colSpan={report.columns.length} className="px-4 py-10 text-center text-[#78746D]">
                        No records match this report criteria.
                      </td>
                    </tr>
                  ) : (
                    report.rows.map((row, i) => (
                      <tr key={i} className="hover:bg-[#FAF8F2]">
                        {report.columns.map((col) => {
                          const raw = row[col.key];
                          const display =
                            col.isCurrency && typeof raw === 'number' ? formatINR(raw, true) : String(raw ?? '');
                          return (
                            <td
                              key={col.key}
                              className={`px-3 py-2.5 ${col.align === 'right' ? 'text-right tabular-nums font-medium text-[#172438]' : ''}`}
                            >
                              {display}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </ResponsiveTable>
          </div>
        )}
      </div>
    </div>
  );
};
