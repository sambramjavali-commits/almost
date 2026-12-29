import type { CheckPost, Incident, Inspection, User } from '../types';

const TOKEN_KEY = 'ecpms_access_token_v1';
const REFRESH_TOKEN_KEY = 'ecpms_refresh_token_v1';
const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '')
  .trim()
  .replace(/\/+$/, '');

export function getBackendToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getBackendRefreshToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(REFRESH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setBackendToken(token: string | null, refreshToken?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
    else window.sessionStorage.removeItem(TOKEN_KEY);

    if (refreshToken === undefined) {
      if (!token) window.sessionStorage.removeItem(REFRESH_TOKEN_KEY);
    } else if (refreshToken) {
      window.sessionStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    } else {
      window.sessionStorage.removeItem(REFRESH_TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

let refreshInFlight: Promise<string | null> | null = null;

async function tryRefreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;
  const refreshToken = getBackendRefreshToken();
  if (!refreshToken) return null;

  refreshInFlight = (async () => {
    try {
      const res = await fetch(`${API_BASE}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) {
        setBackendToken(null, null);
        return null;
      }
      const body = (await res.json().catch(() => null)) as {
        data?: { accessToken?: string; refreshToken?: string };
      } | null;
      const nextAccess = body?.data?.accessToken ?? null;
      const nextRefresh = body?.data?.refreshToken ?? refreshToken;
      if (!nextAccess) {
        setBackendToken(null, null);
        return null;
      }
      setBackendToken(nextAccess, nextRefresh);
      return nextAccess;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  auth = true,
  allowRetry = true
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (auth) {
    const token = getBackendToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });

  if (res.status === 401 && auth && allowRetry && getBackendRefreshToken()) {
    const refreshed = await tryRefreshAccessToken();
    if (refreshed) {
      return request<T>(path, init, auth, false);
    }
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const body = (await res.json().catch(() => null)) as {
    data?: T;
    error?: { message?: string; code?: string };
  } | null;

  if (!res.ok) {
    const err = new Error(body?.error?.message ?? `Request failed (${res.status})`) as Error & {
      code?: string;
      status?: number;
    };
    err.code = body?.error?.code;
    err.status = res.status;
    throw err;
  }
  return (body?.data ?? body) as T;
}

export interface HealthResponse {
  status: string;
  backend?: string;
  supabaseUrl?: string;
  buckets?: string[];
}

export interface LoginResult {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  user: User & { displayId?: string; email?: string; status?: string };
}

export interface UploadedEvidenceRecord {
  id: string;
  displayId?: string;
  kind: 'document' | 'vehicle_photo' | 'video';
  bucketName: string;
  objectPath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSec?: number;
  sha256?: string;
  inspectionId?: string;
  violationId?: string;
  checkPostId?: string;
  vehicleNo?: string;
  uploadedAt: string;
}

export const backendApi = {
  health: () => request<HealthResponse>('/health', {}, false),

  register: (payload: {
    email: string;
    password: string;
    fullName: string;
    badgeNo?: string;
    phone?: string;
    requestedRole?: string;
  }) =>
    request<User & { emailConfirmed?: boolean }>(
      '/api/auth/register',
      { method: 'POST', body: JSON.stringify(payload) },
      false
    ),

  login: (email: string, password: string) =>
    request<LoginResult>(
      '/api/auth/login',
      { method: 'POST', body: JSON.stringify({ email, password }) },
      false
    ),

  logout: () => request<void>('/api/auth/logout', { method: 'POST' }, true, false),

  me: () => request<User>('/api/auth/me'),

  listUsers: () => request<User[]>('/api/users'),
  updateUser: (id: string, patch: Partial<User> & { status?: string; active?: boolean }) =>
    request<User>(`/api/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  listCheckPosts: () => request<CheckPost[]>('/api/checkposts'),
  createCheckPost: (payload: Omit<CheckPost, 'id'> & { id?: string }) =>
    request<CheckPost>('/api/checkposts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCheckPost: (id: string, patch: Partial<Omit<CheckPost, 'id'>>) =>
    request<CheckPost>(`/api/checkposts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  listInspections: () => request<Inspection[]>('/api/inspections'),
  submitInspection: (
    payload: { inspection: Record<string, unknown>; incident?: Record<string, unknown> },
    idempotencyKey: string
  ) =>
    request<{ inspection: Inspection; incident: Incident | null }>('/api/inspections', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    }),

  listIncidents: () => request<Incident[]>('/api/incidents'),
  createIncident: (payload: {
    inspectionId: string;
    checkPostId: string;
    category: Incident['category'];
    description: string;
    evidence: string[];
    assignedTo?: string | null;
  }) =>
    request<Incident>('/api/incidents', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateIncident: (
    id: string,
    patch: {
      status?: Incident['status'];
      assignedTo?: string | null;
      timelineEntry?: { action: string; note?: string };
    }
  ) =>
    request<Incident>(`/api/incidents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  listEvidence: (inspectionId?: string) =>
    request<UploadedEvidenceRecord[]>(
      inspectionId
        ? `/api/evidence?inspectionId=${encodeURIComponent(inspectionId)}`
        : '/api/evidence'
    ),

  getEvidenceDownloadUrl: (id: string) =>
    request<{
      id: string;
      displayId?: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      durationSec?: number;
      bucket?: string;
      url: string;
      expiresInSeconds: number;
    }>(`/api/evidence/${encodeURIComponent(id)}/download-url`),

  requestEvidenceUploadUrl: (payload: {
    inspectionId?: string;
    vehicleNo?: string;
    checkPostId?: string;
    kind: 'document' | 'vehicle_photo' | 'video';
    originalName: string;
    mimeType: string;
    byteSize: number;
    durationSec?: number;
  }) =>
    request<{
      uploadTicket: string;
      signedUrl: string;
      token: string;
      bucket: string;
      objectPath: string;
      fileName: string;
    }>('/api/evidence/upload-url', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  completeEvidenceUpload: (uploadTicket: string) =>
    request<UploadedEvidenceRecord>('/api/evidence/complete', {
      method: 'POST',
      body: JSON.stringify({ uploadTicket }),
    }),

  deleteEvidence: (id: string) =>
    request<void>(`/api/evidence/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  /**
   * Full private upload pipeline:
   * 1. Request short-lived signed upload URL for the right private bucket
   *    (inspection-photos / inspection-videos / inspection-documents).
   *    No DB row is inserted yet.
   * 2. PUT the actual file bytes straight to Supabase Storage signed URL.
   * 3. Call /api/evidence/complete to verify file existence, size, magic bytes,
   *    and SHA-256 checksum, and create the public.evidence record (EVD-xxx).
   */
  uploadEvidenceFile: async (
    file: File,
    opts: {
      kind: 'document' | 'vehicle_photo' | 'video';
      mimeType: string;
      durationSec?: number;
      inspectionId?: string;
      checkPostId?: string;
      vehicleNo?: string;
    }
  ): Promise<UploadedEvidenceRecord> => {
    const ticket = await backendApi.requestEvidenceUploadUrl({
      kind: opts.kind,
      originalName: file.name,
      mimeType: opts.mimeType,
      byteSize: file.size,
      durationSec: opts.durationSec,
      inspectionId: opts.inspectionId,
      checkPostId: opts.checkPostId,
      vehicleNo: opts.vehicleNo,
    });

    const uploadRes = await fetch(ticket.signedUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': opts.mimeType,
      },
      body: file,
    });

    if (!uploadRes.ok) {
      const errText = await uploadRes.text().catch(() => '');
      throw new Error(
        errText
          ? `Storage upload failed (${uploadRes.status}): ${errText.slice(0, 180)}`
          : `Storage upload failed (${uploadRes.status}). Please retry.`
      );
    }

    return backendApi.completeEvidenceUpload(ticket.uploadTicket);
  },
};
