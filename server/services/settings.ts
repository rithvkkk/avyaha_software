import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_SYSTEM_SETTINGS,
  PermissionKey,
  RolePermissionsMatrix,
  SystemSettings,
  UserRole,
} from '../../shared/types.js';
import { nowIso } from '../utils/dates.js';

export function getSystemSettings(db: DatabaseSync): SystemSettings {
  const rows = db.prepare('SELECT key, value_json FROM settings').all() as {
    key: string;
    value_json: string;
  }[];

  const map = new Map<string, unknown>();
  for (const row of rows) {
    try {
      map.set(row.key, JSON.parse(row.value_json));
    } catch {
      // ignore malformed JSON
    }
  }

  const business = {
    ...DEFAULT_SYSTEM_SETTINGS.business,
    ...((map.get('business') as Partial<SystemSettings['business']>) || {}),
  };
  const venueSlots = {
    ...DEFAULT_SYSTEM_SETTINGS.venueSlots,
    ...((map.get('venueSlots') as Partial<SystemSettings['venueSlots']>) || {}),
  };
  const homestayPolicy = {
    ...DEFAULT_SYSTEM_SETTINGS.homestayPolicy,
    ...((map.get('homestayPolicy') as Partial<SystemSettings['homestayPolicy']>) || {}),
  };
  const bookingPrefixes = {
    ...DEFAULT_SYSTEM_SETTINGS.bookingPrefixes,
    ...((map.get('bookingPrefixes') as Partial<SystemSettings['bookingPrefixes']>) || {}),
  };

  const storedMatrix = (map.get('rolePermissions') as Partial<RolePermissionsMatrix>) || {};
  const rolePermissions: RolePermissionsMatrix = {
    SUPER_ADMIN: { ...DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN, ...(storedMatrix.SUPER_ADMIN || {}) },
    ADMINISTRATOR: { ...DEFAULT_ROLE_PERMISSIONS.ADMINISTRATOR, ...(storedMatrix.ADMINISTRATOR || {}) },
    BOOKING_MANAGER: { ...DEFAULT_ROLE_PERMISSIONS.BOOKING_MANAGER, ...(storedMatrix.BOOKING_MANAGER || {}) },
    ACCOUNTS_MANAGER: { ...DEFAULT_ROLE_PERMISSIONS.ACCOUNTS_MANAGER, ...(storedMatrix.ACCOUNTS_MANAGER || {}) },
    STAFF: { ...DEFAULT_ROLE_PERMISSIONS.STAFF, ...(storedMatrix.STAFF || {}) },
  };
  // Always keep Super Admin locked to full control so nobody locks themselves out
  rolePermissions.SUPER_ADMIN = { ...DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN };

  return {
    business,
    venueSlots,
    homestayPolicy,
    bookingPrefixes,
    rolePermissions,
  };
}

export function getPermissionsForRole(db: DatabaseSync, role: UserRole): Record<PermissionKey, boolean> {
  const settings = getSystemSettings(db);
  return settings.rolePermissions[role] || DEFAULT_ROLE_PERMISSIONS[role];
}

export function updateSystemSettingsSection(
  db: DatabaseSync,
  section: keyof SystemSettings,
  value: unknown,
  updatedBy: string | null
): SystemSettings {
  const now = nowIso();
  const current = getSystemSettings(db);
  let merged: unknown;

  if (section === 'rolePermissions') {
    const incoming = value as Partial<RolePermissionsMatrix>;
    merged = {
      ...current.rolePermissions,
      ...incoming,
      SUPER_ADMIN: { ...DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN },
    };
  } else {
    merged = {
      ...(current[section] as Record<string, unknown>),
      ...(value as Record<string, unknown>),
    };
  }

  db.prepare(
    `INSERT INTO settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(section, JSON.stringify(merged), updatedBy, now);

  return getSystemSettings(db);
}
