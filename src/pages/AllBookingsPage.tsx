import React, { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { AuthUser } from '@shared/types';
import { useDebounced } from '../lib/hooks';
import { apiFetch } from '../lib/api';
import {
  bookingStatusBadgeClass,
  formatDateDisplay,
  formatEnumLabel,
  formatINR,
  paymentStatusBadgeClass,
} from '../lib/format';
import { EmptyText } from '../components/EmptyText';
import { HomestayBookingDetailModal, VenueBookingDetailModal } from '../components/BookingModals';
import { ResponsiveTable } from '../components/ResponsiveTable';

interface CombinedBooking {
  id: string;
  bookingCode: string;
  category: 'VENUE' | 'HOMESTAY';
  assetName: string;
  title: string;
  customerName: string;
  phone: string;
  primaryDate: string;
  endDate: string;
  slotOrNights: string;
  bookingStatus: string;
  paymentStatus: string;
  effectiveRevenue: number;
  netPaid: number;
  balanceDue: number;
}

export const AllBookingsPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [bookings, setBookings] = useState<CombinedBooking[]>([]);
  const [category, setCategory] = useState('ALL');
  const [status, setStatus] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search);
  const [selectedVenueId, setSelectedVenueId] = useState<string | null>(null);
  const [selectedHomestayId, setSelectedHomestayId] = useState<string | null>(null);

  async function load() {
    const q = new URLSearchParams({ category, status, paymentStatus, search: debouncedSearch });
    const res = await apiFetch<{ bookings: CombinedBooking[] }>(`/api/bookings?${q.toString()}`);
    setBookings(res.bookings);
  }

  useEffect(() => {
    load();
  }, [category, status, paymentStatus, debouncedSearch]);

  return (
    <div className="space-y-4">
      <div className="card-brand flex flex-wrap items-center gap-3 p-4">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#9A8F7A]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search booking ID, customer, mobile, venue, property..."
            className="w-full rounded-lg border py-2 pr-3 pl-9 text-xs"
          />
        </div>
        <select value={category} onChange={(e) => setCategory(e.target.value)} className="rounded-lg border px-3 py-2 text-xs">
          <option value="ALL">All Categories</option>
          <option value="VENUE">Venue Bookings</option>
          <option value="HOMESTAY">Homestay Bookings</option>
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-lg border px-3 py-2 text-xs">
          <option value="">All Booking Statuses</option>
          <option value="CONFIRMED">Confirmed</option>
          <option value="UPCOMING">Upcoming</option>
          <option value="CHECKED_IN">Checked In</option>
          <option value="CHECKED_OUT">Checked Out</option>
          <option value="COMPLETED">Completed</option>
          <option value="CANCELLED">Cancelled</option>
          <option value="NO_SHOW">No Show</option>
        </select>
        <select value={paymentStatus} onChange={(e) => setPaymentStatus(e.target.value)} className="rounded-lg border px-3 py-2 text-xs">
          <option value="">All Payment Statuses</option>
          <option value="UNPAID">Unpaid</option>
          <option value="PARTIALLY_PAID">Partially Paid</option>
          <option value="FULLY_PAID">Fully Paid</option>
          <option value="REFUND_DUE">Refund Due</option>
          <option value="REFUNDED">Refunded</option>
        </select>
      </div>

      <div className="card-brand overflow-hidden">
        <ResponsiveTable>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#E5DEC9] bg-[#EDE6D8]/70 text-[#172438]">
              <tr>
                <th className="px-4 py-3 font-semibold">Booking ID</th>
                <th className="px-4 py-3 font-semibold">Module</th>
                <th className="px-4 py-3 font-semibold">Customer</th>
                <th className="px-4 py-3 font-semibold">Venue / Property</th>
                <th className="px-4 py-3 font-semibold">Dates &amp; Slot</th>
                <th className="px-4 py-3 font-semibold">Statuses</th>
                <th className="px-4 py-3 font-semibold text-right">Amount</th>
                <th className="px-4 py-3 font-semibold text-right">Paid</th>
                <th className="px-4 py-3 font-semibold text-right">Balance</th>
                <th className="px-4 py-3 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFE9D8]">
              {bookings.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-[#7A7467]">
                    <EmptyText>No bookings match the current filters.</EmptyText>
                  </td>
                </tr>
              ) : (
                bookings.map((b) => (
                  <tr key={`${b.category}-${b.id}`} className="hover:bg-[#FAF8F2]">
                    <td className="px-4 py-3 font-bold text-[#172438]">{b.bookingCode}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${b.category === 'VENUE' ? 'border-[#DFC78B] bg-[#F7F1E1] text-[#8B6B1E]' : 'border-[#C6D0DF] bg-[#EEF2F7] text-[#172438]'}`}>
                        {b.category === 'VENUE' ? 'Venue' : 'Homestay'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[#252525]">{b.customerName}</div>
                      <div className="text-[11px] text-[#7A7467]">{b.phone}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-[#252525]">{b.assetName}</div>
                      <div className="text-[11px] text-[#7A7467]">{b.title}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div>
                        {formatDateDisplay(b.primaryDate)}
                        {b.endDate !== b.primaryDate ? ` → ${formatDateDisplay(b.endDate)}` : ''}
                      </div>
                      <div className="text-[11px] text-[#7A7467]">{b.slotOrNights}</div>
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
                    <td className="px-4 py-3 text-right font-semibold tabular-nums">{formatINR(b.effectiveRevenue)}</td>
                    <td className="px-4 py-3 text-right font-medium text-[#1E6B43] tabular-nums">{formatINR(b.netPaid)}</td>
                    <td className="px-4 py-3 text-right font-semibold text-[#9E3A3A] tabular-nums">{formatINR(b.balanceDue)}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() =>
                          b.category === 'VENUE' ? setSelectedVenueId(b.id) : setSelectedHomestayId(b.id)
                        }
                        className="btn-outline rounded-lg px-3 py-1 text-xs"
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </ResponsiveTable>
      </div>

      {selectedVenueId && (
        <VenueBookingDetailModal
          bookingId={selectedVenueId}
          user={user}
          onClose={() => setSelectedVenueId(null)}
          onUpdated={load}
        />
      )}
      {selectedHomestayId && (
        <HomestayBookingDetailModal
          bookingId={selectedHomestayId}
          user={user}
          onClose={() => setSelectedHomestayId(null)}
          onUpdated={load}
        />
      )}
    </div>
  );
};
