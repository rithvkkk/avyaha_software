import { Request, Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { AuthUser, MIN_PASSWORD_LENGTH } from '../../shared/types.js';
import { Db, getDb } from '../db/connection.js';
import { authenticateSession, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { actorOf, logActivity } from '../services/audit.js';
import { getSystemSettings } from '../services/settings.js';
import { generateToken, hashPassword, hashToken, verifyPassword } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';
import { HttpError, parseBody } from '../utils/http.js';

export const authRouter = Router();

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const LOCK_WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_ACCOUNT = 5;
const MAX_PER_ADDRESS = 40;

// Checked when the email is unknown, so response time does not reveal which accounts exist.
const DUMMY_HASH = hashPassword(crypto.randomUUID());

function attemptKeys(req: Request, email: string) {
  const ip = req.ip || 'unknown';
  return [
    { id: hashToken(`account|${email}|${ip}`), max: MAX_PER_ACCOUNT },
    { id: hashToken(`address|${ip}`), max: MAX_PER_ADDRESS },
  ];
}

/** Counts the attempt up front so that parallel guesses cannot slip past the limit. */
async function countAttempt(db: Db, keys: ReturnType<typeof attemptKeys>): Promise<void> {
  for (const key of keys) {
    // The TTL index clears expired windows only about once a minute, so also clear them here.
    await db.login_attempts.remove({ _id: key.id, expires_at: { $lte: new Date() } });
    const row = await db.login_attempts.increment(key.id, 'count', {
      expires_at: new Date(Date.now() + LOCK_WINDOW_MS),
    });
    if (row.count > key.max) {
      throw new HttpError(429, 'Too many failed sign-in attempts. Please try again in 15 minutes.');
    }
  }
}

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  password: z.string().min(1, 'Enter your password').max(200),
});

authRouter.post('/login', async (req, res) => {
  const { email, password } = parseBody(loginSchema, req.body);
  const db = await getDb();
  const keys = attemptKeys(req, email);
  await countAttempt(db, keys);

  const user = await db.users.one({ email });
  const passwordOk = await verifyPassword(password, user?.password_hash ?? (await DUMMY_HASH));
  if (!user || !passwordOk) throw new HttpError(401, 'Invalid email or password');
  if (user.is_active !== 1) {
    throw new HttpError(403, 'Your account has been deactivated. Contact an administrator.');
  }
  await db.login_attempts.remove({ _id: keys[0].id });

  const token = generateToken();
  const now = nowIso();
  await db.sessions.insert({
    id: crypto.randomUUID(),
    user_id: user.id,
    token_hash: hashToken(token),
    expires_at: new Date(Date.now() + SESSION_MS),
    created_at: now,
  });
  await db.users.patch(user.id, { last_login_at: now });
  await logActivity(
    db,
    { id: user.id, name: user.name, role: user.role },
    'LOGIN',
    'USER',
    user.id,
    user.email,
    `${user.name} signed into the CRM`
  );

  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
    maxAge: SESSION_MS,
    path: '/',
  });
  const settings = await getSystemSettings(db);
  const body: AuthUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    permissions: settings.rolePermissions[user.role as AuthUser['role']],
    isActive: true,
    lastLoginAt: now,
    mustChangePassword: Boolean(user.must_change_password),
  };
  res.json({ user: body });
});

authRouter.post('/logout', async (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof token === 'string' && token) {
    const db = await getDb();
    await db.sessions.remove({ token_hash: hashToken(token) });
  }
  res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  res.json({ ok: true });
});

authRouter.get('/me', authenticateSession, (req, res) => {
  res.json({ user: req.user });
});

export const newPasswordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  .max(200);

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: newPasswordSchema,
});

authRouter.post('/change-password', authenticateSession, async (req, res) => {
  const { currentPassword, newPassword } = parseBody(changePasswordSchema, req.body);
  const db = await getDb();
  const user = await db.users.get(req.user!.id);
  if (!user || !(await verifyPassword(currentPassword, user.password_hash))) {
    throw new HttpError(400, 'Current password is incorrect');
  }
  if (currentPassword === newPassword) throw new HttpError(400, 'Choose a password different from the current one');

  await db.users.patch(user.id, {
    password_hash: await hashPassword(newPassword),
    must_change_password: false,
    updated_at: nowIso(),
  });
  // Sign out every other device in case the old password had leaked.
  await db.sessions.remove({ user_id: user.id, _id: { $ne: req.sessionId } });
  await logActivity(db, actorOf(req), 'UPDATE', 'USER', user.id, user.email, `${user.name} changed their password`);
  res.json({ ok: true });
});
