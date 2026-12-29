-- ============================================================================
-- Migration: 003_seed_demo_data.sql
-- Project:   GIS-Enabled Election Check Post Management System - Shivamogga
-- Purpose:   Fictional demonstration check posts and vehicles ONLY.
--            Safe to run multiple times (ON CONFLICT DO NOTHING).
--            NEVER place real police records, PII, or credentials in this file.
-- ============================================================================

INSERT INTO public.check_posts (id, name, lat, lng, police_station, category, status, description)
VALUES
  ('cp-1', 'NH-206 Bypass Check Post, Shivamogga', 13.9368, 75.5624, 'Shivamogga Rural PS', 'Highway', 'active', 'Fictional demo highway surveillance post'),
  ('cp-2', 'Paper Town Junction, Bhadravathi', 13.8489, 75.7042, 'Bhadravathi Old Town PS', 'Inter-District', 'active', 'Fictional demo inter-district post'),
  ('cp-3', 'Jog Road Entry Point, Sagara', 14.1674, 75.0298, 'Sagara Town PS', 'Highway', 'active', 'Fictional demo highway entry post'),
  ('cp-4', 'Haveri Link Road Post, Shikaripura', 14.2708, 75.3574, 'Shikaripura Town PS', 'Inter-District', 'active', 'Fictional demo link road post'),
  ('cp-5', 'Anavatti Cross Post, Soraba', 14.3792, 75.0951, 'Soraba PS', 'Border', 'active', 'Fictional demo border surveillance post'),
  ('cp-6', 'Agumbe Ghat Approach, Thirthahalli', 13.6894, 75.2442, 'Thirthahalli PS', 'Static Surveillance', 'active', 'Fictional demo ghat approach post'),
  ('cp-7', 'Kargal Bridge Post, Hosanagara', 14.0836, 74.9182, 'Hosanagara PS', 'Town Entry', 'inactive', 'Fictional demo town entry post')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.vehicles (vehicle_no, vehicle_type, make, color, owner_name, owner_phone, notes)
VALUES
  ('KA14Demo1001', 'SUV', 'Mahindra Bolero', 'White', 'Fictional Owner A', '+91-9000000001', 'Fictional demonstration vehicle'),
  ('KA14Demo2042', 'Car', 'Maruti Swift', 'Silver', 'Fictional Owner B', '+91-9000000002', 'Fictional demonstration vehicle'),
  ('KA14Demo3088', 'Goods Carrier', 'Tata Ace', 'Blue', 'Fictional Owner C', '+91-9000000003', 'Fictional demonstration vehicle')
ON CONFLICT (normalized_vehicle_no) DO NOTHING;

-- Note: To bootstrap your first Administrator account in Supabase:
--   1. Register an account via Supabase Auth / POST /api/auth/register.
--   2. Run the following SQL ONCE in the Supabase SQL Editor (replace EMAIL):
--
--      UPDATE public.profiles
--      SET role = 'admin',
--          status = 'approved',
--          approved_at = timezone('utc', now())
--      WHERE email = 'admin@example.invalid';
