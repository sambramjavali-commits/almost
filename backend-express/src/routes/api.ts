import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppRole, AuthenticatedRequest } from '../types.js';
import { allowRoles, requireAuth } from '../middleware/auth.js';
import { supabaseAdmin, supabaseAuth } from '../supabase.js';
import { env } from '../config.js';
import { canTransitionIncident } from '../domain/incident.js';
import { matchesMime } from '../domain/fileValidation.js';

const router = Router();
const pageSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const uuid = z.string().uuid();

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

function mapUserRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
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
  const [profileRes, cpoRes, daRes] = await Promise.all([
    supabaseAdmin.from('profiles').select('check_post_id').eq('id', userId).maybeSingle(),
    supabaseAdmin
      .from('check_post_officers')
      .select('check_post_id')
      .eq('officer_profile_id', userId)
      .eq('assignment_status', 'active'),
    supabaseAdmin
      .from('duty_assignments')
      .select('check_post_id')
      .eq('user_id', userId)
      .eq('is_active', true),
  ]);
  const ids = new Set<string>();
  if (profileRes.data?.check_post_id) ids.add(String(profileRes.data.check_post_id));
  for (const r of cpoRes.data ?? []) ids.add(String(r.check_post_id));
  for (const r of daRes.data ?? []) ids.add(String(r.check_post_id));
  return Array.from(ids);
}

async function buildOfficersByPostMap(): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  const add = (cpId: string, uid: string) => {
    const list = map.get(cpId) ?? [];
    if (!list.includes(uid)) list.push(uid);
    map.set(cpId, list);
  };
  const [profilesRes, cpoRes, daRes] = await Promise.all([
    supabaseAdmin.from('profiles').select('id, check_post_id').not('check_post_id', 'is', null),
    supabaseAdmin
      .from('check_post_officers')
      .select('officer_profile_id, check_post_id')
      .eq('assignment_status', 'active'),
    supabaseAdmin
      .from('duty_assignments')
      .select('user_id, check_post_id')
      .eq('is_active', true),
  ]);
  for (const p of profilesRes.data ?? []) {
    if (p.check_post_id) add(String(p.check_post_id), String(p.id));
  }
  for (const c of cpoRes.data ?? []) {
    add(String(c.check_post_id), String(c.officer_profile_id));
  }
  for (const d of daRes.data ?? []) {
    add(String(d.check_post_id), String(d.user_id));
  }
  return map;
}

function mapCheckPost(row: Record<string, unknown>, officersMap: Map<string, string[]>) {
  const id = String(row.id);
  return {
    id,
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

function mapInspection(
  row: Record<string, unknown>,
  docs: Record<string, unknown>[]
) {
  return {
    id: String(row.id),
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

function mapIncident(
  row: Record<string, unknown>,
  timelineRows: Record<string, unknown>[]
) {
  return {
    id: String(row.id),
    inspectionId: String(row.inspection_id),
    checkPostId: String(row.check_post_id),
    category: String(row.category),
    description: String(row.description),
    evidence: Array.isArray(row.evidence) ? row.evidence : [],
    status: String(row.status),
    assignedTo: row.assigned_to ? String(row.assigned_to) : undefined,
    createdAt: String(row.created_at),
    timeline: timelineRows.map((t) => ({
      time: String(t.event_time ?? t.created_at),
      userId: String(t.user_id ?? t.actor_label ?? 'system'),
      action: String(t.action),
      note: t.note ? String(t.note) : undefined,
    })),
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
      .from('duty_assignments')
      .update({ is_active: false, ends_at: now })
      .eq('user_id', userId)
      .eq('is_active', true),
    supabaseAdmin
      .from('check_post_officers')
      .update({ assignment_status: 'completed', duty_end: now })
      .eq('officer_profile_id', userId)
      .eq('assignment_status', 'active'),
    supabaseAdmin.from('profiles').update({ check_post_id: checkPostId }).eq('id', userId),
  ]);

  if (checkPostId) {
    await Promise.all([
      supabaseAdmin.from('duty_assignments').insert({
        user_id: userId,
        check_post_id: checkPostId,
        shift_label: 'General',
        starts_at: now,
        is_active: true,
        assigned_by: actorId,
      }),
      supabaseAdmin.from('check_post_officers').insert({
        officer_profile_id: userId,
        check_post_id: checkPostId,
        assigned_by: actorId,
        duty_start: now,
        assignment_status: 'active',
      }),
    ]);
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

// ---------------------------------------------------------------------------
// 1. Auth (Supabase Auth signup/login — new accounts stay pending)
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

    const { data, error } = await supabaseAuth.auth.signUp({
      email: body.email.toLowerCase(),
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

    const { data: profile, error: profErr } = await supabaseAdmin
      .from('profiles')
      .upsert(
        {
          id: data.user.id,
          email: body.email.toLowerCase(),
          full_name: body.fullName,
          badge_no: body.badgeNo ?? null,
          phone: body.phone ?? null,
          requested_role: body.requestedRole ?? null,
          role: null,
          status: 'pending',
        },
        { onConflict: 'id' }
      )
      .select('*')
      .single();
    if (profErr) throw profErr;

    await audit(data.user.id, 'auth.register', 'profile', data.user.id, req);
    res.status(201).json({ data: mapUserRow(profile) });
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
      email: body.email.toLowerCase(),
      password: body.password,
    });
    if (error || !data.session || !data.user) {
      return res.status(401).json({
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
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
        error: { code: 'PROFILE_MISSING', message: 'Profile record missing' },
      });
    }
    if (profile.status !== 'approved' || !profile.role) {
      return res.status(403).json({
        error: {
          code: 'PROFILE_PENDING',
          message:
            profile.status === 'pending'
              ? 'Your account is pending administrator approval.'
              : `Your account is ${profile.status}.`,
        },
      });
    }

    await audit(data.user.id, 'auth.login', 'profile', data.user.id, req);
    res.json({
      data: {
        accessToken: data.session.access_token,
        expiresIn: data.session.expires_in,
        user: mapUserRow(profile),
      },
    });
  })
);

router.get(
  '/auth/me',
  requireAuth,
  asyncRoute(async (req, res) => {
    res.json({
      data: {
        id: req.user!.id,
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
    let query = supabaseAdmin.from('check_posts').select('*').order('name');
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
    const code = body.code ?? `SHV-${cpId.toUpperCase()}`;
    const { data, error } = await supabaseAdmin
      .from('check_posts')
      .insert({
        id: cpId,
        code,
        name: body.name,
        location: body.policeStation,
        police_station: body.policeStation,
        category: body.category,
        lat: body.lat,
        lng: body.lng,
        status: body.status,
        is_active: body.status === 'active',
        created_by: req.user!.id,
      })
      .select('*')
      .single();
    if (error) throw error;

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
      .order('created_at', { ascending: false });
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
// 4. Inspections (atomic creation + sequential refNo + idempotency + evidence link)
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
        const [{ data: docs }, { data: inc }] = await Promise.all([
          supabaseAdmin.from('inspection_documents').select('*').eq('inspection_id', existing.id),
          supabaseAdmin.from('incidents').select('*').eq('inspection_id', existing.id).maybeSingle(),
        ]);
        const tl = inc
          ? (
              await supabaseAdmin
                .from('incident_timeline')
                .select('*')
                .eq('incident_id', inc.id)
                .order('event_time', { ascending: true })
            ).data ?? []
          : [];
        return res.json({
          data: {
            inspection: mapInspection(existing, docs ?? []),
            incident: inc ? mapIncident(inc, tl) : null,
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
    } else {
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

    const docs = Array.isArray(insBody.documents) ? (insBody.documents as Record<string, unknown>[]) : [];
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

    let createdIncident: Record<string, unknown> | null = null;
    let initialTimeline: Record<string, unknown>[] = [];
    if (incBody) {
      const incId = `inc-${randomUUID().slice(0, 8)}`;
      const { data: incRow, error: incErr } = await supabaseAdmin
        .from('incidents')
        .insert({
          id: incId,
          inspection_id: insId,
          check_post_id: checkPostId,
          category: String(incBody.category ?? 'other'),
          description: String(incBody.description ?? 'Suspected violation reported'),
          evidence: Array.isArray(incBody.evidence) ? incBody.evidence : [],
          status: String(incBody.status ?? 'reported'),
          assigned_to: incBody.assignedTo ? String(incBody.assignedTo) : null,
          reported_by: req.user!.id,
        })
        .select('*')
        .single();
      if (incErr) throw incErr;
      createdIncident = incRow;

      const [{ data: tlRows }] = await Promise.all([
        supabaseAdmin
          .from('incident_timeline')
          .insert({
            incident_id: incId,
            user_id: req.user!.id,
            actor_label: req.user!.fullName,
            action: 'Incident reported',
            note: 'Logged as suspected violation pending officer review.',
          })
          .select('*'),
        supabaseAdmin.from('notifications').insert({
          target_role: 'supervisor',
          check_post_id: checkPostId,
          title: 'New suspected violation reported',
          message: `Vehicle ${vehicleNo} (${refNo}) flagged for supervisory review.`,
          severity: 'alert',
          entity_type: 'incident',
          entity_id: incId,
        }),
      ]);
      initialTimeline = tlRows ?? [];
    }

    // Link uploaded evidence IDs to this inspection/incident
    const mediaIds = new Set<string>();
    for (const pid of (Array.isArray(insBody.photoIds) ? insBody.photoIds : [])) {
      if (typeof pid === 'string') mediaIds.add(pid);
    }
    if (typeof insBody.videoId === 'string') mediaIds.add(insBody.videoId);
    for (const d of docs) {
      for (const aid of (Array.isArray(d.attachmentIds) ? d.attachmentIds : [])) {
        if (typeof aid === 'string') mediaIds.add(aid);
      }
    }
    if (mediaIds.size > 0) {
      await supabaseAdmin
        .from('evidence_files')
        .update({
          inspection_id: insId,
          incident_id: createdIncident ? String(createdIncident.id) : null,
          check_post_id: checkPostId,
          vehicle_no: vehicleNo,
        })
        .in('id', Array.from(mediaIds));
    }

    await audit(req.user!.id, 'inspection.created', 'inspection', insId, req, checkPostId);
    res.status(201).json({
      data: {
        inspection: mapInspection(createdIns, insertedDocs),
        incident: createdIncident ? mapIncident(createdIncident, initialTimeline) : null,
      },
    });
  })
);

// ---------------------------------------------------------------------------
// 5. Incidents
// ---------------------------------------------------------------------------
router.get(
  '/incidents',
  requireAuth,
  asyncRoute(async (req, res) => {
    if (req.user!.role === 'videographer') {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Videographers cannot access incidents' },
      });
    }
    let query = supabaseAdmin
      .from('incidents')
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

    const tlByInc = new Map<string, Record<string, unknown>[]>();
    for (const t of tlRes.data ?? []) {
      const incId = String(t.incident_id);
      const list = tlByInc.get(incId) ?? [];
      list.push(t);
      tlByInc.set(incId, list);
    }

    res.json({
      data: (rows ?? []).map((r) => mapIncident(r, tlByInc.get(String(r.id)) ?? [])),
    });
  })
);

router.post(
  '/incidents',
  requireAuth,
  allowRoles('officer', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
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

    const incId = `inc-${randomUUID().slice(0, 8)}`;
    const { data, error } = await supabaseAdmin
      .from('incidents')
      .insert({
        id: incId,
        inspection_id: body.inspectionId,
        check_post_id: body.checkPostId,
        category: body.category,
        description: body.description,
        evidence: body.evidence,
        status: 'reported',
        assigned_to: body.assignedTo ?? null,
        reported_by: req.user!.id,
      })
      .select('*')
      .single();
    if (error) throw error;

    const { data: tl } = await supabaseAdmin
      .from('incident_timeline')
      .insert({
        incident_id: incId,
        user_id: req.user!.id,
        actor_label: req.user!.fullName,
        action: 'Incident reported',
        note: 'Logged as suspected violation pending officer review.',
      })
      .select('*');

    await audit(req.user!.id, 'incident.created', 'incident', incId, req, body.checkPostId);
    res.status(201).json({ data: mapIncident(data, tl ?? []) });
  })
);

router.patch(
  '/incidents/:id',
  requireAuth,
  allowRoles('admin', 'supervisor'),
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const body = z
      .object({
        status: z.enum(['reported', 'acknowledged', 'investigating', 'closed']).optional(),
        assignedTo: z.string().nullable().optional(),
        timelineEntry: z
          .object({ action: z.string().min(1), note: z.string().optional() })
          .optional(),
      })
      .parse(req.body);

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.status !== undefined) {
      patch.status = body.status;
      if (body.status === 'closed') {
        patch.closed_at = new Date().toISOString();
        patch.closed_by = req.user!.id;
      }
    }
    if ('assignedTo' in body) patch.assigned_to = body.assignedTo || null;

    const { data, error } = await supabaseAdmin
      .from('incidents')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Incident not found' } });
    }

    if (body.timelineEntry) {
      await supabaseAdmin.from('incident_timeline').insert({
        incident_id: id,
        user_id: req.user!.id,
        actor_label: req.user!.fullName,
        action: body.timelineEntry.action,
        note: body.timelineEntry.note ?? null,
      });
    } else if (body.status) {
      await supabaseAdmin.from('incident_timeline').insert({
        incident_id: id,
        user_id: req.user!.id,
        actor_label: req.user!.fullName,
        action: `Status changed to ${body.status}`,
      });
    }

    const { data: tl } = await supabaseAdmin
      .from('incident_timeline')
      .select('*')
      .eq('incident_id', id)
      .order('event_time', { ascending: true });

    await audit(req.user!.id, 'incident.updated', 'incident', id, req, String(data.check_post_id));
    res.json({ data: mapIncident(data, tl ?? []) });
  })
);

router.patch(
  '/incidents/:id/status',
  requireAuth,
  allowRoles('admin', 'supervisor'),
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const { status, note } = z
      .object({ status: z.enum(['acknowledged', 'investigating']), note: z.string().optional() })
      .parse(req.body);
    const { data: current } = await supabaseAdmin.from('incidents').select('*').eq('id', id).maybeSingle();
    if (!current) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Incident not found' } });
    if (!canTransitionIncident(current.status, status)) {
      return res.status(409).json({
        error: { code: 'INVALID_TRANSITION', message: `Cannot move from ${current.status} to ${status}` },
      });
    }
    const { data, error } = await supabaseAdmin
      .from('incidents')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw error;
    const { data: tl } = await supabaseAdmin
      .from('incident_timeline')
      .insert({
        incident_id: id,
        user_id: req.user!.id,
        actor_label: req.user!.fullName,
        action: `Status changed to ${status}`,
        note: note ?? null,
      })
      .select('*');
    res.json({ data: mapIncident(data, tl ?? []) });
  })
);

router.post(
  '/incidents/:id/notes',
  requireAuth,
  allowRoles('admin', 'supervisor'),
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const { note } = z.object({ note: z.string().trim().min(1).max(2000) }).parse(req.body);
    await supabaseAdmin.from('incident_timeline').insert({
      incident_id: id,
      user_id: req.user!.id,
      actor_label: req.user!.fullName,
      action: 'Supervisory review note',
      note,
    });
    await audit(req.user!.id, 'incident.note_added', 'incident', id, req);
    res.status(201).json({ data: { incidentId: id, note } });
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
    const now = new Date().toISOString();
    const { data, error } = await supabaseAdmin
      .from('incidents')
      .update({
        status: 'closed',
        closed_by: req.user!.id,
        closed_at: now,
        closure_disposition: disposition,
        closure_reason: reason,
        updated_at: now,
      })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Incident not found' } });
    const { data: tl } = await supabaseAdmin
      .from('incident_timeline')
      .insert({
        incident_id: id,
        user_id: req.user!.id,
        actor_label: req.user!.fullName,
        action: 'Status changed to closed',
        note: `${disposition}: ${reason}`,
      })
      .select('*');
    await audit(req.user!.id, 'incident.closed', 'incident', id, req, String(data.check_post_id));
    res.json({ data: mapIncident(data, tl ?? []) });
  })
);

// ---------------------------------------------------------------------------
// 6. Private Evidence Storage (evidence-private bucket)
// ---------------------------------------------------------------------------
router.post(
  '/evidence/upload-url',
  requireAuth,
  allowRoles('officer', 'videographer', 'admin'),
  asyncRoute(async (req, res) => {
    const input = z
      .object({
        inspectionId: z.string().min(1).optional(),
        vehicleNo: z.string().optional(),
        checkPostId: z.string().optional(),
        kind: z.enum(['document', 'vehicle_photo', 'video']).default('vehicle_photo'),
        originalName: z.string().trim().min(1).max(255),
        mimeType: z.string().min(3),
        byteSize: z.number().int().positive().max(20 * 1024 * 1024),
        durationSec: z.number().positive().max(15).optional(),
      })
      .parse(req.body);

    const isVideo = input.kind === 'video' || input.mimeType.startsWith('video/');
    if (!isVideo && input.byteSize > 10 * 1024 * 1024) {
      return res.status(400).json({
        error: { code: 'FILE_TOO_LARGE', message: 'Image/document limit is 10 MB' },
      });
    }

    const prefix = input.kind === 'document' ? 'doc' : input.kind === 'video' ? 'vid' : 'pho';
    const mediaId = `media-${prefix}-${randomUUID().slice(0, 12)}`;
    const safeName = input.originalName.replace(/[^A-Za-z0-9._-]+/g, '_');
    const storagePath = `${input.inspectionId ?? 'unlinked'}/${mediaId}_${safeName}`;

    const { data: upload, error: uploadErr } = await supabaseAdmin.storage
      .from(env.SUPABASE_STORAGE_BUCKET)
      .createSignedUploadUrl(storagePath);
    if (uploadErr) throw uploadErr;

    const { data: meta, error: metaErr } = await supabaseAdmin
      .from('evidence_files')
      .insert({
        id: mediaId,
        kind: input.kind,
        bucket_name: env.SUPABASE_STORAGE_BUCKET,
        object_path: storagePath,
        file_name: safeName,
        mime_type: input.mimeType,
        size_bytes: input.byteSize,
        duration_sec: input.durationSec ?? null,
        vehicle_no: input.vehicleNo ? input.vehicleNo.toUpperCase() : null,
        check_post_id: input.checkPostId ?? req.user!.checkPostId ?? null,
        inspection_id: input.inspectionId ?? null,
        uploaded_by: req.user!.id,
      })
      .select('*')
      .single();
    if (metaErr) throw metaErr;

    res.status(201).json({
      data: { evidence: meta, signedUrl: upload.signedUrl, token: upload.token },
    });
  })
);

router.post(
  '/evidence/complete',
  requireAuth,
  asyncRoute(async (req, res) => {
    const { evidenceId } = z.object({ evidenceId: z.string().min(1) }).parse(req.body);
    const { data: file, error } = await supabaseAdmin
      .from('evidence_files')
      .select('*')
      .eq('id', evidenceId)
      .maybeSingle();
    if (error) throw error;
    if (!file) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Evidence metadata not found' } });
    }
    const { data: blob, error: dlErr } = await supabaseAdmin.storage
      .from(file.bucket_name)
      .download(file.object_path);
    if (dlErr || !blob) {
      return res.status(400).json({ error: { code: 'UPLOAD_MISSING', message: 'Object missing in storage' } });
    }
    const bytes = Buffer.from(await blob.arrayBuffer());
    if (!matchesMime(bytes, file.mime_type)) {
      return res.status(400).json({ error: { code: 'MIME_MISMATCH', message: 'Invalid file signature' } });
    }
    const digest = createHash('sha256').update(bytes).digest('hex');
    await supabaseAdmin
      .from('evidence_files')
      .update({ checksum_sha256: digest })
      .eq('id', evidenceId);
    await audit(req.user!.id, 'evidence.uploaded', 'evidence_file', evidenceId, req);
    res.json({ data: { id: evidenceId, sha256: digest, sizeBytes: bytes.length } });
  })
);

router.get(
  '/evidence/:id/download-url',
  requireAuth,
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const { data: file, error } = await supabaseAdmin
      .from('evidence_files')
      .select('*')
      .eq('id', id)
      .maybeSingle();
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
      .from(file.bucket_name)
      .createSignedUrl(file.object_path, 300);
    if (signErr) throw signErr;
    await audit(req.user!.id, 'evidence.download_url_issued', 'evidence_file', id, req);
    res.json({
      data: {
        id: file.id,
        fileName: file.file_name,
        mimeType: file.mime_type,
        sizeBytes: file.size_bytes,
        durationSec: file.duration_sec,
        url: data.signedUrl,
        expiresInSeconds: 300,
      },
    });
  })
);

router.delete(
  '/evidence/:id',
  requireAuth,
  asyncRoute(async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const { data: file, error } = await supabaseAdmin
      .from('evidence_files')
      .select('*')
      .eq('id', id)
      .maybeSingle();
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
      .from(file.bucket_name)
      .remove([file.object_path]);
    if (rmErr) throw rmErr;
    await supabaseAdmin.from('evidence_files').delete().eq('id', id);
    await audit(req.user!.id, 'evidence.deleted', 'evidence_file', id, req);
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
    let incQuery = supabaseAdmin.from('incidents').select('id, status, check_post_id');
    if (postIds) {
      if (!postIds.length) {
        return res.json({
          data: { inspections: 0, cleared: 0, documentIssues: 0, suspected: 0, openIncidents: 0, totalCash: 0, checkPosts: [] },
        });
      }
      insQuery = insQuery.in('check_post_id', postIds);
      incQuery = incQuery.in('check_post_id', postIds);
    }
    const [insRes, incRes, cpRes] = await Promise.all([
      insQuery,
      incQuery,
      supabaseAdmin.from('check_posts').select('*'),
    ]);
    if (insRes.error) throw insRes.error;
    if (incRes.error) throw incRes.error;
    if (cpRes.error) throw cpRes.error;

    const ins = insRes.data ?? [];
    const inc = incRes.data ?? [];
    res.json({
      data: {
        inspections: ins.length,
        cleared: ins.filter((r) => r.result === 'cleared').length,
        documentIssues: ins.filter((r) => r.result === 'document_issue').length,
        suspected: ins.filter((r) => r.result === 'suspected').length,
        openIncidents: inc.filter((r) => r.status !== 'closed').length,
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
