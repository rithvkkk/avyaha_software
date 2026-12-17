import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { DEFAULT_SYSTEM_SETTINGS } from '../../shared/types.js';
import { hashPassword } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';

export function initializeDatabase(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      phone TEXT,
      role TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN','ADMINISTRATOR','BOOKING_MANAGER','ACCOUNTS_MANAGER','STAFF')),
      password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      phone_normalized TEXT NOT NULL UNIQUE,
      alternate_phone TEXT,
      email TEXT,
      address TEXT,
      notes TEXT,
      created_by TEXT REFERENCES users(id),
      updated_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);

    CREATE TABLE IF NOT EXISTS venues (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL DEFAULT 'VEN',
      address TEXT,
      capacity INTEGER NOT NULL DEFAULT 500,
      description TEXT,
      morning_base_price REAL NOT NULL DEFAULT 0,
      evening_base_price REAL NOT NULL DEFAULT 0,
      full_day_base_price REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS venue_bookings (
      id TEXT PRIMARY KEY,
      booking_code TEXT NOT NULL UNIQUE,
      venue_id TEXT NOT NULL REFERENCES venues(id),
      customer_id TEXT NOT NULL REFERENCES customers(id),
      customer_name TEXT NOT NULL,
      primary_phone TEXT NOT NULL,
      alternate_phone TEXT,
      email TEXT,
      address TEXT,
      event_name TEXT NOT NULL,
      event_type TEXT NOT NULL,
      event_date TEXT NOT NULL,
      booking_type TEXT NOT NULL CHECK (booking_type IN ('HALF_DAY','FULL_DAY')),
      slot TEXT NOT NULL CHECK (slot IN ('MORNING','EVENING','FULL_DAY')),
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      guest_count INTEGER NOT NULL DEFAULT 0,
      agreed_amount REAL NOT NULL CHECK (agreed_amount >= 0),
      payment_due_date TEXT,
      special_instructions TEXT,
      internal_notes TEXT,
      booking_status TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (booking_status IN ('CONFIRMED','COMPLETED','CANCELLED','NO_SHOW')),
      cancellation_fee REAL NOT NULL DEFAULT 0,
      cancellation_reason TEXT,
      cancelled_at TEXT,
      cancelled_by TEXT REFERENCES users(id),
      created_by TEXT REFERENCES users(id),
      updated_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_venue_bookings_date ON venue_bookings(venue_id, event_date);
    CREATE INDEX IF NOT EXISTS idx_venue_bookings_customer ON venue_bookings(customer_id);
    CREATE INDEX IF NOT EXISTS idx_venue_bookings_status ON venue_bookings(booking_status);

    CREATE TABLE IF NOT EXISTS venue_slot_locks (
      venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
      event_date TEXT NOT NULL,
      slot_half TEXT NOT NULL CHECK (slot_half IN ('MORNING','EVENING')),
      booking_id TEXT NOT NULL REFERENCES venue_bookings(id) ON DELETE CASCADE,
      PRIMARY KEY (venue_id, event_date, slot_half)
    );
    CREATE INDEX IF NOT EXISTS idx_venue_slot_locks_booking ON venue_slot_locks(booking_id);

    CREATE TABLE IF NOT EXISTS venue_booking_documents (
      id TEXT PRIMARY KEY,
      venue_booking_id TEXT NOT NULL REFERENCES venue_bookings(id) ON DELETE CASCADE,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      uploaded_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS properties (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      address TEXT NOT NULL,
      contact_number TEXT NOT NULL,
      description TEXT,
      photos_json TEXT NOT NULL DEFAULT '[]',
      total_rooms_configured INTEGER NOT NULL DEFAULT 0,
      max_guest_capacity INTEGER NOT NULL DEFAULT 10,
      facilities_json TEXT NOT NULL DEFAULT '[]',
      check_in_time TEXT NOT NULL DEFAULT '14:00',
      check_out_time TEXT NOT NULL DEFAULT '11:00',
      base_price REAL NOT NULL DEFAULT 0,
      weekend_price REAL NOT NULL DEFAULT 0,
      seasonal_pricing_json TEXT NOT NULL DEFAULT '[]',
      allow_same_day_turnover INTEGER,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      description TEXT,
      is_system INTEGER NOT NULL DEFAULT 0,
      is_entire_property INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
      room_number TEXT NOT NULL,
      category_id TEXT NOT NULL REFERENCES room_categories(id),
      category_name TEXT NOT NULL,
      capacity INTEGER NOT NULL DEFAULT 2,
      beds_count INTEGER NOT NULL DEFAULT 1,
      facilities_json TEXT NOT NULL DEFAULT '[]',
      photos_json TEXT NOT NULL DEFAULT '[]',
      price_per_night REAL NOT NULL CHECK (price_per_night >= 0),
      weekend_price_per_night REAL,
      additional_guest_charge REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','MAINTENANCE','BLOCKED','INACTIVE')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(property_id, room_number)
    );
    CREATE INDEX IF NOT EXISTS idx_rooms_property ON rooms(property_id);

    CREATE TABLE IF NOT EXISTS homestay_bookings (
      id TEXT PRIMARY KEY,
      booking_code TEXT NOT NULL UNIQUE,
      property_id TEXT NOT NULL REFERENCES properties(id),
      customer_id TEXT NOT NULL REFERENCES customers(id),
      customer_name TEXT NOT NULL,
      mobile_number TEXT NOT NULL,
      alternate_number TEXT,
      email TEXT,
      address TEXT,
      check_in_date TEXT NOT NULL,
      check_out_date TEXT NOT NULL,
      nights INTEGER NOT NULL CHECK (nights >= 1),
      adults INTEGER NOT NULL DEFAULT 1,
      children INTEGER NOT NULL DEFAULT 0,
      additional_guests INTEGER NOT NULL DEFAULT 0,
      special_requests TEXT,
      room_subtotal REAL NOT NULL DEFAULT 0,
      additional_guest_total REAL NOT NULL DEFAULT 0,
      extra_charges_json TEXT NOT NULL DEFAULT '[]',
      extra_charges_total REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      discount_reason TEXT,
      calculated_total REAL NOT NULL DEFAULT 0,
      agreed_price REAL NOT NULL CHECK (agreed_price >= 0),
      payment_due_date TEXT,
      booking_notes TEXT,
      booking_status TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (booking_status IN ('CONFIRMED','UPCOMING','CHECKED_IN','CHECKED_OUT','CANCELLED','NO_SHOW')),
      actual_check_in_at TEXT,
      actual_check_out_at TEXT,
      cancellation_fee REAL NOT NULL DEFAULT 0,
      cancellation_reason TEXT,
      cancelled_at TEXT,
      cancelled_by TEXT REFERENCES users(id),
      created_by TEXT REFERENCES users(id),
      updated_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_homestay_bookings_dates ON homestay_bookings(property_id, check_in_date, check_out_date);
    CREATE INDEX IF NOT EXISTS idx_homestay_bookings_customer ON homestay_bookings(customer_id);
    CREATE INDEX IF NOT EXISTS idx_homestay_bookings_status ON homestay_bookings(booking_status);

    CREATE TABLE IF NOT EXISTS homestay_booking_rooms (
      id TEXT PRIMARY KEY,
      homestay_booking_id TEXT NOT NULL REFERENCES homestay_bookings(id) ON DELETE CASCADE,
      room_id TEXT NOT NULL REFERENCES rooms(id),
      room_number TEXT NOT NULL,
      category_name TEXT NOT NULL,
      nightly_rate REAL NOT NULL,
      subtotal REAL NOT NULL,
      UNIQUE(homestay_booking_id, room_id)
    );
    CREATE INDEX IF NOT EXISTS idx_hbr_room ON homestay_booking_rooms(room_id);

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      receipt_number TEXT NOT NULL UNIQUE,
      booking_category TEXT NOT NULL CHECK (booking_category IN ('VENUE','HOMESTAY')),
      venue_booking_id TEXT REFERENCES venue_bookings(id),
      homestay_booking_id TEXT REFERENCES homestay_bookings(id),
      booking_code TEXT NOT NULL,
      customer_id TEXT NOT NULL REFERENCES customers(id),
      customer_name TEXT NOT NULL,
      entry_type TEXT NOT NULL DEFAULT 'PAYMENT' CHECK (entry_type IN ('PAYMENT','REFUND')),
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL CHECK (amount > 0),
      payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH','UPI','BANK_TRANSFER','CARD','OTHER')),
      transaction_ref TEXT,
      notes TEXT,
      is_voided INTEGER NOT NULL DEFAULT 0,
      created_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_payments_venue_booking ON payments(venue_booking_id);
    CREATE INDEX IF NOT EXISTS idx_payments_homestay_booking ON payments(homestay_booking_id);
    CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments(customer_id);
    CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_unique_tx_ref
      ON payments(payment_method, transaction_ref)
      WHERE transaction_ref IS NOT NULL AND TRIM(transaction_ref) <> '' AND is_voided = 0;

    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      expense_code TEXT NOT NULL UNIQUE,
      expense_date TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('STAFF','CLEANING','MAINTENANCE','ELECTRICITY','WATER','DECORATION','LAUNDRY','HOUSEKEEPING','REPAIRS','PROPERTY_OPERATIONS','OTHER')),
      title TEXT NOT NULL,
      amount REAL NOT NULL CHECK (amount > 0),
      scope TEXT NOT NULL CHECK (scope IN ('VENUE_BOOKING','HOMESTAY_BOOKING','PROPERTY','VENUE','GENERAL')),
      venue_id TEXT REFERENCES venues(id),
      venue_booking_id TEXT REFERENCES venue_bookings(id),
      property_id TEXT REFERENCES properties(id),
      homestay_booking_id TEXT REFERENCES homestay_bookings(id),
      payment_method TEXT NOT NULL DEFAULT 'CASH' CHECK (payment_method IN ('CASH','UPI','BANK_TRANSFER','CARD','OTHER')),
      vendor_name TEXT,
      reference_no TEXT,
      notes TEXT,
      created_by TEXT REFERENCES users(id),
      updated_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
    CREATE INDEX IF NOT EXISTS idx_expenses_scope ON expenses(scope);
    CREATE INDEX IF NOT EXISTS idx_expenses_property ON expenses(property_id);

    CREATE TABLE IF NOT EXISTS blocked_dates (
      id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL CHECK (target_type IN ('VENUE','PROPERTY','ROOM')),
      venue_id TEXT REFERENCES venues(id) ON DELETE CASCADE,
      property_id TEXT REFERENCES properties(id) ON DELETE CASCADE,
      room_id TEXT REFERENCES rooms(id) ON DELETE CASCADE,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      slot TEXT CHECK (slot IN ('MORNING','EVENING','FULL_DAY')),
      reason TEXT NOT NULL,
      created_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_blocked_dates_range ON blocked_dates(target_type, start_date, end_date);

    CREATE TABLE IF NOT EXISTS activity_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT REFERENCES users(id),
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      entity_code TEXT,
      summary TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_activity_logs_entity ON activity_logs(entity_type, entity_id);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_by TEXT REFERENCES users(id),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS booking_sequences (
      prefix_year TEXT PRIMARY KEY,
      last_seq INTEGER NOT NULL DEFAULT 0
    );
  `);

  bootstrapDefaults(db);
}

function bootstrapDefaults(db: DatabaseSync): void {
  const now = nowIso();

  // 1. Default System Settings
  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)'
  );
  insertSetting.run('business', JSON.stringify(DEFAULT_SYSTEM_SETTINGS.business), now);
  const bizRow = db.prepare("SELECT value_json FROM settings WHERE key = 'business'").get() as
    | { value_json: string }
    | undefined;
  if (bizRow && bizRow.value_json.includes('Novus Hospitality')) {
    db.prepare("UPDATE settings SET value_json = ?, updated_at = ? WHERE key = 'business'").run(
      JSON.stringify(DEFAULT_SYSTEM_SETTINGS.business),
      now
    );
  }
  insertSetting.run('venueSlots', JSON.stringify(DEFAULT_SYSTEM_SETTINGS.venueSlots), now);
  insertSetting.run('homestayPolicy', JSON.stringify(DEFAULT_SYSTEM_SETTINGS.homestayPolicy), now);
  insertSetting.run('bookingPrefixes', JSON.stringify(DEFAULT_SYSTEM_SETTINGS.bookingPrefixes), now);
  insertSetting.run('rolePermissions', JSON.stringify(DEFAULT_SYSTEM_SETTINGS.rolePermissions), now);

  // 2. Default Room Categories
  const categories = [
    { name: 'Standard Room', description: 'Comfortable room with essential amenities', isEntire: 0 },
    { name: 'Deluxe Room', description: 'Spacious upgraded room with enhanced views', isEntire: 0 },
    { name: 'Premium Room', description: 'Luxury suite with premium furnishings', isEntire: 0 },
    { name: 'Family Room', description: 'Multi-bed accommodation ideal for families', isEntire: 0 },
    { name: 'Entire Property', description: 'Full exclusive booking of the entire homestay property', isEntire: 1 },
  ];
  const insertCat = db.prepare(
    `INSERT OR IGNORE INTO room_categories (id, name, description, is_system, is_entire_property, created_at)
     VALUES (?, ?, ?, 1, ?, ?)`
  );
  for (const cat of categories) {
    insertCat.run(crypto.randomUUID(), cat.name, cat.description, cat.isEntire, now);
  }

  // 3. Default Primary Venue if none exists
  const venueCount = (db.prepare('SELECT COUNT(*) as cnt FROM venues').get() as { cnt: number }).cnt;
  if (venueCount === 0) {
    db.prepare(
      `INSERT INTO venues (id, name, code, address, capacity, description, morning_base_price, evening_base_price, full_day_base_price, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      crypto.randomUUID(),
      'Main Banquet & Event Venue',
      'VEN',
      'Bengaluru, Karnataka',
      500,
      'Primary event venue supporting independent Morning, Evening, and Full Day slots.',
      45000,
      55000,
      90000,
      now,
      now
    );
  }

  // 4. Bootstrap Super Admin user ONLY if users table is empty
  const userCount = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
  if (userCount === 0) {
    const adminId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO users (id, name, email, phone, role, password_hash, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'SUPER_ADMIN', ?, 1, ?, ?)`
    ).run(
      adminId,
      'System Super Admin',
      'superadmin@novus-crm.in',
      '+91 80000 00000',
      hashPassword('Admin@123'),
      now,
      now
    );
  }
}
