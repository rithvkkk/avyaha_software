import React, { useContext } from 'react';
import { MessageCircle, Phone } from 'lucide-react';
import { BusinessNameContext } from '../lib/business';
import { formatDateDisplay, formatINR } from '../lib/format';

/** International number for links, or null when the number is hidden or incomplete. */
function dialable(phone: string | null | undefined): string | null {
  if (!phone || phone.includes('•')) return null;
  const digits = phone.replace(/\D/g, '').replace(/^0+/, '');
  if (digits.length < 10) return null;
  return digits.length === 10 ? `91${digits}` : digits;
}

const LINK = 'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold tap-target';

export const CallButton: React.FC<{ phone: string | null | undefined }> = ({ phone }) => {
  const number = dialable(phone);
  if (!number) return null;
  return (
    <a href={`tel:+${number}`} className={`${LINK} border-[#C6D0DF] bg-[#EEF2F7] text-[#172438]`}>
      <Phone className="h-3.5 w-3.5" /> Call
    </a>
  );
};

/** Opens WhatsApp with a reminder already written; the user still presses Send. */
export const WhatsAppReminder: React.FC<{
  phone: string | null | undefined;
  customerName: string;
  bookingCode: string;
  date: string;
  balanceDue: number;
  dueDate?: string | null;
}> = ({ phone, customerName, bookingCode, date, balanceDue, dueDate }) => {
  const businessName = useContext(BusinessNameContext);
  const number = dialable(phone);
  if (!number) return null;
  const text =
    balanceDue > 0
      ? `Dear ${customerName}, this is a reminder from ${businessName}. A balance of ${formatINR(balanceDue)} is pending for booking ${bookingCode} on ${formatDateDisplay(date)}${dueDate ? `, due by ${formatDateDisplay(dueDate)}` : ''}. Thank you.`
      : `Dear ${customerName}, this is a reminder from ${businessName} about your booking ${bookingCode} on ${formatDateDisplay(date)}. We look forward to hosting you.`;
  return (
    <a
      href={`https://wa.me/${number}?text=${encodeURIComponent(text)}`}
      target="_blank"
      rel="noreferrer"
      className={`${LINK} border-[#BFE2CD] bg-[#EAF5EE] text-[#1E6B43]`}
    >
      <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
    </a>
  );
};
