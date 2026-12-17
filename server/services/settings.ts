import { z } from 'zod';
import {
  ALL_PERMISSIONS,
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_SYSTEM_SETTINGS,
  RolePermissionsMatrix,
  SystemSettings,
  UserRole,
} from '../../shared/types.js';
import { Db } from '../db/connection.js';
import { nowIso } from '../utils/dates.js';

const text = z.string().trim().max(300);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM');
const prefix = z.string().trim().regex(/^[A-Za-z0-9]{2,8}$/, 'Prefix must be 2–8 letters or numbers');
const pct = z.coerce.number().min(0).max(100);
const permissionRow = z.partialRecord(
  z.enum(ALL_PERMISSIONS.map((p) => p.key) as [string, ...string[]]),
  z.boolean()
);

export const SETTINGS_SCHEMAS = {
  business: z
    .object({
      businessName: text.min(1),
      tagline: text,
      address: text,
      phone: text,
      email: text,
      gstNumber: text,
      currencySymbol: text,
      currencyCode: text,
      invoiceFooter: text,
    })
    .partial(),
  venueSlots: z
    .object({
      morningStart: time,
      morningEnd: time,
      eveningStart: time,
      eveningEnd: time,
      fullDayStart: time,
      fullDayEnd: time,
      releaseNoShowSlot: z.boolean(),
    })
    .partial(),
  homestayPolicy: z
    .object({
      defaultCheckInTime: time,
      defaultCheckOutTime: time,
      allowSameDayTurnover: z.boolean(),
      weekendDays: z.array(z.number().int().min(0).max(6)).max(7),
    })
    .partial(),
  noShowPolicy: z
    .object({
      charge: z.enum(['ADVANCE_ONLY', 'FULL_AMOUNT', 'FIXED_FEE']),
      fixedFee: z.coerce.number().min(0),
    })
    .partial(),
  tax: z.object({ enabled: z.boolean(), venueRatePct: pct, homestayRatePct: pct }).partial(),
  bookingPrefixes: z.object({ venue: prefix, homestay: prefix, receipt: prefix, expense: prefix }).partial(),
  rolePermissions: z
    .object({
      SUPER_ADMIN: permissionRow,
      ADMINISTRATOR: permissionRow,
      BOOKING_MANAGER: permissionRow,
      ACCOUNTS_MANAGER: permissionRow,
      STAFF: permissionRow,
    })
    .partial(),
} satisfies Record<keyof SystemSettings, z.ZodType>;

export async function getSystemSettings(db: Db): Promise<SystemSettings> {
  const stored = new Map((await db.settings.many()).map((r) => [String(r.id), r.value ?? {}]));
  const merged = {} as Record<string, unknown>;
  for (const [key, defaults] of Object.entries(DEFAULT_SYSTEM_SETTINGS)) {
    merged[key] = { ...defaults, ...(stored.get(key) as object | undefined) };
  }

  const matrix = (stored.get('rolePermissions') ?? {}) as Partial<RolePermissionsMatrix>;
  merged.rolePermissions = Object.fromEntries(
    (Object.keys(DEFAULT_ROLE_PERMISSIONS) as UserRole[]).map((role) => [
      role,
      // Super Admin always keeps full control so nobody can lock themselves out.
      role === 'SUPER_ADMIN'
        ? DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN
        : { ...DEFAULT_ROLE_PERMISSIONS[role], ...matrix[role] },
    ])
  );
  return merged as unknown as SystemSettings;
}

export async function updateSystemSettingsSection(
  db: Db,
  section: keyof SystemSettings,
  value: object,
  updatedBy: string | null
): Promise<SystemSettings> {
  const current = await getSystemSettings(db);
  await db.settings.upsert(section, {
    value: { ...current[section], ...value },
    updated_by: updatedBy,
    updated_at: nowIso(),
  });
  return getSystemSettings(db);
}
