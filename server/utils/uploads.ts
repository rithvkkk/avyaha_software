import crypto from 'node:crypto';
import multer from 'multer';
import { Db, uploadsBucket } from '../db/connection.js';
import { nowIso } from './dates.js';
import { HttpError } from './http.js';

// Vercel rejects requests above 4.5 MB, so files are held in memory and stored in MongoDB (GridFS).
export const uploader = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 10 },
});

export type UploadKind = 'venue-docs' | 'photos';

/** Detects the real type from the file's first bytes; the browser-supplied type is not trusted. */
function detectMime(buf: Buffer, originalName: string): string | null {
  const hex = buf.subarray(0, 12).toString('hex');
  const ascii = buf.subarray(0, 12).toString('latin1');
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex.startsWith('89504e470d0a1a0a')) return 'image/png';
  if (ascii.startsWith('GIF8')) return 'image/gif';
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image/webp';
  if (ascii.startsWith('%PDF-')) return 'application/pdf';
  if (hex.startsWith('d0cf11e0') && /\.doc$/i.test(originalName)) return 'application/msword';
  if (hex.startsWith('504b0304') && /\.docx$/i.test(originalName)) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return null;
}

export interface StoredFile {
  id: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export async function storeFiles(db: Db, files: Express.Multer.File[] | undefined, kind: UploadKind): Promise<StoredFile[]> {
  if (!files?.length) throw new HttpError(400, 'No files uploaded');
  const checked = files.map((file) => {
    const mime = detectMime(file.buffer, file.originalname);
    if (!mime || (kind === 'photos' && !mime.startsWith('image/'))) {
      throw new HttpError(
        400,
        `"${file.originalname}" is not supported. Use ${kind === 'photos' ? 'JPG, PNG, WebP or GIF images' : 'images, PDF or Word files'}.`
      );
    }
    return { file, mime };
  });

  const stored: StoredFile[] = [];
  for (const { file, mime } of checked) {
    const id = crypto.randomUUID();
    const name = file.originalname.replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(0, 150);
    await new Promise<void>((resolve, reject) => {
      const stream = uploadsBucket(db).openUploadStreamWithId(id as never, name, { metadata: { kind, mime } });
      stream.on('finish', () => resolve());
      stream.on('error', reject);
      stream.end(file.buffer);
    });
    stored.push({ id, original_name: name, mime_type: mime, size_bytes: file.size, created_at: nowIso() });
  }
  return stored;
}

export const fileUrl = (id: string): string => `/api/files/${id}`;

export async function readFile(db: Db, id: string) {
  const bucket = uploadsBucket(db);
  const [info] = await bucket.find({ _id: id as never }).toArray();
  if (!info) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of bucket.openDownloadStream(id as never)) chunks.push(chunk as Buffer);
  const meta = info.metadata as { kind: UploadKind; mime: string };
  return { buffer: Buffer.concat(chunks), name: info.filename, kind: meta.kind, mime: meta.mime };
}

/** Best effort: a leftover file is harmless, so a failed delete never fails the request. */
export async function deleteFile(db: Db, idOrUrl: string): Promise<void> {
  try {
    await uploadsBucket(db).delete(idOrUrl.replace(/^\/api\/files\//, '') as never);
  } catch (err) {
    console.warn('[Novus] Could not delete stored file', err);
  }
}
