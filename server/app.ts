import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import { readyDb } from './db/schema.js';
import { analyticsRouter } from './routes/analytics.js';
import { authRouter } from './routes/auth.js';
import { bookingsRouter } from './routes/bookings.js';
import { calendarRouter } from './routes/calendar.js';
import { customersRouter } from './routes/customers.js';
import { expensesRouter } from './routes/expenses.js';
import { filesRouter } from './routes/files.js';
import { homestayRouter } from './routes/homestay.js';
import { paymentsRouter } from './routes/payments.js';
import { settingsRouter } from './routes/settings.js';
import { staffRouter } from './routes/staff.js';
import { venuesRouter } from './routes/venues.js';
import { errorHandler } from './utils/http.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Behind Vercel's proxy this gives the visitor's real IP address and HTTPS status.
  app.set('trust proxy', process.env.VERCEL ? 1 : false);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); // responses contain customer and financial data
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/api/health', async (_req, res) => {
    try {
      const db = await readyDb();
      await db.raw.command({ ping: 1 });
      res.json({ status: 'ok', database: 'connected' });
    } catch (err) {
      console.error('[Novus] Health check failed', err);
      res.status(503).json({ status: 'error', database: 'unavailable' });
    }
  });

  app.use('/api', async (_req, res, next) => {
    try {
      await readyDb();
    } catch (err) {
      console.error('[Novus] Database unavailable', err);
      res.status(503).json({ error: 'The database is not reachable right now. Please try again in a moment.' });
      return;
    }
    next();
  });

  app.use('/api/auth', authRouter);
  app.use('/api/venues', venuesRouter);
  app.use('/api/homestay', homestayRouter);
  app.use('/api/calendar', calendarRouter);
  app.use('/api/bookings', bookingsRouter);
  app.use('/api/customers', customersRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/expenses', expensesRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/staff', staffRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/files', filesRouter);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // On Vercel the built frontend is served by the CDN; this is for `npm start`.
  const distDir = path.resolve(process.cwd(), 'dist');
  if (!process.env.VERCEL && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('/{*path}', (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
