import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppRole, AuthenticatedRequest } from '../types.js';
import { allowRoles, requireAuth } from '../middleware/auth.js';
import { supabaseAdmin, supabaseAuth } from '../supabase.js';
import { env, supabaseServerKey } from '../config.js';
import { canTransitionIncident } from '../domain/incident.js';
import { matchesMime } from '../domain/fileValidation.js';

const router = Router();
const pageSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const uuid = z.string().uuid();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DOC_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']);

const MAX_PHOTO_OR_DOC_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_VIDEO_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_VIDEO_DURATION_SEC = 15;
const UPLOAD_TICKET_TTL_MS = 10 * 60 * 1000; // 10 minutes

const asyncRoute =
  (fn: (req: AuthenticatedRequest, res: import('express').Response) => Promise<unknown>) =>
  (
    req: AuthenticatedRequest,
    res: import('express').Response,
    next: import('express').NextFunction
  ) => {
    void fn(req, res).catch(next);
  };

function normalizeVehicleNo(v: string): string {
  return v.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function resolveBucketForKind(kind: 'document' | 'vehicle_photo' | 'video'): string {
  if (kind === 'video') return env.BUCKET_VIDEOS;
  if (kind === 'document') return env.BUCKET_DOCUMENTS;
  return env.BUCKET_PHOTOS;
}

function validateUploadMimeAndLimits(
  kind: 'document' | 'vehicle_photo' | 'video',
  mimeType: string,
  byteSize: number,
  durationSec?: number
): { ok: true; bucket: string } | { ok: false; code: string; message: string } {
  const normalizedMime = mimeType.trim().toLowerCase();
  if (kind === 'vehicle_photo') {
    if (!PHOTO_MIMES.has(normalizedMime)) {
      return {
        ok: false,
        code: 'UNSUPPORTED_MIME',
        message: 'Photos must be JPG, JPEG, PNG, or WEBP images.',
      };
    }
    if (byteSize > MAX_PHOTO_OR_DOC_BYTES) {
      return {
        ok: false,
        code: 'FILE_TOO_LARGE',
        message: 'Photo size limit is 10 MB.',
      };
    }
  } else if (kind === 'document') {
    if (!DOC_MIMES.has(normalizedMime)) {
      return {
        ok: false,
        code: 'UNSUPPORTED_MIME',
        message: 'Documents must be PDF, JPG, JPEG, PNG, or WEBP files.',
      };
    }
    if (byteSize > MAX_PHOTO_OR_DOC_BYTES) {
      return {
        ok: false,
        code: 'FILE_TOO_LARGE',
        message: 'Document size limit is 10 MB.',
      };
    }
  } else {
    if (!VIDEO_MIMES.has(normalizedMime)) {
      return {
        ok: false,
        code: 'UNSUPPORTED_MIME',
        message: 'Videos must be MP4, WEBM, MOV (QuickTime), or OGG.',
      };
    }
    if (byteSize > MAX_VIDEO_BYTES) {
      return {
        ok: false,
        code: 'FILE_TOO_LARGE',
        message: 'Video size limit is 20 MB.',
      };
    }
    if (durationSec === undefined || !Number.isFinite(durationSec) || durationSec <= 0) {
      return {
        ok: false,
        code: 'VIDEO_DURATION_REQUIRED',
        message: 'Video duration (in seconds) is required and must be greater than 0.',
      };
    }
    if (durationSec > MAX_VIDEO_DURATION_SEC) {
      return {
        ok: false,
        code: 'VIDEO_TOO_LONG',
        message: `Video duration cannot exceed ${MAX_VIDEO_DURATION_SEC} seconds.`,
      };
    }
  }
  return { ok: true, bucket: resolveBucketForKind(kind) };
}

interface UploadTicketPayload {
  kind: 'document' | 'vehicle_photo' | 'video';
  bucket: string;
  objectPath: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
  durationSec: number | null;
  inspectionId: string | null;
  checkPostId: string | null;
  vehicleNo: string | null;
  uploadedBy: string;
  expiresAt: number;
}

function signUploadTicket(payload: UploadTicketPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', supabaseServerKey).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyUploadTicket(ticket: string): UploadTicketPayload | null {
  const parts = ticket.split('.');
  if (parts.length !== 2) return null;
  const encoded = parts[0];
  const sig = parts[1];
  if (!encoded || !sig) return null;
  const expected = createHmac('sha256', supabaseServerKey).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as UploadTicketPayload;
    if (!payload || typeof payload.expiresAt !== 'number' || payload.expiresAt < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function mapUserRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    displayId: row.display_id ? String(row.display_id) : undefined,
    name: String(row.full_name ?? ''),
    email: row.email ? String(row.email) : undefined,
    role: (row.role as AppRole | null) ?? undefined,
    status: String(row.status ?? 'pending'),
    checkPostId: row.check_post_id ? String(row.check_post_id) : undefined,
    badgeNo: row.badge_no ? String(row.badge_no) : undefined,
    employeeId: row.employee_id ? String(row.employee_id) : undefined,
    phone: row.phone ? String(row.phone) : undefined,
    active: row.status === 'approved' && Boolean(row.role),
    createdAt: row.created_at ? String(row.created_at) : undefined,
  };
}

async function getAssignedPostIds(userId: string): Promise<string[]> {
  const [profileRes, cpoRes] = await Promise.all([
    supabaseAdmin.from('profiles').select('check_post_id').eq('id', userId).maybeSingle(),
    supabaseAdmin
      .from('check_post_officers')
      .select('check_post_id')
      .eq('officer_profile_id', userId)
      .eq('assignment_status', 'active'),
  ]);
  const ids = new Set<string>();
  if (profileRes.data?.check_post_id) ids.add(String(profileRes.data.check_post_id));
  for (const r of cpoRes.data ?? []) ids.add(String(r.check_post_id));
  return Array.from(ids);
}

async function buildOfficersByPostMap(): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  const add = (cpId: string, uid: string) => {
    const list = map.get(cpId) ?? [];
    if (!list.includes(uid)) list.push(uid);
    map.set(cpId, list);
  };
  const [profilesRes, cpoRes] = await Promise.all([
    supabaseAdmin.from('profiles').select('id, check_post_id').not('check_post_id', 'is', null),
    supabaseAdmin
      .from('check_post_officers')
      .select('officer_profile_id, check_post_id')
      .eq('assignment_status', 'active'),
  ]);
  for (const p of profilesRes.data ?? []) {
    if (p.check_post_id) add(String(p.check_post_id), String(p.id));
  }
  for (const c of cpoRes.data ?? []) {
    add(String(c.check_post_id), String(c.officer_profile_id));
  }
  return map;
}

function mapCheckPost(row: Record<string, unknown>, officersMap: Map<string, string[]>) {
  const id = String(row.id);
  return {
    id,
    displayId: row.display_id ? String(row.display_id) : undefined,
    code: row.code ? String(row.code) : undefined,
    name: String(row.name),
    lat: Number(row.lat),
    lng: Number(row.lng),
    policeStation: String(row.police_station ?? row.location ?? ''),
    category: String(row.category ?? 'Static Surveillance'),
    status: String(row.status ?? (row.is_active ? 'active' : 'inactive')),
    officerIds: officersMap.get(id) ?? [],
  };
}

function mapInspection(row: Record<string, unknown>, docs: Record<string, unknown>[]) {
  return {
    id: String(row.id),
    displayId: row.display_id ? String(row.display_id) : undefined,
    refNo: String(row.ref_no),
    checkPostId: String(row.check_post_id),
    officerId: row.officer_id ? String(row.officer_id) : '',
    createdAt: String(row.created_at),
    vehicleNo: String(row.vehicle_no),
    vehicleType: String(row.vehicle_type ?? 'Car'),
    make: String(row.make ?? ''),
    driver: (row.driver as Record<string, unknown>) ?? { name: '' },
    passengers: Array.isArray(row.passengers) ? row.passengers : [],
    purpose: String(row.purpose ?? ''),
    destination: String(row.destination ?? ''),
    documents: docs.map((d) => ({
      type: String(d.doc_type),
      number: String(d.doc_number ?? ''),
      expiryDate: d.expiry_date ? String(d.expiry_date) : undefined,
      status: String(d.status ?? 'verified'),
      remarks: d.remarks ? String(d.remarks) : undefined,
      attachmentIds: Array.isArray(d.attachment_ids) ? d.attachment_ids : [],
    })),
    cashAmount: Number(row.cash_amount ?? 0),
    cashPurpose: row.cash_purpose ? String(row.cash_purpose) : undefined,
    goods: String(row.goods ?? ''),
    photos: Array.isArray(row.photos) ? row.photos : [],
    photoIds: Array.isArray(row.photo_ids) ? row.photo_ids : [],
    videoId: row.video_id ? String(row.video_id) : undefined,
    issues: Array.isArray(row.issues) ? row.issues : [],
    issueDescription: row.issue_description ? String(row.issue_description) : undefined,
    overrideReason: row.override_reason ? String(row.override_reason) : undefined,
    remarks: String(row.remarks ?? ''),
    result: String(row.result ?? 'cleared'),
  };
}

function mapViolationAsIncident(
  row: Record<string, unknown>,
  timelineRows: Record<string, unknown>[]
) {
  return {
    id: String(row.id),
    displayId: row.display_id ? String(row.display_id) : undefined,
    inspectionId: String(row.inspection_id),
    checkPostId: String(row.check_post_id),
    category: String(row.violation_category ?? row.category ?? 'other'),
    description: String(row.description ?? ''),
    evidence: Array.isArray(row.evidence) ? row.evidence : [],
    status: String(row.status ?? 'reported'),
    assignedTo: row.assigned_officer_id ? String(row.assigned_officer_id) : undefined,
    createdAt: String(row.created_at),
    timeline: timelineRows.map((t) => ({
      time: String(t.event_time ?? t.created_at),
      userId: String(t.user_id ?? t.actor_label ?? 'system'),
      action: String(t.action),
      note: t.note ? String(t.note) : undefined,
    })),
  };
}

function mapEvidenceRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    displayId: row.display_id ? String(row.display_id) : undefined,
    kind: String(row.kind),
    bucketName: String(row.storage_bucket),
    objectPath: String(row.storage_file_path),
    fileName: String(row.file_name),
    mimeType: String(row.file_type),
    sizeBytes: Number(row.file_size),
    durationSec: row.duration_sec !== null && row.duration_sec !== undefined ? Number(row.duration_sec) : undefined,
    sha256: row.sha256_checksum ? String(row.sha256_checksum) : undefined,
    inspectionId: row.inspection_id ? String(row.inspection_id) : undefined,
    violationId: row.violation_id ? String(row.violation_id) : undefined,
    checkPostId: row.check_post_id ? String(row.check_post_id) : undefined,
    vehicleNo: row.vehicle_no ? String(row.vehicle_no) : undefined,
    uploadedAt: String(row.uploaded_at),
  };
}

async function syncUserCheckPost(
  userId: string,
  checkPostId: string | null,
  actorId: string
) {
  const now = new Date().toISOString();
  await Promise.all([
    supabaseAdmin
      .from('check_post_officers')
      .update({ assignment_status: 'completed', duty_end: now })
      .eq('officer_profile_id', userId)
      .eq('assignment_status', 'active'),
    supabaseAdmin.from('profiles').update({ check_post_id: checkPostId }).eq('id', userId),
  ]);

  if (checkPostId) {
    await supabaseAdmin.from('check_post_officers').insert({
      officer_profile_id: userId,
      check_post_id: checkPostId,
      assigned_by: actorId,
      duty_start: now,
      assignment_status: 'active',
    });
  }
}

async function generateRefNo(): Promise<string> {
  const year = new Date().getUTCFullYear();
  try {
    const { data, error } = await supabaseAdmin.rpc('next_inspection_ref_no', {
      p_year: year,
    });
    if (!error && data) return String(data);
  } catch {
    // fallback if RPC is unavailable
  }
  const { count } = await supabaseAdmin
    .from('inspections')
    .select('id', { count: 'exact', head: true });
  return `SHV-${year}-${String((count ?? 0) + 1).padStart(4, '0')}`;
}

async function findViolationByIdOrDisplayId(idOrDisplayId: string) {
  const col = UUID_RE.test(idOrDisplayId) ? 'id' : 'display_id';
  return supabaseAdmin.from('violations').select('*').eq(col, idOrDisplayId).maybeSingle();
}

async function findEvidenceByIdOrDisplayId(idOrDisplayId: string) {
  const col = UUID_RE.test(idOrDisplayId) ? 'id' : 'display_id';
  return supabaseAdmin.from('evidence').select('*').eq(col, idOrDisplayId).maybeSingle();
}

function mapSupabaseAuthError(error: { code?: string; message?: string; status?: number } | null) {
  const code = (error?.code ?? '').toLowerCase();
  const msg = (error?.message ?? '').toLowerCase();

  if (code === 'email_not_confirmed' || msg.includes('email not confirmed')) {
    return {
      status: 403,
      code: 'EMAIL_NOT_CONFIRMED',
      message:
        'Your email address has not been confirmed yet. Please open the confirmation link in your inbox or ask an administrator to confirm your account.',
    };
  }
  if (code === 'user_banned' || msg.includes('banned')) {
    return {
      status: 403,
      code: 'ACCOUNT_DISABLED',
      message: 'This account has been disabled by an administrator.',
    };
  }
  if (code === 'over_request_rate_limit' || error?.status === 429) {
    return {
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many login attempts. Please wait a moment and try again.',
    };
  }
  return {
    status: 401,
    code: 'INVALID_CREDENTIALS',
    message: 'Invalid email or password.',
  };
}

// ---------------------------------------------------------------------------
// 1. Auth (Supabase Auth is sole identity provider — never compares plaintext passwords)
// ---------------------------------------------------------------------------
router.post(
  '/auth/register',
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        email: z.string().email(),
        password: z.string().min(8).max(128),
        fullName: z.string().trim().min(2).max(120),
        badgeNo: z.string().trim().max(60).optional(),
        phone: z.string().trim().max(30).optional(),
        requestedRole: z
          .enum(['videographer', 'officer', 'supervisor', 'admin'])
          .optional(),
      })
      .parse(req.body);

    const normalizedEmail = body.email.trim().toLowerCase();
    const { data, error } = await supabaseAuth.auth.signUp({
      email: normalizedEmail,
      password: body.password,
      options: {
        data: {
          full_name: body.fullName,
          badge_no: body.badgeNo ?? null,
          phone: body.phone ?? null,
        },
      },
    });
    if (error || !data.user) {
      return res.status(400).json({
        error: {
          code: 'REGISTER_FAILED',
          message: error?.message ?? 'Unable to register account',
        },
      });
    }

    const { data: existingProfile } = await supabaseAdmin
      .from('profiles')
      .select('id, display_id')
      .eq('id', data.user.id)
      .maybeSingle();

    let profile: Record<string, unknown>;
    if (existingProfile) {
      const { data: updated, error: updErr } = await supabaseAdmin
        .from('profiles')
        .update({
          email: normalizedEmail,
          full_name: body.fullName,
          badge_no: body.badgeNo ?? null,
          phone: body.phone ?? null,
          requested_role: body.requestedRole ?? null,
        })
        .eq('id', data.user.id)
        .select('*')
        .single();
      if (updErr) throw updErr;
      profile = updated;
    } else {
      const { data: inserted, error: insErr } = await supabaseAdmin
        .from('profiles')
        .insert({
          id: data.user.id,
          email: normalizedEmail,
          full_name: body.fullName,
          badge_no: body.badgeNo ?? null,
          phone: body.phone ?? null,
          requested_role: body.requestedRole ?? null,
          role: null,
          status: 'pending',
        })
        .select('*')
        .single();
      if (insErr) throw insErr;
      profile = inserted;
    }

    await audit(data.user.id, 'auth.register', 'profile', data.user.id, req);
    res.status(201).json({
      data: {
        ...mapUserRow(profile),
        emailConfirmed: Boolean(data.user.email_confirmed_at),
      },
    });
  })
);

router.post(
  '/auth/login',
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        email: z.string().email(),
        password: z.string().min(1),
      })
      .parse(req.body);

    const { data, error } = await supabaseAuth.auth.signInWithPassword({
      email: body.email.trim().toLowerCase(),
      password: body.password,
    });
    if (error || !data.session || !data.user) {
      const mapped = mapSupabaseAuthError(error);
      return res.status(mapped.status).json({
        error: { code: mapped.code, message: mapped.message },
      });
    }

    const { data: profile, error: profErr } = await supabaseAdmin
      .from('profiles')
      .select('*')
      .eq('id', data.user.id)
      .maybeSingle();
    if (profErr) throw profErr;
    if (!profile) {
      return res.status(403).json({
        error: { code: 'PROFILE_MISSING', message: 'User profile record is missing. Contact an administrator.' },
      });
    }
    if (profile.status !== 'approved' || !profile.role) {
      return res.status(403).json({
        error: {
          code: profile.status === 'pending' ? 'PROFILE_PENDING' : 'PROFILE_INACTIVE',
          message:
            profile.status === 'pending'
              ? 'Your credentials are correct, but your account is pending administrator approval.'
              : `Your account status is "${profile.status}" and cannot sign in.`,
        },
      });
    }

    await audit(data.user.id, 'auth.login', 'profile', data.user.id, req);
    res.json({
      data: {
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        expiresIn: data.session.expires_in,
        user: mapUserRow(profile),
      },
    });
  })
);

router.post(
  '/auth/refresh',
  asyncRoute(async (req, res) => {
    const { refreshToken } = z.object({ refreshToken: z.string().min(1) }).parse(req.body);
    const { data, error } = await supabaseAuth.auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data.session || !data.user) {
      return res.status(401).json({
        error: { code: 'INVALID_REFRESH_TOKEN', message: 'Session expired. Please sign in again.' },
      });
    }

    const { data: profile, error: profErr } = await supabaseAdmin
      .from('profiles')
      .select('*')
      .eq('id', data.user.id)
      .maybeSingle();
    if (profErr) throw profErr;
    if (!profile || profile.status !== 'approved' || !profile.role) {
      return res.status(403).json({
        error: { code: 'PROFILE_INACTIVE', message: 'Account is no longer active.' },
      });
    }

    res.json({
      data: {
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        expiresIn: data.session.expires_in,
        user: mapUserRow(profile),
      },
    });
  })
);

router.post(
  '/auth/logout',
  requireAuth,
  asyncRoute(async (req, res) => {
    if (req.accessToken) {
      await supabaseAdmin.auth.admin.signOut(req.accessToken, 'local').catch(() => {
        // best-effort server revocation
      });
    }
    await audit(req.user!.id, 'auth.logout', 'profile', req.user!.id, req);
    res.status(204).send();
  })
);

router.get(
  '/auth/me',
  requireAuth,
  asyncRoute(async (req, res) => {
    res.json({
      data: {
        id: req.user!.id,
        displayId: req.user!.displayId ?? undefined,
        name: req.user!.fullName,
        email: req.user!.email,
        role: req.user!.role,
        status: req.user!.status,
        checkPostId: req.user!.checkPostId ?? undefined,
      },
    });
  })
);

// ---------------------------------------------------------------------------
// 2. Check Posts
// ---------------------------------------------------------------------------
router.get(
  '/checkposts',
  requireAuth,
  asyncRoute(async (req, res) => {
    let query = supabaseAdmin.from('check_posts').select('*').order('display_id', { ascending: true });
    if (req.user!.role !== 'admin' && req.user!.role !== 'supervisor') {
      const assigned = await getAssignedPostIds(req.user!.id);
      if (!assigned.length) return res.json({ data: [] });
      query = query.in('id', assigned);
    }
    const [{ data, error }, officersMap] = await Promise.all([
      query,
      buildOfficersByPostMap(),
    ]);
    if (error) throw error;
    res.json({ data: (data ?? []).map((row) => mapCheckPost(row, officersMap)) });
  })
);

router.post(
  '/checkposts',
  requireAuth,
  allowRoles('admin'),
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        id: z.string().trim().min(2).max(60).optional(),
        name: z.string().trim().min(2).max(180),
        code: z.string().trim().min(2).max(40).optional(),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        policeStation: z.string().trim().min(2).max(120),
        category: z
          .enum([
            'Static Surveillance',
            'Highway',
            'Inter-District',
            'Border',
            'Town Entry',
          ])
          .default('Static Surveillance'),
        status: z.enum(['active', 'inactive']).default('active'),
        officerIds: z.array(uuid).default([]),
      })
      .parse(req.body);

    const cpId = body.id ?? `cp-${randomUUID().slice(0, 8)}`;
    const insertPayload: Record<string, unknown> = {
      id: cpId,
      name: body.name,
      location: body.policeStation,
      police_station: body.policeStation,
      category: body.category,
      lat: body.lat,
      lng: body.lng,
      status: body.status,
      is_active: body.status === 'active',
      created_by: req.user!.id,
    };
    if (body.code) insertPayload.code = body.code;

    const { data, error } = await supabaseAdmin
      .from('check_posts')
      .insert(insertPayload)
      .select('*')
      .single();
    if (error) throw error;

    // Ensure human-friendly code matches sequential display_id if none provided
    if (!body.code && data.display_id) {
      await supabaseAdmin
        .from('check_posts')
        .update({ code: `SHV-${String(data.display_id).replace('-', '')}` })
        .eq('id', data.id);
      data.code = `SHV-${String(data.display_id).replace('-', '')}`;
    }

    for (const uid of new Set(body.officerIds)) {
      await syncUserCheckPost(uid, cpId, req.user!.id);
    }
    await audit(req.user!.id, 'checkpost.created', 'check_post', cpId, req);
    const officersMap = await buildOfficersByPostMap();
    res.status(201).json({ data: mapCheckPost(data, officersMap) });
  })
);

router.patch(
  '/checkposts/:id',
  requireAuth,
  allowRoles('admin'),
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const body = z
      .object({
        name: z.string().trim().min(2).max(180).optional(),
        policeStation: z.string().trim().min(2).max(120).optional(),
        category: z
          .enum([
            'Static Surveillance',
            'Highway',
            'Inter-District',
            'Border',
            'Town Entry',
          ])
          .optional(),
        status: z.enum(['active', 'inactive']).optional(),
        lat: z.number().min(-90).max(90).optional(),
        lng: z.number().min(-180).max(180).optional(),
        officerIds: z.array(uuid).optional(),
      })
      .parse(req.body);

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.policeStation !== undefined) {
      patch.police_station = body.policeStation;
      patch.location = body.policeStation;
    }
    if (body.category !== undefined) patch.category = body.category;
    if (body.status !== undefined) {
      patch.status = body.status;
      patch.is_active = body.status === 'active';
    }
    if (body.lat !== undefined) patch.lat = body.lat;
    if (body.lng !== undefined) patch.lng = body.lng;

    const { data, error } = await supabaseAdmin
      .from('check_posts')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Check post not found' } });
    }

    if (body.officerIds !== undefined) {
      const officersMapBefore = await buildOfficersByPostMap();
      const prevIds = officersMapBefore.get(id) ?? [];
      const nextSet = new Set(body.officerIds);
      for (const uid of prevIds) {
        if (!nextSet.has(uid)) await syncUserCheckPost(uid, null, req.user!.id);
      }
      for (const uid of nextSet) {
        await syncUserCheckPost(uid, id, req.user!.id);
      }
    }

    await audit(req.user!.id, 'checkpost.updated', 'check_post', id, req);
    const officersMap = await buildOfficersByPostMap();
    res.json({ data: mapCheckPost(data, officersMap) });
  })
);

// ---------------------------------------------------------------------------
// 3. Users & Roles (Admin approvals & check post assignment)
// ---------------------------------------------------------------------------
router.get(
  '/users',
  requireAuth,
  allowRoles('admin', 'supervisor'),
  asyncRoute(async (_req, res) => {
    const { data, error } = await supabaseAdmin
      .from('profiles')
      .select('*')
      .order('display_id', { ascending: true });
    if (error) throw error;
    res.json({ data: (data ?? []).map(mapUserRow) });
  })
);

router.patch(
  '/users/:id',
  requireAuth,
  allowRoles('admin'),
  asyncRoute(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const body = z
      .object({
        name: z.string().trim().min(2).max(120).optional(),
        role: z.enum(['admin', 'supervisor', 'officer', 'videographer']).optional(),
        status: z.enum(['pending', 'approved', 'rejected', 'suspended']).optional(),
        active: z.boolean().optional(),
        checkPostId: z.string().nullable().optional(),
      })
      .parse(req.body);

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.name !== undefined) patch.full_name = body.name;
    if (body.role !== undefined) patch.role = body.role;
    if (body.status !== undefined) patch.status = body.status;
    else if (body.active !== undefined) patch.status = body.active ? 'approved' : 'suspended';

    if (patch.status === 'approved') {
      patch.approved_by = req.user!.id;
      patch.approved_at = new Date().toISOString();
    }

    if (id === req.user!.id && body.role && body.role !== 'admin') {
      return res.status(400).json({
        error: { code: 'SELF_DEMOTION', message: 'Administrators cannot demote themselves' },
      });
    }

    const { data, error } = await supabaseAdmin
      .from('profiles')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'User not found' } });
    }

    if ('checkPostId' in body) {
      await syncUserCheckPost(id, body.checkPostId || null, req.user!.id);
    }

    const { data: refreshed } = await supabaseAdmin
      .from('profiles')
      .select('*')
      .eq('id', id)
      .single();

    await audit(req.user!.id, 'user.updated', 'profile', id, req);
    res.json({ data: mapUserRow(refreshed ?? data) });
  })
);

// ---------------------------------------------------------------------------
// 4. Inspections (atomic creation + sequential displayId/refNo + idempotency + evidence link)
// ---------------------------------------------------------------------------
router.get(
  '/inspections',
  requireAuth,
  asyncRoute(async (req, res) => {
    let query = supabaseAdmin
      .from('inspections')
      .select('*')
      .order('created_at', { ascending: false });

    if (req.user!.role !== 'admin' && req.user!.role !== 'supervisor') {
      const assigned = await getAssignedPostIds(req.user!.id);
      if (!assigned.length) return res.json({ data: [] });
      query = query.in('check_post_id', assigned);
    }

    if (req.query.checkPostId) query = query.eq('check_post_id', String(req.query.checkPostId));
    if (req.query.result) query = query.eq('result', String(req.query.result));

    const [{ data: rows, error }, docsRes] = await Promise.all([
      query.limit(500),
      supabaseAdmin.from('inspection_documents').select('*'),
    ]);
    if (error) throw error;

    const docsByIns = new Map<string, Record<string, unknown>[]>();
    for (const d of docsRes.data ?? []) {
      const insId = String(d.inspection_id);
      const list = docsByIns.get(insId) ?? [];
      list.push(d);
      docsByIns.set(insId, list);
    }

    res.json({
      data: (rows ?? []).map((r) => mapInspection(r, docsByIns.get(String(r.id)) ?? [])),
    });
  })
);

router.get(
  '/inspections/history',
  requireAuth,
  asyncRoute(async (req, res) => {
    const registration = normalizeVehicleNo(String(req.query.registration ?? ''));
    if (registration.length < 4) {
      return res.status(400).json({
        error: { code: 'INVALID_REGISTRATION', message: 'Provide registration query param' },
      });
    }
    let query = supabaseAdmin
      .from('inspections')
      .select('*')
      .eq('normalized_vehicle_no', registration)
      .order('created_at', { ascending: false })
      .limit(50);

    if (req.user!.role !== 'admin' && req.user!.role !== 'supervisor') {
      const assigned = await getAssignedPostIds(req.user!.id);
      if (!assigned.length) return res.json({ data: [] });
      query = query.in('check_post_id', assigned);
    }
    const { data, error } = await query;
    if (error) throw error;
    res.json({ data: (data ?? []).map((r) => mapInspection(r, [])) });
  })
);

router.post(
  '/inspections',
  requireAuth,
  allowRoles('officer', 'admin'),
  asyncRoute(async (req, res) => {
    const insBody = (req.body?.inspection ?? req.body) as Record<string, unknown>;
    const incBody = req.body?.incident as Record<string, unknown> | undefined;
    const idemKey = req.header('idempotency-key') || undefined;

    if (idemKey) {
      const { data: existing } = await supabaseAdmin
        .from('inspections')
        .select('*')
        .eq('idempotency_key', idemKey)
        .maybeSingle();
      if (existing) {
        const [{ data: docs }, { data: vio }] = await Promise.all([
          supabaseAdmin.from('inspection_documents').select('*').eq('inspection_id', existing.id),
          supabaseAdmin.from('violations').select('*').eq('inspection_id', existing.id).maybeSingle(),
        ]);
        const tl = vio
          ? (
              await supabaseAdmin
                .from('incident_timeline')
                .select('*')
                .eq('violation_id', vio.id)
                .order('event_time', { ascending: true })
            ).data ?? []
          : [];
        return res.json({
          data: {
            inspection: mapInspection(existing, docs ?? []),
            incident: vio ? mapViolationAsIncident(vio, tl) : null,
          },
        });
      }
    }

    const checkPostId = String(insBody.checkPostId ?? req.user!.checkPostId ?? '');
    if (!checkPostId) {
      return res.status(400).json({
        error: { code: 'CHECKPOST_REQUIRED', message: 'checkPostId is required' },
      });
    }
    if (req.user!.role !== 'admin') {
      const assigned = await getAssignedPostIds(req.user!.id);
      if (!assigned.includes(checkPostId)) {
        return res.status(403).json({
          error: { code: 'NOT_ASSIGNED', message: 'No active assignment for this check post' },
        });
      }
    }

    const vehicleNo = String(insBody.vehicleNo ?? insBody.vehicleRegistration ?? '').toUpperCase();
    const normVeh = normalizeVehicleNo(vehicleNo);
    const vehicleType = String(insBody.vehicleType ?? 'Car');
    const make = String(insBody.make ?? '');

    let vehicleId: string | null = null;
    const { data: existingVeh } = await supabaseAdmin
      .from('vehicles')
      .select('id')
      .eq('normalized_vehicle_no', normVeh)
      .maybeSingle();
    if (existingVeh) {
      vehicleId = String(existingVeh.id);
    } else if (normVeh.length > 0) {
      const { data: createdVeh } = await supabaseAdmin
        .from('vehicles')
        .insert({
          vehicle_no: vehicleNo,
          vehicle_type: vehicleType,
          make,
          registered_by: req.user!.id,
        })
        .select('id')
        .single();
      if (createdVeh) vehicleId = String(createdVeh.id);
    }

    const insId = `ins-${randomUUID().slice(0, 8)}`;
    const refNo = await generateRefNo();
    const { data: createdIns, error: insErr } = await supabaseAdmin
      .from('inspections')
      .insert({
        id: insId,
        ref_no: refNo,
        idempotency_key: idemKey ?? null,
        check_post_id: checkPostId,
        officer_id: req.user!.id,
        vehicle_id: vehicleId,
        vehicle_no: vehicleNo,
        vehicle_type: vehicleType,
        make,
        driver: insBody.driver ?? { name: '' },
        passengers: Array.isArray(insBody.passengers) ? insBody.passengers : [],
        purpose: String(insBody.purpose ?? ''),
        destination: String(insBody.destination ?? ''),
        cash_amount: Number(insBody.cashAmount ?? 0),
        cash_purpose: insBody.cashPurpose ? String(insBody.cashPurpose) : null,
        goods: String(insBody.goods ?? ''),
        photos: Array.isArray(insBody.photos) ? insBody.photos : [],
        photo_ids: Array.isArray(insBody.photoIds) ? insBody.photoIds : [],
        video_id: insBody.videoId ? String(insBody.videoId) : null,
        issues: Array.isArray(insBody.issues) ? insBody.issues : [],
        issue_description: insBody.issueDescription ? String(insBody.issueDescription) : null,
        override_reason: insBody.overrideReason ? String(insBody.overrideReason) : null,
        remarks: String(insBody.remarks ?? ''),
        result: String(insBody.result ?? 'cleared'),
      })
      .select('*')
      .single();
    if (insErr) throw insErr;

    const docs = Array.isArray(insBody.documents)
      ? (insBody.documents as Record<string, unknown>[])
      : [];
    let insertedDocs: Record<string, unknown>[] = [];
    if (docs.length > 0) {
      const { data: docRows } = await supabaseAdmin
        .from('inspection_documents')
        .insert(
          docs.map((d) => ({
            inspection_id: insId,
            doc_type: String(d.type ?? 'other'),
            doc_number: String(d.number ?? ''),
            expiry_date: d.expiryDate ? String(d.expiryDate) : null,
            status: String(d.status ?? 'verified'),
            remarks: d.remarks ? String(d.remarks) : null,
            attachment_ids: Array.isArray(d.attachmentIds) ? d.attachmentIds : [],
          }))
        )
        .select('*');
      insertedDocs = docRows ?? [];
    }

    let createdViolation: Record<string, unknown> | null = null;
    let initialTimeline: Record<string, unknown>[] = [];
    if (incBody) {
      const { data: vioRow, error: vioErr } = await supabaseAdmin
        .from('violations')
        .insert({
          inspection_id: insId,
          check_post_id: checkPostId,
          violation_category: String(incBody.category ?? 'other'),
          description: String(incBody.description ?? 'Suspected violation reported'),
          evidence: Array.isArray(incBody.evidence) ? incBody.evidence : [],
          status: String(incBody.status ?? 'reported'),
          assigned_officer_id: incBody.assignedTo ? String(incBody.assignedTo) : null,
          reported_by: req.user!.id,
        })
        .select('*')
        .single();
      if (vioErr) throw vioErr;
      createdViolation = vioRow;

      const [{ data: tlRows }] = await Promise.all([
        supabaseAdmin
          .from('incident_timeline')
          .insert({
            violation_id: vioRow.id,
            user_id: req.user!.id,
            actor_label: req.user!.fullName,
            action: 'Violation reported',
            note: 'Logged as suspected violation pending supervisory review.',
          })
          .select('*'),
        supabaseAdmin.from('notifications').insert({
          target_role: 'supervisor',
          check_post_id: checkPostId,
          title: 'New suspected violation reported',
          message: `Vehicle ${vehicleNo} (${createdIns.display_id ?? refNo}) flagged for supervisory review.`,
          severity: 'alert',
          entity_type: 'violation',
          entity_id: String(vioRow.id),
        }),
      ]);
      initialTimeline = tlRows ?? [];
    }

    // Link uploaded evidence IDs (accept both UUID id and sequential EVD-xxx display_id)
    const mediaIds = new Set<string>();
    for (const pid of Array.isArray(insBody.photoIds) ? insBody.photoIds : []) {
      if (typeof pid === 'string' && pid.trim()) mediaIds.add(pid.trim());
    }
    if (typeof insBody.videoId === 'string' && insBody.videoId.trim()) {
      mediaIds.add(insBody.videoId.trim());
    }
    for (const d of docs) {
      for (const aid of Array.isArray(d.attachmentIds) ? d.attachmentIds : []) {
        if (typeof aid === 'string' && aid.trim()) mediaIds.add(aid.trim());
      }
    }
    if (mediaIds.size > 0) {
      const uuids = Array.from(mediaIds).filter((v) => UUID_RE.test(v));
      const displayIds = Array.from(mediaIds).filter((v) => !UUID_RE.test(v));
      const patch = {
        inspection_id: insId,
        violation_id: createdViolation ? String(createdViolation.id) : null,
        check_post_id: checkPostId,
        vehicle_no: vehicleNo,
      };
      const updates: Promise<unknown>[] = [];
      if (uuids.length > 0) {
        updates.push(
          Promise.resolve(supabaseAdmin.from('evidence').update(patch).in('id', uuids))
        );
      }
      if (displayIds.length > 0) {
        updates.push(
          Promise.resolve(supabaseAdmin.from('evidence').update(patch).in('display_id', displayIds))
        );
      }
      await Promise.all(updates);
    }

    await audit(req.user!.id, 'inspection.created', 'inspection', insId, req, checkPostId);
    res.status(201).json({
      data: {
        inspection: mapInspection(createdIns, insertedDocs),
        incident: createdViolation ? mapViolationAsIncident(createdViolation, initialTimeline) : null,
      },
    });
  })
);

// ---------------------------------------------------------------------------
// 5. Violations (served at both /api/incidents and /api/violations)
// ---------------------------------------------------------------------------
const listViolationsHandler = asyncRoute(async (req, res) => {
  if (req.user!.role === 'videographer') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Videographers cannot access violations' },
    });
  }
  let query = supabaseAdmin
    .from('violations')
    .select('*')
    .order('created_at', { ascending: false });

  if (req.user!.role === 'officer') {
    const assigned = await getAssignedPostIds(req.user!.id);
    if (!assigned.length) return res.json({ data: [] });
    query = query.in('check_post_id', assigned);
  }

  const [{ data: rows, error }, tlRes] = await Promise.all([
    query.limit(500),
    supabaseAdmin.from('incident_timeline').select('*').order('event_time', { ascending: true }),
  ]);
  if (error) throw error;

  const tlByVio = new Map<string, Record<string, unknown>[]>();
  for (const t of tlRes.data ?? []) {
    if (!t.violation_id) continue;
    const vioId = String(t.violation_id);
    const list = tlByVio.get(vioId) ?? [];
    list.push(t);
    tlByVio.set(vioId, list);
  }

  res.json({
    data: (rows ?? []).map((r) => mapViolationAsIncident(r, tlByVio.get(String(r.id)) ?? [])),
  });
});

router.get('/incidents', requireAuth, listViolationsHandler);
router.get('/violations', requireAuth, listViolationsHandler);

const createViolationHandler = asyncRoute(async (req, res) => {
  const body = z
    .object({
      inspectionId: z.string().min(1),
      checkPostId: z.string().min(1),
      category: z.enum(['cash', 'liquor', 'drugs', 'weapons', 'other']),
      description: z.string().trim().min(3).max(2000),
      evidence: z.array(z.string()).default([]),
      assignedTo: z.string().nullable().optional(),
    })
    .parse(req.body);

  const { data, error } = await supabaseAdmin
    .from('violations')
    .insert({
      inspection_id: body.inspectionId,
      check_post_id: body.checkPostId,
      violation_category: body.category,
      description: body.description,
      evidence: body.evidence,
      status: 'reported',
      assigned_officer_id: body.assignedTo ?? null,
      reported_by: req.user!.id,
    })
    .select('*')
    .single();
  if (error) throw error;

  const { data: tl } = await supabaseAdmin
    .from('incident_timeline')
    .insert({
      violation_id: data.id,
      user_id: req.user!.id,
      actor_label: req.user!.fullName,
      action: 'Violation reported',
      note: 'Logged as suspected violation pending supervisory review.',
    })
    .select('*');

  await audit(req.user!.id, 'violation.created', 'violation', String(data.id), req, body.checkPostId);
  res.status(201).json({ data: mapViolationAsIncident(data, tl ?? []) });
});

router.post('/incidents', requireAuth, allowRoles('officer', 'supervisor', 'admin'), createViolationHandler);
router.post('/violations', requireAuth, allowRoles('officer', 'supervisor', 'admin'), createViolationHandler);

const patchViolationHandler = asyncRoute(async (req, res) => {
  const id = z.string().min(1).parse(req.params.id);
  const body = z
    .object({
      status: z.enum(['reported', 'acknowledged', 'investigating', 'closed']).optional(),
      assignedTo: z.string().nullable().optional(),
      supervisoryRemarks: z.string().optional(),
      timelineEntry: z
        .object({ action: z.string().min(1), note: z.string().optional() })
        .optional(),
    })
    .parse(req.body);

  const { data: existing, error: findErr } = await findViolationByIdOrDisplayId(id);
  if (findErr) throw findErr;
  if (!existing) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Violation not found' } });
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (body.status !== undefined) {
    patch.status = body.status;
    if (body.status === 'closed') {
      patch.closed_at = new Date().toISOString();
      patch.closed_by = req.user!.id;
    }
  }
  if ('assignedTo' in body) patch.assigned_officer_id = body.assignedTo || null;
  if (body.supervisoryRemarks !== undefined) patch.supervisory_remarks = body.supervisoryRemarks;

  const { data, error } = await supabaseAdmin
    .from('violations')
    .update(patch)
    .eq('id', existing.id)
    .select('*')
    .single();
  if (error) throw error;

  if (body.timelineEntry) {
    await supabaseAdmin.from('incident_timeline').insert({
      violation_id: existing.id,
      user_id: req.user!.id,
      actor_label: req.user!.fullName,
      action: body.timelineEntry.action,
      note: body.timelineEntry.note ?? null,
    });
  } else if (body.status) {
    await supabaseAdmin.from('incident_timeline').insert({
      violation_id: existing.id,
      user_id: req.user!.id,
      actor_label: req.user!.fullName,
      action: `Status changed to ${body.status}`,
    });
  }

  const { data: tl } = await supabaseAdmin
    .from('incident_timeline')
    .select('*')
    .eq('violation_id', existing.id)
    .order('event_time', { ascending: true });

  await audit(req.user!.id, 'violation.updated', 'violation', String(existing.id), req, String(data.check_post_id));
  res.json({ data: mapViolationAsIncident(data, tl ?? []) });
});

router.patch('/incidents/:id', requireAuth, allowRoles('admin', 'supervisor'), patchViolationHandler);
router.patch('/violations/:id', requireAuth, allowRoles('admin', 'supervisor'), patchViolationHandler);

router.patch(
  '/incidents/:id/status',
  requireAuth,
  allowRoles('admin', 'supervisor'),
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const { status, note } = z
      .object({ status: z.enum(['acknowledged', 'investigating']), note: z.string().optional() })
      .parse(req.body);
    const { data: current } = await findViolationByIdOrDisplayId(id);
    if (!current) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Violation not found' } });
    }
    if (!canTransitionIncident(current.status, status)) {
      return res.status(409).json({
        error: { code: 'INVALID_TRANSITION', message: `Cannot move from ${current.status} to ${status}` },
      });
    }
    const { data, error } = await supabaseAdmin
      .from('violations')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', current.id)
      .select('*')
      .single();
    if (error) throw error;
    const { data: tl } = await supabaseAdmin
      .from('incident_timeline')
      .insert({
        violation_id: current.id,
        user_id: req.user!.id,
        actor_label: req.user!.fullName,
        action: `Status changed to ${status}`,
        note: note ?? null,
      })
      .select('*');
    res.json({ data: mapViolationAsIncident(data, tl ?? []) });
  })
);

router.post(
  '/incidents/:id/notes',
  requireAuth,
  allowRoles('admin', 'supervisor'),
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const { note } = z.object({ note: z.string().trim().min(1).max(2000) }).parse(req.body);
    const { data: current } = await findViolationByIdOrDisplayId(id);
    if (!current) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Violation not found' } });
    }
    await supabaseAdmin.from('incident_timeline').insert({
      violation_id: current.id,
      user_id: req.user!.id,
      actor_label: req.user!.fullName,
      action: 'Supervisory review note',
      note,
    });
    await audit(req.user!.id, 'violation.note_added', 'violation', String(current.id), req);
    res.status(201).json({ data: { incidentId: current.id, note } });
  })
);

router.post(
  '/incidents/:id/close',
  requireAuth,
  allowRoles('admin', 'supervisor'),
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const { disposition, reason } = z
      .object({
        disposition: z.enum(['violation_confirmed', 'not_substantiated', 'duplicate', 'other']),
        reason: z.string().trim().min(5).max(2000),
      })
      .parse(req.body);
    const { data: current } = await findViolationByIdOrDisplayId(id);
    if (!current) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Violation not found' } });
    }
    const now = new Date().toISOString();
    const { data, error } = await supabaseAdmin
      .from('violations')
      .update({
        status: 'closed',
        closed_by: req.user!.id,
        closed_at: now,
        closure_disposition: disposition,
        closure_reason: reason,
        updated_at: now,
      })
      .eq('id', current.id)
      .select('*')
      .single();
    if (error) throw error;
    const { data: tl } = await supabaseAdmin
      .from('incident_timeline')
      .insert({
        violation_id: current.id,
        user_id: req.user!.id,
        actor_label: req.user!.fullName,
        action: 'Status changed to closed',
        note: `${disposition}: ${reason}`,
      })
      .select('*');
    await audit(req.user!.id, 'violation.closed', 'violation', String(current.id), req, String(data.check_post_id));
    res.json({ data: mapViolationAsIncident(data, tl ?? []) });
  })
);

// ---------------------------------------------------------------------------
// 6. Private Evidence Storage (inspection-photos, inspection-videos, inspection-documents)
//    Metadata is inserted into public.evidence ONLY after the uploaded object is
//    verified in Supabase Storage (prevents false/orphan DB records).
// ---------------------------------------------------------------------------
router.post(
  '/evidence/upload-url',
  requireAuth,
  allowRoles('officer', 'videographer', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    const input = z
      .object({
        inspectionId: z.string().min(1).optional(),
        vehicleNo: z.string().optional(),
        checkPostId: z.string().optional(),
        kind: z.enum(['document', 'vehicle_photo', 'video']).default('vehicle_photo'),
        originalName: z.string().trim().min(1).max(255),
        mimeType: z.string().min(3),
        byteSize: z.number().int().positive().max(MAX_VIDEO_BYTES),
        durationSec: z.number().positive().max(600).optional(),
      })
      .parse(req.body);

    const role = req.user!.role!;
    if (input.kind === 'document' && !['officer', 'supervisor', 'admin'].includes(role)) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Your role cannot upload inspection documents.' },
      });
    }
    if (
      (input.kind === 'vehicle_photo' || input.kind === 'video') &&
      !['officer', 'videographer', 'admin'].includes(role)
    ) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Your role cannot upload inspection photos or videos.' },
      });
    }

    const check = validateUploadMimeAndLimits(
      input.kind,
      input.mimeType,
      input.byteSize,
      input.durationSec
    );
    if (!check.ok) {
      return res.status(400).json({ error: { code: check.code, message: check.message } });
    }

    const targetCheckPostId = input.checkPostId ?? req.user!.checkPostId ?? null;
    if (targetCheckPostId && role !== 'admin' && role !== 'supervisor') {
      const assigned = await getAssignedPostIds(req.user!.id);
      if (!assigned.includes(targetCheckPostId)) {
        return res.status(403).json({
          error: { code: 'NOT_ASSIGNED', message: 'You are not assigned to this check post.' },
        });
      }
    }

    const safeName = input.originalName.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
    const uniquePrefix = randomUUID().slice(0, 12);
    const folder = input.inspectionId ? input.inspectionId.replace(/[^A-Za-z0-9_-]+/g, '_') : 'pending';
    const objectPath = `${folder}/${req.user!.id}/${uniquePrefix}_${safeName}`;

    const { data: upload, error: uploadErr } = await supabaseAdmin.storage
      .from(check.bucket)
      .createSignedUploadUrl(objectPath);
    if (uploadErr) throw uploadErr;

    const uploadTicket = signUploadTicket({
      kind: input.kind,
      bucket: check.bucket,
      objectPath,
      fileName: safeName,
      mimeType: input.mimeType.trim().toLowerCase(),
      byteSize: input.byteSize,
      durationSec: input.durationSec ?? null,
      inspectionId: input.inspectionId ?? null,
      checkPostId: targetCheckPostId,
      vehicleNo: input.vehicleNo ? input.vehicleNo.toUpperCase() : null,
      uploadedBy: req.user!.id,
      expiresAt: Date.now() + UPLOAD_TICKET_TTL_MS,
    });

    res.status(201).json({
      data: {
        uploadTicket,
        signedUrl: upload.signedUrl,
        token: upload.token,
        bucket: check.bucket,
        objectPath,
        fileName: safeName,
      },
    });
  })
);

router.post(
  '/evidence/complete',
  requireAuth,
  asyncRoute(async (req, res) => {
    const { uploadTicket } = z.object({ uploadTicket: z.string().min(10) }).parse(req.body);
    const ticket = verifyUploadTicket(uploadTicket);
    if (!ticket) {
      return res.status(400).json({
        error: { code: 'INVALID_UPLOAD_TICKET', message: 'Upload ticket is invalid or expired.' },
      });
    }
    if (ticket.uploadedBy !== req.user!.id && req.user!.role !== 'admin') {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Upload ticket does not belong to your session.' },
      });
    }

    // Confirm actual file exists in Supabase Storage
    const { data: blob, error: dlErr } = await supabaseAdmin.storage
      .from(ticket.bucket)
      .download(ticket.objectPath);
    if (dlErr || !blob) {
      return res.status(400).json({
        error: { code: 'UPLOAD_MISSING', message: 'Uploaded file was not found in private storage.' },
      });
    }

    const bytes = Buffer.from(await blob.arrayBuffer());
    const maxBytes = ticket.kind === 'video' ? MAX_VIDEO_BYTES : MAX_PHOTO_OR_DOC_BYTES;
    if (bytes.length === 0 || bytes.length > maxBytes) {
      await supabaseAdmin.storage.from(ticket.bucket).remove([ticket.objectPath]).catch(() => {});
      return res.status(400).json({
        error: {
          code: 'FILE_TOO_LARGE',
          message: `Uploaded file size (${bytes.length} bytes) violates the ${ticket.kind === 'video' ? '20 MB' : '10 MB'} limit.`,
        },
      });
    }

    if (!matchesMime(bytes, ticket.mimeType)) {
      await supabaseAdmin.storage.from(ticket.bucket).remove([ticket.objectPath]).catch(() => {});
      return res.status(400).json({
        error: { code: 'MIME_MISMATCH', message: 'Uploaded file contents do not match the declared file type.' },
      });
    }

    const digest = createHash('sha256').update(bytes).digest('hex');

    // Insert metadata into public.evidence ONLY after storage verification passes
    const { data: created, error: insErr } = await supabaseAdmin
      .from('evidence')
      .insert({
        inspection_id: ticket.inspectionId,
        uploaded_by: ticket.uploadedBy,
        kind: ticket.kind,
        file_name: ticket.fileName,
        file_type: ticket.mimeType,
        file_size: bytes.length,
        duration_sec: ticket.durationSec,
        storage_bucket: ticket.bucket,
        storage_file_path: ticket.objectPath,
        sha256_checksum: digest,
        check_post_id: ticket.checkPostId,
        vehicle_no: ticket.vehicleNo,
      })
      .select('*')
      .single();
    if (insErr) throw insErr;

    await Promise.all([
      supabaseAdmin.from('evidence_custody_logs').insert({
        evidence_uuid: created.id,
        action: 'uploaded',
        actor_id: req.user!.id,
        actor_role: req.user!.role,
        check_post_id: ticket.checkPostId,
        ip_address: req.ip ?? null,
      }),
      audit(req.user!.id, 'evidence.uploaded', 'evidence', String(created.id), req, ticket.checkPostId ?? undefined),
    ]);

    res.status(201).json({ data: mapEvidenceRow(created) });
  })
);

router.get(
  '/evidence',
  requireAuth,
  asyncRoute(async (req, res) => {
    let query = supabaseAdmin.from('evidence').select('*').order('uploaded_at', { ascending: false });
    if (req.user!.role !== 'admin' && req.user!.role !== 'supervisor') {
      const assigned = await getAssignedPostIds(req.user!.id);
      if (assigned.length > 0) {
        query = query.or(
          `uploaded_by.eq.${req.user!.id},check_post_id.in.(${assigned.map((p) => `"${p}"`).join(',')})`
        );
      } else {
        query = query.eq('uploaded_by', req.user!.id);
      }
    }
    if (req.query.inspectionId) {
      query = query.eq('inspection_id', String(req.query.inspectionId));
    }
    const { data, error } = await query.limit(200);
    if (error) throw error;
    res.json({ data: (data ?? []).map(mapEvidenceRow) });
  })
);

router.get(
  '/evidence/:id/download-url',
  requireAuth,
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const { data: file, error } = await findEvidenceByIdOrDisplayId(id);
    if (error) throw error;
    if (!file) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Evidence not found' } });
    }
    if (
      req.user!.role !== 'admin' &&
      req.user!.role !== 'supervisor' &&
      file.uploaded_by !== req.user!.id
    ) {
      const assigned = await getAssignedPostIds(req.user!.id);
      if (!file.check_post_id || !assigned.includes(String(file.check_post_id))) {
        return res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'Evidence is outside your access scope' },
        });
      }
    }
    const { data, error: signErr } = await supabaseAdmin.storage
      .from(file.storage_bucket)
      .createSignedUrl(file.storage_file_path, env.SIGNED_URL_TTL_SECONDS);
    if (signErr) throw signErr;

    await Promise.all([
      supabaseAdmin.from('evidence_custody_logs').insert({
        evidence_uuid: file.id,
        action: 'download_url_issued',
        actor_id: req.user!.id,
        actor_role: req.user!.role,
        check_post_id: file.check_post_id ?? null,
        ip_address: req.ip ?? null,
      }),
      audit(req.user!.id, 'evidence.download_url_issued', 'evidence', String(file.id), req),
    ]);

    res.json({
      data: {
        id: file.id,
        displayId: file.display_id,
        fileName: file.file_name,
        mimeType: file.file_type,
        sizeBytes: Number(file.file_size),
        durationSec: file.duration_sec !== null && file.duration_sec !== undefined ? Number(file.duration_sec) : undefined,
        bucket: file.storage_bucket,
        url: data.signedUrl,
        expiresInSeconds: env.SIGNED_URL_TTL_SECONDS,
      },
    });
  })
);

router.delete(
  '/evidence/:id',
  requireAuth,
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const { data: file, error } = await findEvidenceByIdOrDisplayId(id);
    if (error) throw error;
    if (!file) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Evidence not found' } });
    }
    if (req.user!.role !== 'admin' && file.uploaded_by !== req.user!.id) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Only uploader or admin can delete evidence' },
      });
    }
    const { error: rmErr } = await supabaseAdmin.storage
      .from(file.storage_bucket)
      .remove([file.storage_file_path]);
    if (rmErr) throw rmErr;
    await supabaseAdmin.from('evidence').delete().eq('id', file.id);
    await audit(req.user!.id, 'evidence.deleted', 'evidence', String(file.id), req);
    res.status(204).send();
  })
);

// ---------------------------------------------------------------------------
// 7. Dashboard, Reports, Notifications & Audit Logs
// ---------------------------------------------------------------------------
router.get(
  '/dashboard/summary',
  requireAuth,
  asyncRoute(async (req, res) => {
    let postIds: string[] | undefined;
    if (req.user!.role !== 'admin' && req.user!.role !== 'supervisor') {
      postIds = await getAssignedPostIds(req.user!.id);
    }
    let insQuery = supabaseAdmin.from('inspections').select('id, result, check_post_id, cash_amount');
    let vioQuery = supabaseAdmin.from('violations').select('id, status, check_post_id');
    if (postIds) {
      if (!postIds.length) {
        return res.json({
          data: { inspections: 0, cleared: 0, documentIssues: 0, suspected: 0, openIncidents: 0, totalCash: 0, checkPosts: [] },
        });
      }
      insQuery = insQuery.in('check_post_id', postIds);
      vioQuery = vioQuery.in('check_post_id', postIds);
    }
    const [insRes, vioRes, cpRes] = await Promise.all([
      insQuery,
      vioQuery,
      supabaseAdmin.from('check_posts').select('*').order('display_id', { ascending: true }),
    ]);
    if (insRes.error) throw insRes.error;
    if (vioRes.error) throw vioRes.error;
    if (cpRes.error) throw cpRes.error;

    const ins = insRes.data ?? [];
    const vio = vioRes.data ?? [];
    res.json({
      data: {
        inspections: ins.length,
        cleared: ins.filter((r) => r.result === 'cleared').length,
        documentIssues: ins.filter((r) => r.result === 'document_issue').length,
        suspected: ins.filter((r) => r.result === 'suspected').length,
        openIncidents: vio.filter((r) => r.status !== 'closed').length,
        totalCash: ins.reduce((sum, r) => sum + Number(r.cash_amount ?? 0), 0),
        checkPosts: cpRes.data ?? [],
      },
    });
  })
);

router.get(
  '/reports',
  requireAuth,
  allowRoles('admin', 'supervisor'),
  asyncRoute(async (req, res) => {
    const from = req.query.from
      ? z.coerce.date().parse(req.query.from).toISOString()
      : new Date(Date.now() - 30 * 86400000).toISOString();
    const to = req.query.to
      ? z.coerce.date().parse(req.query.to).toISOString()
      : new Date().toISOString();
    const { data, error } = await supabaseAdmin
      .from('inspections')
      .select('result, check_post_id, cash_amount, created_at')
      .gte('created_at', from)
      .lte('created_at', to);
    if (error) throw error;
    const rows = data ?? [];
    res.json({
      data: {
        from,
        to,
        total: rows.length,
        totalCash: rows.reduce((s, r) => s + Number(r.cash_amount ?? 0), 0),
        counts: {
          cleared: rows.filter((x) => x.result === 'cleared').length,
          document_issue: rows.filter((x) => x.result === 'document_issue').length,
          suspected: rows.filter((x) => x.result === 'suspected').length,
        },
      },
    });
  })
);

router.get(
  '/notifications',
  requireAuth,
  asyncRoute(async (req, res) => {
    const paging = pageSchema.parse(req.query);
    let query = supabaseAdmin
      .from('notifications')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false });

    if (req.user!.role !== 'admin') {
      query = query.or(
        `recipient_id.eq.${req.user!.id},target_role.eq.${req.user!.role}`
      );
    }

    const { data, error, count } = await query.range(
      (paging.page - 1) * paging.limit,
      paging.page * paging.limit - 1
    );
    if (error) throw error;
    res.json({
      data,
      pagination: { page: paging.page, limit: paging.limit, total: count ?? 0 },
    });
  })
);

router.get(
  '/audit-logs',
  requireAuth,
  allowRoles('admin', 'supervisor'),
  asyncRoute(async (_req, res) => {
    const { data, error } = await supabaseAdmin
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    res.json({ data });
  })
);

async function audit(
  actorId: string,
  action: string,
  entityType: string,
  entityId: string,
  req: AuthenticatedRequest,
  checkPostId?: string
) {
  await supabaseAdmin.from('audit_logs').insert({
    actor_id: actorId,
    actor_role: req.user?.role ?? null,
    action,
    entity_type: entityType,
    entity_id: entityId,
    check_post_id: checkPostId ?? null,
    ip_address: req.ip ?? null,
    details: { requestId: req.requestId },
  });
}

export default router;
