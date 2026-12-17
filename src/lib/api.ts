export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string
  ) {
    super(message);
  }
}

/** Fired when the session has ended, so the app can return to the sign-in page. */
export const SIGNED_OUT_EVENT = 'novus:signed-out';

let pending = 0;
const loadingListeners = new Set<() => void>();

function changePending(by: 1 | -1): void {
  pending += by;
  loadingListeners.forEach((listener) => listener());
}

export const isLoading = (): boolean => pending > 0;

export function onLoadingChange(listener: () => void): () => void {
  loadingListeners.add(listener);
  return () => loadingListeners.delete(listener);
}

async function request(url: string, options: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...options, credentials: 'include' });
  } catch {
    throw new ApiError(0, 'No connection. Check your internet and try again.');
  }
  if (res.ok) return res;

  const data = await res.json().catch(() => null);
  const isAuthCall = url.startsWith('/api/auth/');
  if (res.status === 401 && !isAuthCall) window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  throw new ApiError(res.status, data?.error || `Request failed (${res.status})`, data?.code);
}

export async function apiFetch<T = unknown>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(options.headers as Record<string, string> | undefined) };
  if (!(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  changePending(1);
  try {
    return await (await request(url, { ...options, headers })).json();
  } finally {
    changePending(-1);
  }
}

/** Saves a booking; if its date is in the past, asks before saving it anyway. */
export async function saveBooking<T>(url: string, method: 'POST' | 'PUT', payload: object): Promise<T> {
  const send = (body: object) => apiFetch<T>(url, { method, body: JSON.stringify(body) });
  try {
    return await send(payload);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'PAST_DATE' && confirm('This date is in the past. Save it anyway?')) {
      return send({ ...payload, allowPastDate: true });
    }
    throw err;
  }
}

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_SIDE = 2000;
export const DOCUMENT_TYPES = 'image/*,application/pdf,.doc,.docx';

/** Phone photos are often over 4 MB, so large ones are resized before uploading. */
async function shrinkImage(file: File): Promise<File> {
  const ready = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type) && file.size < 1024 * 1024;
  if (!file.type.startsWith('image/') || ready) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    return file; // the browser cannot decode this format; send it unchanged
  }
}

/** Uploads one file per request, because the host limits the size of each request. */
export async function uploadFiles(url: string, field: string, files: Iterable<File>): Promise<void> {
  for (const original of files) {
    const file = await shrinkImage(original);
    if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, `"${original.name}" is larger than 4 MB`);
    const body = new FormData();
    body.append(field, file);
    await apiFetch(url, { method: 'POST', body });
  }
}

export async function downloadFileFromApi(url: string, fallbackFilename: string): Promise<void> {
  const res = await request(url);
  const blob = await res.blob();
  const match = (res.headers.get('Content-Disposition') || '').match(/filename="?([^"]+)"?/i);
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = match?.[1] || fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Phones may still be reading the file when click() returns.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}
