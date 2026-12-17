import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { isMasked } from './crypto.js';
import { isValidYmd } from './dates.js';

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string
  ) {
    super(message);
  }
}

/** Validates a request body, turning the first problem into a readable 400 response. */
export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join('.');
    throw new HttpError(400, field ? `${field}: ${issue.message}` : issue?.message || 'Invalid request');
  }
  return parsed.data;
}

/** Reads a query parameter as a single trimmed string. */
export function q(req: Request, name: string): string {
  const raw = req.query[name];
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Reads an optional date query parameter, rejecting anything that is not YYYY-MM-DD. */
export function qDate(req: Request, name: string): string {
  const value = q(req, name);
  if (value && !isValidYmd(value)) throw new HttpError(400, `${name} must be a valid date (YYYY-MM-DD)`);
  return value;
}

export const param = (req: Request, name: string): string => String(req.params[name]);

export const ymd = (label = 'date') => z.string().refine(isValidYmd, `Invalid ${label} (YYYY-MM-DD)`);
export const optionalText = z.string().trim().max(5000).optional().nullable();
// A masked email coming back from a form is accepted here and ignored when saving.
export const optionalEmail = z
  .string()
  .trim()
  .refine((v) => !v || isMasked(v) || z.email().safeParse(v).success, 'Invalid email')
  .optional()
  .nullable();
export const optionalDate = ymd().or(z.literal('')).optional().nullable();
export const money = z.coerce.number().min(0).max(1_000_000_000);
export const paymentMethod = z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CARD', 'OTHER']);

/** True when a MongoDB unique index rejected the write. */
export function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: number } | null)?.code === 11000;
}

export function sendPdf(res: Response, file: { buffer: Buffer; filename: string }): void {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  res.send(file.buffer);
}

export function errorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  if (isDuplicateKey(err)) {
    res.status(409).json({ error: 'This record already exists' });
    return;
  }
  const e = err as { name?: string; code?: string; status?: number; message?: string };
  if (e.name === 'MulterError') {
    res.status(400).json({
      error: e.code === 'LIMIT_FILE_SIZE' ? 'Each file must be smaller than 4 MB' : e.message || 'Upload failed',
    });
    return;
  }
  if (e.status && e.status >= 400 && e.status < 500) {
    res.status(e.status).json({ error: e.status === 413 ? 'Request is too large' : 'Invalid request' });
    return;
  }
  console.error('[Novus API Error]', err);
  res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
}
