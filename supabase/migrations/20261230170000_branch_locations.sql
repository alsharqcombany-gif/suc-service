-- Where the branches are (user request 2026-12-30: "get the branches exactly from the branches file").
--
-- No branch had a location, so every map for choosing a place opened on the whole country and offered no branch. The
-- points are those behind the Google Maps links in the company's own file "فروع المدن _ Google Maps.html", read on 2026-12-30.
-- The radius is the 300 m the Trips page suggests; Admin changes the point or the radius there.
--
-- EFFECT ON EXISTING DATA: fills the location of 11 branches that have none; one set by hand is never changed. From then on
-- arriving at and leaving these branches is recorded on trips, and trips can end at them.
-- Not in the file, so left without a location: "قطاع الاعمال" and "الدمام - الروضة" (closed).
-- "عرعر - المباركية" is the file's "عرعر الخمسين": the only other branch in Arar.
-- Safe to re-run. Rollback: end of file.

BEGIN;

UPDATE public.branches AS branch
SET latitude = place.latitude, longitude = place.longitude, geofence_radius_m = 300
FROM (VALUES
  ('الرياض - الفلاح',    24.799457, 46.697607),
  ('الرياض - اليرموك',   24.797164, 46.779298),
  ('جده - البغدادية',    21.502892, 39.182679),
  ('الدمام - القادسية',  26.414445, 50.075659),
  ('سكاكا - التخصصي',    29.936072, 40.190326),
  ('سكاكا - المخطط',     29.960321, 40.208191),
  ('القريات - الخزامي',  31.343523, 37.322958),
  ('عرعر - المباركية',   30.955822, 40.995121),
  ('عرعر - المساعدية',   30.967646, 41.014636),
  ('رفحاء - النموذجية',  29.625717, 43.509348),
  ('طريف - الروابي',     31.663855, 38.648683)
) AS place (name, latitude, longitude)
WHERE branch.name = place.name AND branch.latitude IS NULL;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261230170000', 'branch_locations') ON CONFLICT DO NOTHING;

COMMIT;

-- Rollback (removes the location of every branch still at its point above):
--   BEGIN;
--   UPDATE public.branches SET latitude = NULL, longitude = NULL, geofence_radius_m = NULL
--   WHERE geofence_radius_m = 300 AND (latitude, longitude) IN ((24.799457, 46.697607), (24.797164, 46.779298), (21.502892, 39.182679),
--     (26.414445, 50.075659), (29.936072, 40.190326), (29.960321, 40.208191), (31.343523, 37.322958), (30.955822, 40.995121),
--     (30.967646, 41.014636), (29.625717, 43.509348), (31.663855, 38.648683));
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261230170000';
--   COMMIT;
