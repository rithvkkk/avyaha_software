import { DEV_ADMIN, DEV_DB_PORT } from './dev-config.js';

if (!process.env.MONGODB_URI) {
  process.env.MONGODB_URI = `mongodb://127.0.0.1:${DEV_DB_PORT}/?directConnection=true`;
  process.env.INITIAL_ADMIN_EMAIL = DEV_ADMIN.email;
  process.env.INITIAL_ADMIN_PASSWORD = DEV_ADMIN.password;
}
await import('../server/index.js');
