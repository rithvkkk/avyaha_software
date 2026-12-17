import React, { useEffect, useState } from 'react';
import { History, KeyRound, Plus, Search, Shield, UserPlus, X } from 'lucide-react';
import { AuthUser, USER_ROLE_LABELS, UserRole, MIN_PASSWORD_LENGTH } from '@shared/types';
import { useDebounced } from '../lib/hooks';
import { apiFetch } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { ModalOverlay } from '../components/ModalOverlay';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { showError } from '../components/Toaster';

interface StaffUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

interface ActivityLog {
  id: string;
  actor_name: string;
  actor_role: UserRole;
  action: string;
  entity_type: string;
  entity_code: string | null;
  summary: string;
  created_at: string;
}

export const StaffManagementPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [tab, setTab] = useState<'users' | 'logs'>(user.permissions.manageStaff ? 'users' : 'logs');
  const [users, setUsers] = useState<StaffUser[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [logSearch, setLogSearch] = useState('');
  const debouncedLogSearch = useDebounced(logSearch);
  const [logType, setLogType] = useState('');

  const [showAddModal, setShowAddModal] = useState(false);
  const [newForm, setNewForm] = useState({
    name: '',
    email: '',
    phone: '',
    role: 'BOOKING_MANAGER' as UserRole,
    password: '',
  });
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  // Mirrors the server rule: nobody manages an account with more authority than their own.
  const canAssign = (role: UserRole) =>
    user.role === 'SUPER_ADMIN' || (role !== 'SUPER_ADMIN' && (role !== 'ADMINISTRATOR' || user.role === 'ADMINISTRATOR'));

  async function loadUsers() {
    if (!user.permissions.manageStaff) return;
    const res = await apiFetch<{ users: StaffUser[] }>('/api/staff/users');
    setUsers(res.users);
  }

  async function loadLogs() {
    if (!user.permissions.viewActivityLogs) return;
    const q = new URLSearchParams({ search: debouncedLogSearch, entityType: logType });
    const res = await apiFetch<{ logs: ActivityLog[] }>(`/api/staff/activity-logs?${q.toString()}`);
    setLogs(res.logs);
  }

  useEffect(() => {
    loadUsers();
  }, []);

  useEffect(() => {
    loadLogs();
  }, [debouncedLogSearch, logType]);

  async function createStaff(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/staff/users', {
        method: 'POST',
        body: JSON.stringify(newForm),
      });
      setShowAddModal(false);
      setNewForm({ name: '', email: '', phone: '', role: 'BOOKING_MANAGER', password: '' });
      await Promise.all([loadUsers(), loadLogs()]);
    } catch (err: unknown) {
      showError(err, 'Failed to create staff user');
    }
  }

  async function updateRoleOrStatus(id: string, patch: { role?: UserRole; isActive?: boolean }) {
    try {
      await apiFetch(`/api/staff/users/${id}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      await Promise.all([loadUsers(), loadLogs()]);
    } catch (err: unknown) {
      showError(err, 'Failed to update user');
    }
  }

  async function submitResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetUserId) return;
    try {
      await apiFetch(`/api/staff/users/${resetUserId}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword: resetPassword }),
      });
      setResetUserId(null);
      setResetPassword('');
      await loadLogs();
    } catch (err: unknown) {
      showError(err, 'Password reset failed');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DEC9] pb-3">
        <div className="tab-row flex gap-2">
          {user.permissions.manageStaff && (
            <button
              onClick={() => setTab('users')}
              className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
                tab === 'users'
                  ? 'bg-[#172438] text-[#C5A04A] border border-[#C5A04A]/50 shadow-xs'
                  : 'border border-[#E5DEC9] bg-white text-[#252525] hover:bg-[#FAF8F2]'
              }`}
            >
              <Shield className="h-3.5 w-3.5" /> Staff & Access ({users.length})
            </button>
          )}
          {user.permissions.viewActivityLogs && (
            <button
              onClick={() => setTab('logs')}
              className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
                tab === 'logs'
                  ? 'bg-[#172438] text-[#C5A04A] border border-[#C5A04A]/50 shadow-xs'
                  : 'border border-[#E5DEC9] bg-white text-[#252525] hover:bg-[#FAF8F2]'
              }`}
            >
              <History className="h-3.5 w-3.5" /> Activity Audit Log ({logs.length})
            </button>
          )}
        </div>

        {tab === 'users' && user.permissions.manageStaff && (
          <button
            onClick={() => setShowAddModal(true)}
            className="btn-gold inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
          >
            <UserPlus className="h-3.5 w-3.5" /> Add Staff User
          </button>
        )}
      </div>

      {tab === 'users' && (
        <div className="card-brand overflow-hidden">
          <ResponsiveTable>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#C5A04A]/40 bg-[#172438] text-[#FAF8F2]">
                <tr>
                  <th className="px-4 py-3 font-semibold">Name & Email</th>
                  <th className="px-4 py-3 font-semibold">Phone</th>
                  <th className="px-4 py-3 font-semibold">Role</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Last Login</th>
                  <th className="px-4 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE9DA]">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-[#FAF8F2]">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[#172438]">{u.name}</div>
                      <div className="text-[11px] text-[#6B6860]">{u.email}</div>
                    </td>
                    <td className="px-4 py-3 text-[#6B6860]">{u.phone || '-'}</td>
                    <td className="px-4 py-3">
                      <select
                        disabled={u.id === user.id || !canAssign(u.role)}
                        value={u.role}
                        onChange={(e) => updateRoleOrStatus(u.id, { role: e.target.value as UserRole })}
                        className="rounded-lg border border-[#D8CFBC] bg-white px-2.5 py-1 text-xs font-medium"
                      >
                        {Object.entries(USER_ROLE_LABELS).map(([k, lbl]) => (
                          <option key={k} value={k} disabled={!canAssign(k as UserRole)}>
                            {lbl}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${u.isActive ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]' : 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]'}`}>
                        {u.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-[11px] text-[#6B6860]">
                      {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : 'Never'}
                    </td>
                    <td className="px-4 py-3 text-right space-x-2">
                      <button
                        onClick={() => {
                          setResetUserId(u.id);
                          setResetPassword('');
                        }}
                        className="btn-outline inline-flex items-center gap-1 px-2.5 py-1 text-xs"
                      >
                        <KeyRound className="h-3 w-3 text-[#B59652]" /> Reset Pw
                      </button>
                      {u.id !== user.id && (
                        <button
                          onClick={() => updateRoleOrStatus(u.id, { isActive: !u.isActive })}
                          className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                            u.isActive
                              ? 'border-[#E8C1C1] text-[#9E3A3A] hover:bg-[#FBECEC]'
                              : 'border-[#BFE2CD] text-[#1E6B43] hover:bg-[#EAF5EE]'
                          }`}
                        >
                          {u.isActive ? 'Deactivate' : 'Activate'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResponsiveTable>
        </div>
      )}

      {tab === 'logs' && (
        <div className="space-y-4">
          <div className="card-brand flex flex-wrap gap-3 p-4">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#B59652]" />
              <input
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Search actor, booking code, action summary..."
                className="w-full rounded-lg border border-[#D8CFBC] bg-white py-2 pr-3 pl-9 text-xs"
              />
            </div>
            <select value={logType} onChange={(e) => setLogType(e.target.value)} className="rounded-lg border border-[#D8CFBC] bg-white px-3 py-2 text-xs">
              <option value="">All Entities</option>
              <option value="VENUE_BOOKING">Venue Bookings</option>
              <option value="HOMESTAY_BOOKING">Homestay Bookings</option>
              <option value="PAYMENT">Payments</option>
              <option value="EXPENSE">Expenses</option>
              <option value="PROPERTY">Properties</option>
              <option value="ROOM">Rooms</option>
              <option value="USER">Users</option>
              <option value="SETTINGS">Settings</option>
            </select>
          </div>

          <div className="card-brand overflow-hidden">
            <ResponsiveTable>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#C5A04A]/40 bg-[#172438] text-[#FAF8F2]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Timestamp</th>
                    <th className="px-4 py-3 font-semibold">User</th>
                    <th className="px-4 py-3 font-semibold">Action</th>
                    <th className="px-4 py-3 font-semibold">Entity</th>
                    <th className="px-4 py-3 font-semibold">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE9DA]">
                  {logs.map((l) => (
                    <tr key={l.id} className="hover:bg-[#FAF8F2]">
                      <td className="px-4 py-2.5 text-[11px] text-[#6B6860] whitespace-nowrap">
                        {formatDateTime(l.created_at)}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-[#172438]">{l.actor_name}</div>
                        <div className="text-[10px] text-[#6B6860]">{USER_ROLE_LABELS[l.actor_role] || l.actor_role}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="rounded bg-[#EDE6D8] px-2 py-0.5 text-[10px] font-semibold text-[#172438]">{l.action}</span>
                      </td>
                      <td className="px-4 py-2.5 text-[11px] font-medium text-[#252525]">
                        {l.entity_type} {l.entity_code ? `(${l.entity_code})` : ''}
                      </td>
                      <td className="px-4 py-2.5 text-[#252525]">{l.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ResponsiveTable>
          </div>
        </div>
      )}

      {/* Add User Modal */}
      {showAddModal && (
        <ModalOverlay onClose={() => setShowAddModal(false)}>
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#C5A04A]/40 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#C5A04A]/30 bg-[#172438] px-5 py-4 text-white">
              <h3 className="font-display text-base font-semibold">Create Staff Account</h3>
              <button onClick={() => setShowAddModal(false)} className="rounded-lg p-1 text-[#C5A04A] hover:bg-white/10" aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <form onSubmit={createStaff} className="space-y-3 p-5 text-xs">
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Full Name *</label>
                <input required value={newForm.name} onChange={(e) => setNewForm({ ...newForm, name: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Email *</label>
                <input type="email" required value={newForm.email} onChange={(e) => setNewForm({ ...newForm, email: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Phone</label>
                <input type="tel" value={newForm.phone} onChange={(e) => setNewForm({ ...newForm, phone: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Role *</label>
                <select value={newForm.role} onChange={(e) => setNewForm({ ...newForm, role: e.target.value as UserRole })} className="w-full rounded-lg border border-[#D8CFBC] bg-white px-3 py-2">
                  {Object.entries(USER_ROLE_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k} disabled={!canAssign(k as UserRole)}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-[#252525]">Temporary Password (min 8 characters; they choose their own at first sign-in) *</label>
                <input type="password" required minLength={MIN_PASSWORD_LENGTH} value={newForm.password} onChange={(e) => setNewForm({ ...newForm, password: e.target.value })} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowAddModal(false)} className="btn-outline px-4 py-2">Cancel</button>
                <button type="submit" className="btn-gold px-4 py-2">Create User</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}

      {/* Reset Password Modal */}
      {resetUserId && (
        <ModalOverlay onClose={() => setResetUserId(null)}>
          <div className="w-full max-w-sm overflow-hidden rounded-2xl border border-[#C5A04A]/40 bg-white shadow-2xl">
            <div className="border-b border-[#C5A04A]/30 bg-[#172438] px-5 py-3.5 text-white">
              <h3 className="font-display text-base font-semibold">Reset User Password</h3>
            </div>
            <form onSubmit={submitResetPassword} className="space-y-3 p-5 text-xs">
              <div>
                <label className="mb-1 block font-medium text-[#252525]">New Password (min 8 characters)</label>
                <input type="password" required minLength={MIN_PASSWORD_LENGTH} value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} className="w-full rounded-lg border border-[#D8CFBC] px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setResetUserId(null)} className="btn-outline px-4 py-2">Cancel</button>
                <button type="submit" className="btn-gold px-4 py-2">Reset</button>
              </div>
            </form>
          </div>
        </ModalOverlay>
      )}
    </div>
  );
};
