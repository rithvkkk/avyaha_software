import React, { useState } from 'react';
import {
  Building2,
  CalendarDays,
  ClipboardList,
  CreditCard,
  FileSpreadsheet,
  Home,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Receipt,
  Settings,
  ShieldCheck,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { AuthUser, PermissionKey, USER_ROLE_LABELS } from '@shared/types';
import { ChangePasswordForm } from './ChangePasswordForm';
import { ModalOverlay } from './ModalOverlay';

export type NavSection =
  | 'dashboard'
  | 'venue'
  | 'homestay'
  | 'calendar'
  | 'all-bookings'
  | 'customers'
  | 'payments'
  | 'expenses'
  | 'profitability'
  | 'reports'
  | 'staff'
  | 'settings';

export interface NavItem {
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  requiredPerm?: PermissionKey;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, requiredPerm: 'viewDashboard' },
  { id: 'venue', label: 'Venue Management', icon: Building2 },
  { id: 'homestay', label: 'Homestay Management', icon: Home },
  { id: 'calendar', label: 'Booking Calendar', icon: CalendarDays, requiredPerm: 'viewCalendar' },
  { id: 'all-bookings', label: 'All Bookings', icon: ClipboardList },
  { id: 'customers', label: 'Customers', icon: Users, requiredPerm: 'viewCustomers' },
  { id: 'payments', label: 'Payments', icon: CreditCard, requiredPerm: 'viewPayments' },
  { id: 'expenses', label: 'Expenses', icon: Receipt, requiredPerm: 'viewExpenses' },
  { id: 'profitability', label: 'Profitability Ledger', icon: TrendingUp, requiredPerm: 'viewProfitability' },
  { id: 'reports', label: 'Reports', icon: FileSpreadsheet, requiredPerm: 'viewReports' },
  { id: 'staff', label: 'Staff Management', icon: ShieldCheck, requiredPerm: 'manageStaff' },
  { id: 'settings', label: 'Settings', icon: Settings },
];

// The pages used most while away from a desk; everything else is under "More".
const BOTTOM_TABS: Array<Pick<NavItem, 'id' | 'label' | 'icon'>> = [
  { id: 'dashboard', label: 'Home', icon: LayoutDashboard },
  { id: 'calendar', label: 'Calendar', icon: CalendarDays },
  { id: 'venue', label: 'Venue', icon: Building2 },
  { id: 'homestay', label: 'Homestay', icon: Home },
];

interface LayoutProps {
  user: AuthUser;
  businessName: string;
  activeSection: NavSection;
  onSelectSection: (sec: NavSection) => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export const Layout: React.FC<LayoutProps> = ({
  user,
  businessName,
  activeSection,
  onSelectSection,
  onLogout,
  children,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showPwModal, setShowPwModal] = useState(false);

  const visibleNav = NAV_ITEMS.filter((item) => {
    if (item.id === 'staff') {
      return user.permissions.manageStaff || user.permissions.viewActivityLogs;
    }
    if (item.id === 'settings') {
      return user.permissions.manageSettings || user.role === 'SUPER_ADMIN' || user.role === 'ADMINISTRATOR';
    }
    // These pages list bookings, which need one of these permissions.
    if (item.id === 'venue' || item.id === 'homestay' || item.id === 'all-bookings') {
      const p = user.permissions;
      return p.viewCalendar || p.manageVenueBookings || p.manageHomestayBookings;
    }
    if (!item.requiredPerm) return true;
    return user.permissions[item.requiredPerm] === true;
  });

  const tabs = BOTTOM_TABS.filter((t) => visibleNav.some((n) => n.id === t.id));

  const activeLabel = NAV_ITEMS.find((n) => n.id === activeSection)?.label || 'AVYAHA VENTURES';

  const sidebar = (
    <div className="app-sidebar flex h-full flex-col bg-[#172438] text-[#EDE6D8]">
      {/* Official Brand Crest Header */}
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white p-1 shadow-sm ring-1 ring-[#C5A04A]/40">
            <img
              src="/brand/avyaha-logo.png"
              alt="AVYAHA VENTURES"
              className="h-full w-full object-contain"
            />
          </div>
          <div className="min-w-0">
            <div className="font-display truncate text-sm font-bold tracking-wide text-white">
              {businessName || 'AVYAHA VENTURES'}
            </div>
            <div className="truncate text-[10.5px] font-medium tracking-wider text-[#C5A04A] uppercase">
              Hospitality Division
            </div>
          </div>
        </div>
        <button
          onClick={() => setMobileMenuOpen(false)}
          className="rounded-lg p-1 text-[#C5A04A] hover:bg-white/10 hover:text-white lg:hidden"
          aria-label="Close navigation"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-3.5">
        {visibleNav.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              onClick={() => {
                onSelectSection(item.id);
                setMobileMenuOpen(false);
              }}
              className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-[13px] font-medium transition-all ${
                active
                  ? 'bg-[#C5A04A] text-white font-semibold shadow-[0_4px_14px_rgba(197,160,74,0.35)]'
                  : 'text-[#DCD4C3] hover:bg-white/8 hover:text-white'
              }`}
            >
              <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-white' : 'text-[#C5A04A]'}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Account Footer */}
      <div className="border-t border-white/10 p-3">
        <div className="mb-2.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2.5">
          <div className="truncate text-xs font-semibold text-white">{user.name}</div>
          <div className="truncate text-[11px] text-[#C7C0B1]">{user.email}</div>
          <div className="mt-1.5 inline-flex items-center rounded-full border border-[#C5A04A]/40 bg-[#C5A04A]/15 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#E7CD8B]">
            {USER_ROLE_LABELS[user.role]}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            onClick={() => {
              setShowPwModal(true);
            }}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-[#EDE6D8] hover:bg-white/10 hover:text-white"
          >
            <KeyRound className="h-3.5 w-3.5 text-[#C5A04A]" />
            Password
          </button>
          <button
            onClick={onLogout}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#9E3A3A]/50 bg-[#9E3A3A]/20 px-2.5 py-1.5 text-xs font-medium text-[#F5CACA] hover:bg-[#9E3A3A]/35"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#FAF8F2]">
      {/* Desktop persistent sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-[#E5DEC9] lg:block">
        <div className="sticky top-0 h-screen">
          {sidebar}
        </div>
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-[#172438]/60 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw]">
            {sidebar}
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="app-header sticky top-0 z-30 flex items-center justify-between border-b border-[#E5DEC9] bg-white/95 px-4 py-3 backdrop-blur-sm sm:px-6">
          <div className="flex items-center gap-3">
            <div>
              <h1 className="font-display text-lg font-bold tracking-tight text-[#252525] sm:text-xl">
                {activeLabel}
              </h1>
              <p className="hidden text-[11px] font-medium text-[#7A7467] sm:block">
                <span className="font-semibold text-[#B59652]">{businessName || 'AVYAHA VENTURES'}</span> • Hospitality Management | INR (₹)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="hidden items-center gap-2 rounded-full border border-[#E5DEC9] bg-[#FAF8F2] px-3 py-1 text-xs font-medium text-[#252525] sm:inline-flex">
              <img src="/brand/avyaha-lotus.png" alt="" className="h-4 w-4 object-contain" />
              {user.name} ({USER_ROLE_LABELS[user.role]})
            </span>
          </div>
        </header>

        <main className="app-main flex-1 p-3 sm:p-6">{children}</main>
      </div>

      {/* Phone navigation, within thumb reach */}
      <nav className="bottom-nav lg:hidden" aria-label="Main">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = activeSection === t.id;
          return (
            <button
              key={t.id}
              onClick={() => onSelectSection(t.id)}
              aria-current={active ? 'page' : undefined}
              className={active ? 'text-[#8B6B1E]' : 'text-[#5C5852]'}
            >
              <Icon className="h-5 w-5" />
              {t.label}
            </button>
          );
        })}
        <button
          onClick={() => setMobileMenuOpen(true)}
          className={tabs.some((t) => t.id === activeSection) ? 'text-[#5C5852]' : 'text-[#8B6B1E]'}
        >
          <Menu className="h-5 w-5" />
          More
        </button>
      </nav>

      {/* Change Password Modal */}
      {showPwModal && (
        <ModalOverlay onClose={() => setShowPwModal(false)}>
          <div className="w-full max-w-md rounded-2xl border border-[#E5DEC9] bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#252525]">Change Account Password</h3>
              <button
                onClick={() => setShowPwModal(false)}
                className="rounded-lg p-1 text-[#7A7467] hover:bg-[#FAF8F2]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <ChangePasswordForm>
              <button type="button" onClick={() => setShowPwModal(false)} className="btn-outline rounded-lg px-4 py-2 text-xs">
                Close
              </button>
            </ChangePasswordForm>
          </div>
        </ModalOverlay>
      )}
    </div>
  );
};
