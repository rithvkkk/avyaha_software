import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import { DatabaseSync } from 'node:sqlite';
import { PAYMENT_METHOD_LABELS, PaymentMethod, SystemSettings } from '../../shared/types.js';
import { formatInr } from '../utils/dates.js';
import { computeBookingFinancials, getPaymentTotalsForBooking } from './finance.js';
import { ReportPayload } from './reports.js';
import { getSystemSettings } from './settings.js';
import { HttpError } from './payments.js';

const BRAND = {
  gold: '#C5A04A',
  antiqueGold: '#B59652',
  ivory: '#FAF8F2',
  white: '#FFFFFF',
  charcoal: '#252525',
  navy: '#172438',
  beige: '#EDE6D8',
  grey: '#F4F4F2',
  border: '#DED5BE',
  mutedText: '#5C5852',
  emerald: '#1B5E3F',
  crimson: '#9E3A3A',
};

const UNICODE_FONT_CANDIDATES = [
  '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
  '/Library/Fonts/Arial Unicode.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
];

function resolvePdfFont(): { regular: string; bold: string; hasRupeeGlyph: boolean } {
  for (const candidate of UNICODE_FONT_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return { regular: candidate, bold: candidate, hasRupeeGlyph: true };
    }
  }
  return { regular: 'Helvetica', bold: 'Helvetica-Bold', hasRupeeGlyph: false };
}

function resolveBrandLogoPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'server', 'assets', 'avyaha-logo.png'),
    path.resolve(process.cwd(), 'public', 'brand', 'avyaha-logo.png'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function pdfCurrency(amount: number, hasRupeeGlyph: boolean): string {
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
  return `${hasRupeeGlyph ? '₹' : 'Rs. '}${formatted}`;
}

function sanitizePdfText(text: string, hasRupeeGlyph: boolean): string {
  if (hasRupeeGlyph) return text;
  return text.replace(/₹/g, 'Rs. ');
}

function drawAvyahaHeader(
  doc: PDFKit.PDFDocument,
  settings: SystemSettings,
  font: { regular: string; bold: string; hasRupeeGlyph: boolean },
  opts: {
    margin: number;
    docTitle: string;
    docCodeLabel: string;
    docDateLabel: string;
    badgeTone?: 'gold' | 'crimson' | 'green';
  }
) {
  const contentWidth = doc.page.width - opts.margin * 2;
  const topY = 28;
  const bandH = 82;

  // Ivory header panel with Dark Navy top strip & Champagne Gold bottom rule
  doc.rect(opts.margin, topY, contentWidth, bandH).fill(BRAND.ivory);
  doc.rect(opts.margin, topY, contentWidth, 4).fill(BRAND.navy);
  doc.rect(opts.margin, topY + bandH - 1.5, contentWidth, 1.5).fill(BRAND.gold);

  const logoPath = resolveBrandLogoPath();
  let textStartX = opts.margin + 14;
  if (logoPath) {
    // Preserve original square aspect ratio cleanly without stretching
    doc.image(logoPath, opts.margin + 12, topY + 12, { fit: [58, 58], align: 'center', valign: 'center' });
    textStartX = opts.margin + 80;
  }

  const companyName = settings.business.businessName || 'AVYAHA VENTURES';
  const tagline = settings.business.tagline || 'Hospitality | Builders & Developers';

  doc.fillColor(BRAND.navy).font(font.bold).fontSize(15).text(companyName, textStartX, topY + 14, {
    width: contentWidth * 0.5,
    lineBreak: false,
  });
  doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(8.5).text(tagline, textStartX, topY + 34, {
    width: contentWidth * 0.5,
    lineBreak: false,
  });
  doc
    .fillColor(BRAND.mutedText)
    .font(font.regular)
    .fontSize(8)
    .text(settings.business.address, textStartX, topY + 48, { width: contentWidth * 0.5, ellipsis: true, lineBreak: false });
  doc.text(
    `${settings.business.phone}  |  ${settings.business.email}${settings.business.gstNumber ? `  |  GSTIN: ${settings.business.gstNumber}` : ''}`,
    textStartX,
    topY + 60,
    { width: contentWidth * 0.55, ellipsis: true, lineBreak: false }
  );

  // Right-aligned document title & metadata
  const rightW = contentWidth * 0.38;
  const rightX = opts.margin + contentWidth - rightW - 12;
  const badgeColor =
    opts.badgeTone === 'crimson' ? BRAND.crimson : opts.badgeTone === 'green' ? BRAND.emerald : BRAND.antiqueGold;

  doc.fillColor(badgeColor).font(font.bold).fontSize(12).text(opts.docTitle, rightX, topY + 15, {
    width: rightW,
    align: 'right',
    lineBreak: false,
  });
  doc.fillColor(BRAND.charcoal).font(font.bold).fontSize(9.5).text(opts.docCodeLabel, rightX, topY + 35, {
    width: rightW,
    align: 'right',
    lineBreak: false,
  });
  doc.fillColor(BRAND.mutedText).font(font.regular).fontSize(8.5).text(
    sanitizePdfText(opts.docDateLabel, font.hasRupeeGlyph),
    rightX,
    topY + 51,
    { width: rightW, align: 'right', ellipsis: true, lineBreak: false }
  );

  return topY + bandH + 14;
}

function drawAvyahaFooterAllPages(
  doc: PDFKit.PDFDocument,
  settings: SystemSettings,
  font: { regular: string; bold: string; hasRupeeGlyph: boolean },
  margin: number
) {
  const pages = doc.bufferedPageRange();
  const contentWidth = doc.page.width - margin * 2;
  const footerLineY = doc.page.height - 40;
  const footerTextY = doc.page.height - 32;

  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    doc.moveTo(margin, footerLineY).lineTo(margin + contentWidth, footerLineY).lineWidth(0.75).stroke(BRAND.border);
    doc
      .fillColor(BRAND.mutedText)
      .font(font.regular)
      .fontSize(7.5)
      .text(
        sanitizePdfText(settings.business.invoiceFooter || 'AVYAHA VENTURES | Hospitality Management', font.hasRupeeGlyph),
        margin,
        footerTextY,
        { width: contentWidth * 0.78, align: 'left', ellipsis: true, lineBreak: false }
      );
    doc
      .fillColor(BRAND.antiqueGold)
      .font(font.bold)
      .fontSize(8)
      .text(`Page ${i + 1} of ${pages.count}`, margin + contentWidth * 0.78, footerTextY, {
        width: contentWidth * 0.22,
        align: 'right',
        lineBreak: false,
      });
  }
}

export async function generatePaymentReceiptPdfBuffer(
  db: DatabaseSync,
  paymentId: string
): Promise<{ buffer: Buffer; filename: string }> {
  const payment = db
    .prepare('SELECT * FROM payments WHERE id = ?')
    .get(paymentId) as
    | {
        id: string;
        receipt_number: string;
        booking_category: 'VENUE' | 'HOMESTAY';
        venue_booking_id: string | null;
        homestay_booking_id: string | null;
        booking_code: string;
        customer_id: string;
        customer_name: string;
        entry_type: 'PAYMENT' | 'REFUND';
        payment_date: string;
        amount: number;
        payment_method: PaymentMethod;
        transaction_ref: string | null;
        notes: string | null;
        created_at: string;
      }
    | undefined;

  if (!payment) {
    throw new HttpError(404, 'Payment record not found');
  }

  const bookingId =
    payment.booking_category === 'VENUE' ? payment.venue_booking_id! : payment.homestay_booking_id!;
  let agreedAmount = 0;
  let bookingStatus = 'CONFIRMED';
  let cancellationFee = 0;
  let customerPhone = '';
  let customerEmail = '';
  let customerAddress = '';
  let assetLabel = '';

  if (payment.booking_category === 'VENUE') {
    const vb = db
      .prepare(
        `SELECT vb.*, v.name as venue_name
         FROM venue_bookings vb
         JOIN venues v ON v.id = vb.venue_id
         WHERE vb.id = ?`
      )
      .get(bookingId) as Record<string, unknown> | undefined;
    if (vb) {
      agreedAmount = Number(vb.agreed_amount);
      bookingStatus = String(vb.booking_status);
      cancellationFee = Number(vb.cancellation_fee || 0);
      customerPhone = String(vb.primary_phone || '');
      customerEmail = String(vb.email || '');
      customerAddress = String(vb.address || '');
      assetLabel = `${vb.venue_name} (${vb.event_name} on ${vb.event_date})`;
    }
  } else {
    const hb = db
      .prepare(
        `SELECT hb.*, p.name as property_name
         FROM homestay_bookings hb
         JOIN properties p ON p.id = hb.property_id
         WHERE hb.id = ?`
      )
      .get(bookingId) as Record<string, unknown> | undefined;
    if (hb) {
      agreedAmount = Number(hb.agreed_price);
      bookingStatus = String(hb.booking_status);
      cancellationFee = Number(hb.cancellation_fee || 0);
      customerPhone = String(hb.mobile_number || '');
      customerEmail = String(hb.email || '');
      customerAddress = String(hb.address || '');
      assetLabel = `${hb.property_name} (${hb.check_in_date} to ${hb.check_out_date}, ${hb.nights} nights)`;
    }
  }

  const totals = getPaymentTotalsForBooking(db, payment.booking_category, bookingId);
  const fin = computeBookingFinancials({
    agreedAmount,
    bookingStatus,
    cancellationFee,
    totalPaid: totals.totalPaid,
    totalRefunded: totals.totalRefunded,
  });

  const settings = getSystemSettings(db);
  const font = resolvePdfFont();

  return new Promise((resolve, reject) => {
    const margin = 42;
    const doc = new PDFDocument({ size: 'A4', margin, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => {
      resolve({
        buffer: Buffer.concat(chunks),
        filename: `${payment.receipt_number}.pdf`,
      });
    });
    doc.on('error', reject);

    const pageWidth = doc.page.width - margin * 2;
    const isRefund = payment.entry_type === 'REFUND';

    let y = drawAvyahaHeader(doc, settings, font, {
      margin,
      docTitle: isRefund ? 'REFUND VOUCHER' : 'PAYMENT RECEIPT',
      docCodeLabel: `Receipt #: ${payment.receipt_number}`,
      docDateLabel: `Date: ${payment.payment_date}`,
      badgeTone: isRefund ? 'crimson' : 'gold',
    });

    // Customer & Booking Info Cards
    doc.roundedRect(margin, y, pageWidth / 2 - 8, 102, 6).fill(BRAND.white).stroke(BRAND.border);
    doc.roundedRect(margin + pageWidth / 2 + 8, y, pageWidth / 2 - 8, 102, 6).fill(BRAND.white).stroke(BRAND.border);

    doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(8.5).text('RECEIVED FROM / CUSTOMER', margin + 12, y + 12);
    doc.fillColor(BRAND.charcoal).font(font.bold).fontSize(11).text(payment.customer_name, margin + 12, y + 28, { width: 220 });
    doc.fillColor(BRAND.mutedText).font(font.regular).fontSize(9.5);
    if (customerPhone) doc.text(`Phone: ${customerPhone}`, margin + 12, y + 46);
    if (customerEmail) doc.text(`Email: ${customerEmail}`, margin + 12, y + 60);
    if (customerAddress) doc.text(customerAddress, margin + 12, y + 74, { width: 225, ellipsis: true });

    const rightX = margin + pageWidth / 2 + 20;
    doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(8.5).text('BOOKING REFERENCE', rightX, y + 12);
    doc.fillColor(BRAND.navy).font(font.bold).fontSize(11).text(payment.booking_code, rightX, y + 28);
    doc.fillColor(BRAND.mutedText).font(font.regular).fontSize(9.5);
    doc.text(`Division: ${payment.booking_category === 'VENUE' ? 'Venue Operations' : 'Homestay Hospitality'}`, rightX, y + 46);
    doc.text(assetLabel, rightX, y + 62, { width: 225 });

    // Transaction Details Table
    y += 120;
    doc.rect(margin, y, pageWidth, 26).fill(BRAND.navy);
    doc.fillColor(BRAND.white).font(font.bold).fontSize(9);
    doc.text('DESCRIPTION', margin + 12, y + 8);
    doc.text('METHOD', margin + 236, y + 8);
    doc.text('REFERENCE', margin + 318, y + 8);
    doc.text('AMOUNT', margin + pageWidth - 102, y + 8, { width: 90, align: 'right' });

    y += 26;
    doc.rect(margin, y, pageWidth, 42).fill(BRAND.ivory).stroke(BRAND.border);
    doc.fillColor(BRAND.charcoal).font(font.regular).fontSize(9.5);
    doc.text(
      isRefund
        ? `Refund issued for booking ${payment.booking_code}`
        : `Payment instalment for booking ${payment.booking_code}`,
      margin + 12,
      y + 14,
      { width: 215 }
    );
    doc.text(PAYMENT_METHOD_LABELS[payment.payment_method] || payment.payment_method, margin + 236, y + 14);
    doc.text(payment.transaction_ref || 'N/A', margin + 318, y + 14, { width: 85 });
    doc
      .fillColor(isRefund ? BRAND.crimson : BRAND.emerald)
      .font(font.bold)
      .text(
        `${isRefund ? '-' : ''}${pdfCurrency(payment.amount, font.hasRupeeGlyph)}`,
        margin + pageWidth - 107,
        y + 14,
        { width: 95, align: 'right' }
      );

    if (payment.notes) {
      y += 52;
      doc.fillColor(BRAND.mutedText).font(font.regular).fontSize(9).text(`Notes: ${payment.notes}`, margin, y, { width: pageWidth });
    }

    // Account Summary Box
    y = Math.max(y + 68, 395);
    doc.roundedRect(margin + pageWidth / 2, y, pageWidth / 2, 118, 6).fill(BRAND.beige).stroke(BRAND.gold);
    const sx = margin + pageWidth / 2 + 16;
    const vx = margin + pageWidth - 16;

    const drawSummaryRow = (label: string, val: string, rowY: number, bold = false, color = BRAND.charcoal) => {
      doc.fillColor(BRAND.mutedText).font(bold ? font.bold : font.regular).fontSize(9.5).text(label, sx, rowY);
      doc.fillColor(color).font(bold ? font.bold : font.regular).fontSize(9.5).text(val, sx, rowY, {
        width: vx - sx,
        align: 'right',
      });
    };

    drawSummaryRow('Effective Booking Total:', pdfCurrency(fin.effectiveRevenue, font.hasRupeeGlyph), y + 16);
    drawSummaryRow('Total Payments Received:', pdfCurrency(fin.totalPaid, font.hasRupeeGlyph), y + 36);
    drawSummaryRow('Total Refunds Issued:', pdfCurrency(fin.totalRefunded, font.hasRupeeGlyph), y + 56);
    doc.moveTo(sx, y + 76).lineTo(vx, y + 76).stroke(BRAND.gold);
    drawSummaryRow(
      'Remaining Balance Due:',
      pdfCurrency(fin.balanceDue, font.hasRupeeGlyph),
      y + 86,
      true,
      fin.balanceDue > 0 ? BRAND.crimson : BRAND.emerald
    );

    drawAvyahaFooterAllPages(doc, settings, font, margin);
    doc.end();
  });
}

export async function generateVenueConfirmationPdfBuffer(
  db: DatabaseSync,
  bookingId: string
): Promise<{ buffer: Buffer; filename: string }> {
  const vb = db
    .prepare(
      `SELECT vb.*, v.name as venue_name, v.address as venue_address
       FROM venue_bookings vb
       JOIN venues v ON v.id = vb.venue_id
       WHERE vb.id = ?`
    )
    .get(bookingId) as Record<string, unknown> | undefined;

  if (!vb) throw new HttpError(404, 'Venue booking not found');

  const totals = getPaymentTotalsForBooking(db, 'VENUE', bookingId);
  const fin = computeBookingFinancials({
    agreedAmount: Number(vb.agreed_amount),
    bookingStatus: String(vb.booking_status),
    cancellationFee: Number(vb.cancellation_fee || 0),
    totalPaid: totals.totalPaid,
    totalRefunded: totals.totalRefunded,
  });

  const payments = db
    .prepare('SELECT * FROM payments WHERE booking_category = ? AND venue_booking_id = ? AND is_voided = 0 ORDER BY payment_date ASC')
    .all('VENUE', bookingId) as Array<Record<string, unknown>>;

  const settings = getSystemSettings(db);
  const font = resolvePdfFont();

  return new Promise((resolve, reject) => {
    const margin = 42;
    const doc = new PDFDocument({ size: 'A4', margin, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => {
      resolve({
        buffer: Buffer.concat(chunks),
        filename: `${vb.booking_code}-confirmation.pdf`,
      });
    });
    doc.on('error', reject);

    const pageWidth = doc.page.width - margin * 2;
    let y = drawAvyahaHeader(doc, settings, font, {
      margin,
      docTitle: 'BOOKING CONFIRMATION & INVOICE',
      docCodeLabel: `Booking #: ${vb.booking_code}`,
      docDateLabel: `Event Date: ${vb.event_date}  •  Status: ${vb.booking_status}`,
      badgeTone: vb.booking_status === 'CANCELLED' ? 'crimson' : 'gold',
    });

    // Customer & Event Details
    doc.roundedRect(margin, y, pageWidth / 2 - 8, 114, 6).fill(BRAND.white).stroke(BRAND.border);
    doc.roundedRect(margin + pageWidth / 2 + 8, y, pageWidth / 2 - 8, 114, 6).fill(BRAND.white).stroke(BRAND.border);

    doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(8.5).text('GUEST / CLIENT DETAILS', margin + 12, y + 12);
    doc.fillColor(BRAND.charcoal).font(font.bold).fontSize(11).text(String(vb.customer_name), margin + 12, y + 28, { width: 220 });
    doc.fillColor(BRAND.mutedText).font(font.regular).fontSize(9);
    doc.text(`Mobile: ${vb.primary_phone}`, margin + 12, y + 46);
    if (vb.email) doc.text(`Email: ${vb.email}`, margin + 12, y + 60);
    if (vb.address) doc.text(String(vb.address), margin + 12, y + 74, { width: 225, ellipsis: true });

    const rx = margin + pageWidth / 2 + 20;
    doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(8.5).text('VENUE & EVENT SCHEDULE', rx, y + 12);
    doc.fillColor(BRAND.navy).font(font.bold).fontSize(11).text(String(vb.venue_name), rx, y + 28, { width: 225 });
    doc.fillColor(BRAND.mutedText).font(font.regular).fontSize(9);
    doc.text(`Event: ${vb.event_name} (${vb.event_type})`, rx, y + 46, { width: 225 });
    doc.text(`Slot: ${vb.slot} (${vb.start_time} – ${vb.end_time})`, rx, y + 62);
    doc.text(`Expected Guests: ${vb.guest_count}`, rx, y + 78);
    if (vb.payment_due_date) doc.text(`Balance Due Date: ${vb.payment_due_date}`, rx, y + 94);

    // Charges Summary Table
    y += 134;
    doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(9).text('INVOICE SUMMARY', margin, y);
    y += 16;

    doc.rect(margin, y, pageWidth, 24).fill(BRAND.navy);
    doc.fillColor(BRAND.white).font(font.bold).fontSize(8.5);
    doc.text('PARTICULARS', margin + 12, y + 7);
    doc.text('SLOT / SCHEDULE', margin + 260, y + 7);
    doc.text('AMOUNT', margin + pageWidth - 102, y + 7, { width: 90, align: 'right' });

    y += 24;
    doc.rect(margin, y, pageWidth, 34).fill(BRAND.ivory).stroke(BRAND.border);
    doc.fillColor(BRAND.charcoal).font(font.regular).fontSize(9.5);
    doc.text(`${vb.venue_name} — ${vb.event_name}`, margin + 12, y + 11, { width: 240 });
    doc.text(`${vb.event_date} (${vb.slot})`, margin + 260, y + 11);
    doc.font(font.bold).text(pdfCurrency(fin.effectiveRevenue, font.hasRupeeGlyph), margin + pageWidth - 107, y + 11, {
      width: 95,
      align: 'right',
    });

    if (vb.special_instructions) {
      y += 46;
      doc.fillColor(BRAND.mutedText).font(font.regular).fontSize(9).text(`Special Instructions: ${vb.special_instructions}`, margin, y, {
        width: pageWidth,
      });
    }

    // Payments Recorded Table
    y += 62;
    doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(9).text('PAYMENTS & SETTLEMENT', margin, y);
    y += 14;

    if (payments.length > 0) {
      doc.rect(margin, y, pageWidth, 22).fill(BRAND.beige);
      doc.fillColor(BRAND.charcoal).font(font.bold).fontSize(8);
      doc.text('RECEIPT #', margin + 10, y + 7);
      doc.text('DATE', margin + 130, y + 7);
      doc.text('TYPE', margin + 220, y + 7);
      doc.text('METHOD', margin + 300, y + 7);
      doc.text('AMOUNT', margin + pageWidth - 98, y + 7, { width: 88, align: 'right' });
      y += 22;

      for (const p of payments) {
        doc.rect(margin, y, pageWidth, 22).stroke(BRAND.border);
        doc.fillColor(BRAND.charcoal).font(font.regular).fontSize(8.5);
        doc.text(String(p.receipt_number), margin + 10, y + 6);
        doc.text(String(p.payment_date), margin + 130, y + 6);
        doc.text(String(p.entry_type), margin + 220, y + 6);
        doc.text(PAYMENT_METHOD_LABELS[p.payment_method as PaymentMethod] || String(p.payment_method), margin + 300, y + 6);
        doc.text(
          `${p.entry_type === 'REFUND' ? '-' : ''}${pdfCurrency(Number(p.amount), font.hasRupeeGlyph)}`,
          margin + pageWidth - 98,
          y + 6,
          { width: 88, align: 'right' }
        );
        y += 22;
      }
      y += 16;
    } else {
      doc.fillColor(BRAND.mutedText).font(font.regular).fontSize(9).text('No payments recorded yet.', margin, y);
      y += 22;
    }

    // Balance Summary Box
    doc.roundedRect(margin + pageWidth / 2, y, pageWidth / 2, 108, 6).fill(BRAND.beige).stroke(BRAND.gold);
    const sx = margin + pageWidth / 2 + 16;
    const vx = margin + pageWidth - 16;
    const drawRow = (lbl: string, val: string, ry: number, bold = false, color = BRAND.charcoal) => {
      doc.fillColor(BRAND.mutedText).font(bold ? font.bold : font.regular).fontSize(9.5).text(lbl, sx, ry);
      doc.fillColor(color).font(bold ? font.bold : font.regular).fontSize(9.5).text(val, sx, ry, { width: vx - sx, align: 'right' });
    };
    drawRow('Effective Booking Total:', pdfCurrency(fin.effectiveRevenue, font.hasRupeeGlyph), y + 14);
    drawRow('Net Paid:', pdfCurrency(fin.netPaid, font.hasRupeeGlyph), y + 34, false, BRAND.emerald);
    drawRow('Refunded:', pdfCurrency(fin.totalRefunded, font.hasRupeeGlyph), y + 54);
    doc.moveTo(sx, y + 74).lineTo(vx, y + 74).stroke(BRAND.gold);
    drawRow('Balance Due:', pdfCurrency(fin.balanceDue, font.hasRupeeGlyph), y + 83, true, fin.balanceDue > 0 ? BRAND.crimson : BRAND.emerald);

    drawAvyahaFooterAllPages(doc, settings, font, margin);
    doc.end();
  });
}

export async function generateHomestayConfirmationPdfBuffer(
  db: DatabaseSync,
  bookingId: string
): Promise<{ buffer: Buffer; filename: string }> {
  const hb = db
    .prepare(
      `SELECT hb.*, p.name as property_name, p.address as property_address, p.check_in_time, p.check_out_time
       FROM homestay_bookings hb
       JOIN properties p ON p.id = hb.property_id
       WHERE hb.id = ?`
    )
    .get(bookingId) as Record<string, unknown> | undefined;

  if (!hb) throw new HttpError(404, 'Homestay booking not found');

  const rooms = db
    .prepare('SELECT * FROM homestay_booking_rooms WHERE homestay_booking_id = ? ORDER BY room_number ASC')
    .all(bookingId) as Array<Record<string, unknown>>;

  const totals = getPaymentTotalsForBooking(db, 'HOMESTAY', bookingId);
  const fin = computeBookingFinancials({
    agreedAmount: Number(hb.agreed_price),
    bookingStatus: String(hb.booking_status),
    cancellationFee: Number(hb.cancellation_fee || 0),
    totalPaid: totals.totalPaid,
    totalRefunded: totals.totalRefunded,
  });

  const extraCharges = (() => {
    try {
      return JSON.parse(String(hb.extra_charges_json || '[]')) as Array<{ label: string; amount: number }>;
    } catch {
      return [];
    }
  })();

  const settings = getSystemSettings(db);
  const font = resolvePdfFont();

  return new Promise((resolve, reject) => {
    const margin = 42;
    const doc = new PDFDocument({ size: 'A4', margin, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => {
      resolve({
        buffer: Buffer.concat(chunks),
        filename: `${hb.booking_code}-confirmation.pdf`,
      });
    });
    doc.on('error', reject);

    const pageWidth = doc.page.width - margin * 2;
    let y = drawAvyahaHeader(doc, settings, font, {
      margin,
      docTitle: 'HOMESTAY CONFIRMATION & INVOICE',
      docCodeLabel: `Reservation #: ${hb.booking_code}`,
      docDateLabel: `Stay: ${hb.check_in_date} → ${hb.check_out_date} (${hb.nights}N)  •  ${hb.booking_status}`,
      badgeTone: hb.booking_status === 'CANCELLED' ? 'crimson' : hb.booking_status === 'CHECKED_IN' ? 'green' : 'gold',
    });

    doc.roundedRect(margin, y, pageWidth / 2 - 8, 114, 6).fill(BRAND.white).stroke(BRAND.border);
    doc.roundedRect(margin + pageWidth / 2 + 8, y, pageWidth / 2 - 8, 114, 6).fill(BRAND.white).stroke(BRAND.border);

    doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(8.5).text('GUEST DETAILS', margin + 12, y + 12);
    doc.fillColor(BRAND.charcoal).font(font.bold).fontSize(11).text(String(hb.customer_name), margin + 12, y + 28, { width: 220 });
    doc.fillColor(BRAND.mutedText).font(font.regular).fontSize(9);
    doc.text(`Mobile: ${hb.mobile_number}`, margin + 12, y + 46);
    if (hb.email) doc.text(`Email: ${hb.email}`, margin + 12, y + 60);
    doc.text(`Guests: ${hb.adults} Adults, ${hb.children} Children${Number(hb.additional_guests) > 0 ? `, +${hb.additional_guests} Extra` : ''}`, margin + 12, y + 76);

    const rx = margin + pageWidth / 2 + 20;
    doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(8.5).text('PROPERTY & STAY DETAILS', rx, y + 12);
    doc.fillColor(BRAND.navy).font(font.bold).fontSize(11).text(String(hb.property_name), rx, y + 28, { width: 225 });
    doc.fillColor(BRAND.mutedText).font(font.regular).fontSize(9);
    doc.text(`Check-in: ${hb.check_in_date} (${hb.check_in_time || '14:00'})`, rx, y + 46);
    doc.text(`Check-out: ${hb.check_out_date} (${hb.check_out_time || '11:00'})`, rx, y + 62);
    doc.text(`Duration: ${hb.nights} Night(s)`, rx, y + 78);
    if (hb.property_address) doc.text(String(hb.property_address), rx, y + 94, { width: 225, ellipsis: true });

    // Room & Charges Breakdown Table
    y += 134;
    doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(9).text('ACCOMMODATION & CHARGES BREAKDOWN', margin, y);
    y += 16;

    doc.rect(margin, y, pageWidth, 24).fill(BRAND.navy);
    doc.fillColor(BRAND.white).font(font.bold).fontSize(8.5);
    doc.text('ROOM / CHARGE ITEM', margin + 12, y + 7);
    doc.text('CATEGORY / RATE', margin + 240, y + 7);
    doc.text('SUBTOTAL', margin + pageWidth - 102, y + 7, { width: 90, align: 'right' });
    y += 24;

    for (const rm of rooms) {
      doc.rect(margin, y, pageWidth, 24).fill(BRAND.ivory).stroke(BRAND.border);
      doc.fillColor(BRAND.charcoal).font(font.regular).fontSize(9);
      doc.text(`Room ${rm.room_number}`, margin + 12, y + 7);
      doc.text(`${rm.category_name} (${hb.nights}N × ${pdfCurrency(Number(rm.nightly_rate), font.hasRupeeGlyph)})`, margin + 240, y + 7);
      doc.font(font.bold).text(pdfCurrency(Number(rm.subtotal), font.hasRupeeGlyph), margin + pageWidth - 102, y + 7, {
        width: 90,
        align: 'right',
      });
      y += 24;
    }

    if (Number(hb.additional_guest_total) > 0) {
      doc.rect(margin, y, pageWidth, 22).stroke(BRAND.border);
      doc.fillColor(BRAND.charcoal).font(font.regular).fontSize(9);
      doc.text(`Additional Guest Charges (${hb.additional_guests} guests × ${hb.nights}N)`, margin + 12, y + 6);
      doc.text(pdfCurrency(Number(hb.additional_guest_total), font.hasRupeeGlyph), margin + pageWidth - 102, y + 6, { width: 90, align: 'right' });
      y += 22;
    }

    for (const ec of extraCharges) {
      doc.rect(margin, y, pageWidth, 22).stroke(BRAND.border);
      doc.fillColor(BRAND.charcoal).font(font.regular).fontSize(9);
      doc.text(ec.label, margin + 12, y + 6);
      doc.text(pdfCurrency(Number(ec.amount), font.hasRupeeGlyph), margin + pageWidth - 102, y + 6, { width: 90, align: 'right' });
      y += 22;
    }

    if (Number(hb.discount_amount) > 0) {
      doc.rect(margin, y, pageWidth, 22).stroke(BRAND.border);
      doc.fillColor(BRAND.emerald).font(font.regular).fontSize(9);
      doc.text(`Discount ${hb.discount_reason ? `(${hb.discount_reason})` : ''}`, margin + 12, y + 6);
      doc.text(`-${pdfCurrency(Number(hb.discount_amount), font.hasRupeeGlyph)}`, margin + pageWidth - 102, y + 6, { width: 90, align: 'right' });
      y += 22;
    }

    y += 20;
    doc.roundedRect(margin + pageWidth / 2, y, pageWidth / 2, 108, 6).fill(BRAND.beige).stroke(BRAND.gold);
    const sx = margin + pageWidth / 2 + 16;
    const vx = margin + pageWidth - 16;
    const drawRow = (lbl: string, val: string, ry: number, bold = false, color = BRAND.charcoal) => {
      doc.fillColor(BRAND.mutedText).font(bold ? font.bold : font.regular).fontSize(9.5).text(lbl, sx, ry);
      doc.fillColor(color).font(bold ? font.bold : font.regular).fontSize(9.5).text(val, sx, ry, { width: vx - sx, align: 'right' });
    };
    drawRow('Agreed Stay Total:', pdfCurrency(fin.effectiveRevenue, font.hasRupeeGlyph), y + 14);
    drawRow('Net Paid:', pdfCurrency(fin.netPaid, font.hasRupeeGlyph), y + 34, false, BRAND.emerald);
    drawRow('Refunded:', pdfCurrency(fin.totalRefunded, font.hasRupeeGlyph), y + 54);
    doc.moveTo(sx, y + 74).lineTo(vx, y + 74).stroke(BRAND.gold);
    drawRow('Balance Due:', pdfCurrency(fin.balanceDue, font.hasRupeeGlyph), y + 83, true, fin.balanceDue > 0 ? BRAND.crimson : BRAND.emerald);

    drawAvyahaFooterAllPages(doc, settings, font, margin);
    doc.end();
  });
}

export async function generateReportPdfBuffer(
  report: ReportPayload,
  settings: SystemSettings
): Promise<Buffer> {
  const font = resolvePdfFont();
  const isWide = report.columns.length > 7;

  return new Promise((resolve, reject) => {
    const margin = 34;
    const doc = new PDFDocument({
      size: 'A4',
      layout: isWide ? 'landscape' : 'portrait',
      margin,
      bufferPages: true,
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const contentWidth = doc.page.width - margin * 2;
    const pageBottom = doc.page.height - 54;

    const drawPageHeader = () =>
      drawAvyahaHeader(doc, settings, font, {
        margin,
        docTitle: report.title.toUpperCase(),
        docCodeLabel: report.subtitle,
        docDateLabel: `Generated: ${report.generatedAt.slice(0, 19).replace('T', ' ')}`,
        badgeTone: 'gold',
      });

    let y = drawPageHeader();

    // Gold-accented summary KPI cards
    if (report.summary.length > 0) {
      const boxW = (contentWidth - (report.summary.length - 1) * 10) / report.summary.length;
      report.summary.forEach((s, idx) => {
        const bx = margin + idx * (boxW + 10);
        doc.roundedRect(bx, y, boxW, 44, 4).fill(BRAND.beige).stroke(BRAND.gold);
        doc.fillColor(BRAND.antiqueGold).font(font.bold).fontSize(7.5).text(s.label.toUpperCase(), bx + 10, y + 8, {
          width: boxW - 20,
          ellipsis: true,
          lineBreak: false,
        });
        doc
          .fillColor(BRAND.navy)
          .font(font.bold)
          .fontSize(10.5)
          .text(sanitizePdfText(s.value, font.hasRupeeGlyph), bx + 10, y + 22, {
            width: boxW - 20,
            ellipsis: true,
            lineBreak: false,
          });
      });
      y += 58;
    }

    const weights = report.columns.map((c) => (c.isCurrency ? 1.15 : c.align === 'right' ? 0.85 : 1.35));
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const colWidths = weights.map((w) => (w / totalWeight) * contentWidth);

    const drawTableHeader = (startY: number) => {
      doc.rect(margin, startY, contentWidth, 24).fill(BRAND.navy);
      let cx = margin;
      report.columns.forEach((col, i) => {
        doc
          .fillColor(BRAND.white)
          .font(font.bold)
          .fontSize(8)
          .text(col.label, cx + 6, startY + 7, {
            width: colWidths[i] - 12,
            align: col.align || 'left',
            ellipsis: true,
            lineBreak: false,
          });
        cx += colWidths[i];
      });
      return startY + 24;
    };

    y = drawTableHeader(y);

    if (report.rows.length === 0) {
      doc.rect(margin, y, contentWidth, 34).fill(BRAND.ivory).stroke(BRAND.border);
      doc
        .fillColor(BRAND.mutedText)
        .font(font.regular)
        .fontSize(9.5)
        .text('No records found for the selected filter criteria.', margin, y + 11, {
          width: contentWidth,
          align: 'center',
          lineBreak: false,
        });
    } else {
      report.rows.forEach((row, rowIdx) => {
        const rowH = 22;
        if (y + rowH > pageBottom) {
          doc.addPage();
          y = drawPageHeader();
          y = drawTableHeader(y);
        }

        if (rowIdx % 2 === 1) {
          doc.rect(margin, y, contentWidth, rowH).fill(BRAND.ivory);
        }
        doc.rect(margin, y, contentWidth, rowH).stroke(BRAND.border);

        let cx = margin;
        report.columns.forEach((col, i) => {
          const raw = row[col.key];
          let text = raw === null || raw === undefined ? '' : String(raw);
          if (col.isCurrency && typeof raw === 'number') {
            text = pdfCurrency(raw, font.hasRupeeGlyph);
          } else {
            text = sanitizePdfText(text, font.hasRupeeGlyph);
          }
          doc
            .fillColor(BRAND.charcoal)
            .font(font.regular)
            .fontSize(8)
            .text(text, cx + 6, y + 7, {
              width: colWidths[i] - 12,
              align: col.align || 'left',
              ellipsis: true,
              lineBreak: false,
            });
          cx += colWidths[i];
        });
        y += rowH;
      });
    }

    drawAvyahaFooterAllPages(doc, settings, font, margin);
    doc.end();
  });
}

export async function generateReportExcelBuffer(
  report: ReportPayload,
  settings: SystemSettings
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = settings.business.businessName || 'AVYAHA VENTURES';
  wb.created = new Date();

  const sheet = wb.addWorksheet(report.title.slice(0, 31).replace(/[\\/*?:[\]]/g, ''));

  const colSpan = Math.max(1, report.columns.length);

  // Dark Navy Title Banner
  sheet.mergeCells(1, 1, 1, colSpan);
  const titleCell = sheet.getCell(1, 1);
  titleCell.value = `${settings.business.businessName || 'AVYAHA VENTURES'} (${settings.business.tagline || 'Hospitality | Builders & Developers'}) — ${report.title}`;
  titleCell.font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF172438' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(1).height = 30;

  // Champagne Gold Subtitle Row
  sheet.mergeCells(2, 1, 2, colSpan);
  const subCell = sheet.getCell(2, 1);
  subCell.value = `${report.subtitle} | Generated: ${report.generatedAt.slice(0, 19).replace('T', ' ')}`;
  subCell.font = { size: 10, bold: true, color: { argb: 'FF252525' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDE6D8' } };
  sheet.getRow(2).height = 20;

  let currentRow = 4;
  if (report.summary.length > 0) {
    report.summary.forEach((s, idx) => {
      const col = idx * 2 + 1;
      sheet.getCell(currentRow, col).value = s.label;
      sheet.getCell(currentRow, col).font = { bold: true, size: 9, color: { argb: 'FFB59652' } };
      sheet.getCell(currentRow, col + 1).value = s.value;
      sheet.getCell(currentRow, col + 1).font = { bold: true, size: 10, color: { argb: 'FF172438' } };
    });
    currentRow += 2;
  }

  // Table Headers
  const headerRow = sheet.getRow(currentRow);
  report.columns.forEach((col, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = col.label;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF172438' } };
    cell.border = { bottom: { style: 'medium', color: { argb: 'FFC5A04A' } } };
    cell.alignment = { horizontal: col.align || 'left', vertical: 'middle' };
  });
  headerRow.height = 24;
  currentRow++;

  // Data Rows
  for (let rIdx = 0; rIdx < report.rows.length; rIdx++) {
    const row = report.rows[rIdx];
    const excelRow = sheet.getRow(currentRow);
    report.columns.forEach((col, i) => {
      const cell = excelRow.getCell(i + 1);
      const val = row[col.key];
      cell.value = val ?? '';
      if (col.isCurrency && typeof val === 'number') {
        cell.numFmt = '₹#,##0.00';
      }
      if (rIdx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFAF8F2' } };
      }
      cell.alignment = { horizontal: col.align || 'left', vertical: 'middle' };
    });
    currentRow++;
  }

  // Auto-size columns
  report.columns.forEach((col, i) => {
    let maxLen = col.label.length + 4;
    for (const row of report.rows) {
      const v = row[col.key];
      const strLen = col.isCurrency && typeof v === 'number'
        ? formatInr(v).length + 2
        : String(v ?? '').length + 2;
      if (strLen > maxLen) maxLen = strLen;
    }
    sheet.getColumn(i + 1).width = Math.min(44, Math.max(12, maxLen));
  });

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
