import { Router } from 'express';
import { SystemSettings } from '../../shared/types.js';
import { getDb } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { logActivity } from '../services/audit.js';
import { getSystemSettings, updateSystemSettingsSection } from '../services/settings.js';

export const settingsRouter = Router();
settingsRouter.use(authenticateSession);

settingsRouter.get('/', (_req, res) => {
  const db = getDb();
  res.json({ settings: getSystemSettings(db) });
});

settingsRouter.put('/:section', requirePermission('manageSettings'), (req, res) => {
  const section = req.params.section as keyof SystemSettings;
  if (!['business', 'venueSlots', 'homestayPolicy', 'bookingPrefixes', 'rolePermissions'].includes(section)) {
    res.status(400).json({ error: 'Invalid settings section' });
    return;
  }

  const db = getDb();
  const updated = updateSystemSettingsSection(db, section, req.body, req.user!.id);

  logActivity(
    db,
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'SETTINGS_UPDATE',
    'SETTINGS',
    section,
    section,
    `Updated system settings section: ${section}`
  );

  res.json({ settings: updated });
});
