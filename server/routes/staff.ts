import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { UserRole } from '../../shared/types.js';
import { getDb } from '../db/connection.js';
import { authenticateSession, requirePermission } from '../middleware/auth.js';
import { logActivity } from '../services/audit.js';
import { hashPassword } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';

export const staffRouter = Router();
staffRouter.use(authenticateSession);

staffRouter.get('/users', requirePermission('manageStaff'), (_req, res) => {
  const db = getDb();
  const users = db
    .prepare(
      `SELECT id, name, email, phone, role, is_active, last_login_at, created_at, updated_at
       FROM users
       ORDER BY created_at ASC`
    )
    .all() as Array<{
    id: string;
    name: string;
    email: string;
    phone: string | null;
    role: UserRole;
    is_active: number;
    last_login_at: string | null;
    created_at: string;
    updated_at: string;
  }>;

  res.json({
    users: users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      role: u.role,
      isActive: u.is_active === 1,
      lastLoginAt: u.last_login_at,
      createdAt: u.created_at,
      updatedAt: u.updated_at,
    })),
  });
});

const createUserSchema = z.object({
  name: z.string().min(2),
  email: z.string().email(),
  phone: z.string().optional().nullable(),
  role: z.enum(['SUPER_ADMIN', 'ADMINISTRATOR', 'BOOKING_MANAGER', 'ACCOUNTS_MANAGER', 'STAFF']),
  password: z.string().min(6),
  isActive: z.boolean().default(true),
});

staffRouter.post('/users', requirePermission('manageStaff'), (req, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid user details' });
    return;
  }
  const d = parsed.data;
  if (d.role === 'SUPER_ADMIN' && req.user!.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: 'Only a Super Admin can create another Super Admin' });
    return;
  }

  const db = getDb();
  const id = crypto.randomUUID();
  const now = nowIso();
  try {
    db.prepare(
      `INSERT INTO users (id, name, email, phone, role, password_hash, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      d.name.trim(),
      d.email.trim().toLowerCase(),
      d.phone?.trim() || null,
      d.role,
      hashPassword(d.password),
      d.isActive ? 1 : 0,
      now,
      now
    );

    logActivity(
      db,
      { id: req.user!.id, name: req.user!.name, role: req.user!.role },
      'CREATE',
      'USER',
      id,
      d.email.toLowerCase(),
      `Created user ${d.name.trim()} (${d.role})`
    );

    res.status(201).json({
      user: {
        id,
        name: d.name.trim(),
        email: d.email.trim().toLowerCase(),
        phone: d.phone?.trim() || null,
        role: d.role,
        isActive: d.isActive,
        lastLoginAt: null,
        createdAt: now,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'A staff user with this email already exists' });
      return;
    }
    throw err;
  }
});

const updateUserSchema = z.object({
  name: z.string().min(2).optional(),
  phone: z.string().optional().nullable(),
  role: z.enum(['SUPER_ADMIN', 'ADMINISTRATOR', 'BOOKING_MANAGER', 'ACCOUNTS_MANAGER', 'STAFF']).optional(),
  isActive: z.boolean().optional(),
});

staffRouter.put('/users/:id', requirePermission('manageStaff'), (req, res) => {
  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid user update' });
    return;
  }
  const db = getDb();
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as
    | { id: string; name: string; email: string; phone: string | null; role: UserRole; is_active: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  const d = parsed.data;
  if (req.params.id === req.user!.id && d.isActive === false) {
    res.status(400).json({ error: 'You cannot deactivate your own logged-in account' });
    return;
  }
  if ((d.role === 'SUPER_ADMIN' || existing.role === 'SUPER_ADMIN') && req.user!.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: 'Only a Super Admin can modify Super Admin accounts' });
    return;
  }

  db.prepare(
    'UPDATE users SET name = ?, phone = ?, role = ?, is_active = ?, updated_at = ? WHERE id = ?'
  ).run(
    d.name?.trim() ?? existing.name,
    d.phone !== undefined ? (d.phone?.trim() || null) : existing.phone,
    d.role ?? existing.role,
    d.isActive !== undefined ? (d.isActive ? 1 : 0) : existing.is_active,
    nowIso(),
    req.params.id
  );

  if (d.isActive === false) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
  }

  logActivity(
    db,
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'UPDATE',
    'USER',
    existing.id,
    existing.email,
    `Updated user ${d.name ?? existing.name} (Role: ${d.role ?? existing.role}, Active: ${d.isActive ?? existing.is_active === 1})`
  );

  res.json({ ok: true });
});

staffRouter.post('/users/:id/reset-password', requirePermission('manageStaff'), (req, res) => {
  const newPassword = String(req.body?.newPassword || '');
  if (newPassword.length < 6) {
    res.status(400).json({ error: 'Password must be at least 6 characters' });
    return;
  }
  const db = getDb();
  const existing = db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(req.params.id) as
    | { id: string; name: string; email: string; role: UserRole }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  if (existing.role === 'SUPER_ADMIN' && req.user!.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: 'Only a Super Admin can reset another Super Admin password' });
    return;
  }
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
    hashPassword(newPassword),
    nowIso(),
    req.params.id
  );
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);

  logActivity(
    db,
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'RESET_PASSWORD',
    'USER',
    existing.id,
    existing.email,
    `Reset password for ${existing.name}`
  );
  res.json({ ok: true });
});

staffRouter.get('/activity-logs', requirePermission('viewActivityLogs'), (req, res) => {
  const db = getDb();
  const limit = Math.min(500, Math.max(10, Number(req.query.limit || 150)));
  const entityType = req.query.entityType ? String(req.query.entityType) : '';
  const search = req.query.search ? String(req.query.search).trim() : '';

  const logs = db
    .prepare(
      `SELECT * FROM activity_logs
       WHERE (? = '' OR entity_type = ?)
         AND (? = '' OR actor_name LIKE ? OR summary LIKE ? OR COALESCE(entity_code,'') LIKE ?)
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(
      entityType, entityType,
      search, `%${search}%`, `%${search}%`, `%${search}%`,
      limit
    );
  res.json({ logs });
});
