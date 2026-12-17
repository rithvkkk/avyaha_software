import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import ExcelJS from 'exceljs';
import { ReportType } from '../../shared/types.js';
import { closeDb } from '../db/connection.js';
import { createApp } from '../app.js';

const TEST_DB_PATH = path.resolve(process.cwd(), 'data', 'test-e2e-novus.db');
const TEST_UPLOADS_DIR = path.resolve(process.cwd(), 'storage', 'test-uploads');

function cleanupTestArtifacts() {
  closeDb();
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(`${TEST_DB_PATH}${suffix}`)) {
      fs.rmSync(`${TEST_DB_PATH}${suffix}`, { force: true });
    }
  }
  if (fs.existsSync(TEST_UPLOADS_DIR)) {
    fs.rmSync(TEST_UPLOADS_DIR, { recursive: true, force: true });
  }
}

async function startTestServer() {
  process.env.NOVUS_DB_PATH = TEST_DB_PATH;
  process.env.NOVUS_UPLOADS_DIR = TEST_UPLOADS_DIR;
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { server, baseUrl };
}

class HttpClient {
  baseUrl: string;
  cookie = '';
  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async request(method: string, route: string, body?: unknown) {
    const headers: Record<string, string> = {};
    if (this.cookie) headers['Cookie'] = this.cookie;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) {
      payload = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    const res = await fetch(`${this.baseUrl}${route}`, {
      method,
      headers,
      body: payload,
    });

    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const m = setCookie.match(/novus_session=([^;]+)/);
      if (m) this.cookie = `novus_session=${m[1]}`;
    }

    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, data };
  }
}

test('Novus CRM Phase 12 Critical Verification & End-to-End Suite', async (t) => {
  cleanupTestArtifacts();
  let serverInfo = await startTestServer();
  const admin = new HttpClient(serverInfo.baseUrl);

  let venueId = '';
  let morningBookingId = '';
  let eveningBookingId = '';
  let fullDayBookingId = '';
  let propertyId = '';
  let room101Id = '';
  let room102Id = '';
  let entirePropRoomId = '';
  let homestayBooking1Id = '';
  let payment1Id = '';
  let payment2Id = '';

  await t.test('Auth & Initial Bootstrap', async () => {
    const unauth = await admin.request('GET', '/api/venues');
    assert.equal(unauth.status, 401);

    const loginRes = await admin.request('POST', '/api/auth/login', {
      email: 'superadmin@novus-crm.in',
      password: 'Admin@123',
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.user.role, 'SUPER_ADMIN');

    const venuesRes = await admin.request('GET', '/api/venues');
    assert.equal(venuesRes.status, 200);
    assert.ok(venuesRes.data.venues.length >= 1);
    venueId = venuesRes.data.venues[0].id;
  });

  await t.test('Test 1: Morning and evening venue slots work independently', async () => {
    const date = '2026-12-20';
    const rMorning = await admin.request('POST', '/api/venues/bookings', {
      venueId,
      customerName: 'Aarav Sharma',
      primaryPhone: '+91 98765 11111',
      eventName: 'Sharma Engagement',
      eventType: 'Engagement',
      eventDate: date,
      bookingType: 'HALF_DAY',
      slot: 'MORNING',
      guestCount: 200,
      agreedAmount: 40000,
      advanceAmount: 15000,
      advancePaymentMethod: 'UPI',
      advanceTransactionRef: 'UPI-MORNING-001',
    });
    assert.equal(rMorning.status, 201);
    assert.match(rMorning.data.booking.bookingCode, /^VEN-2026-\d{3}$/);
    morningBookingId = rMorning.data.booking.id;
    payment1Id = rMorning.data.booking.payments[0].id;

    // Check availability: Morning unavailable, Evening STILL AVAILABLE, Full Day UNAVAILABLE
    const avail = await admin.request('GET', `/api/venues/${venueId}/availability?date=${date}`);
    assert.equal(avail.data.availability.morning.available, false);
    assert.equal(avail.data.availability.evening.available, true);
    assert.equal(avail.data.availability.fullDay.available, false);

    // Book Evening independently
    const rEvening = await admin.request('POST', '/api/venues/bookings', {
      venueId,
      customerName: 'Priya Nair',
      primaryPhone: '9876522222',
      eventName: 'Nair Reception',
      eventType: 'Reception',
      eventDate: date,
      bookingType: 'HALF_DAY',
      slot: 'EVENING',
      guestCount: 300,
      agreedAmount: 55000,
      advanceAmount: 20000,
      advancePaymentMethod: 'BANK_TRANSFER',
      advanceTransactionRef: 'NEFT-EVE-002',
    });
    assert.equal(rEvening.status, 201);
    eveningBookingId = rEvening.data.booking.id;
  });

  await t.test('Test 3: Half-day bookings prevent overlapping Full-day booking', async () => {
    const resFull = await admin.request('POST', '/api/venues/bookings', {
      venueId,
      customerName: 'Conflict Full Day',
      primaryPhone: '9999900001',
      eventName: 'Blocked Full Day',
      eventType: 'Wedding',
      eventDate: '2026-12-20',
      bookingType: 'FULL_DAY',
      slot: 'FULL_DAY',
      guestCount: 400,
      agreedAmount: 90000,
    });
    assert.equal(resFull.status, 409);

    // Also test a date where ONLY evening is booked -> Full Day still blocked
    const rEveOnly = await admin.request('POST', '/api/venues/bookings', {
      venueId,
      customerName: 'Rohan Mehta',
      primaryPhone: '9876533333',
      eventName: 'Mehta Sangeet',
      eventType: 'Sangeet / Haldi',
      eventDate: '2026-12-21',
      bookingType: 'HALF_DAY',
      slot: 'EVENING',
      guestCount: 150,
      agreedAmount: 50000,
    });
    assert.equal(rEveOnly.status, 201);

    const resFullBlocked = await admin.request('POST', '/api/venues/bookings', {
      venueId,
      customerName: 'Blocked Full Day 2',
      primaryPhone: '9999900002',
      eventName: 'Should Fail',
      eventType: 'Wedding',
      eventDate: '2026-12-21',
      bookingType: 'FULL_DAY',
      slot: 'FULL_DAY',
      guestCount: 400,
      agreedAmount: 90000,
    });
    assert.equal(resFullBlocked.status, 409);
  });

  await t.test('Test 2: Full-day booking blocks both Morning and Evening slots', async () => {
    const date = '2026-12-22';
    const resFull = await admin.request('POST', '/api/venues/bookings', {
      venueId,
      customerName: 'Vikram Singh',
      primaryPhone: '9876544444',
      eventName: 'Singh Royal Wedding',
      eventType: 'Wedding',
      eventDate: date,
      bookingType: 'FULL_DAY',
      slot: 'FULL_DAY',
      guestCount: 450,
      agreedAmount: 95000,
      advanceAmount: 35000,
      advancePaymentMethod: 'UPI',
      advanceTransactionRef: 'UPI-FULL-003',
    });
    assert.equal(resFull.status, 201);
    fullDayBookingId = resFull.data.booking.id;

    const avail = await admin.request('GET', `/api/venues/${venueId}/availability?date=${date}`);
    assert.equal(avail.data.availability.morning.available, false);
    assert.equal(avail.data.availability.evening.available, false);
    assert.equal(avail.data.availability.fullDay.available, false);

    const tryMorn = await admin.request('POST', '/api/venues/bookings', {
      venueId,
      customerName: 'Blocked Morning',
      primaryPhone: '9999900003',
      eventName: 'Fail AM',
      eventType: 'Birthday Party',
      eventDate: date,
      bookingType: 'HALF_DAY',
      slot: 'MORNING',
      guestCount: 100,
      agreedAmount: 30000,
    });
    assert.equal(tryMorn.status, 409);

    const tryEve = await admin.request('POST', '/api/venues/bookings', {
      venueId,
      customerName: 'Blocked Evening',
      primaryPhone: '9999900004',
      eventName: 'Fail PM',
      eventType: 'Birthday Party',
      eventDate: date,
      bookingType: 'HALF_DAY',
      slot: 'EVENING',
      guestCount: 100,
      agreedAmount: 30000,
    });
    assert.equal(tryEve.status, 409);
  });

  await t.test('Test 4: Simultaneous concurrent requests cannot confirm the same slot or room', async () => {
    const raceDate = '2026-12-24';
    const [r1, r2] = await Promise.all([
      admin.request('POST', '/api/venues/bookings', {
        venueId,
        customerName: 'Concurrent User A',
        primaryPhone: '9888811111',
        eventName: 'Race Event A',
        eventType: 'Corporate Event',
        eventDate: raceDate,
        bookingType: 'HALF_DAY',
        slot: 'MORNING',
        guestCount: 100,
        agreedAmount: 40000,
      }),
      admin.request('POST', '/api/venues/bookings', {
        venueId,
        customerName: 'Concurrent User B',
        primaryPhone: '9888822222',
        eventName: 'Race Event B',
        eventType: 'Corporate Event',
        eventDate: raceDate,
        bookingType: 'HALF_DAY',
        slot: 'MORNING',
        guestCount: 100,
        agreedAmount: 40000,
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [201, 409]);
  });

  await t.test('Venue Document Upload & Retrieval works', async () => {
    const fd = new FormData();
    fd.append('files', new Blob(['Sample contract PDF payload'], { type: 'application/pdf' }), 'contract.pdf');
    const up = await admin.request('POST', `/api/venues/bookings/${fullDayBookingId}/documents`, fd);
    assert.equal(up.status, 201);
    assert.equal(up.data.documents.length, 1);
  });

  await t.test('Test 5, 6, 7: Homestay multi-night pricing, overlap prevention, turnover policy, and simultaneous room race', async () => {
    const propRes = await admin.request('POST', '/api/homestay/properties', {
      name: 'Novus Heritage Villa',
      address: 'Coorg, Karnataka',
      contactNumber: '+91 98000 12345',
      description: 'Estate homestay villa',
      totalRoomsConfigured: 3,
      maxGuestCapacity: 12,
      facilities: ['Wi-Fi', 'Parking', 'Breakfast Included'],
      basePrice: 4000,
      weekendPrice: 5000,
      status: 'ACTIVE',
    });
    assert.equal(propRes.status, 201);
    propertyId = propRes.data.property.id;

    const catsRes = await admin.request('GET', '/api/homestay/categories');
    const deluxeCat = catsRes.data.categories.find((c: { name: string }) => c.name === 'Deluxe Room');
    const entireCat = catsRes.data.categories.find((c: { name: string }) => c.name === 'Entire Property');

    // Also create a custom room category
    const customCatRes = await admin.request('POST', '/api/homestay/categories', {
      name: 'Garden Cottage',
      description: 'Private garden facing unit',
    });
    assert.equal(customCatRes.status, 201);

    const rm1 = await admin.request('POST', '/api/homestay/rooms', {
      propertyId,
      roomNumber: '101',
      categoryId: deluxeCat.id,
      capacity: 3,
      bedsCount: 2,
      pricePerNight: 4000,
      weekendPricePerNight: 4000,
      additionalGuestCharge: 500,
    });
    assert.equal(rm1.status, 201);
    room101Id = rm1.data.room.id;

    const rm2 = await admin.request('POST', '/api/homestay/rooms', {
      propertyId,
      roomNumber: '102',
      categoryId: customCatRes.data.category.id,
      capacity: 2,
      bedsCount: 1,
      pricePerNight: 3500,
      weekendPricePerNight: 3500,
      additionalGuestCharge: 500,
    });
    assert.equal(rm2.status, 201);
    room102Id = rm2.data.room.id;

    const rmAll = await admin.request('POST', '/api/homestay/rooms', {
      propertyId,
      roomNumber: 'FULL-VILLA',
      categoryId: entireCat.id,
      capacity: 10,
      bedsCount: 5,
      pricePerNight: 12000,
      weekendPricePerNight: 12000,
      additionalGuestCharge: 0,
    });
    assert.equal(rmAll.status, 201);
    entirePropRoomId = rmAll.data.room.id;

    // Test 6: Multi-night quote & booking (3 nights: Dec 20 -> Dec 23)
    const quoteRes = await admin.request('POST', '/api/homestay/quote', {
      propertyId,
      roomIds: [room101Id, room102Id],
      checkInDate: '2026-12-20',
      checkOutDate: '2026-12-23',
      additionalGuests: 1,
      extraCharges: [{ label: 'Bonfire Night', amount: 1500 }],
      discountAmount: 1000,
    });
    assert.equal(quoteRes.status, 200);
    assert.equal(quoteRes.data.quote.nights, 3);
    // (4000*3 + 3500*3) = 22500 + (1*500*3 = 1500) + 1500 - 1000 = 24500
    assert.equal(quoteRes.data.quote.calculatedTotal, 24500);

    const hBook1 = await admin.request('POST', '/api/homestay/bookings', {
      customerName: 'Aarav Sharma', // Same customer as Venue booking via phone normalization!
      mobileNumber: '9876511111',
      propertyId,
      roomIds: [room101Id],
      checkInDate: '2026-12-20',
      checkOutDate: '2026-12-23',
      adults: 2,
      additionalGuests: 0,
      advanceAmount: 5000,
      advancePaymentMethod: 'CASH',
    });
    assert.equal(hBook1.status, 201);
    assert.equal(hBook1.data.booking.nights, 3);
    assert.equal(hBook1.data.booking.agreedPrice, 12000);
    homestayBooking1Id = hBook1.data.booking.id;

    // Test 5: Overlap blocked on Room 101 AND Entire Property blocked
    const overlap101 = await admin.request('POST', '/api/homestay/bookings', {
      customerName: 'Overlap Guest',
      mobileNumber: '9811111111',
      propertyId,
      roomIds: [room101Id],
      checkInDate: '2026-12-21',
      checkOutDate: '2026-12-24',
      adults: 2,
    });
    assert.equal(overlap101.status, 409);

    const overlapEntire = await admin.request('POST', '/api/homestay/bookings', {
      customerName: 'Entire Villa Conflict',
      mobileNumber: '9811111112',
      propertyId,
      roomIds: [entirePropRoomId],
      checkInDate: '2026-12-22',
      checkOutDate: '2026-12-25',
      adults: 6,
    });
    assert.equal(overlapEntire.status, 409);

    // Test 7a: Same-day turnover enabled -> check-in on 2026-12-23 (prev check-out date) SUCCEEDS!
    const sameDayTurnoverRes = await admin.request('POST', '/api/homestay/bookings', {
      customerName: 'Same Day Guest',
      mobileNumber: '9811111113',
      propertyId,
      roomIds: [room101Id],
      checkInDate: '2026-12-23',
      checkOutDate: '2026-12-25',
      adults: 2,
    });
    assert.equal(sameDayTurnoverRes.status, 201);

    // Test 7b: Disable same-day turnover on property -> check-in on 2026-12-25 BLOCKED, 2026-12-26 ALLOWED
    const updProp = await admin.request('PUT', `/api/homestay/properties/${propertyId}`, {
      allowSameDayTurnover: false,
    });
    assert.equal(updProp.status, 200);

    const blockedTurnover = await admin.request('POST', '/api/homestay/bookings', {
      customerName: 'Buffer Blocked Guest',
      mobileNumber: '9811111114',
      propertyId,
      roomIds: [room101Id],
      checkInDate: '2026-12-25',
      checkOutDate: '2026-12-27',
      adults: 2,
    });
    assert.equal(blockedTurnover.status, 409);

    // Simultaneous homestay booking race on Room 102
    const [hr1, hr2] = await Promise.all([
      admin.request('POST', '/api/homestay/bookings', {
        customerName: 'Race Guest 1',
        mobileNumber: '9822200001',
        propertyId,
        roomIds: [room102Id],
        checkInDate: '2026-12-26',
        checkOutDate: '2026-12-28',
        adults: 2,
      }),
      admin.request('POST', '/api/homestay/bookings', {
        customerName: 'Race Guest 2',
        mobileNumber: '9822200002',
        propertyId,
        roomIds: [room102Id],
        checkInDate: '2026-12-27',
        checkOutDate: '2026-12-29',
        adults: 2,
      }),
    ]);
    assert.deepEqual([hr1.status, hr2.status].sort(), [201, 409]);
  });

  await t.test('Test 8 & Customer Deduplication: Payments update balance & prevent overpay/duplicate ref', async () => {
    // Customer deduplication check: Aarav Sharma booked Venue (+91 98765 11111) AND Homestay (9876511111)
    const custRes = await admin.request('GET', '/api/customers?search=Aarav');
    assert.equal(custRes.data.customers.length, 1);
    assert.equal(custRes.data.customers[0].venueBookingsCount, 1);
    assert.equal(custRes.data.customers[0].homestayBookingsCount, 1);

    // Pay remaining ₹25,000 on Morning venue booking (40,000 - 15,000 = 25,000)
    const pay2 = await admin.request('POST', '/api/payments', {
      bookingCategory: 'VENUE',
      bookingId: morningBookingId,
      entryType: 'PAYMENT',
      paymentDate: '2026-12-13',
      amount: 25000,
      paymentMethod: 'CARD',
      transactionRef: 'CARD-001',
      notes: 'Final settlement',
    });
    assert.equal(pay2.status, 201);
    assert.equal(pay2.data.financials.balanceDue, 0);
    assert.equal(pay2.data.financials.paymentStatus, 'FULLY_PAID');
    payment2Id = pay2.data.payment.id;

    // Duplicate tx ref rejected
    const dupRef = await admin.request('POST', '/api/payments', {
      bookingCategory: 'VENUE',
      bookingId: eveningBookingId,
      entryType: 'PAYMENT',
      paymentDate: '2026-12-13',
      amount: 5000,
      paymentMethod: 'CARD',
      transactionRef: 'CARD-001',
    });
    assert.equal(dupRef.status, 409);

    // Overpayment rejected
    const overpay = await admin.request('POST', '/api/payments', {
      bookingCategory: 'VENUE',
      bookingId: eveningBookingId,
      entryType: 'PAYMENT',
      paymentDate: '2026-12-13',
      amount: 999999,
      paymentMethod: 'CASH',
    });
    assert.equal(overpay.status, 400);
  });

  await t.test('Test 9 & 10: Cancellation releases availability and refunds adjust financial reports', async () => {
    // Cancel Evening venue booking (agreed 55,000, paid 20,000). Retain 5,000 fee and refund 15,000.
    const cancelRes = await admin.request('POST', `/api/venues/bookings/${eveningBookingId}/cancel`, {
      cancellationFee: 5000,
      cancellationReason: 'Family emergency',
      refundAmount: 15000,
      refundMethod: 'BANK_TRANSFER',
      refundTransactionRef: 'REFUND-EVE-001',
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.booking.bookingStatus, 'CANCELLED');
    assert.equal(cancelRes.data.booking.effectiveRevenue, 5000);
    assert.equal(cancelRes.data.booking.netPaid, 5000);
    assert.equal(cancelRes.data.booking.balanceDue, 0);

    // Evening slot on 2026-12-20 must now be available again!
    const availAfter = await admin.request('GET', `/api/venues/${venueId}/availability?date=2026-12-20`);
    assert.equal(availAfter.data.availability.evening.available, true);

    // Cancel homestayBooking1Id (12,000 agreed, 5,000 paid -> 0 fee, 5,000 refund) -> Room 101 released for Dec 20-23
    const cancelHms = await admin.request('POST', `/api/homestay/bookings/${homestayBooking1Id}/status`, {
      status: 'CANCELLED',
      cancellationFee: 0,
      cancellationReason: 'Changed travel dates',
      refundAmount: 5000,
      refundMethod: 'CASH',
    });
    assert.equal(cancelHms.status, 200);

    // With 1-day turnover buffer active (sameDayTurnoverRes is 23-25), Dec 20-22 is free while Dec 20-23 waits for buffer
    const availHmsBuffer = await admin.request(
      'GET',
      `/api/homestay/availability?propertyId=${propertyId}&checkInDate=2026-12-20&checkOutDate=2026-12-22`
    );
    assert.equal(availHmsBuffer.data.rooms.find((r: { id: string }) => r.id === room101Id).available, true);

    // Restore same-day turnover -> Dec 20-23 is immediately available as well
    await admin.request('PUT', `/api/homestay/properties/${propertyId}`, { allowSameDayTurnover: true });
    const availHms = await admin.request(
      'GET',
      `/api/homestay/availability?propertyId=${propertyId}&checkInDate=2026-12-20&checkOutDate=2026-12-23`
    );
    const r101 = availHms.data.rooms.find((r: { id: string }) => r.id === room101Id);
    assert.equal(r101.available, true);

    // Verify refunds appear accurately in Cancelled Bookings & Payment Collection History reports
    const cancelledRpt = await admin.request(
      'GET',
      '/api/analytics/reports/cancelled_bookings?startDate=2026-12-01&endDate=2026-12-31'
    );
    assert.equal(cancelledRpt.status, 200);
    assert.equal(cancelledRpt.data.report.rows.length, 2);

    const payRpt = await admin.request(
      'GET',
      '/api/analytics/reports/payment_collection_history?startDate=2026-12-01&endDate=2026-12-31'
    );
    assert.equal(payRpt.status, 200);
    const refundRows = payRpt.data.report.rows.filter((r: { entryType: string }) => r.entryType === 'REFUND');
    assert.equal(refundRows.length, 2);
  });

  await t.test('Test 11 & 13: Editing booking updates calendar without duplicate entries & search/filters work', async () => {
    // Reschedule Full Day booking from 2026-12-22 to 2026-12-29
    const editRes = await admin.request('PUT', `/api/venues/bookings/${fullDayBookingId}`, {
      eventDate: '2026-12-29',
    });
    assert.equal(editRes.status, 200);

    // 2026-12-22 should now be free for Morning & Evening
    const oldAvail = await admin.request('GET', `/api/venues/${venueId}/availability?date=2026-12-22`);
    assert.equal(oldAvail.data.availability.fullDay.available, true);

    // Central calendar search for Singh should find exactly 1 entry on 2026-12-29
    const calRes = await admin.request(
      'GET',
      '/api/calendar?startDate=2026-12-01&endDate=2026-12-31&filter=FULL_DAY&search=Singh'
    );
    assert.equal(calRes.status, 200);
    assert.equal(calRes.data.events.length, 1);
    assert.equal(calRes.data.events[0].date, '2026-12-29');

    // Test all calendar filters
    for (const flt of ['ALL', 'VENUE', 'HOMESTAY', 'HALF_DAY', 'FULL_DAY', 'MORNING', 'EVENING', 'CHECK_IN', 'CHECK_OUT']) {
      const fRes = await admin.request(
        'GET',
        `/api/calendar?startDate=2026-12-01&endDate=2026-12-31&filter=${flt}`
      );
      assert.equal(fRes.status, 200);
    }
  });

  await t.test('Test 14: Expenses, Profitability Ledger & Dashboard match exact DB figures', async () => {
    const exp1 = await admin.request('POST', '/api/expenses', {
      expenseDate: '2026-12-20',
      category: 'DECORATION',
      title: 'Mandap Floral Setup',
      amount: 12000,
      scope: 'VENUE_BOOKING',
      venueBookingId: morningBookingId,
      paymentMethod: 'UPI',
    });
    assert.equal(exp1.status, 201);

    const exp2 = await admin.request('POST', '/api/expenses', {
      expenseDate: '2026-12-21',
      category: 'HOUSEKEEPING',
      title: 'Deep Cleaning & Linen',
      amount: 3000,
      scope: 'PROPERTY',
      propertyId,
      paymentMethod: 'CASH',
    });
    assert.equal(exp2.status, 201);

    const exp3 = await admin.request('POST', '/api/expenses', {
      expenseDate: '2026-12-21',
      category: 'STAFF',
      title: 'Front Desk Monthly Salary',
      amount: 10000,
      scope: 'GENERAL',
      paymentMethod: 'BANK_TRANSFER',
    });
    assert.equal(exp3.status, 201);

    const dash = await admin.request(
      'GET',
      '/api/analytics/dashboard?preset=custom&startDate=2026-12-01&endDate=2026-12-31'
    );
    assert.equal(dash.status, 200);

    const prof = await admin.request(
      'GET',
      '/api/analytics/profitability?preset=custom&startDate=2026-12-01&endDate=2026-12-31'
    );
    assert.equal(prof.status, 200);

    // Dashboard & Profitability Ledger must match exact values
    assert.equal(dash.data.kpis.totalExpenses, 25000);
    assert.equal(prof.data.overall.totalExpenses, 25000);
    assert.equal(dash.data.kpis.totalRevenue, prof.data.overall.totalRevenue);
    assert.equal(dash.data.kpis.netProfit, prof.data.overall.netProfit);
    assert.equal(dash.data.kpis.netProfit, dash.data.kpis.totalRevenue - 25000);
  });

  await t.test('Test 12: Payment Receipt PDF, Booking Confirmations & All 14 PDF and Excel Reports download cleanly', async () => {
    const rcpt = await admin.request('GET', `/api/payments/${payment2Id}/receipt.pdf`);
    assert.equal(rcpt.status, 200);
    assert.ok(rcpt.headers.get('content-type')?.includes('application/pdf'));
    assert.equal((rcpt.data as Buffer).subarray(0, 5).toString(), '%PDF-');

    const venueConf = await admin.request('GET', `/api/venues/bookings/${morningBookingId}/confirmation.pdf`);
    assert.equal(venueConf.status, 200);
    assert.ok(venueConf.headers.get('content-type')?.includes('application/pdf'));
    assert.equal((venueConf.data as Buffer).subarray(0, 5).toString(), '%PDF-');

    const hmsConf = await admin.request('GET', `/api/homestay/bookings/${homestayBooking1Id}/confirmation.pdf`);
    assert.equal(hmsConf.status, 200);
    assert.ok(hmsConf.headers.get('content-type')?.includes('application/pdf'));
    assert.equal((hmsConf.data as Buffer).subarray(0, 5).toString(), '%PDF-');

    const allReports: ReportType[] = [
      'daily_bookings',
      'weekly_bookings',
      'monthly_bookings',
      'venue_half_vs_full',
      'venue_morning_vs_evening',
      'homestay_occupancy',
      'room_wise_revenue',
      'property_wise_revenue',
      'customer_booking_history',
      'outstanding_payments',
      'payment_collection_history',
      'expenses',
      'net_profit',
      'cancelled_bookings',
    ];

    for (const rType of allReports) {
      const pdfRes = await admin.request(
        'GET',
        `/api/analytics/reports/${rType}/export?format=pdf&startDate=2026-12-01&endDate=2026-12-31`
      );
      assert.equal(pdfRes.status, 200, `PDF export failed for ${rType}`);
      assert.equal((pdfRes.data as Buffer).subarray(0, 5).toString(), '%PDF-', `Invalid PDF magic for ${rType}`);

      const xlsxRes = await admin.request(
        'GET',
        `/api/analytics/reports/${rType}/export?format=xlsx&startDate=2026-12-01&endDate=2026-12-31`
      );
      assert.equal(xlsxRes.status, 200, `XLSX export failed for ${rType}`);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsxRes.data as Buffer);
      assert.ok(wb.worksheets.length >= 1, `Empty Excel workbook for ${rType}`);
    }
  });

  await t.test('RBAC Roles & Contact Masking Enforcement', async () => {
    const staffCreate = await admin.request('POST', '/api/staff/users', {
      name: 'Front Desk Staff',
      email: 'staff@novus-crm.in',
      role: 'STAFF',
      password: 'StaffPassword123',
    });
    assert.equal(staffCreate.status, 201);

    const staffClient = new HttpClient(serverInfo.baseUrl);
    const loginStaff = await staffClient.request('POST', '/api/auth/login', {
      email: 'staff@novus-crm.in',
      password: 'StaffPassword123',
    });
    assert.equal(loginStaff.status, 200);

    // Staff cannot view profitability or payments or export reports by default
    const profRes = await staffClient.request('GET', '/api/analytics/profitability');
    assert.equal(profRes.status, 403);
    const payRes = await staffClient.request('GET', '/api/payments');
    assert.equal(payRes.status, 403);

    // Staff customer contact info must be masked
    const custRes = await staffClient.request('GET', '/api/customers');
    assert.equal(custRes.status, 200);
    assert.ok(custRes.data.customers[0].phone.includes('•'));
  });

  await t.test('Test 15: Persistence across logout, server restart, and re-login', async () => {
    await admin.request('POST', '/api/auth/logout');
    const afterLogout = await admin.request('GET', '/api/auth/me');
    assert.equal(afterLogout.status, 401);

    // Simulate complete server restart
    await new Promise<void>((resolve) => serverInfo.server.close(() => resolve()));
    closeDb();
    serverInfo = await startTestServer();

    const admin2 = new HttpClient(serverInfo.baseUrl);
    const relogin = await admin2.request('POST', '/api/auth/login', {
      email: 'superadmin@novus-crm.in',
      password: 'Admin@123',
    });
    assert.equal(relogin.status, 200);

    const bookingsAfterRestart = await admin2.request('GET', '/api/bookings');
    assert.equal(bookingsAfterRestart.status, 200);
    assert.ok(bookingsAfterRestart.data.bookings.length >= 4);

    const logsRes = await admin2.request('GET', '/api/staff/activity-logs');
    assert.equal(logsRes.status, 200);
    assert.ok(logsRes.data.logs.length >= 10);
  });

  await new Promise<void>((resolve) => serverInfo.server.close(() => resolve()));
  cleanupTestArtifacts();
});
