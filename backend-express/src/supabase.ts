import { createClient } from '@supabase/supabase-js';
import { env, supabasePublishableKey, supabaseServerKey } from './config.js';

// Service key remains server-side. Every query is scoped by explicit server-side
// authorization in route handlers; never pass this client to browser code.
export const supabaseAdmin = createClient(env.SUPABASE_URL, supabaseServerKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

export const supabaseAuth = createClient(env.SUPABASE_URL, supabasePublishableKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
