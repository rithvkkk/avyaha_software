import crypto from 'node:crypto';
import { DEFAULT_SYSTEM_SETTINGS } from '../../shared/types.js';
import { hashPassword } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';
import { Db, getDb } from './connection.js';

// Increase when indexes or defaults change; they are re-applied once per database.
const SCHEMA_VERSION = 1;

let ready: { uri: string | undefined; done: Promise<void> } | null = null;

/** Connects and prepares the database once per server instance. */
export async function readyDb(): Promise<Db> {
  const db = await getDb();
  const uri = process.env.MONGODB_URI;
  if (!ready || ready.uri !== uri) {
    const done = initializeDatabase(db);
    ready = { uri, done };
    done.catch(() => {
      ready = null;
    });
  }
  await ready.done;
  return db;
}

export function resetReadyState(): void {
  ready = null;
}

async function initializeDatabase(db: Db): Promise<void> {
  const meta = await db.meta.get('schema');
  if (meta?.version !== SCHEMA_VERSION) {
    await createIndexes(db);
    await seedDefaults(db);
    await db.meta.upsert('schema', { version: SCHEMA_VERSION, updated_at: nowIso() });
  }
  await bootstrapFirstAdmin(db);
}

async function createIndexes(db: Db): Promise<void> {
  const c = (name: string) => db.raw.collection(name);
  await Promise.all([
    c('users').createIndex({ email: 1 }, { unique: true }),
    c('sessions').createIndex({ token_hash: 1 }, { unique: true }),
    c('sessions').createIndex({ user_id: 1 }),
    c('sessions').createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
    c('login_attempts').createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
    c('customers').createIndex({ phone_normalized: 1 }, { unique: true }),
    c('customers').createIndex({ updated_at: -1 }),
    c('venues').createIndex({ name: 1 }, { unique: true }),
    c('venue_bookings').createIndex({ booking_code: 1 }, { unique: true }),
    c('venue_bookings').createIndex({ venue_id: 1, event_date: 1 }),
    c('venue_bookings').createIndex({ event_date: 1 }),
    c('venue_bookings').createIndex({ customer_id: 1 }),
    c('properties').createIndex({ name: 1 }, { unique: true }),
    c('room_categories').createIndex({ name_key: 1 }, { unique: true }),
    c('rooms').createIndex({ property_id: 1, room_number: 1 }, { unique: true }),
    c('homestay_bookings').createIndex({ booking_code: 1 }, { unique: true }),
    c('homestay_bookings').createIndex({ property_id: 1, check_in_date: 1, check_out_date: 1 }),
    c('homestay_bookings').createIndex({ check_in_date: 1 }),
    c('homestay_bookings').createIndex({ customer_id: 1 }),
    c('payments').createIndex({ receipt_number: 1 }, { unique: true }),
    c('payments').createIndex({ booking_id: 1 }),
    c('payments').createIndex({ customer_id: 1 }),
    c('payments').createIndex({ payment_date: -1 }),
    // The same UPI / bank reference cannot be recorded twice unless the first entry was voided.
    c('payments').createIndex(
      { payment_method: 1, transaction_ref_key: 1 },
      { unique: true, partialFilterExpression: { is_voided: false, transaction_ref_key: { $type: 'string' } } }
    ),
    c('expenses').createIndex({ expense_code: 1 }, { unique: true }),
    c('expenses').createIndex({ expense_date: -1 }),
    c('expenses').createIndex({ venue_booking_id: 1 }),
    c('expenses').createIndex({ homestay_booking_id: 1 }),
    c('blocked_dates').createIndex({ target_type: 1, start_date: 1, end_date: 1 }),
    c('activity_logs').createIndex({ created_at: -1 }),
  ]);
}

async function seedDefaults(db: Db): Promise<void> {
  const now = nowIso();
  for (const [key, value] of Object.entries(DEFAULT_SYSTEM_SETTINGS)) {
    await db.settings.ensure({ _id: key }, { value, updated_by: null, updated_at: now });
  }

  const categories: Array<[string, string, boolean]> = [
    ['Standard Room', 'Comfortable room with essential amenities', false],
    ['Deluxe Room', 'Spacious upgraded room with enhanced views', false],
    ['Premium Room', 'Luxury suite with premium furnishings', false],
    ['Family Room', 'Multi-bed accommodation ideal for families', false],
    ['Entire Property', 'Full exclusive booking of the entire homestay property', true],
  ];
  for (const [name, description, entire] of categories) {
    await db.room_categories.ensure(
      { name_key: name.toLowerCase() },
      {
        _id: crypto.randomUUID(),
        name,
        description,
        is_system: 1,
        is_entire_property: entire ? 1 : 0,
        created_at: now,
      }
    );
  }

  if ((await db.venues.count()) === 0) {
    await db.venues.ensure(
      { name: 'Main Banquet & Event Venue' },
      {
        _id: crypto.randomUUID(),
        code: 'VEN',
        address: 'Bengaluru, Karnataka',
        capacity: 500,
        description: 'Primary event venue supporting independent Morning, Evening, and Full Day slots.',
        morning_base_price: 45000,
        evening_base_price: 55000,
        full_day_base_price: 90000,
        is_active: 1,
        created_at: now,
        updated_at: now,
      }
    );
  }
}

/**
 * Creates the first Super Admin from environment variables. There is no built-in password:
 * the account must choose its own password at first sign-in.
 */
async function bootstrapFirstAdmin(db: Db): Promise<void> {
  if (await db.users.one({})) return;
  const email = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.INITIAL_ADMIN_PASSWORD;
  if (!email || !password || password.length < 8) {
    console.warn(
      '[Novus] No users exist yet. Set INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD (8+ characters), then restart.'
    );
    return;
  }
  const now = nowIso();
  await db.users.ensure(
    { email },
    {
      _id: crypto.randomUUID(),
      name: 'Super Admin',
      phone: null,
      role: 'SUPER_ADMIN',
      password_hash: await hashPassword(password),
      must_change_password: true,
      is_active: 1,
      last_login_at: null,
      created_at: now,
      updated_at: now,
    }
  );
}
