import React, { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import {
  ALL_PERMISSIONS,
  AuthUser,
  PermissionKey,
  SystemSettings,
  USER_ROLE_LABELS,
  UserRole,
} from '@shared/types';
import { apiFetch } from '../lib/api';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { showError } from '../components/Toaster';

const WEEKDAYS = [
  { day: 0, label: 'Sun' },
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
];

export const SettingsPage: React.FC<{
  user: AuthUser;
  onSettingsUpdated: (s: SystemSettings) => void;
}> = ({ user, onSettingsUpdated }) => {
  const [settings, setSettings] = useState<SystemSettings | null>(null);
  const [msg, setMsg] = useState('');
  const [busySection, setBusySection] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ settings: SystemSettings }>('/api/settings').then((res) => setSettings(res.settings));
  }, []);

  async function saveSection(section: keyof SystemSettings, payload: unknown) {
    setBusySection(section);
    setMsg('');
    try {
      const res = await apiFetch<{ settings: SystemSettings }>(`/api/settings/${section}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setSettings(res.settings);
      onSettingsUpdated(res.settings);
      setMsg('Settings saved.');
    } catch (err: unknown) {
      showError(err, 'Failed to save settings');
    } finally {
      setBusySection(null);
    }
  }

  if (!settings) {
    return <div className="py-12 text-center text-xs text-[#78746D]">Loading settings...</div>;
  }

  const canEdit = user.permissions.manageSettings;
  const canEditRoles = canEdit && ['SUPER_ADMIN', 'ADMINISTRATOR'].includes(user.role);

  return (
    <div className="space-y-6">
      {msg && (
        <div className="rounded-xl border border-[#BFE2CD] bg-[#EAF5EE] px-4 py-2.5 text-xs font-medium text-[#1E6B43]">
          {msg}
        </div>
      )}

      {/* Business Settings */}
      <section className="card-brand space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-bold text-[#172438]">Business & Currency Settings</h3>
            <p className="text-xs text-[#6B6860]">Displayed across PDF receipts, confirmation invoices, reports, and CRM headers</p>
          </div>
          {canEdit && (
            <button
              disabled={busySection === 'business'}
              onClick={() => saveSection('business', settings.business)}
              className="btn-navy inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
            >
              <Save className="h-3.5 w-3.5 text-[#C5A04A]" /> Save Business Info
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
          <div>
            <label className="mb-1 block font-medium text-[#252525]">Business Name</label>
            <input value={settings.business.businessName} onChange={(e) => setSettings({ ...settings, business: { ...settings.business, businessName: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
          </div>
          <div>
            <label className="mb-1 block font-medium text-[#252525]">Phone</label>
            <input value={settings.business.phone} onChange={(e) => setSettings({ ...settings, business: { ...settings.business, phone: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
          </div>
          <div>
            <label className="mb-1 block font-medium text-[#252525]">Email</label>
            <input value={settings.business.email} onChange={(e) => setSettings({ ...settings, business: { ...settings.business, email: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block font-medium text-[#252525]">Address</label>
            <input value={settings.business.address} onChange={(e) => setSettings({ ...settings, business: { ...settings.business, address: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
          </div>
          <div>
            <label className="mb-1 block font-medium text-[#252525]">GSTIN (Optional)</label>
            <input value={settings.business.gstNumber} onChange={(e) => setSettings({ ...settings, business: { ...settings.business, gstNumber: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
          </div>
        </div>
      </section>

      {/* Venue Slot Timings */}
      <section className="card-brand space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-bold text-[#172438]">Venue Half-Day & Full-Day Slot Timings</h3>
            <p className="text-xs text-[#6B6860]">Configure start and end times for Morning, Evening, and Full-Day slots</p>
          </div>
          {canEdit && (
            <button
              disabled={busySection === 'venueSlots'}
              onClick={() => saveSection('venueSlots', settings.venueSlots)}
              className="btn-navy inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
            >
              <Save className="h-3.5 w-3.5 text-[#C5A04A]" /> Save Slot Timings
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-6 text-xs">
          <div>
            <label className="mb-1 block font-medium text-[#252525]">Morning Start</label>
            <input type="time" value={settings.venueSlots.morningStart} onChange={(e) => setSettings({ ...settings, venueSlots: { ...settings.venueSlots, morningStart: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-2" />
          </div>
          <div>
            <label className="mb-1 block font-medium text-[#252525]">Morning End</label>
            <input type="time" value={settings.venueSlots.morningEnd} onChange={(e) => setSettings({ ...settings, venueSlots: { ...settings.venueSlots, morningEnd: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-2" />
          </div>
          <div>
            <label className="mb-1 block font-medium text-[#252525]">Evening Start</label>
            <input type="time" value={settings.venueSlots.eveningStart} onChange={(e) => setSettings({ ...settings, venueSlots: { ...settings.venueSlots, eveningStart: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-2" />
          </div>
          <div>
            <label className="mb-1 block font-medium text-[#252525]">Evening End</label>
            <input type="time" value={settings.venueSlots.eveningEnd} onChange={(e) => setSettings({ ...settings, venueSlots: { ...settings.venueSlots, eveningEnd: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-2" />
          </div>
          <div>
            <label className="mb-1 block font-medium text-[#252525]">Full Day Start</label>
            <input type="time" value={settings.venueSlots.fullDayStart} onChange={(e) => setSettings({ ...settings, venueSlots: { ...settings.venueSlots, fullDayStart: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-2" />
          </div>
          <div>
            <label className="mb-1 block font-medium text-[#252525]">Full Day End</label>
            <input type="time" value={settings.venueSlots.fullDayEnd} onChange={(e) => setSettings({ ...settings, venueSlots: { ...settings.venueSlots, fullDayEnd: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-2" />
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs text-[#252525]">
          <input
            type="checkbox"
            checked={settings.venueSlots.releaseNoShowSlot}
            onChange={(e) => setSettings({ ...settings, venueSlots: { ...settings.venueSlots, releaseNoShowSlot: e.target.checked } })}
            className="accent-[#C5A04A]"
          />
          Release venue slot availability automatically when booking is marked as No-Show
        </label>
      </section>

      {/* Homestay Policies & Booking Prefixes */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card-brand space-y-4 p-4 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-base font-bold text-[#172438]">Homestay Turnover & Pricing Policy</h3>
            {canEdit && (
              <button
                disabled={busySection === 'homestayPolicy'}
                onClick={() => saveSection('homestayPolicy', settings.homestayPolicy)}
                className="btn-navy inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
              >
                <Save className="h-3.5 w-3.5 text-[#C5A04A]" /> Save Policy
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="mb-1 block font-medium text-[#252525]">Default Check-in</label>
              <input type="time" value={settings.homestayPolicy.defaultCheckInTime} onChange={(e) => setSettings({ ...settings, homestayPolicy: { ...settings.homestayPolicy, defaultCheckInTime: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
            </div>
            <div>
              <label className="mb-1 block font-medium text-[#252525]">Default Check-out</label>
              <input type="time" value={settings.homestayPolicy.defaultCheckOutTime} onChange={(e) => setSettings({ ...settings, homestayPolicy: { ...settings.homestayPolicy, defaultCheckOutTime: e.target.value } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-[#252525]">
            <input
              type="checkbox"
              checked={settings.homestayPolicy.allowSameDayTurnover}
              onChange={(e) => setSettings({ ...settings, homestayPolicy: { ...settings.homestayPolicy, allowSameDayTurnover: e.target.checked } })}
              className="accent-[#C5A04A]"
            />
            Allow new guest check-in on previous guest's check-out date (same-day turnover)
          </label>
          <div className="text-xs">
            <div className="mb-1.5 font-medium text-[#252525]">Weekend Pricing Days</div>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((w) => {
                const active = settings.homestayPolicy.weekendDays.includes(w.day);
                return (
                  <button
                    key={w.day}
                    type="button"
                    onClick={() => {
                      const next = active
                        ? settings.homestayPolicy.weekendDays.filter((d) => d !== w.day)
                        : [...settings.homestayPolicy.weekendDays, w.day];
                      setSettings({ ...settings, homestayPolicy: { ...settings.homestayPolicy, weekendDays: next } });
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      active ? 'border-[#C5A04A] bg-[#F7F1E1] text-[#8B6B1E]' : 'border-[#D8CFBC] bg-white text-[#6B6860] hover:bg-[#FAF8F2]'
                    }`}
                  >
                    {w.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="card-brand space-y-4 p-4 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-base font-bold text-[#172438]">Document & ID Prefixes</h3>
            {canEdit && (
              <button
                disabled={busySection === 'bookingPrefixes'}
                onClick={() => saveSection('bookingPrefixes', settings.bookingPrefixes)}
                className="btn-navy inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
              >
                <Save className="h-3.5 w-3.5 text-[#C5A04A]" /> Save Prefixes
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="mb-1 block font-medium text-[#252525]">Venue Prefix (VEN-2026-001)</label>
              <input value={settings.bookingPrefixes.venue} onChange={(e) => setSettings({ ...settings, bookingPrefixes: { ...settings.bookingPrefixes, venue: e.target.value.toUpperCase() } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
            </div>
            <div>
              <label className="mb-1 block font-medium text-[#252525]">Homestay Prefix (HMS-2026-001)</label>
              <input value={settings.bookingPrefixes.homestay} onChange={(e) => setSettings({ ...settings, bookingPrefixes: { ...settings.bookingPrefixes, homestay: e.target.value.toUpperCase() } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
            </div>
            <div>
              <label className="mb-1 block font-medium text-[#252525]">Receipt Prefix</label>
              <input value={settings.bookingPrefixes.receipt} onChange={(e) => setSettings({ ...settings, bookingPrefixes: { ...settings.bookingPrefixes, receipt: e.target.value.toUpperCase() } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
            </div>
            <div>
              <label className="mb-1 block font-medium text-[#252525]">Expense Prefix</label>
              <input value={settings.bookingPrefixes.expense} onChange={(e) => setSettings({ ...settings, bookingPrefixes: { ...settings.bookingPrefixes, expense: e.target.value.toUpperCase() } })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2" />
            </div>
          </div>
        </div>
      </section>

      {/* No-show policy and GST */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card-brand space-y-4 p-4 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-[#172438]">No-Show Charges</h3>
              <p className="text-xs text-[#6B6860]">What a guest owes when they do not arrive. Applies from the next no-show.</p>
            </div>
            {canEdit && (
              <button
                disabled={busySection === 'noShowPolicy'}
                onClick={() => saveSection('noShowPolicy', settings.noShowPolicy)}
                className="btn-navy inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
              >
                <Save className="h-3.5 w-3.5 text-[#C5A04A]" /> Save
              </button>
            )}
          </div>
          <select
            aria-label="No-show charge"
            value={settings.noShowPolicy.charge}
            onChange={(e) =>
              setSettings({
                ...settings,
                noShowPolicy: { ...settings.noShowPolicy, charge: e.target.value as SystemSettings['noShowPolicy']['charge'] },
              })
            }
            className="w-full rounded-lg border px-3 py-2 text-xs"
          >
            <option value="ADVANCE_ONLY">Keep only what they already paid</option>
            <option value="FULL_AMOUNT">Charge the full booking amount</option>
            <option value="FIXED_FEE">Charge a fixed fee</option>
          </select>
          {settings.noShowPolicy.charge === 'FIXED_FEE' && (
            <label className="block text-xs font-medium text-[#252525]">
              <span className="mb-1 block">Fixed fee (₹)</span>
              <input
                type="number"
                min={0}
                value={settings.noShowPolicy.fixedFee}
                onChange={(e) =>
                  setSettings({ ...settings, noShowPolicy: { ...settings.noShowPolicy, fixedFee: Number(e.target.value) } })
                }
                className="w-full rounded-lg border px-3 py-2"
              />
            </label>
          )}
        </div>

        <div className="card-brand space-y-4 p-4 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-[#172438]">GST on Invoices</h3>
              <p className="text-xs text-[#6B6860]">
                Prices are treated as GST-inclusive. New bookings store these rates and PDFs show the CGST and SGST split.
                Confirm the rates with your accountant.
              </p>
            </div>
            {canEdit && (
              <button
                disabled={busySection === 'tax'}
                onClick={() => saveSection('tax', settings.tax)}
                className="btn-navy inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
              >
                <Save className="h-3.5 w-3.5 text-[#C5A04A]" /> Save
              </button>
            )}
          </div>
          <label className="flex items-center gap-2 text-xs text-[#252525]">
            <input
              type="checkbox"
              checked={settings.tax.enabled}
              onChange={(e) => setSettings({ ...settings, tax: { ...settings.tax, enabled: e.target.checked } })}
              className="accent-[#C5A04A]"
            />
            Show GST on new bookings
          </label>
          {settings.tax.enabled && (
            <div className="grid grid-cols-2 gap-3 text-xs">
              {(
                [
                  ['venueRatePct', 'Venue rate (%)'],
                  ['homestayRatePct', 'Homestay rate (%)'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="block font-medium text-[#252525]">
                  <span className="mb-1 block">{label}</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    value={settings.tax[key]}
                    onChange={(e) => setSettings({ ...settings, tax: { ...settings.tax, [key]: Number(e.target.value) } })}
                    className="w-full rounded-lg border px-3 py-2"
                  />
                </label>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Configurable Role Permissions Matrix */}
      <section className="card-brand space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-bold text-[#172438]">Configurable Role-Based Access Control (RBAC)</h3>
            <p className="text-xs text-[#6B6860]">Control module access and sensitive financial/customer data visibility per role</p>
          </div>
          {canEditRoles && (
            <button
              disabled={busySection === 'rolePermissions'}
              onClick={() => saveSection('rolePermissions', settings.rolePermissions)}
              className="btn-gold inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
            >
              <Save className="h-3.5 w-3.5" /> Save Permissions Matrix
            </button>
          )}
        </div>
        <ResponsiveTable className="rounded-xl border border-[#E5DEC9]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#C5A04A]/40 bg-[#172438] text-[#FAF8F2]">
              <tr>
                <th className="px-4 py-3 font-semibold">Permission</th>
                {(['SUPER_ADMIN', 'ADMINISTRATOR', 'BOOKING_MANAGER', 'ACCOUNTS_MANAGER', 'STAFF'] as UserRole[]).map((role) => (
                  <th key={role} className="px-3 py-3 text-center font-semibold">{USER_ROLE_LABELS[role]}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFE9DA]">
              {ALL_PERMISSIONS.map((perm) => (
                <tr key={perm.key} className="hover:bg-[#FAF8F2]">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-[#172438]">{perm.label}</div>
                    <div className="text-[11px] text-[#78746D]">{perm.description}</div>
                  </td>
                  {(['SUPER_ADMIN', 'ADMINISTRATOR', 'BOOKING_MANAGER', 'ACCOUNTS_MANAGER', 'STAFF'] as UserRole[]).map((role) => {
                    const checked = settings.rolePermissions[role]?.[perm.key] ?? false;
                    const locked = role === 'SUPER_ADMIN' || !canEditRoles;
                    return (
                      <td key={role} className="px-3 py-2.5 text-center">
                        <input
                          type="checkbox"
                          disabled={locked}
                          checked={checked}
                          onChange={(e) => {
                            const updatedRole = {
                              ...settings.rolePermissions[role],
                              [perm.key]: e.target.checked,
                            };
                            setSettings({
                              ...settings,
                              rolePermissions: {
                                ...settings.rolePermissions,
                                [role]: updatedRole,
                              },
                            });
                          }}
                          className="h-4 w-4 accent-[#C5A04A]"
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </ResponsiveTable>
      </section>
    </div>
  );
};
