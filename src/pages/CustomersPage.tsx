import React, { useEffect, useState } from 'react';
import { Plus, Search, UserCheck, X } from 'lucide-react';
import { AuthUser } from '@shared/types';
import { useDebounced } from '../lib/hooks';
import { apiFetch } from '../lib/api';
import { bookingStatusBadgeClass, formatDateDisplay, formatEnumLabel, formatINR, paymentStatusBadgeClass } from '../lib/format';
import { EmptyText } from '../components/EmptyText';
import { ModalOverlay } from '../components/ModalOverlay';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { showError } from '../components/Toaster';

interface CustomerItem {
  id: string;
  name: string;
  phone: string;
  alternatePhone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  venueBookingsCount: number;
  homestayBookingsCount: number;
  totalBookingsCount: number;
  totalBilled: number;
  totalSpent: number;
  outstandingBalance: number;
}

interface CustomerProfile {
  customer: CustomerItem;
  venueHistory: Array<Record<string, unknown>>;
  homestayHistory: Array<Record<string, unknown>>;
  payments: Array<Record<string, unknown>>;
}

export const CustomersPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [customers, setCustomers] = useState<CustomerItem[]>([]);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search);
  const [selectedProfile, setSelectedProfile] = useState<CustomerProfile | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', alternatePhone: '', email: '', address: '', notes: '' });
  const [msg, setMsg] = useState('');

  async function load() {
    const res = await apiFetch<{ customers: CustomerItem[] }>(
      `/api/customers?search=${encodeURIComponent(debouncedSearch)}`
    );
    setCustomers(res.customers);
  }

  useEffect(() => {
    load();
  }, [debouncedSearch]);

  async function openProfile(id: string) {
    const res = await apiFetch<CustomerProfile>(`/api/customers/${id}`);
    setSelectedProfile(res);
  }

  async function handleSaveCustomer(e: React.FormEvent) {
    e.preventDefault();
    setMsg('');
    try {
      const res = await apiFetch<{ isExisting: boolean }>('/api/customers', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setShowAddModal(false);
      setForm({ name: '', phone: '', alternatePhone: '', email: '', address: '', notes: '' });
      if (res.isExisting) {
        setMsg('Existing customer matched by mobile number and updated without duplication.');
      }
      await load();
    } catch (err: unknown) {
      showError(err, 'Failed to save customer');
    }
  }

  return (
    <div className="space-y-4">
      <div className="card-brand flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#9A8F7A]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search customers by name, mobile, email..."
            className="w-full rounded-lg border py-2 pr-3 pl-9 text-xs"
          />
        </div>
        {user.permissions.manageCustomers && (
          <button
            onClick={() => setShowAddModal(true)}
            className="btn-gold inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs"
          >
            <Plus className="h-3.5 w-3.5" /> Add / Update Customer
          </button>
        )}
      </div>

      {msg && (
        <div className="rounded-xl border border-[#BFE2CD] bg-[#EAF5EE] px-4 py-2.5 text-xs font-medium text-[#1E6B43]">
          {msg}
        </div>
      )}

      <div className="card-brand overflow-hidden">
        <ResponsiveTable>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#E5DEC9] bg-[#EDE6D8]/70 text-[#172438]">
              <tr>
                <th className="px-4 py-3 font-semibold">Customer Name</th>
                <th className="px-4 py-3 font-semibold">Contact Info</th>
                <th className="px-4 py-3 font-semibold text-right">Venue Bookings</th>
                <th className="px-4 py-3 font-semibold text-right">Homestay Stays</th>
                <th className="px-4 py-3 font-semibold text-right">Total Billed</th>
                <th className="px-4 py-3 font-semibold text-right">Total Paid</th>
                <th className="px-4 py-3 font-semibold text-right">Outstanding</th>
                <th className="px-4 py-3 font-semibold text-right">Profile</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFE9D8]">
              {customers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-[#7A7467]">
                    <EmptyText>No customer records yet. Customers are created automatically on booking or manually above.</EmptyText>
                  </td>
                </tr>
              ) : (
                customers.map((c) => (
                  <tr key={c.id} className="hover:bg-[#FAF8F2]">
                    <td className="px-4 py-3 font-semibold text-[#252525]">{c.name}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-[#252525]">{c.phone}</div>
                      {c.email && <div className="text-[11px] text-[#7A7467]">{c.email}</div>}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{c.venueBookingsCount}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{c.homestayBookingsCount}</td>
                    <td className="px-4 py-3 text-right font-medium tabular-nums">{formatINR(c.totalBilled)}</td>
                    <td className="px-4 py-3 text-right font-semibold text-[#1E6B43] tabular-nums">{formatINR(c.totalSpent)}</td>
                    <td className="px-4 py-3 text-right font-semibold text-[#9E3A3A] tabular-nums">{formatINR(c.outstandingBalance)}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => openProfile(c.id)}
                        className="btn-outline rounded-lg px-3 py-1 text-xs"
                      >
                        History
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </ResponsiveTable>
      </div>

      {/* Add/Edit Customer Modal */}
      {showAddModal && (
        <ModalOverlay onClose={() => setShowAddModal(false)}>
          <div className="w-full max-w-md rounded-2xl border border-[#E5DEC9] bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#252525]">Add / Deduplicate Customer</h3>
              <button onClick={() => setShowAddModal(false)} className="rounded-lg p-1 text-[#7A7467]" aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <form onSubmit={handleSaveCustomer} className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Mobile Number *</label>
                <input required type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="Automatically matches existing customers" className="w-full rounded-lg border px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Customer Name *</label>
                <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full rounded-lg border px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Alternate Number</label>
                <input type="tel" value={form.alternatePhone} onChange={(e) => setForm({ ...form, alternatePhone: e.target.value })} className="w-full rounded-lg border px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Email</label>
                <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="w-full rounded-lg border px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Address</label>
                <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="w-full rounded-lg border px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Customer Notes</label>
                <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full rounded-lg border px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowAddModal(false)} className="btn-outline rounded-lg px-4 py-2">Cancel</button>
                <button type="submit" className="btn-gold rounded-lg px-4 py-2">Save Customer</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* Customer Profile Modal */}
      {selectedProfile && (
        <ModalOverlay onClose={() => setSelectedProfile(null)}>
          <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#E5DEC9] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b-2 border-[#C5A04A] bg-[#172438] px-6 py-4 text-white">
              <div className="flex items-center gap-3">
                <UserCheck className="h-5 w-5 text-[#C5A04A]" />
                <div>
                  <h3 className="font-display text-base font-bold">{selectedProfile.customer.name}</h3>
                  <p className="text-xs text-[#DCD4C3]">
                    {selectedProfile.customer.phone} {selectedProfile.customer.email ? `• ${selectedProfile.customer.email}` : ''}
                  </p>
                </div>
              </div>
              <button onClick={() => setSelectedProfile(null)} className="rounded-lg p-1 text-[#DCD4C3] hover:text-white" aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl border border-[#DFD5C0] bg-[#EDE6D8]/60 p-3">
                  <div className="text-[#6B655B]">Total Billed</div>
                  <div className="mt-0.5 text-sm font-bold tabular-nums">{formatINR(selectedProfile.customer.totalBilled)}</div>
                </div>
                <div className="rounded-xl border border-[#BFE2CD] bg-[#EAF5EE] p-3">
                  <div className="text-[#1E6B43]">Total Paid</div>
                  <div className="mt-0.5 text-sm font-bold text-[#1B5E3F] tabular-nums">{formatINR(selectedProfile.customer.totalSpent)}</div>
                </div>
                <div className="rounded-xl border border-[#E8C1C1] bg-[#FBECEC] p-3">
                  <div className="text-[#9E3A3A]">Outstanding</div>
                  <div className="mt-0.5 text-sm font-bold text-[#9E3A3A] tabular-nums">{formatINR(selectedProfile.customer.outstandingBalance)}</div>
                </div>
              </div>

              {selectedProfile.customer.address && (
                <div><strong>Address:</strong> {selectedProfile.customer.address}</div>
              )}
              {selectedProfile.customer.notes && (
                <div><strong>Notes:</strong> {selectedProfile.customer.notes}</div>
              )}

              <div>
                <h4 className="mb-2 font-semibold text-[#172438]">Venue Booking History ({selectedProfile.venueHistory.length})</h4>
                {selectedProfile.venueHistory.length === 0 ? (
                  <p className="text-[#78746D]">No venue bookings.</p>
                ) : (
                  <div className="space-y-2">
                    {selectedProfile.venueHistory.map((vb) => (
                      <div key={String(vb.id)} className="flex items-center justify-between rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
                        <div>
                          <div className="font-semibold text-[#172438]">{String(vb.bookingCode)} • {String(vb.eventName)}</div>
                          <div className="text-[#6B6860]">{String(vb.venueName)} • {formatDateDisplay(String(vb.eventDate))} ({formatEnumLabel(String(vb.slot))})</div>
                        </div>
                        <div className="text-right">
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${bookingStatusBadgeClass(String(vb.bookingStatus))}`}>
                            {formatEnumLabel(String(vb.bookingStatus))}
                          </span>
                          <div className="mt-1 font-bold text-[#252525] tabular-nums">{formatINR(Number(vb.effectiveRevenue))}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h4 className="mb-2 font-semibold text-[#172438]">Homestay Booking History ({selectedProfile.homestayHistory.length})</h4>
                {selectedProfile.homestayHistory.length === 0 ? (
                  <p className="text-[#78746D]">No homestay bookings.</p>
                ) : (
                  <div className="space-y-2">
                    {selectedProfile.homestayHistory.map((hb) => (
                      <div key={String(hb.id)} className="flex items-center justify-between rounded-xl border border-[#E5DEC9] bg-[#FAF8F2] p-3">
                        <div>
                          <div className="font-semibold text-[#172438]">{String(hb.bookingCode)} • {String(hb.propertyName)}</div>
                          <div className="text-[#6B6860]">
                            {formatDateDisplay(String(hb.checkInDate))} → {formatDateDisplay(String(hb.checkOutDate))} ({String(hb.nights)} nights)
                          </div>
                        </div>
                        <div className="text-right">
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${paymentStatusBadgeClass(String(hb.paymentStatus))}`}>
                            {formatEnumLabel(String(hb.paymentStatus))}
                          </span>
                          <div className="mt-1 font-bold text-[#252525] tabular-nums">{formatINR(Number(hb.effectiveRevenue))}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </ModalOverlay>
      )}
    </div>
  );
};
