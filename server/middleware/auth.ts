import { NextFunction, Request, Response } from 'express';
import { AuthUser, PermissionKey } from '../../shared/types.js';
import { getDb } from '../db/connection.js';
import { getSystemSettings } from '../services/settings.js';
import { hashToken } from '../utils/crypto.js';

export const SESSION_COOKIE_NAME = 'novus_session';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      sessionId?: string;
    }
  }
}

// What an account may still do while it is using a temporary password.
const ALLOWED_BEFORE_PASSWORD_CHANGE = ['/api/auth/me', '/api/auth/change-password'];

export async function authenticateSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof token !== 'string' || !token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const db = await getDb();
  const session = await db.sessions.one({ token_hash: hashToken(token), expires_at: { $gt: new Date() } });
  const user = session && (await db.users.get(session.user_id));
  if (!session || !user || user.is_active !== 1) {
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    return;
  }

  const settings = await getSystemSettings(db);
  req.sessionId = session.id;
  req.user = {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    permissions: settings.rolePermissions[user.role as AuthUser['role']],
    isActive: true,
    lastLoginAt: user.last_login_at,
    mustChangePassword: Boolean(user.must_change_password),
  };
  if (req.user.mustChangePassword && !ALLOWED_BEFORE_PASSWORD_CHANGE.includes(req.originalUrl.split('?')[0])) {
    res.status(403).json({ error: 'Choose a new password to continue', code: 'PASSWORD_CHANGE_REQUIRED' });
    return;
  }
  next();
}

/** Allows the request when the user has at least one of the given permissions. */
export function requirePermission(...perms: PermissionKey[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!perms.some((p) => req.user?.permissions[p] === true)) {
      res.status(403).json({ error: 'You do not have permission to do this' });
      return;
    }
    next();
  };
}
