import React from 'react';
import { Ban, Download } from 'lucide-react';
import { AuthUser, PAYMENT_METHOD_LABELS, PaymentMethod } from '@shared/types';
import { apiFetch, downloadFileFromApi } from '../lib/api';
import { formatDateDisplay, formatINR } from '../lib/format';
import { ResponsiveTable } from './ResponsiveTable';
import { showError } from './Toaster';

export interface PaymentRecord {
  id: string;
  receipt_number: string;
  entry_type: 'PAYMENT' | 'REFUND';
  payment_date: string;
  amount: number;
  payment_method: PaymentMethod;
  transaction_ref: string | null;
  notes: string | null;
}

/** Receipt download, plus a way to cancel an entry that was recorded by mistake. */
export const PaymentActions: React.FC<{ payment: PaymentRecord; user: AuthUser; onChanged: () => void }> = ({
  payment,
  user,
  onChanged,
}) => {
  async function handleVoid() {
    const reason = prompt(
      `Void ${payment.receipt_number} (${formatINR(payment.amount)})? It will no longer count, but stays in the records.\n\nReason:`
    );
    if (reason === null) return;
    try {
      await apiFetch(`/api/payments/${payment.id}/void`, { method: 'POST', body: JSON.stringify({ reason }) });
      onChanged();
    } catch (err) {
      showError(err);
    }
  }

  return (
    <span className="inline-flex flex-wrap justify-end gap-1.5">
      <button
        onClick={() => downloadFileFromApi(`/api/payments/${payment.id}/receipt.pdf`, `${payment.receipt_number}.pdf`)}
        className="btn-outline inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs"
      >
        <Download className="h-3.5 w-3.5 text-[#B59652]" /> Receipt
      </button>
      {user.permissions.issueRefunds && (
        <button
          onClick={handleVoid}
          className="inline-flex items-center gap-1 rounded-lg border border-[#E8C1C1] px-2.5 py-1 text-xs text-[#9E3A3A] hover:bg-[#FBECEC]"
        >
          <Ban className="h-3.5 w-3.5" /> Void
        </button>
      )}
    </span>
  );
};

export const PaymentHistory: React.FC<{ payments: PaymentRecord[]; user: AuthUser; onChanged: () => void }> = ({
  payments,
  user,
  onChanged,
}) => {
  if (!user.permissions.viewPayments && !user.permissions.managePayments) return null;
  return (
    <div className="rounded-xl border border-[#E5DEC9] bg-white p-4">
      <div className="mb-3 text-xs font-semibold text-[#172438]">Payment History ({payments.length})</div>
      {payments.length === 0 ? (
        <p className="text-xs text-[#78746D]">No payments recorded yet.</p>
      ) : (
        <ResponsiveTable>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#E5DEC9] text-[#6B6860]">
              <tr>
                <th className="py-2 pr-3">Receipt #</th>
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Method</th>
                <th className="py-2 pr-3 text-right">Amount</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFE9DA]">
              {payments.map((p) => (
                <tr key={p.id}>
                  <td className="py-2 pr-3 font-medium text-[#172438]">{p.receipt_number}</td>
                  <td className="py-2 pr-3">{formatDateDisplay(p.payment_date)}</td>
                  <td className="py-2 pr-3">
                    <span className={`font-medium ${p.entry_type === 'REFUND' ? 'text-[#9E3A3A]' : 'text-[#1E6B43]'}`}>
                      {p.entry_type}
                    </span>
                  </td>
                  <td className="py-2 pr-3">{PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}</td>
                  <td className="py-2 pr-3 text-right font-semibold tabular-nums">
                    {p.entry_type === 'REFUND' ? '-' : ''}
                    {formatINR(p.amount)}
                  </td>
                  <td className="py-2 text-right">
                    <PaymentActions payment={p} user={user} onChanged={onChanged} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ResponsiveTable>
      )}
    </div>
  );
};
