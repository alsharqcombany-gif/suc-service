"use client";

import { isLater, nowOrLater } from "@/features/offline/client/later";
import { useEffect, useState, type FormEvent } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, MegaphoneIcon, PlusIcon, SendIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { useOffline } from "@/components/offline/offline-provider";
import { announce, announcementAudience } from "@/features/notifications/announcement-actions";
import { ANNOUNCEMENT_BODY_MAX, ANNOUNCEMENT_ROLES, ANNOUNCEMENT_TITLE_MAX, audienceSize, isWholeSystem, type AnnouncementError, type AudienceCounts } from "@/features/notifications/announcements";
import type { Locale } from "@/i18n/config";
import type { Messages, NotificationPriority } from "@/i18n/types";
import type { DashboardKey } from "@/lib/roles";

type Props = Readonly<{ locale: Locale; messages: Messages }>;

/** "Add notification" (user request 2026-12-27): the Admin writes a notification for chosen roles or for the whole system. */
export function AnnouncementButton({ locale, messages }: Props) {
  const copy = messages.notificationsCenter.announce;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const offline = useOffline();
  return (
    <>
      <button type="button" className="btn compact primary" title={copy.button} aria-label={copy.button} aria-haspopup="dialog" onClick={() => (offline && !offline.state.online ? offline.needsConnection() : setOpen(true))}><PlusIcon /><span>{copy.button}</span></button>
      <FleetModal open={open} onClose={() => setOpen(false)} busy={busy} titleId="announcement-title" title={copy.title} description={copy.description}
        icon={<MegaphoneIcon />}>
        <AnnouncementForm locale={locale} messages={messages} busy={busy} setBusy={setBusy} onClose={() => setOpen(false)}
          onSent={(count) => { setOpen(false); if (count !== null) toast.show(copy.sent.replace("{count}", new Intl.NumberFormat(locale).format(count))); }} />
      </FleetModal>
      {toast.node}
    </>
  );
}

/** Mounted while the dialog is open, so each opening is a new, empty announcement. */
function AnnouncementForm({ locale, messages, busy, setBusy, onClose, onSent }: Props & Readonly<{ busy: boolean; setBusy: (busy: boolean) => void; onClose: () => void; /** null: kept on the device, sent later. */ onSent: (recipients: number | null) => void }>) {
  const copy = messages.notificationsCenter.announce;
  const number = new Intl.NumberFormat(locale);
  const [requestId] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<NotificationPriority>("normal");
  const [roles, setRoles] = useState<readonly DashboardKey[]>([]);
  const [counts, setCounts] = useState<AudienceCounts | null>(null);
  const [error, setError] = useState<AnnouncementError | null>(null);

  // How many people each group holds. Without the numbers the form works the same.
  useEffect(() => {
    let current = true;
    void announcementAudience().then((result) => { if (current) setCounts(result); }, () => undefined);
    return () => { current = false; };
  }, []);

  const everyone = isWholeSystem(roles);
  const size = roles.length > 0 ? audienceSize(roles, counts) : null;
  const people = (count: number) => copy.people.replace("{count}", number.format(count));
  const choose = (next: readonly DashboardKey[]) => { setRoles(next); setError(null); };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!title.trim()) return setError("title");
    if (roles.length === 0) return setError("audience");
    setBusy(true);
    setError(null);
    const input = { requestId, title, body, priority, roles };
    const result = await nowOrLater({ action: "announcements.send", args: [input], entityId: requestId, label: title }, () => announce(input)).catch(() => null);
    setBusy(false);
    if (isLater(result)) return onSent(null);
    if (result?.ok) onSent(result.recipients);
    else setError(result ? result.error : "failed");
  }

  return (
    <form className="fleet-form" onSubmit={(event) => void submit(event)} aria-busy={busy || undefined} noValidate>
      <fieldset className="fleet-fieldset" disabled={busy}>
        <label className="field">
          <span className="field-label">{copy.titleLabel} <span className="required">*</span></span>
          <input className="input" value={title} maxLength={ANNOUNCEMENT_TITLE_MAX} placeholder={copy.titlePlaceholder} dir={title ? "auto" : undefined} autoFocus required aria-invalid={error === "title" || undefined}
            onChange={(event) => { setTitle(event.target.value); setError(null); }} />
        </label>
        <label className="field">
          <span className="field-label">{copy.bodyLabel}</span>
          <textarea className="textarea" rows={3} value={body} maxLength={ANNOUNCEMENT_BODY_MAX} placeholder={copy.bodyPlaceholder} dir={body ? "auto" : undefined} onChange={(event) => setBody(event.target.value)} />
        </label>
        <div className="field" role="group" aria-labelledby="announcement-audience-label">
          <span className="field-label" id="announcement-audience-label">{copy.audience} <span className="required">*</span></span>
          <div className="announcement-audience">
            <label className="branch-evaluation-toggle is-everyone">
              <input type="checkbox" checked={everyone} onChange={() => choose(everyone ? [] : ANNOUNCEMENT_ROLES)} />
              <span><strong>{copy.everyone}</strong>{counts ? <small>{people(audienceSize(ANNOUNCEMENT_ROLES, counts)!)}</small> : null}</span>
            </label>
            {ANNOUNCEMENT_ROLES.map((role) => (
              <label key={role} className="branch-evaluation-toggle">
                <input type="checkbox" checked={roles.includes(role)} onChange={() => choose(roles.includes(role) ? roles.filter((entry) => entry !== role) : [...roles, role])} />
                <span><strong>{messages.navigation.roles[role]}</strong>{counts ? <small>{people(counts[role])}</small> : null}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="field" role="radiogroup" aria-labelledby="announcement-priority-label">
          <span className="field-label" id="announcement-priority-label">{copy.priority}</span>
          <div className="hold-choices">
            {([["normal", copy.normal, copy.normalHint], ["urgent", copy.urgent, copy.urgentHint]] as const).map(([value, label, hint]) => (
              <label key={value} className="branch-evaluation-toggle">
                <input type="radio" name="priority" checked={priority === value} onChange={() => setPriority(value)} />
                <span><strong>{label}</strong><small>{hint}</small></span>
              </label>
            ))}
          </div>
        </div>
        {error ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
        <ModalActions>
          <button className="btn primary" type="submit" aria-busy={busy || undefined}><SendIcon />{busy ? copy.sending : size === null ? copy.send : copy.sendTo.replace("{count}", number.format(size))}</button>
          <button className="btn secondary" type="button" onClick={onClose}><CancelIcon />{copy.cancel}</button>
        </ModalActions>
      </fieldset>
    </form>
  );
}
