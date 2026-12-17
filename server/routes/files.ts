import { Router } from 'express';
import { getDb } from '../db/connection.js';
import { authenticateSession } from '../middleware/auth.js';
import { HttpError, param } from '../utils/http.js';
import { readFile } from '../utils/uploads.js';

/** Uploaded files are private: they are only served to signed-in staff. */
export const filesRouter = Router();
filesRouter.use(authenticateSession);

filesRouter.get('/:id', async (req, res) => {
  const file = await readFile(await getDb(), param(req, 'id'));
  if (!file) throw new HttpError(404, 'File not found');
  // Contracts and ID proofs contain the contact details that some roles must not see.
  const p = req.user!.permissions;
  if (file.kind === 'venue-docs' && !p.manageVenueBookings && !p.viewCustomerContact) {
    throw new HttpError(403, 'You do not have permission to open this document');
  }
  const inline = file.mime.startsWith('image/') || file.mime === 'application/pdf';
  res.setHeader('Content-Type', file.mime);
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(file.buffer);
});
