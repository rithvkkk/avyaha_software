import React, { useState } from 'react';
import { MIN_PASSWORD_LENGTH } from '@shared/types';
import { apiFetch } from '../lib/api';

export const ChangePasswordForm: React.FC<{ onDone?: () => void; children?: React.ReactNode }> = ({ onDone, children }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (next !== repeat) {
      setMsg({ ok: false, text: 'The two new passwords do not match.' });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      setCurrent('');
      setNext('');
      setRepeat('');
      setMsg({ ok: true, text: 'Password updated. Other devices have been signed out.' });
      onDone?.();
    } catch (err: unknown) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to update password' });
    } finally {
      setBusy(false);
    }
  }

  const field = (label: string, value: string, onChange: (v: string) => void, autoComplete: string, minLength?: number) => (
    <label className="block text-xs font-medium text-[#252525]">
      <span className="mb-1 block">{label}</span>
      <input
        type="password"
        required
        minLength={minLength}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border px-3 py-2 text-sm"
      />
    </label>
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {msg && (
        <div
          role="status"
          className={`rounded-xl border px-3 py-2 text-xs font-medium ${
            msg.ok ? 'border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]' : 'border-[#E8C1C1] bg-[#FBECEC] text-[#9E3A3A]'
          }`}
        >
          {msg.text}
        </div>
      )}
      {field('Current password', current, setCurrent, 'current-password')}
      {field(`New password (at least ${MIN_PASSWORD_LENGTH} characters)`, next, setNext, 'new-password', MIN_PASSWORD_LENGTH)}
      {field('Repeat new password', repeat, setRepeat, 'new-password', MIN_PASSWORD_LENGTH)}
      <div className="flex justify-end gap-2 pt-2">
        {children}
        <button type="submit" disabled={busy} className="btn-gold rounded-lg px-4 py-2 text-xs">
          {busy ? 'Saving...' : 'Update Password'}
        </button>
      </div>
    </form>
  );
};
