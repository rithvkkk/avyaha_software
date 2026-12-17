import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

export function getUploadsBaseDir(): string {
  return process.env.NOVUS_UPLOADS_DIR
    ? path.resolve(process.env.NOVUS_UPLOADS_DIR)
    : path.resolve(process.cwd(), 'storage', 'uploads');
}

export function createMulterUploader(subFolder: 'venue-docs' | 'properties' | 'rooms') {
  const storage = multer.diskStorage({
    destination(_req, _file, cb) {
      const dir = path.join(getUploadsBaseDir(), subFolder);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename(_req, file, cb) {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9.]/g, '');
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  });

  return multer({
    storage,
    limits: {
      fileSize: 10 * 1024 * 1024, // 10 MB max per file
      files: 10,
    },
    fileFilter(_req, file, cb) {
      const allowed = [
        'image/jpeg',
        'image/png',
        'image/webp',
        'image/gif',
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain',
      ];
      if (allowed.includes(file.mimetype)) {
        cb(null, true);
      } else {
        cb(new Error(`Unsupported file type: ${file.mimetype}`));
      }
    },
  });
}

export function safeDeleteUploadedFile(relativeOrStoredPath: string): void {
  try {
    const clean = relativeOrStoredPath.replace(/^\/uploads\//, '');
    const fullPath = path.resolve(getUploadsBaseDir(), clean);
    if (fullPath.startsWith(getUploadsBaseDir()) && fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch {
    // ignore cleanup failures
  }
}
