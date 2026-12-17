import { ClientSession, Collection, Db as MongoDb, Document, Filter, GridFSBucket, MongoClient } from 'mongodb';

// Documents come back as plain objects whose `_id` is exposed as `id`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

type FindOpts = { sort?: Record<string, 1 | -1>; limit?: number; project?: Record<string, 0 | 1> };

function toRow(doc: Document | null): Row | null {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return { id: _id, ...rest };
}

// Ids are UUID strings, while the driver's types assume ObjectIds.
const byId = (id: string) => ({ _id: id }) as unknown as Filter<Document>;

/** Small wrapper so that every operation automatically joins the current transaction. */
export class Store {
  constructor(
    private readonly col: Collection<Document>,
    private readonly session?: ClientSession
  ) {}

  async get(id: string | null | undefined): Promise<Row | null> {
    return id ? this.one({ _id: id }) : null;
  }
  async one(filter: Row): Promise<Row | null> {
    return toRow(await this.col.findOne(filter as Filter<Document>, { session: this.session }));
  }
  async many(filter: Row = {}, opts: FindOpts = {}): Promise<Row[]> {
    let cursor = this.col.find(filter as Filter<Document>, { session: this.session, projection: opts.project });
    if (opts.sort) cursor = cursor.sort(opts.sort);
    if (opts.limit) cursor = cursor.limit(opts.limit);
    return (await cursor.toArray()).map((d) => toRow(d)!);
  }
  async insert(row: Row): Promise<void> {
    const { id, ...rest } = row;
    await this.col.insertOne({ _id: id, ...rest } as Document, { session: this.session });
  }
  async patch(id: string, set: Row): Promise<void> {
    await this.col.updateOne(byId(id), { $set: set }, { session: this.session });
  }
  async upsert(id: string, set: Row): Promise<void> {
    await this.col.updateOne(byId(id), { $set: set }, { session: this.session, upsert: true });
  }
  /** Inserts only when missing; never overwrites an existing document. */
  async ensure(filter: Row, doc: Row): Promise<void> {
    await this.col.updateOne(filter as Filter<Document>, { $setOnInsert: doc }, { session: this.session, upsert: true });
  }
  async push(id: string, field: string, values: unknown[]): Promise<void> {
    await this.col.updateOne(
      byId(id),
      { $push: { [field]: { $each: values } } } as Document,
      { session: this.session }
    );
  }
  async pull(id: string, field: string, match: unknown): Promise<void> {
    await this.col.updateOne(byId(id), { $pull: { [field]: match } } as Document, {
      session: this.session,
    });
  }
  /** Atomically increments a counter field and returns the updated document. */
  async increment(id: string, field: string, onInsert: Row = {}): Promise<Row> {
    const doc = await this.col.findOneAndUpdate(
      byId(id),
      { $inc: { [field]: 1 }, $setOnInsert: onInsert },
      { session: this.session, upsert: true, returnDocument: 'after' }
    );
    return toRow(doc)!;
  }
  /**
   * Write-locks a document for the rest of the transaction. Two transactions that lock the same
   * document cannot both commit: MongoDB aborts one and the driver retries it with fresh data.
   */
  async lock(id: string): Promise<Row | null> {
    const doc = await this.col.findOneAndUpdate(
      byId(id),
      { $inc: { lock_version: 1 } },
      { session: this.session, returnDocument: 'after' }
    );
    return toRow(doc);
  }
  async remove(filter: Row): Promise<number> {
    return (await this.col.deleteMany(filter as Filter<Document>, { session: this.session })).deletedCount;
  }
  async count(filter: Row = {}): Promise<number> {
    return this.col.countDocuments(filter as Filter<Document>, { session: this.session });
  }
  async aggregate(pipeline: Document[]): Promise<Row[]> {
    return (await this.col.aggregate(pipeline, { session: this.session }).toArray()).map((d) => toRow(d)!);
  }
}

export const COLLECTIONS = [
  'users',
  'sessions',
  'login_attempts',
  'customers',
  'venues',
  'venue_bookings',
  'properties',
  'room_categories',
  'rooms',
  'homestay_bookings',
  'payments',
  'expenses',
  'blocked_dates',
  'activity_logs',
  'settings',
  'counters',
  'meta',
] as const;

export type Db = Record<(typeof COLLECTIONS)[number], Store> & {
  raw: MongoDb;
  client: MongoClient;
  session?: ClientSession;
};

function bind(client: MongoClient, raw: MongoDb, session?: ClientSession): Db {
  const db = { raw, client, session } as Db;
  for (const name of COLLECTIONS) db[name] = new Store(raw.collection(name), session);
  return db;
}

let cached: { uri: string; client: MongoClient; ready: Promise<MongoClient> } | null = null;

export async function getDb(): Promise<Db> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set. Add your MongoDB Atlas connection string to the environment.');
  }
  if (!cached || cached.uri !== uri) {
    // One small pool per server instance: Vercel may run several instances at once.
    const client = new MongoClient(uri, { maxPoolSize: 10, maxIdleTimeMS: 60_000, serverSelectionTimeoutMS: 8_000 });
    cached = { uri, client, ready: client.connect() };
    cached.ready.catch(() => {
      cached = null; // allow the next request to retry a failed connection
    });
  }
  const { client, ready } = cached;
  await ready;
  return bind(client, client.db(process.env.MONGODB_DB || 'novus_crm'));
}

export async function closeDb(): Promise<void> {
  const current = cached;
  cached = null;
  if (current) await current.client.close();
}

/** Runs fn in a MongoDB transaction. Transient write conflicts are retried automatically. */
export async function runInTransaction<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  if (db.session) return fn(db);
  return db.client.withSession((session) =>
    session.withTransaction(() => fn(bind(db.client, db.raw, session)), {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
    })
  );
}

export function uploadsBucket(db: Db): GridFSBucket {
  return new GridFSBucket(db.raw, { bucketName: 'uploads' });
}

/** Case-insensitive "contains" match with user input safely escaped. */
export function contains(search: string): Row {
  return { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
}

export function searchFilter(search: string, fields: string[]): Row {
  return search ? { $or: fields.map((f) => ({ [f]: contains(search) })) } : {};
}

/** Drops empty values so optional query parameters can be passed straight through. */
export function where(filter: Row): Row {
  return Object.fromEntries(Object.entries(filter).filter(([, v]) => v !== '' && v !== undefined && v !== null));
}

export function dateRange(start?: string, end?: string): Row | undefined {
  if (!start && !end) return undefined;
  return { ...(start ? { $gte: start } : {}), ...(end ? { $lte: end } : {}) };
}
