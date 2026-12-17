// npm run backup                  saves the whole database, uploaded files included, to backups/
// npm run restore -- <file>       loads a backup into an EMPTY database
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { BSON } from 'mongodb';
import { closeDb, getDb } from '../server/db/connection.js';

const { EJSON } = BSON;
// These only matter while someone is signed in, and should not be restored.
const SKIP = ['sessions', 'login_attempts'];

async function backup(): Promise<void> {
  const db = await getDb();
  fs.mkdirSync('backups', { recursive: true });
  const file = path.join('backups', `${db.raw.databaseName}-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl.gz`);
  let count = 0;
  async function* lines() {
    const collections = await db.raw.listCollections({ type: 'collection' }, { nameOnly: true }).toArray();
    for (const { name } of collections) {
      if (SKIP.includes(name) || name.startsWith('system.')) continue;
      for await (const doc of db.raw.collection(name).find()) {
        count++;
        yield `${EJSON.stringify([name, doc], { relaxed: false })}\n`;
      }
    }
  }
  await pipeline(lines, zlib.createGzip(), fs.createWriteStream(file, { mode: 0o600 }));
  console.log(`Saved ${count} records to ${file}. It contains customer data, so store it somewhere private.`);
}

async function restore(file: string | undefined): Promise<void> {
  if (!file) throw new Error('Give the backup file: npm run restore -- backups/<file>');
  const db = await getDb();
  const existing = await db.raw.listCollections({}, { nameOnly: true }).toArray();
  for (const { name } of existing) {
    if (await db.raw.collection(name).findOne()) {
      throw new Error(`Database "${db.raw.databaseName}" already has data. Set MONGODB_DB to a new, empty name first.`);
    }
  }
  let count = 0;
  let batch: object[] = [];
  let current = '';
  const flush = async () => {
    if (batch.length) await db.raw.collection(current).insertMany(batch);
    count += batch.length;
    batch = [];
  };
  const input = fs.createReadStream(file).pipe(zlib.createGunzip());
  for await (const line of readline.createInterface({ input })) {
    const [name, doc] = EJSON.parse(line, { relaxed: false }) as [string, object];
    if (name !== current || batch.length >= 200) await flush();
    current = name;
    batch.push(doc);
  }
  await flush();
  console.log(`Restored ${count} records into "${db.raw.databaseName}".`);
}

try {
  if (process.argv[2] === 'restore') await restore(process.argv[3]);
  else await backup();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await closeDb();
}
