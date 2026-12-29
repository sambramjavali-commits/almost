import type { Request } from 'express';

export type AppRole = 'admin' | 'supervisor' | 'officer' | 'videographer';
export type AccountStatus = 'pending' | 'approved' | 'rejected' | 'suspended';

export interface AuthUser {
  id: string;
  displayId?: string | null;
  email: string | null;
  role: AppRole | null;
  status: AccountStatus;
  fullName: string;
  checkPostId: string | null;
  active: boolean;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
  accessToken?: string;
  requestId?: string;
}
