import { NextFunction, Request, Response } from 'express';
import { AuthUser, PermissionKey, UserRole } from '../../shared/types.js';
import { getDb } from '../db/connection.js';
import { getPermissionsForRole } from '../services/settings.js';
import { hashToken } from '../utils/crypto.js';
import { nowIso } from '../utils/dates.js';

export const SESSION_COOKIE_NAME = 'novus_session';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function authenticateSession(req: Request, res: Response, next: NextFunction): void {
  const token = req.cookies?.[SESSION_COOKIE_NAME] || extractBearer(req.headers.authorization);
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const db = getDb();
  const tokenHash = hashToken(token);
  const now = nowIso();

  const row = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.is_active, u.last_login_at, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        id: string;
        name: string;
        email: string;
        phone: string | null;
        role: UserRole;
        is_active: number;
        last_login_at: string | null;
        expires_at: string;
      }
    | undefined;

  if (!row || row.expires_at <= now || row.is_active !== 1) {
    if (row && row.expires_at <= now) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    }
    res.clearCookie(SESSION_COOKIE_NAME);
    res.status(401).json({ error: 'Session expired or invalid' });
    return;
  }

  req.user = {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    permissions: getPermissionsForRole(db, row.role),
    isActive: row.is_active === 1,
    lastLoginAt: row.last_login_at,
  };
  next();
}

export function requirePermission(...perms: PermissionKey[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const allowed = perms.some((p) => req.user!.permissions[p] === true);
    if (!allowed) {
      res.status(403).json({ error: 'Insufficient permissions for this action' });
      return;
    }
    next();
  };
}

function extractBearer(header?: string): string | null {
  if (!header) return null;
  if (header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}
