import React, { lazy, Suspense, useEffect, useState } from 'react';
import { AuthUser, SystemSettings } from '@shared/types';
import { ApiError, apiFetch, SIGNED_OUT_EVENT } from './lib/api';
import { BusinessNameContext, DEFAULT_BUSINESS_NAME } from './lib/business';
import { ChangePasswordForm } from './components/ChangePasswordForm';
import { Layout, NAV_ITEMS, NavSection } from './components/Layout';
import { showError, Toaster } from './components/Toaster';
import { LoginPage } from './pages/LoginPage';

// Each page is downloaded when it is first opened, which keeps the first load small on mobile data.
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const VenueManagementPage = lazy(() => import('./pages/VenueManagementPage').then((m) => ({ default: m.VenueManagementPage })));
const HomestayManagementPage = lazy(() => import('./pages/HomestayManagementPage').then((m) => ({ default: m.HomestayManagementPage })));
const BookingCalendarPage = lazy(() => import('./pages/BookingCalendarPage').then((m) => ({ default: m.BookingCalendarPage })));
const AllBookingsPage = lazy(() => import('./pages/AllBookingsPage').then((m) => ({ default: m.AllBookingsPage })));
const CustomersPage = lazy(() => import('./pages/CustomersPage').then((m) => ({ default: m.CustomersPage })));
const PaymentsPage = lazy(() => import('./pages/PaymentsPage').then((m) => ({ default: m.PaymentsPage })));
const ExpensesPage = lazy(() => import('./pages/ExpensesPage').then((m) => ({ default: m.ExpensesPage })));
const ProfitabilityPage = lazy(() => import('./pages/ProfitabilityPage').then((m) => ({ default: m.ProfitabilityPage })));
const ReportsPage = lazy(() => import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const StaffManagementPage = lazy(() => import('./pages/StaffManagementPage').then((m) => ({ default: m.StaffManagementPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

function sectionFromUrl(): NavSection | null {
  const id = window.location.hash.slice(1);
  return NAV_ITEMS.find((n) => n.id === id)?.id ?? null;
}

const homeSection = (user: AuthUser): NavSection =>
  user.permissions.viewDashboard ? 'dashboard' : user.permissions.viewCalendar ? 'calendar' : 'venue';

const Brand: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
  <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-[#FAF8F2] p-4 text-sm text-[#252525]">
    <img src="/brand/avyaha-logo.png" alt="AVYAHA VENTURES" className="h-24 w-auto object-contain" />
    {children}
  </div>
);

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [businessName, setBusinessName] = useState(DEFAULT_BUSINESS_NAME);
  const [status, setStatus] = useState<'checking' | 'ready' | 'unreachable'>('checking');
  // The open page is kept in the address, so the phone's Back button and reloading work.
  const [urlSection, setUrlSection] = useState(sectionFromUrl);

  async function checkSession() {
    setStatus('checking');
    try {
      setUser((await apiFetch<{ user: AuthUser }>('/api/auth/me')).user);
      setStatus('ready');
    } catch (err) {
      setUser(null);
      // Only a 401 means "signed out"; a network or server problem should not look like one.
      setStatus(err instanceof ApiError && err.status === 401 ? 'ready' : 'unreachable');
    }
  }

  useEffect(() => {
    checkSession();
    const onHashChange = () => {
      setUrlSection(sectionFromUrl());
      window.scrollTo(0, 0);
    };
    const onSignedOut = () => setUser(null);
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
    };
  }, []);

  const canLoadSettings = Boolean(user && !user.mustChangePassword);
  useEffect(() => {
    if (!canLoadSettings) return;
    apiFetch<{ settings: SystemSettings }>('/api/settings')
      .then((res) => setBusinessName(res.settings.business.businessName || DEFAULT_BUSINESS_NAME))
      .catch(showError);
  }, [canLoadSettings]);

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
      window.history.replaceState(null, '', window.location.pathname);
      setUrlSection(null);
      setUser(null);
    } catch (err) {
      showError(err);
    }
  }

  function renderPage(current: AuthUser, section: NavSection) {
    switch (section) {
      case 'dashboard':
        return <DashboardPage user={current} />;
      case 'venue':
        return <VenueManagementPage user={current} />;
      case 'homestay':
        return <HomestayManagementPage user={current} />;
      case 'calendar':
        return <BookingCalendarPage user={current} />;
      case 'all-bookings':
        return <AllBookingsPage user={current} />;
      case 'customers':
        return <CustomersPage user={current} />;
      case 'payments':
        return <PaymentsPage user={current} />;
      case 'expenses':
        return <ExpensesPage user={current} />;
      case 'profitability':
        return <ProfitabilityPage />;
      case 'reports':
        return <ReportsPage user={current} />;
      case 'staff':
        return <StaffManagementPage user={current} />;
      case 'settings':
        return (
          <SettingsPage
            user={current}
            onSettingsUpdated={(s) => {
              setBusinessName(s.business.businessName);
              apiFetch<{ user: AuthUser }>('/api/auth/me')
                .then((res) => setUser(res.user))
                .catch(showError);
            }}
          />
        );
    }
  }

  function renderContent() {
    if (status === 'checking') {
      return (
        <Brand>
          <div className="font-display text-lg font-semibold tracking-wide text-[#172438]">AVYAHA VENTURES</div>
        </Brand>
      );
    }
    if (status === 'unreachable') {
      return (
        <Brand>
          <p className="text-center">The server cannot be reached right now.</p>
          <button onClick={checkSession} className="btn-gold rounded-xl px-5 py-2.5">
            Try Again
          </button>
        </Brand>
      );
    }
    if (!user) return <LoginPage onLoginSuccess={setUser} />;
    if (user.mustChangePassword) {
      return (
        <Brand>
          <div className="w-full max-w-md rounded-2xl border border-[#E5DEC9] bg-white p-5 shadow-sm">
            <h1 className="font-display text-lg font-bold">Choose Your Password</h1>
            <p className="mt-1 mb-4 text-xs text-[#6B655B]">
              You signed in with a temporary password. Set your own to continue.
            </p>
            <ChangePasswordForm onDone={() => setUser({ ...user, mustChangePassword: false })}>
              <button type="button" onClick={handleLogout} className="btn-outline rounded-lg px-4 py-2 text-xs">
                Sign Out
              </button>
            </ChangePasswordForm>
          </div>
        </Brand>
      );
    }
    const section = urlSection ?? homeSection(user);
    return (
      <Layout
        user={user}
        businessName={businessName}
        activeSection={section}
        onSelectSection={(next) => {
          window.location.hash = next;
        }}
        onLogout={handleLogout}
      >
        <Suspense fallback={<div className="py-12 text-center text-xs text-[#7A7467]">Loading...</div>}>
          {renderPage(user, section)}
        </Suspense>
      </Layout>
    );
  }

  return (
    <BusinessNameContext.Provider value={businessName}>
      {renderContent()}
      <Toaster />
    </BusinessNameContext.Provider>
  );
}

export default App;
