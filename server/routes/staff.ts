import { Request, Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { Row, getDb, searchFilter, where } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { actorOf, logActivity } from '../services/audit.js';
import { hashPassword } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';
import { HttpError, isDuplicateKey, optionalText, param, parseBody, q } from '../utils/http.js';
import { newPasswordSchema } from './auth.js';

export const staffRouter = Router();
staffRouter.use(authenticateSession);

const role = z.enum(['SUPER_ADMIN', 'ADMINISTRATOR', 'BOOKING_MANAGER', 'ACCOUNTS_MANAGER', 'STAFF']);

/** Nobody may create, edit or reset an account that has more authority than their own. */
function assertMayManage(req: Request, ...roles: string[]): void {
  const mine = req.user!.role;
  if (roles.includes('SUPER_ADMIN') && mine !== 'SUPER_ADMIN') {
    throw new HttpError(403, 'Only a Super Admin can manage Super Admin accounts');
  }
  if (roles.includes('ADMINISTRATOR') && !['SUPER_ADMIN', 'ADMINISTRATOR'].includes(mine)) {
    throw new HttpError(403, 'Only an administrator can manage administrator accounts');
  }
}

const presentUser = (u: Row) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  phone: u.phone,
  role: u.role,
  isActive: u.is_active === 1,
  lastLoginAt: u.last_login_at,
  createdAt: u.created_at,
  updatedAt: u.updated_at,
});

staffRouter.get('/users', requirePermission('manageStaff'), async (_req, res) => {
  const db = await getDb();
  res.json({ users: (await db.users.many({}, { sort: { created_at: 1 } })).map(presentUser) });
});

const createUserSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  phone: optionalText,
  role,
  password: newPasswordSchema,
  isActive: z.boolean().default(true),
});

staffRouter.post('/users', requirePermission('manageStaff'), async (req, res) => {
  const d = parseBody(createUserSchema, req.body);
  assertMayManage(req, d.role);
  const db = await getDb();
  const now = nowIso();
  const user = {
    id: crypto.randomUUID(),
    name: d.name,
    email: d.email,
    phone: d.phone || null,
    role: d.role,
    password_hash: await hashPassword(d.password),
    must_change_password: true, // the person who created the account knows this password
    is_active: d.isActive ? 1 : 0,
    last_login_at: null,
    created_at: now,
    updated_at: now,
  };
  try {
    await db.users.insert(user);
  } catch (err) {
    if (isDuplicateKey(err)) throw new HttpError(409, 'A staff user with this email already exists');
    throw err;
  }
  await logActivity(db, actorOf(req), 'CREATE', 'USER', user.id, user.email, `Created user ${user.name} (${user.role})`);
  res.status(201).json({ user: presentUser(user) });
});

const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  phone: optionalText,
  role: role.optional(),
  isActive: z.boolean().optional(),
});

staffRouter.put('/users/:id', requirePermission('manageStaff'), async (req, res) => {
  const d = parseBody(updateUserSchema, req.body);
  const db = await getDb();
  const existing = await db.users.get(param(req, 'id'));
  if (!existing) throw new HttpError(404, 'User not found');
  assertMayManage(req, existing.role, d.role ?? existing.role);
  if (existing.id === req.user!.id && (d.isActive === false || (d.role && d.role !== existing.role))) {
    throw new HttpError(400, 'You cannot deactivate or change the role of your own account');
  }

  const updated = {
    name: d.name ?? existing.name,
    phone: d.phone !== undefined ? d.phone || null : existing.phone,
    role: d.role ?? existing.role,
    is_active: d.isActive !== undefined ? Number(d.isActive) : existing.is_active,
    updated_at: nowIso(),
  };
  await db.users.patch(existing.id, updated);
  if (d.isActive === false) await db.sessions.remove({ user_id: existing.id });
  await logActivity(
    db,
    actorOf(req),
    'UPDATE',
    'USER',
    existing.id,
    existing.email,
    `Updated user ${updated.name} (Role: ${updated.role}, Active: ${updated.is_active === 1})`
  );
  res.json({ ok: true });
});

staffRouter.post('/users/:id/reset-password', requirePermission('manageStaff'), async (req, res) => {
  const { newPassword } = parseBody(z.object({ newPassword: newPasswordSchema }), req.body);
  const db = await getDb();
  const existing = await db.users.get(param(req, 'id'));
  if (!existing) throw new HttpError(404, 'User not found');
  assertMayManage(req, existing.role);
  await db.users.patch(existing.id, {
    password_hash: await hashPassword(newPassword),
    must_change_password: existing.id !== req.user!.id,
    updated_at: nowIso(),
  });
  await db.sessions.remove({ user_id: existing.id });
  await logActivity(db, actorOf(req), 'RESET_PASSWORD', 'USER', existing.id, existing.email, `Reset password for ${existing.name}`);
  res.json({ ok: true });
});

staffRouter.get('/activity-logs', requirePermission('viewActivityLogs'), async (req, res) => {
  const db = await getDb();
  const limit = Math.min(500, Math.max(10, Number(q(req, 'limit')) || 150));
  const logs = await db.activity_logs.many(
    { ...where({ entity_type: q(req, 'entityType') }), ...searchFilter(q(req, 'search'), ['actor_name', 'summary', 'entity_code']) },
    { sort: { created_at: -1 }, limit }
  );
  res.json({ logs });
});
