// Temporary local MongoDB for `npm run dev`, used only when MONGODB_URI is not set.
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import { DEV_ADMIN, DEV_DB_PORT } from './dev-config.js';

if (process.env.MONGODB_URI) {
  console.log('Using the database from MONGODB_URI.');
} else {
  const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ port: DEV_DB_PORT }] });
  console.log(`Temporary database ready. Its data is erased when you stop this command.`);
  console.log(`Sign in with ${DEV_ADMIN.email} / ${DEV_ADMIN.password}`);
  const stop = () => mongo.stop().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
