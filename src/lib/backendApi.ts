import type { CheckPost, Incident, Inspection, User } from '../types';

const TOKEN_KEY = 'ecpms_access_token_v1';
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

export function setBackendToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
    else window.sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

async function request<T>(path: string, init: RequestInit = {}, auth = true): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (auth) {
    const token = getBackendToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  const body = (await res.json().catch(() => null)) as {
    data?: T;
    error?: { message?: string; code?: string };
  } | null;

  if (!res.ok) {
    throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
  }
  return (body?.data ?? body) as T;
}

export interface HealthResponse {
  status: string;
  backend?: string;
  supabaseUrl?: string;
  storageBucket?: string;
}

export interface LoginResult {
  accessToken: string;
  expiresIn?: number;
  user: User & { email?: string; status?: string };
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
    request<User>('/api/auth/register', { method: 'POST', body: JSON.stringify(payload) }, false),

  login: (email: string, password: string) =>
    request<LoginResult>(
      '/api/auth/login',
      { method: 'POST', body: JSON.stringify({ email, password }) },
      false
    ),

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

  getEvidenceDownloadUrl: (id: string) =>
    request<{
      id: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      durationSec?: number;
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
      evidence: { id: string; bucket_name: string; object_path: string };
      signedUrl: string;
      token: string;
    }>('/api/evidence/upload-url', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  completeEvidenceUpload: (evidenceId: string) =>
    request<{ id: string; sha256: string; sizeBytes: number }>('/api/evidence/complete', {
      method: 'POST',
      body: JSON.stringify({ evidenceId }),
    }),
};
