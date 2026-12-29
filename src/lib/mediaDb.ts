export type MediaKind = 'document' | 'vehicle_photo' | 'video';

export interface StoredMediaRecord {
  id: string;
  kind: MediaKind;
  name: string;
  mimeType: string;
  size: number;
  blob: Blob;
  durationSec?: number;
  createdAt: string;
}

export const MAX_DOC_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_PHOTO_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_VIDEO_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_VIDEO_DURATION_SEC = 15;

const DB_NAME = 'ecpms_media_db_v1';
const DB_VERSION = 1;
const STORE_NAME = 'files';

const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp)$/i;
const DOC_EXTENSIONS = /\.(jpe?g|png|webp|pdf)$/i;
const VIDEO_EXTENSIONS = /\.(mp4|webm|mov|ogv|ogg)$/i;

let dbPromise: Promise<IDBDatabase> | null = null;

function openMediaDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(
      new Error('IndexedDB is not available in this browser, so files cannot be saved locally.')
    );
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(
        new Error(
          request.error?.message ??
            'Could not open local media storage (IndexedDB).'
        )
      );
    };

    request.onblocked = () => {
      dbPromise = null;
      reject(
        new Error(
          'Local media storage is blocked by another tab. Close other tabs and try again.'
        )
      );
    };
  });

  return dbPromise;
}

function createMediaId(kind: MediaKind): string {
  const prefix =
    kind === 'document' ? 'doc' : kind === 'vehicle_photo' ? 'pho' : 'vid';
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `media-${prefix}-${rand}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function resolveMediaMimeType(file: File): string {
  if (file.type) {
    const t = file.type.toLowerCase();
    if (t === 'image/jpg') return 'image/jpeg';
    return t;
  }
  if (/\.pdf$/i.test(file.name)) return 'application/pdf';
  if (/\.png$/i.test(file.name)) return 'image/png';
  if (/\.webp$/i.test(file.name)) return 'image/webp';
  if (/\.jpe?g$/i.test(file.name)) return 'image/jpeg';
  if (/\.webm$/i.test(file.name)) return 'video/webm';
  if (/\.mov$/i.test(file.name)) return 'video/quicktime';
  if (/\.mp4$/i.test(file.name)) return 'video/mp4';
  if (/\.(ogv|ogg)$/i.test(file.name)) return 'video/ogg';
  return 'application/octet-stream';
}

const ALLOWED_DOC_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']);

export function validateDocumentFile(file: File): string | null {
  const mime = resolveMediaMimeType(file);
  const isAllowedType = ALLOWED_DOC_MIMES.has(mime) || DOC_EXTENSIONS.test(file.name);
  if (!isAllowedType) {
    return `"${file.name}" is not supported. Upload a PDF, JPG, JPEG, PNG, or WebP file.`;
  }
  if (file.size === 0) {
    return `"${file.name}" is empty and cannot be uploaded.`;
  }
  if (file.size > MAX_DOC_FILE_SIZE_BYTES) {
    return `"${file.name}" is ${formatFileSize(file.size)}. Maximum allowed size per document file is 10 MB.`;
  }
  return null;
}

export function validateVehiclePhoto(file: File): string | null {
  const mime = resolveMediaMimeType(file);
  const isImage = ALLOWED_PHOTO_MIMES.has(mime) || IMAGE_EXTENSIONS.test(file.name);
  if (!isImage) {
    return `"${file.name}" is not a supported image. Upload JPG, JPEG, PNG, or WebP.`;
  }
  if (file.size === 0) {
    return `"${file.name}" is empty and cannot be uploaded.`;
  }
  if (file.size > MAX_PHOTO_SIZE_BYTES) {
    return `"${file.name}" is ${formatFileSize(file.size)}. Maximum allowed size per vehicle photo is 10 MB.`;
  }
  return null;
}

export async function validateInspectionVideo(
  file: File
): Promise<{ error: string | null; durationSec?: number }> {
  const mime = resolveMediaMimeType(file);
  const isVideo = ALLOWED_VIDEO_MIMES.has(mime) || VIDEO_EXTENSIONS.test(file.name);
  if (!isVideo) {
    return {
      error: `"${file.name}" is not a supported video file. Upload an MP4, WebM, MOV, or OGG clip.`,
    };
  }
  if (file.size === 0) {
    return { error: `"${file.name}" is empty and cannot be uploaded.` };
  }
  if (file.size > MAX_VIDEO_SIZE_BYTES) {
    return {
      error: `"${file.name}" is ${formatFileSize(file.size)}. Inspection video must be 20 MB or smaller.`,
    };
  }

  try {
    const durationSec = await readVideoDuration(file);
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      return {
        error: `Could not verify the length of "${file.name}". Please choose an MP4 or WebM clip that is 15 seconds or shorter.`,
      };
    }
    if (durationSec > MAX_VIDEO_DURATION_SEC) {
      return {
        error: `"${file.name}" is ${durationSec.toFixed(1)} seconds long. Maximum allowed length is 15 seconds.`,
      };
    }
    return { error: null, durationSec };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : `Could not read metadata for "${file.name}". Please try a different video file.`,
    };
  }
}

function readVideoDuration(file: File): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;

    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectUrl);
    };

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new Error(
          `Timed out reading video length for "${file.name}". Please try another MP4 or WebM file.`
        )
      );
    }, 10000);

    video.onloadedmetadata = () => {
      if (settled) return;
      settled = true;
      const duration = video.duration;
      cleanup();
      resolve(duration);
    };

    video.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new Error(
          `Could not read "${file.name}". The file may be corrupted or in an unsupported video format.`
        )
      );
    };

    video.src = objectUrl;
  });
}

function friendlyStorageError(err: DOMException | Error | null | undefined, fallback: string): Error {
  if (err && 'name' in err && err.name === 'QuotaExceededError') {
    return new Error(
      'Browser storage is full. Remove unused photos or videos and try again.'
    );
  }
  return new Error(err?.message || fallback);
}

export async function saveMediaFile(
  file: File,
  kind: MediaKind,
  durationSec?: number
): Promise<StoredMediaRecord> {
  const db = await openMediaDb();
  const record: StoredMediaRecord = {
    id: createMediaId(kind),
    kind,
    name: file.name,
    mimeType: resolveMediaMimeType(file),
    size: file.size,
    blob: file,
    durationSec,
    createdAt: new Date().toISOString(),
  };

  return new Promise<StoredMediaRecord>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.add(record);

    req.onerror = () => {
      reject(
        friendlyStorageError(
          req.error,
          `Failed to store "${file.name}" in local media storage.`
        )
      );
    };

    tx.oncomplete = () => resolve(record);
    tx.onerror = () => {
      reject(
        friendlyStorageError(
          tx.error,
          `Failed to save "${file.name}" in local media storage.`
        )
      );
    };
    tx.onabort = () => {
      reject(
        friendlyStorageError(
          tx.error,
          `Saving "${file.name}" was interrupted. Please try again.`
        )
      );
    };
  });
}

export async function getMediaFile(id: string): Promise<StoredMediaRecord | null> {
  const db = await openMediaDb();
  return new Promise<StoredMediaRecord | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(id);

    req.onsuccess = () => resolve((req.result as StoredMediaRecord | undefined) ?? null);
    req.onerror = () =>
      reject(
        friendlyStorageError(req.error, 'Could not read media file from local storage.')
      );
  });
}

export async function deleteMediaFile(id: string): Promise<void> {
  const db = await openMediaDb();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);

    req.onerror = () =>
      reject(
        friendlyStorageError(req.error, 'Could not remove media file from local storage.')
      );
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        friendlyStorageError(tx.error, 'Could not remove media file from local storage.')
      );
  });
}

export async function deleteMediaFiles(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await openMediaDb();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const id of ids) {
      store.delete(id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        friendlyStorageError(tx.error, 'Could not remove media files from local storage.')
      );
  });
}
