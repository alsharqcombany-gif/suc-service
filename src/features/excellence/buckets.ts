import type { TaskBucket } from "./evaluation";

/** One group: [task_type, status, rating, followup_rating, followup_stars, on_time, tasks, stars, starred]. */
type PackedGroup = [TaskBucket["taskType"], TaskBucket["status"], number | null, number | null, number | null, boolean | null, number, number | string, number];

/** The buckets inside the value `evaluation_task_buckets_packed` returns: {worker: {day: groups}}, in its order. */
export function unpackBuckets(value: unknown): TaskBucket[] {
  const buckets: TaskBucket[] = [];
  for (const [workerId, days] of Object.entries((value ?? {}) as Record<string, Record<string, PackedGroup[]>>)) {
    for (const [day, groups] of Object.entries(days)) {
      for (const [taskType, status, rating, followupRating, followupStars, onTime, tasks, stars, starred] of groups) {
        buckets.push({ workerId, day, taskType, status, rating, followupRating, followupStars, onTime, tasks, stars: Number(stars), starred });
      }
    }
  }
  return buckets;
}
