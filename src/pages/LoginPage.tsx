import React, { useState } from 'react';
import { Lock, Mail } from 'lucide-react';
import { AuthUser } from '@shared/types';
import { apiFetch } from '../lib/api';

interface LoginPageProps {
  onLoginSuccess: (user: AuthUser) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onLoginSuccess }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      onLoginSuccess(res.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#FAF8F2] p-4 sm:p-6">
      {/* Subtle hospitality luxury architectural backdrop */}
      <div
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          background:
            'radial-gradient(circle at 18% 18%, rgba(197, 160, 74, 0.14), transparent 44%), radial-gradient(circle at 82% 85%, rgba(23, 36, 56, 0.08), transparent 45%)',
        }}
      />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r from-[#172438] via-[#C5A04A] to-[#172438]" />

      <div className="relative z-10 w-full max-w-4xl overflow-hidden rounded-3xl border border-[#E5DEC9] bg-white shadow-[0_20px_60px_rgba(23,36,56,0.10)] md:grid md:grid-cols-12">
        {/* Left Brand Showcase Panel */}
        <div className="flex flex-col items-center justify-between border-b border-[#E5DEC9] bg-[#FAF8F2] p-8 text-center md:col-span-5 md:border-r md:border-b-0">
          <div className="w-full text-center">
            <span className="inline-block rounded-full border border-[#DFC78B] bg-[#F7F1E1] px-3 py-1 text-[10px] font-semibold tracking-[0.18em] text-[#8B6B1E] uppercase">
              Hospitality Management Suite
            </span>
          </div>

          <div className="my-6 flex flex-col items-center">
            <img
              src="/brand/avyaha-lockup.png"
              alt="AVYAHA VENTURES — Hospitality | Builders & Developers"
              className="h-auto w-56 max-w-full object-contain"
            />
          </div>

          <div className="w-full space-y-1.5 border-t border-[#E5DEC9] pt-4 text-xs text-[#5C5852]">
            <div className="font-semibold tracking-wide text-[#172438]">
              Venue, Banquet &amp; Homestay Operations
            </div>
            <div className="text-[11px] text-[#7A7467]">
              Reservations • Guest Ledger • Financial Reporting
            </div>
          </div>
        </div>

        {/* Right Sign-In Form Panel */}
        <div className="flex flex-col justify-center p-8 sm:p-10 md:col-span-7">
          <div className="mb-6">
            <div className="text-[11px] font-semibold tracking-[0.16em] text-[#B59652] uppercase">
              AVYAHA VENTURES | Hospitality Management
            </div>
            <h1 className="font-display mt-1 text-2xl font-bold text-[#252525]">
              Welcome Back
            </h1>
            <p className="mt-1 text-xs text-[#6B655B]">
              Sign in with your authorized staff credentials to manage venues, homestays, and accounts.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="rounded-xl border border-[#E8C1C1] bg-[#FBECEC] px-3.5 py-2.5 text-xs font-medium text-[#9E3A3A]">
                {error}
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[#252525]">
                Email Address
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#9A8F7A]" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@avyahaventures.in"
                  className="w-full rounded-xl border border-[#DCD3BE] bg-white py-2.5 pr-3 pl-9 text-sm text-[#252525] placeholder-[#A89F8D]"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[#252525]">
                Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#9A8F7A]" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-[#DCD3BE] bg-white py-2.5 pr-3 pl-9 text-sm text-[#252525] placeholder-[#A89F8D]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="btn-gold w-full rounded-xl py-2.5 text-sm shadow-sm"
            >
              {busy ? 'Authenticating...' : 'Sign In to Hospitality CRM'}
            </button>
          </form>

          <div className="mt-6 rounded-xl border border-[#DFD5C0] bg-[#EDE6D8]/60 p-3.5 text-xs text-[#4E4940]">
            <div className="font-semibold text-[#172438]">Initial Super Admin Account</div>
            <div className="mt-1">
              Email: <code className="font-semibold text-[#8B6B1E]">superadmin@novus-crm.in</code>
            </div>
            <div>
              Password: <code className="font-semibold text-[#8B6B1E]">Admin@123</code>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
