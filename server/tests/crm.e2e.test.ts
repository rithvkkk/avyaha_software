import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import ExcelJS from 'exceljs';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import { ReportType } from '../../shared/types.js';
import { closeDb, getDb } from '../db/connection.js';
import { resetReadyState } from '../db/schema.js';
import { createApp } from '../app.js';
import { addDaysYmd, todayYmd } from '../utils/dates.js';

const ADMIN_EMAIL = 'owner@example.test';
const ADMIN_PASSWORD = 'Chosen-Password-1';
const TEMP_PASSWORD = 'Temporary-Password-1';

// Always in the future, so the suite does not start failing as the calendar moves on.
const YEAR = Number(todayYmd().slice(0, 4)) + 1;
const dec = (day: number) => `${YEAR}-12-${String(day).padStart(2, '0')}`;
const DECEMBER = `startDate=${YEAR}-12-01&endDate=${YEAR}-12-31`;

async function startTestServer() {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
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

test('Novus CRM End-to-End Suite', async (t) => {
  // Transactions need a replica set, exactly like MongoDB Atlas provides.
  const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.MONGODB_URI = mongo.getUri();
  process.env.MONGODB_DB = 'novus_test';
  process.env.INITIAL_ADMIN_EMAIL = ADMIN_EMAIL;
  process.env.INITIAL_ADMIN_PASSWORD = TEMP_PASSWORD;
  t.after(async () => {
    await closeDb();
    await mongo.stop();
  });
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
      email: ADMIN_EMAIL,
      password: TEMP_PASSWORD,
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.user.role, 'SUPER_ADMIN');
    assert.equal(loginRes.data.user.mustChangePassword, true);
    assert.equal(loginRes.data.token, undefined, 'the session token must only travel in the cookie');

    // The temporary password only allows choosing a new one.
    const locked = await admin.request('GET', '/api/venues');
    assert.equal(locked.status, 403);
    assert.equal(locked.data.code, 'PASSWORD_CHANGE_REQUIRED');
    const changed = await admin.request('POST', '/api/auth/change-password', {
      currentPassword: TEMP_PASSWORD,
      newPassword: ADMIN_PASSWORD,
    });
    assert.equal(changed.status, 200);

    const venuesRes = await admin.request('GET', '/api/venues');
    assert.equal(venuesRes.status, 200);
    assert.ok(venuesRes.data.venues.length >= 1);
    venueId = venuesRes.data.venues[0].id;
  });

  await t.test('Test 1: Morning and evening venue slots work independently', async () => {
    const date = dec(20);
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
    assert.match(rMorning.data.booking.bookingCode, new RegExp(`^VEN-${YEAR}-\\d{3}$`));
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
      eventDate: dec(20),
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
      eventDate: dec(21),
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
      eventDate: dec(21),
      bookingType: 'FULL_DAY',
      slot: 'FULL_DAY',
      guestCount: 400,
      agreedAmount: 90000,
    });
    assert.equal(resFullBlocked.status, 409);
  });

  await t.test('Test 2: Full-day booking blocks both Morning and Evening slots', async () => {
    const date = dec(22);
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
    const raceDate = dec(24);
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
    fd.append('files', new Blob(['%PDF-1.4 sample contract'], { type: 'application/pdf' }), 'contract.pdf');
    const up = await admin.request('POST', `/api/venues/bookings/${fullDayBookingId}/documents`, fd);
    assert.equal(up.status, 201);
    assert.equal(up.data.documents.length, 1);
    const url = up.data.documents[0].url;
    assert.equal((await admin.request('GET', url)).status, 200);
    assert.equal((await new HttpClient(serverInfo.baseUrl).request('GET', url)).status, 401, 'files need a sign-in');

    const html = new FormData();
    html.append('files', new Blob(['<script>alert(1)</script>'], { type: 'application/pdf' }), 'page.pdf');
    assert.equal((await admin.request('POST', `/api/venues/bookings/${fullDayBookingId}/documents`, html)).status, 400);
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
      checkInDate: dec(20),
      checkOutDate: dec(23),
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
      checkInDate: dec(20),
      checkOutDate: dec(23),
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
      checkInDate: dec(21),
      checkOutDate: dec(24),
      adults: 2,
    });
    assert.equal(overlap101.status, 409);

    const overlapEntire = await admin.request('POST', '/api/homestay/bookings', {
      customerName: 'Entire Villa Conflict',
      mobileNumber: '9811111112',
      propertyId,
      roomIds: [entirePropRoomId],
      checkInDate: dec(22),
      checkOutDate: dec(25),
      adults: 6,
    });
    assert.equal(overlapEntire.status, 409);

    // Test 7a: Same-day turnover enabled -> check-in on Dec 23 (prev check-out date) SUCCEEDS!
    const sameDayTurnoverRes = await admin.request('POST', '/api/homestay/bookings', {
      customerName: 'Same Day Guest',
      mobileNumber: '9811111113',
      propertyId,
      roomIds: [room101Id],
      checkInDate: dec(23),
      checkOutDate: dec(25),
      adults: 2,
    });
    assert.equal(sameDayTurnoverRes.status, 201);

    // Test 7b: Disable same-day turnover on property -> check-in on Dec 25 BLOCKED, Dec 26 ALLOWED
    const updProp = await admin.request('PUT', `/api/homestay/properties/${propertyId}`, {
      allowSameDayTurnover: false,
    });
    assert.equal(updProp.status, 200);

    const blockedTurnover = await admin.request('POST', '/api/homestay/bookings', {
      customerName: 'Buffer Blocked Guest',
      mobileNumber: '9811111114',
      propertyId,
      roomIds: [room101Id],
      checkInDate: dec(25),
      checkOutDate: dec(27),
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
        checkInDate: dec(26),
        checkOutDate: dec(28),
        adults: 2,
      }),
      admin.request('POST', '/api/homestay/bookings', {
        customerName: 'Race Guest 2',
        mobileNumber: '9822200002',
        propertyId,
        roomIds: [room102Id],
        checkInDate: dec(27),
        checkOutDate: dec(29),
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
      paymentDate: todayYmd(),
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
      paymentDate: todayYmd(),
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
      paymentDate: todayYmd(),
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

    // Evening slot on Dec 20 must now be available again!
    const availAfter = await admin.request('GET', `/api/venues/${venueId}/availability?date=${dec(20)}`);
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
      `/api/homestay/availability?propertyId=${propertyId}&checkInDate=${dec(20)}&checkOutDate=${dec(22)}`
    );
    assert.equal(availHmsBuffer.data.rooms.find((r: { id: string }) => r.id === room101Id).available, true);

    // Restore same-day turnover -> Dec 20-23 is immediately available as well
    await admin.request('PUT', `/api/homestay/properties/${propertyId}`, { allowSameDayTurnover: true });
    const availHms = await admin.request(
      'GET',
      `/api/homestay/availability?propertyId=${propertyId}&checkInDate=${dec(20)}&checkOutDate=${dec(23)}`
    );
    const r101 = availHms.data.rooms.find((r: { id: string }) => r.id === room101Id);
    assert.equal(r101.available, true);

    // Verify refunds appear accurately in Cancelled Bookings & Payment Collection History reports
    const cancelledRpt = await admin.request(
      'GET',
      `/api/analytics/reports/cancelled_bookings?${DECEMBER}`
    );
    assert.equal(cancelledRpt.status, 200);
    assert.equal(cancelledRpt.data.report.rows.length, 2);

    const payRpt = await admin.request(
      'GET',
      `/api/analytics/reports/payment_collection_history?startDate=${todayYmd()}&endDate=${todayYmd()}`
    );
    assert.equal(payRpt.status, 200);
    const refundRows = payRpt.data.report.rows.filter((r: { entryType: string }) => r.entryType === 'REFUND');
    assert.equal(refundRows.length, 2);
  });

  await t.test('Test 11 & 13: Editing booking updates calendar without duplicate entries & search/filters work', async () => {
    // Reschedule Full Day booking from Dec 22 to Dec 29
    const editRes = await admin.request('PUT', `/api/venues/bookings/${fullDayBookingId}`, {
      eventDate: dec(29),
    });
    assert.equal(editRes.status, 200);

    // Dec 22 should now be free for Morning & Evening
    const oldAvail = await admin.request('GET', `/api/venues/${venueId}/availability?date=${dec(22)}`);
    assert.equal(oldAvail.data.availability.fullDay.available, true);

    // Central calendar search for Singh should find exactly 1 entry on Dec 29
    const calRes = await admin.request(
      'GET',
      `/api/calendar?${DECEMBER}&filter=FULL_DAY&search=Singh`
    );
    assert.equal(calRes.status, 200);
    assert.equal(calRes.data.events.length, 1);
    assert.equal(calRes.data.events[0].date, dec(29));

    // Test all calendar filters
    for (const flt of ['ALL', 'VENUE', 'HOMESTAY', 'HALF_DAY', 'FULL_DAY', 'MORNING', 'EVENING', 'CHECK_IN', 'CHECK_OUT']) {
      const fRes = await admin.request(
        'GET',
        `/api/calendar?${DECEMBER}&filter=${flt}`
      );
      assert.equal(fRes.status, 200);
    }
  });

  await t.test('Test 14: Expenses, Profitability Ledger & Dashboard match exact DB figures', async () => {
    const exp1 = await admin.request('POST', '/api/expenses', {
      expenseDate: dec(20),
      category: 'DECORATION',
      title: 'Mandap Floral Setup',
      amount: 12000,
      scope: 'VENUE_BOOKING',
      venueBookingId: morningBookingId,
      paymentMethod: 'UPI',
    });
    assert.equal(exp1.status, 201);

    const exp2 = await admin.request('POST', '/api/expenses', {
      expenseDate: dec(21),
      category: 'HOUSEKEEPING',
      title: 'Deep Cleaning & Linen',
      amount: 3000,
      scope: 'PROPERTY',
      propertyId,
      paymentMethod: 'CASH',
    });
    assert.equal(exp2.status, 201);

    const exp3 = await admin.request('POST', '/api/expenses', {
      expenseDate: dec(21),
      category: 'STAFF',
      title: 'Front Desk Monthly Salary',
      amount: 10000,
      scope: 'GENERAL',
      paymentMethod: 'BANK_TRANSFER',
    });
    assert.equal(exp3.status, 201);

    const dash = await admin.request(
      'GET',
      `/api/analytics/dashboard?preset=custom&${DECEMBER}`
    );
    assert.equal(dash.status, 200);

    const prof = await admin.request(
      'GET',
      `/api/analytics/profitability?preset=custom&${DECEMBER}`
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
    assert.equal((rcpt.data as Buffer).toString('latin1').match(/\/Type \/Page\b/g)?.length, 1, 'should fit on one page');

    const venueConf = await admin.request('GET', `/api/venues/bookings/${morningBookingId}/confirmation.pdf`);
    assert.equal(venueConf.status, 200);
    assert.ok(venueConf.headers.get('content-type')?.includes('application/pdf'));
    assert.equal((venueConf.data as Buffer).subarray(0, 5).toString(), '%PDF-');
    assert.equal((venueConf.data as Buffer).toString('latin1').match(/\/Type \/Page\b/g)?.length, 1, 'should fit on one page');

    const hmsConf = await admin.request('GET', `/api/homestay/bookings/${homestayBooking1Id}/confirmation.pdf`);
    assert.equal(hmsConf.status, 200);
    assert.ok(hmsConf.headers.get('content-type')?.includes('application/pdf'));
    assert.equal((hmsConf.data as Buffer).subarray(0, 5).toString(), '%PDF-');
    assert.equal((hmsConf.data as Buffer).toString('latin1').match(/\/Type \/Page\b/g)?.length, 1, 'should fit on one page');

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
        `/api/analytics/reports/${rType}/export?format=pdf&${DECEMBER}`
      );
      assert.equal(pdfRes.status, 200, `PDF export failed for ${rType}`);
      assert.equal((pdfRes.data as Buffer).subarray(0, 5).toString(), '%PDF-', `Invalid PDF magic for ${rType}`);

      const xlsxRes = await admin.request(
        'GET',
        `/api/analytics/reports/${rType}/export?format=xlsx&${DECEMBER}`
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
    const ownPassword = await staffClient.request('POST', '/api/auth/change-password', {
      currentPassword: 'StaffPassword123',
      newPassword: 'StaffOwnPassword1',
    });
    assert.equal(ownPassword.status, 200);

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

  await t.test('Staff cannot see money, change prices, or see contacts in printed documents', async () => {
    const staff = new HttpClient(serverInfo.baseUrl);
    await staff.request('POST', '/api/auth/login', { email: 'staff@novus-crm.in', password: 'StaffOwnPassword1' });

    const dash = await staff.request('GET', '/api/analytics/dashboard');
    assert.equal(dash.status, 200);
    for (const key of ['netProfit', 'totalExpenses', 'totalRevenue', 'outstandingPayments']) {
      assert.equal(dash.data.kpis[key], undefined, `${key} must be hidden from staff`);
    }
    assert.equal(dash.data.charts.monthlySeries.length, 0);

    const detail = await staff.request('GET', `/api/venues/bookings/${morningBookingId}`);
    assert.deepEqual(detail.data.booking.payments, []);
    assert.ok(detail.data.booking.primaryPhone.includes('•'));

    const lookup = await staff.request('GET', '/api/customers/lookup?phone=9876511111');
    assert.equal(lookup.data.customer.name, 'Aarav Sharma');
    assert.equal(lookup.data.customer.email, null);

    const stay = (body: object) =>
      staff.request('POST', '/api/homestay/bookings', {
        customerName: 'Walk In',
        mobileNumber: '9700000001',
        propertyId,
        roomIds: [room102Id],
        checkInDate: dec(8),
        checkOutDate: dec(9),
        adults: 1,
        ...body,
      });
    const cheap = await stay({ agreedPrice: 1 });
    assert.equal(cheap.status, 403);
    assert.match(cheap.data.error, /change prices/);
    assert.match((await stay({ discountAmount: 500 })).data.error, /discounts/);
    assert.match((await stay({ advanceAmount: 500 })).data.error, /record payments/);
    const normal = await stay({});
    assert.equal(normal.status, 201);
    const refund = await staff.request('POST', `/api/homestay/bookings/${normal.data.booking.id}/status`, {
      status: 'CANCELLED',
      refundAmount: 100,
    });
    assert.equal(refund.status, 403);
    assert.match(refund.data.error, /issue refunds/);
  });

  await t.test('Repeat bookings keep saved customer details, even when a form sends blanks or masks', async () => {
    const save = (body: object) =>
      admin.request('POST', '/api/customers', { name: 'Meera Iyer', phone: '9700000010', ...body });
    assert.equal((await save({ email: 'meera@example.test', address: '12 Lake Road' })).status, 201);
    await save({ email: '', address: '', alternatePhone: '' });
    const again = await save({ email: 'me•••@example.test', alternatePhone: '97•••••10' });
    assert.equal(again.data.customer.email, 'meera@example.test');
    assert.equal(again.data.customer.address, '12 Lake Road');
    assert.equal(again.data.customer.alternatePhone, null);
  });

  let stayId = '';
  await t.test('Extending a stay recalculates its price; unrelated edits leave it alone', async () => {
    const book = await admin.request('POST', '/api/homestay/bookings', {
      customerName: 'Long Stay',
      mobileNumber: '9700000020',
      propertyId,
      roomIds: [room101Id],
      checkInDate: dec(2),
      checkOutDate: dec(4),
      adults: 2,
    });
    assert.equal(book.data.booking.agreedPrice, 8000);
    stayId = book.data.booking.id;
    const edit = (body: object) => admin.request('PUT', `/api/homestay/bookings/${stayId}`, body);
    const price = async (body: object) => (await edit(body)).data.booking.agreedPrice;

    assert.equal(await price({ checkOutDate: dec(6) }), 16000);
    assert.equal(await price({ agreedPrice: 15000 }), 15000);
    assert.equal(await price({ bookingNotes: 'Late arrival' }), 15000);
    assert.equal((await edit({ adults: 20 })).status, 400, 'capacity applies to edits too');
  });

  await t.test('Cutting a price below what was paid shows a refund due', async () => {
    await admin.request('POST', '/api/payments', {
      bookingCategory: 'HOMESTAY',
      bookingId: stayId,
      amount: 15000,
      paymentMethod: 'CASH',
    });
    const cut = await admin.request('PUT', `/api/homestay/bookings/${stayId}`, { agreedPrice: 10000 });
    assert.equal(cut.data.booking.paymentStatus, 'REFUND_DUE');
    assert.equal(cut.data.booking.refundableAmount, 5000);
  });

  await t.test('A mistaken payment can be voided once, and its reference used again', async () => {
    const pay = () =>
      admin.request('POST', '/api/payments', {
        bookingCategory: 'VENUE',
        bookingId: fullDayBookingId,
        amount: 1000,
        paymentMethod: 'UPI',
        transactionRef: 'VOID-ME-1',
      });
    const first = await pay();
    assert.equal(first.status, 201);
    const voidIt = () =>
      admin.request('POST', `/api/payments/${first.data.payment.id}/void`, { reason: 'Entered on the wrong booking' });
    const voided = await voidIt();
    assert.equal(voided.status, 200);
    assert.equal(voided.data.financials.netPaid, 35000);
    assert.equal((await voidIt()).status, 400);
    assert.equal((await pay()).status, 201);
  });

  await t.test('Simultaneous payments cannot take more than the balance', async () => {
    const before = (await admin.request('GET', `/api/venues/bookings/${fullDayBookingId}`)).data.booking;
    const pay = () =>
      admin.request('POST', '/api/payments', {
        bookingCategory: 'VENUE',
        bookingId: fullDayBookingId,
        amount: before.balanceDue,
        paymentMethod: 'CASH',
      });
    const results = await Promise.all([pay(), pay(), pay()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 400, 400]);
    const after = (await admin.request('GET', `/api/venues/bookings/${fullDayBookingId}`)).data.booking;
    assert.equal(after.netPaid, before.agreedAmount);
  });

  await t.test('No-shows follow the configured policy instead of counting as full revenue', async () => {
    const make = async (day: number) => {
      const r = await admin.request('POST', '/api/venues/bookings', {
        venueId,
        customerName: 'Absent Guest',
        primaryPhone: '9700000030',
        eventName: 'Nobody Came',
        eventType: 'Birthday Party',
        eventDate: dec(day),
        bookingType: 'HALF_DAY',
        slot: 'MORNING',
        guestCount: 20,
        agreedAmount: 40000,
        advanceAmount: 10000,
        advancePaymentMethod: 'CASH',
      });
      return admin.request('POST', `/api/venues/bookings/${r.data.booking.id}/status`, { status: 'NO_SHOW' });
    };
    const advanceOnly = (await make(7)).data.booking;
    assert.equal(advanceOnly.effectiveRevenue, 10000);
    assert.equal(advanceOnly.balanceDue, 0);

    const policy = await admin.request('PUT', '/api/settings/noShowPolicy', { charge: 'FIXED_FEE', fixedFee: 15000 });
    assert.equal(policy.status, 200, JSON.stringify(policy.data));
    const fixed = (await make(8)).data.booking;
    assert.equal(fixed.effectiveRevenue, 15000);
    assert.equal(fixed.balanceDue, 5000);
  });

  await t.test('GST is stored on new bookings and printed on the confirmation', async () => {
    const tax = await admin.request('PUT', '/api/settings/tax', { enabled: true, venueRatePct: 18, homestayRatePct: 12 });
    assert.equal(tax.status, 200, JSON.stringify(tax.data));
    const book = await admin.request('POST', '/api/homestay/bookings', {
      customerName: 'Tax Guest',
      mobileNumber: '9700000040',
      propertyId,
      roomIds: [room102Id],
      checkInDate: dec(2),
      checkOutDate: dec(3),
      adults: 1,
    });
    assert.equal(book.data.booking.gstRate, 12);
    const pdf = await admin.request('GET', `/api/homestay/bookings/${book.data.booking.id}/confirmation.pdf`);
    assert.equal(pdf.status, 200);
    const old = await admin.request('GET', `/api/venues/bookings/${morningBookingId}`);
    assert.equal(old.data.booking.gstRate, 0, 'existing bookings keep the tax they were made with');
  });

  await t.test('Capacity, past dates and invalid input are rejected clearly', async () => {
    const venue = (body: object) =>
      admin.request('POST', '/api/venues/bookings', {
        venueId,
        customerName: 'Check Guest',
        primaryPhone: '9700000050',
        eventName: 'Check Event',
        eventType: 'Wedding',
        eventDate: dec(10),
        bookingType: 'HALF_DAY',
        slot: 'MORNING',
        guestCount: 10,
        agreedAmount: 1000,
        ...body,
      });
    assert.equal((await venue({ guestCount: 99999 })).status, 400);
    const past = addDaysYmd(todayYmd(), -5);
    assert.equal((await venue({ eventDate: past })).data.code, 'PAST_DATE');
    assert.equal((await venue({ eventDate: past, allowPastDate: true })).status, 201);
    assert.equal((await venue({ eventDate: `${YEAR}-02-31` })).status, 400);

    // This used to crash the whole server.
    const bad = await admin.request('GET', '/api/analytics/reports/expenses/export?startDate=%0Abad&endDate=x');
    assert.equal(bad.status, 400);
    assert.equal((await admin.request('GET', '/api/health')).status, 200);
  });

  await t.test('"Entire Property" is not counted as an extra room', async () => {
    const r = await admin.request('GET', `/api/analytics/reports/homestay_occupancy?${DECEMBER}&propertyId=${propertyId}`);
    assert.equal(r.data.report.rows[0].activeRooms, 2);
  });

  await t.test('A manager cannot raise their own access', async () => {
    const perms = (await admin.request('GET', '/api/settings')).data.settings.rolePermissions;
    perms.BOOKING_MANAGER = { ...perms.BOOKING_MANAGER, manageSettings: true, manageStaff: true };
    assert.equal((await admin.request('PUT', '/api/settings/rolePermissions', perms)).status, 200);
    await admin.request('POST', '/api/staff/users', {
      name: 'Booking Manager',
      email: 'manager@novus-crm.in',
      role: 'BOOKING_MANAGER',
      password: 'ManagerPassword1',
    });
    const manager = new HttpClient(serverInfo.baseUrl);
    await manager.request('POST', '/api/auth/login', { email: 'manager@novus-crm.in', password: 'ManagerPassword1' });
    await manager.request('POST', '/api/auth/change-password', {
      currentPassword: 'ManagerPassword1',
      newPassword: 'ManagerPassword2',
    });
    assert.equal((await manager.request('PUT', '/api/settings/rolePermissions', perms)).status, 403);
    const promote = await manager.request('POST', '/api/staff/users', {
      name: 'New Admin',
      email: 'sneaky@novus-crm.in',
      role: 'ADMINISTRATOR',
      password: 'SneakyPassword1',
    });
    assert.equal(promote.status, 403);
  });

  await t.test('Repeated wrong passwords are blocked', async () => {
    const guesser = new HttpClient(serverInfo.baseUrl);
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await guesser.request('POST', '/api/auth/login', { email: 'staff@novus-crm.in', password: `guess-${i}` });
      statuses.push(r.status);
    }
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429, 429]);
  });

  await t.test('Stored totals always match the payment ledger', async () => {
    const db = await getDb();
    const payments = await db.payments.many({ is_voided: false });
    for (const b of [...(await db.venue_bookings.many()), ...(await db.homestay_bookings.many())]) {
      const sum = (type: string) =>
        payments.filter((p) => p.booking_id === b.id && p.entry_type === type).reduce((n, p) => n + p.amount, 0);
      assert.equal(b.total_paid, sum('PAYMENT'), b.booking_code);
      assert.equal(b.total_refunded, sum('REFUND'), b.booking_code);
    }
  });

  await t.test('Test 15: Persistence across logout, server restart, and re-login', async () => {
    await admin.request('POST', '/api/auth/logout');
    const afterLogout = await admin.request('GET', '/api/auth/me');
    assert.equal(afterLogout.status, 401);

    // Simulate complete server restart
    await new Promise<void>((resolve) => serverInfo.server.close(() => resolve()));
    await closeDb();
    resetReadyState();
    serverInfo = await startTestServer();

    const admin2 = new HttpClient(serverInfo.baseUrl);
    const relogin = await admin2.request('POST', '/api/auth/login', {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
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
});
