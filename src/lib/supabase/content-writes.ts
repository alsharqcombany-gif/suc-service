/**
 * Which server requests to Supabase may have saved something people typed. After one, the translation queue is worked
 * once the response is out (`features/translation/queue.ts`). A write missed here loses nothing: the database has queued
 * the text already, and the next write, the first reader in another language, or the daily job translates it.
 */
const NO_CONTENT = /^(location_reports|tracking_state|audit_events|notification_|saved_items|support_ticket_reads|person_shifts|maintenance_photos|worker_work_photos|vehicle_fault_photos|registration_|translation)/;
const CONTENT_RPC = /^(account_(restore|schedule_deletion|suspend)|appeal_(decide|submit|withdraw)|assigned_task_hold_add|card_extension_|chat_group_(create|rename)|delay_act|maintenance_card_|vehicle_fault_report_create|work_hold_(add|decide)|set_evaluation_stars)/;

export function mayWriteContent(url: string, method: string | undefined): boolean {
  if (!method || !/^(POST|PATCH|PUT)$/i.test(method)) return false;
  const path = /\/rest\/v1\/(rpc\/)?([a-z_]+)/.exec(url);
  if (!path) return false;
  return path[1] ? CONTENT_RPC.test(path[2]) : !NO_CONTENT.test(path[2]);
}

/** `fetch` that asks for the translation of what a successful write saved. It never changes or delays the answer. */
export function noticeContentWrites(request: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await request(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (response.ok && mayWriteContent(url, init?.method ?? (input instanceof Request ? input.method : undefined))) {
      // Imported here: the queue itself uses these clients.
      await import("@/features/translation/queue").then((queue) => queue.scheduleTranslation()).catch(() => {});
    }
    return response;
  };
}
