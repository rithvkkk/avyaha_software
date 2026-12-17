import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

let dbInstance: DatabaseSync | null = null;
let currentDbPath: string | null = null;

export function getDbPath(): string {
  return process.env.NOVUS_DB_PATH
    ? path.resolve(process.env.NOVUS_DB_PATH)
    : path.resolve(process.cwd(), 'data', 'novus-crm.db');
}

export function getDb(): DatabaseSync {
  const targetPath = getDbPath();
  if (dbInstance && currentDbPath === targetPath) {
    return dbInstance;
  }
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors during path switch
    }
    dbInstance = null;
  }

  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });

  const db = new DatabaseSync(targetPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
  `);

  dbInstance = db;
  currentDbPath = targetPath;
  return db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    currentDbPath = null;
  }
}

let inTransactionDepth = 0;

/**
 * Executes fn inside an immediate write transaction (BEGIN IMMEDIATE),
 * guaranteeing strict serialization of concurrent booking/payment writes.
 */
export function runInTransaction<T>(db: DatabaseSync, fn: (conn: DatabaseSync) => T): T {
  if (inTransactionDepth > 0) {
    return fn(db);
  }

  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      db.exec('BEGIN IMMEDIATE');
      inTransactionDepth++;
      try {
        const result = fn(db);
        db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore rollback failure if already rolled back
        }
        throw err;
      } finally {
        inTransactionDepth = Math.max(0, inTransactionDepth - 1);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempt < maxAttempts && (message.includes('SQLITE_BUSY') || message.includes('database is locked'))) {
        continue;
      }
      throw err;
    }
  }
  throw new Error('Failed to acquire database transaction lock');
}
