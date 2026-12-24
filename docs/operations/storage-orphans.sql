-- Storage orphan report (read-only). Objects no database row references, and rows whose file is missing.
-- Never delete from this report automatically: check a sample first (an upload may be in flight). 2026-12-16 result: maintenance-photos 21 orphans (0.76 MB), worker-work-photos 42 orphans (1.1 MB) + 2 rows with a missing file.
with refs as (
  select 'maintenance-photos' b, storage_path p from maintenance_photos
  union all select 'support-attachments', storage_path from support_ticket_attachments
  union all select 'worker-work-photos', path from worker_work_photos
  union all select 'worker-work-photos', photo_path from worker_work_reports where photo_path is not null
  union all select 'worker-work-voice', voice_path from worker_work_reports where voice_path is not null
  union all select 'profile-pictures', id::text || '/' || (raw_app_meta_data->>'avatar') || '.jpg' from auth.users where raw_app_meta_data->>'avatar' is not null
  union all select 'task-type-images', image_path from worker_task_types where image_path is not null
  union all select 'worker-work-voice', final_voice_path from worker_work_reports where final_voice_path is not null
  union all select 'worker-work-voice', voice_path from vehicle_fault_reports where voice_path is not null
  union all select 'worker-work-photos', path from vehicle_fault_photos
  union all select 'worker-work-voice', voice_path from work_task_holds where voice_path is not null
)
select o.bucket_id, count(*) filter (where r.p is null) orphan_objects,
       coalesce(sum((o.metadata->>'size')::bigint) filter (where r.p is null),0) orphan_bytes,
       count(*) total_objects,
       (select count(*) from refs r2 where r2.b = o.bucket_id and not exists (select 1 from storage.objects o2 where o2.bucket_id = r2.b and o2.name = r2.p)) missing_files
from storage.objects o left join (select distinct b, p from refs) r on r.b = o.bucket_id and r.p = o.name
group by o.bucket_id
;
