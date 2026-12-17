import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { UserRole } from '../../shared/types.js';
import { getDb } from '../db/connection.js';
import { authenticateSession, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { logActivity } from '../services/audit.js';
import { getPermissionsForRole } from '../services/settings.js';
import { generateToken, hashPassword, hashToken, verifyPassword } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';

export const authRouter = Router();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

authRouter.post('/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email and password are required' });
    return;
  }

  const db = getDb();
  const user = db
    .prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)')
    .get(parsed.data.email.trim()) as
    | {
        id: string;
        name: string;
        email: string;
        phone: string | null;
        role: UserRole;
        password_hash: string;
        is_active: number;
        last_login_at: string | null;
      }
    | undefined;

  if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  if (user.is_active !== 1) {
    res.status(403).json({ error: 'Your account has been deactivated. Contact an administrator.' });
    return;
  }

  const rawToken = generateToken();
  const tokenHash = hashToken(rawToken);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  db.prepare(
    'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(crypto.randomUUID(), user.id, tokenHash, expiresAt, now);

  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, user.id);

  logActivity(
    db,
    { id: user.id, name: user.name, role: user.role },
    'LOGIN',
    'USER',
    user.id,
    user.email,
    `${user.name} signed into the CRM`
  );

  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && req.protocol === 'https',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });

  res.json({
    token: rawToken,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      permissions: getPermissionsForRole(db, user.role),
      isActive: true,
      lastLoginAt: now,
    },
  });
});

authRouter.post('/logout', (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE_NAME] || req.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (token) {
    const db = getDb();
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  }
  res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  res.json({ ok: true });
});

authRouter.get('/me', authenticateSession, (req, res) => {
  res.json({ user: req.user });
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(6, 'New password must be at least 6 characters'),
});

authRouter.post('/change-password', authenticateSession, (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password input' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT password_hash FROM users WHERE id = ?')
    .get(req.user!.id) as { password_hash: string } | undefined;

  if (!row || !verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    res.status(400).json({ error: 'Current password is incorrect' });
    return;
  }

  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
    hashPassword(parsed.data.newPassword),
    nowIso(),
    req.user!.id
  );

  logActivity(
    db,
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'UPDATE',
    'USER',
    req.user!.id,
    req.user!.email,
    `${req.user!.name} updated their password`
  );

  res.json({ ok: true });
});
