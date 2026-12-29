import type { NextFunction, Response } from 'express';
import type { AccountStatus, AppRole, AuthenticatedRequest } from '../types.js';
import { supabaseAdmin, supabaseAuth } from '../supabase.js';

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  const value = req.header('authorization');
  const token = value?.startsWith('Bearer ') ? value.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({
      error: { code: 'UNAUTHENTICATED', message: 'Bearer token required' },
    });
  }

  const { data: authData, error: authError } = await supabaseAuth.auth.getUser(token);
  if (authError || !authData.user) {
    return res.status(401).json({
      error: { code: 'INVALID_SESSION', message: 'Session is invalid or expired' },
    });
  }

  const { data: profile, error } = await supabaseAdmin
    .from('profiles')
    .select('id, display_id, email, role, status, full_name, check_post_id')
    .eq('id', authData.user.id)
    .maybeSingle();

  if (error) return next(error);
  if (!profile) {
    return res.status(403).json({
      error: { code: 'PROFILE_MISSING', message: 'User profile not initialized' },
    });
  }

  const status = (profile.status ?? 'pending') as AccountStatus;
  const active = status === 'approved' && Boolean(profile.role);

  if (!active) {
    return res.status(403).json({
      error: {
        code: status === 'pending' ? 'PROFILE_PENDING' : 'PROFILE_INACTIVE',
        message:
          status === 'pending'
            ? 'Your account is pending administrator approval.'
            : `Account status is "${status}" and cannot access operational resources.`,
      },
    });
  }

  req.accessToken = token;
  req.user = {
    id: profile.id,
    displayId: profile.display_id ?? null,
    email: profile.email ?? authData.user.email ?? null,
    role: profile.role as AppRole,
    status,
    fullName: profile.full_name,
    checkPostId: profile.check_post_id ?? null,
    active,
  };
  next();
}

export function allowRoles(...roles: AppRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user || !req.user.role || !roles.includes(req.user.role)) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Insufficient permissions' },
      });
    }
    next();
  };
}
