import { Router } from 'express';
import { SystemSettings } from '../../shared/types.js';
import { getDb } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { actorOf, logActivity } from '../services/audit.js';
import { getSystemSettings, SETTINGS_SCHEMAS, updateSystemSettingsSection } from '../services/settings.js';
import { HttpError, param, parseBody } from '../utils/http.js';

export const settingsRouter = Router();
settingsRouter.use(authenticateSession);

settingsRouter.get('/', async (_req, res) => {
  res.json({ settings: await getSystemSettings(await getDb()) });
});

settingsRouter.put('/:section', requirePermission('manageSettings'), async (req, res) => {
  const section = param(req, 'section') as keyof SystemSettings;
  if (!Object.hasOwn(SETTINGS_SCHEMAS, section)) throw new HttpError(400, 'Invalid settings section');
  // Otherwise anyone with settings access could give their own role every permission.
  if (section === 'rolePermissions' && !['SUPER_ADMIN', 'ADMINISTRATOR'].includes(req.user!.role)) {
    throw new HttpError(403, 'Only administrators can change role permissions');
  }
  const value = parseBody(SETTINGS_SCHEMAS[section], req.body) as object;
  const db = await getDb();
  const settings = await updateSystemSettingsSection(db, section, value, req.user!.id);
  await logActivity(db, actorOf(req), 'SETTINGS_UPDATE', 'SETTINGS', section, section, `Updated system settings section: ${section}`);
  res.json({ settings });
});
