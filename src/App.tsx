import React, { useEffect, useState } from 'react';
import { AuthUser, SystemSettings } from '@shared/types';
import { apiFetch } from './lib/api';
import { Layout, NavSection } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { VenueManagementPage } from './pages/VenueManagementPage';
import { HomestayManagementPage } from './pages/HomestayManagementPage';
import { BookingCalendarPage } from './pages/BookingCalendarPage';
import { AllBookingsPage } from './pages/AllBookingsPage';
import { CustomersPage } from './pages/CustomersPage';
import { PaymentsPage } from './pages/PaymentsPage';
import { ExpensesPage } from './pages/ExpensesPage';
import { ProfitabilityPage } from './pages/ProfitabilityPage';
import { ReportsPage } from './pages/ReportsPage';
import { StaffManagementPage } from './pages/StaffManagementPage';
import { SettingsPage } from './pages/SettingsPage';

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [businessName, setBusinessName] = useState('AVYAHA VENTURES');
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');

  async function bootstrapSession() {
    setCheckingAuth(true);
    try {
      const me = await apiFetch<{ user: AuthUser }>('/api/auth/me');
      setUser(me.user);
      if (!me.user.permissions.viewDashboard) {
        setActiveSection(me.user.permissions.viewCalendar ? 'calendar' : 'venue');
      }
      const settingsRes = await apiFetch<{ settings: SystemSettings }>('/api/settings');
      setBusinessName(settingsRes.settings.business.businessName || 'AVYAHA VENTURES');
    } catch {
      setUser(null);
    } finally {
      setCheckingAuth(false);
    }
  }

  useEffect(() => {
    bootstrapSession();
  }, []);

  async function handleLogout() {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setActiveSection('dashboard');
  }

  if (checkingAuth) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[#FAF8F2] text-sm text-[#252525]">
        <img
          src="/brand/avyaha-logo.png"
          alt="AVYAHA VENTURES"
          className="h-24 w-auto object-contain"
        />
        <div className="font-display text-lg font-semibold tracking-wide text-[#172438]">
          AVYAHA VENTURES
        </div>
        <div className="text-xs font-medium tracking-widest text-[#B59652] uppercase">
          Hospitality Management Suite
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage
        onLoginSuccess={(loggedInUser) => {
          setUser(loggedInUser);
          apiFetch<{ settings: SystemSettings }>('/api/settings')
            .then((s) => setBusinessName(s.settings.business.businessName || 'AVYAHA VENTURES'))
            .catch(() => {});
        }}
      />
    );
  }

  return (
    <Layout
      user={user}
      businessName={businessName}
      activeSection={activeSection}
      onSelectSection={setActiveSection}
      onLogout={handleLogout}
    >
      {activeSection === 'dashboard' && <DashboardPage user={user} />}
      {activeSection === 'venue' && <VenueManagementPage user={user} />}
      {activeSection === 'homestay' && <HomestayManagementPage user={user} />}
      {activeSection === 'calendar' && <BookingCalendarPage user={user} />}
      {activeSection === 'all-bookings' && <AllBookingsPage user={user} />}
      {activeSection === 'customers' && <CustomersPage user={user} />}
      {activeSection === 'payments' && <PaymentsPage user={user} />}
      {activeSection === 'expenses' && <ExpensesPage user={user} />}
      {activeSection === 'profitability' && <ProfitabilityPage />}
      {activeSection === 'reports' && <ReportsPage user={user} />}
      {activeSection === 'staff' && <StaffManagementPage user={user} />}
      {activeSection === 'settings' && (
        <SettingsPage
          user={user}
          onSettingsUpdated={(s) => {
            setBusinessName(s.business.businessName);
            apiFetch<{ user: AuthUser }>('/api/auth/me')
              .then((res) => setUser(res.user))
              .catch(() => {});
          }}
        />
      )}
    </Layout>
  );
}

export default App;
