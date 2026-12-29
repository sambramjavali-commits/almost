import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  FRONTEND_ORIGIN: z.string().url().default('http://localhost:5173'),
  SUPABASE_URL: z.string().url(),
  SUPABASE_PUBLISHABLE_KEY: z.string().min(1).optional(),
  SUPABASE_ANON_KEY: z.string().min(1).optional(),
  SUPABASE_SECRET_KEY: z.string().min(1).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  BUCKET_PHOTOS: z.string().min(1).default('inspection-photos'),
  BUCKET_VIDEOS: z.string().min(1).default('inspection-videos'),
  BUCKET_DOCUMENTS: z.string().min(1).default('inspection-documents'),
  SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
}).superRefine((values, context) => {
  if (!values.SUPABASE_PUBLISHABLE_KEY && !values.SUPABASE_ANON_KEY) {
    context.addIssue({ code: 'custom', path: ['SUPABASE_PUBLISHABLE_KEY'], message: 'Set SUPABASE_PUBLISHABLE_KEY (or legacy SUPABASE_ANON_KEY)' });
  }
  if (!values.SUPABASE_SECRET_KEY && !values.SUPABASE_SERVICE_ROLE_KEY) {
    context.addIssue({ code: 'custom', path: ['SUPABASE_SECRET_KEY'], message: 'Set server-only SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY)' });
  }
});

export const env = envSchema.parse(process.env);
export const supabasePublishableKey = env.SUPABASE_PUBLISHABLE_KEY ?? env.SUPABASE_ANON_KEY!;
export const supabaseServerKey = env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY!;
