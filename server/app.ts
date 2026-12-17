import express, { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import { getDb } from './db/connection.js';
import { initializeDatabase } from './db/schema.js';
import { analyticsRouter } from './routes/analytics.js';
import { authRouter } from './routes/auth.js';
import { bookingsRouter } from './routes/bookings.js';
import { calendarRouter } from './routes/calendar.js';
import { customersRouter } from './routes/customers.js';
import { expensesRouter } from './routes/expenses.js';
import { homestayRouter } from './routes/homestay.js';
import { paymentsRouter } from './routes/payments.js';
import { settingsRouter } from './routes/settings.js';
import { staffRouter } from './routes/staff.js';
import { venuesRouter } from './routes/venues.js';
import { getUploadsBaseDir } from './utils/uploads.js';

export function createApp() {
  const db = getDb();
  initializeDatabase(db);

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  // Serve uploaded documents and photos
  const uploadsDir = getUploadsBaseDir();
  fs.mkdirSync(uploadsDir, { recursive: true });
  app.use('/uploads', express.static(uploadsDir));

  // Healthcheck
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'novus-crm' });
  });

  // API Routes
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

  // Serve built frontend in production if dist exists
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Global error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[Novus API Error]', err);
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: message });
  });

  return app;
}
