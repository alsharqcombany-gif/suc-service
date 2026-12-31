"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "@/components/offline/router";
import { fill, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { Card } from "@/components/layout/card";
import { Switch } from "@/components/layout/switch";
import { OFFLINE_CHOICES, offlineRolesOf, type ControlKey } from "@/features/controls/model";
import { changeControl, runJobNow, type SettingsError } from "@/features/developer/settings-actions";
import type { DeveloperSettingsData } from "@/features/developer/settings-server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { SystemRoleKey } from "@/lib/roles";
import { ToneIcon } from "./health-charts";

/** What each switch says "on" means: open, for the doors; working, for the services. `maintenance` is stored the other way round. */
const GROUPS = {
  access: ["maintenance", "registration", "messages"],
  services: ["translation", "offline"],
  deletion: ["photo_deletion", "voice_deletion", "account_erasure"],
} as const satisfies Record<string, readonly ControlKey[]>;
const JOBS = ["translations", "file_retention", "account_erasure"] as const;
type Job = (typeof JOBS)[number];

const ICONS: Record<ControlKey | Job, ReactNode> = {
  maintenance: <><circle cx="10" cy="8" r="4" /><path d="M3 20c0-3.5 3-6 7-6s7 2.5 7 6M17 5a4 4 0 0 1 0 6M21 20c0-2.5-1.2-4.4-3-5.4" /></>,
  registration: <><circle cx="10" cy="8" r="4" /><path d="M3 20c0-3.5 3-6 7-6 1.3 0 2.5.3 3.5.7M18 15v6M15 18h6" /></>,
  messages: <path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.8 8.8 0 0 1-3.5-.7L4 20l1.2-3.5A7.2 7.2 0 0 1 4 12a7.5 7.5 0 0 1 8-7.5 7.5 7.5 0 0 1 8 7Z" />,
  translation: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.5 3.8 5.6 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3Z" /></>,
  translations: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.5 3.8 5.6 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3Z" /></>,
  offline: <path d="M2 8.5a15 15 0 0 1 5-3M22 8.5a15 15 0 0 0-10-4M5 12.5a10 10 0 0 1 4-2.4M19 12.5a10 10 0 0 0-3-2M8.5 16a5 5 0 0 1 7 0M12 19.5h.01M3 3l18 18" />,
  photo_deletion: <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="8.5" cy="10" r="1.5" /><path d="m4 17 5-4 3 2.5 3.5-3.5 4.5 4" /></>,
  voice_deletion: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" /></>,
  account_erasure: <><circle cx="10" cy="8" r="4" /><path d="M3 20c0-3.5 3-6 7-6 1.3 0 2.5.3 3.5.7M16 16l5 5M21 16l-5 5" /></>,
  file_retention: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />,
};

type Ask = Readonly<{ title: string; body: string; note?: string; confirm: string; go: () => void }>;
/** A job and a switch can share a name (`account_erasure`). */
const jobRow = (job: Job) => `job:${job}`;
type Outcome = Readonly<{ on: string; good: boolean; text: string }>;

/** The switches of the system and the jobs that can be run at once. The server checks and records every one of them. */
export function SettingsControls({ locale, messages, data }: Readonly<{ locale: Locale; messages: Messages; data: DeveloperSettingsData }>) {
  const copy = messages.developerPage.settings;
  const router = useRouter();
  const [controls, setControls] = useState(data.controls);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const number = new Intl.NumberFormat(locale);
  const failed = (error: SettingsError | undefined) => copy.errors[error ?? "failed"];

  const isOn = (key: ControlKey) => (key === "maintenance" ? !controls.maintenance : key === "offline" ? offlineRolesOf(controls).length > 0 : controls[key]);

  async function save(key: ControlKey, value: boolean | readonly SystemRoleKey[]) {
    setAsk(null);
    setBusy(key);
    setOutcome(null);
    const result = await changeControl(key, value).catch(() => null);
    setBusy(null);
    if (result?.ok) {
      setControls(result.controls);
      setOutcome({ on: key, good: true, text: copy.saved });
      router.refresh();
    } else setOutcome({ on: key, good: false, text: failed(result?.error) });
  }

  function flip(key: ControlKey, on: boolean) {
    const go = () => void save(key, key === "maintenance" ? !on : key === "offline" ? (on ? OFFLINE_CHOICES : []) : on);
    // Asked about first: what shuts people out, and what cannot be undone.
    if (key === "maintenance" && !on) {
      const trips = data.openTrips;
      return setAsk({ ...copy.confirms.maintenance, note: trips ? fill(copy.confirms.openTrips, { count: number.format(trips) }) : undefined, go });
    }
    if (on && (key === "photo_deletion" || key === "voice_deletion" || key === "account_erasure")) {
      const due = data.due[key];
      return setAsk({ ...copy.confirms.deletion, title: copy.controls[key].title, note: due === null ? copy.confirms.dueUnknown : fill(copy.confirms.due, { count: number.format(due) }), go });
    }
    go();
  }

  async function run(job: Job) {
    setAsk(null);
    setBusy(jobRow(job));
    setOutcome(null);
    const result = await runJobNow(job).catch(() => null);
    setBusy(null);
    if (!result?.ok) return setOutcome({ on: jobRow(job), good: false, text: failed(result?.error) });
    const { off, done, waiting } = result.figures;
    const text = off ? fill(copy.jobs.counted, { count: number.format(waiting) }) : fill(job === "translations" ? copy.jobs.translated : copy.jobs.deleted, { count: number.format(done) });
    setOutcome({ on: jobRow(job), good: true, text });
    router.refresh();
  }

  function start(job: Job) {
    const deletes = job === "file_retention" ? controls.photo_deletion || controls.voice_deletion : job === "account_erasure" && controls.account_erasure;
    if (!deletes) return void run(job);
    const dues = job === "account_erasure" ? [data.due.account_erasure] : [controls.photo_deletion ? data.due.photo_deletion : 0, controls.voice_deletion ? data.due.voice_deletion : 0];
    const due = dues.includes(null) ? null : dues.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    setAsk({ ...copy.confirms.run, title: copy.jobs.items[job].title, note: due === null ? copy.confirms.dueUnknown : fill(copy.confirms.due, { count: number.format(due) }), go: () => void run(job) });
  }

  const says = (on: string) => (outcome?.on === on ? <p className={`setting-outcome ${outcome.good ? "tone-success" : "tone-danger"}`} role={outcome.good ? "status" : "alert"}>{outcome.text}</p> : null);

  const row = (key: ControlKey, words: Readonly<{ on: string; off: string }>) => {
    const on = isOn(key);
    const item = copy.controls[key];
    // Something that cannot work yet may still be switched off.
    const waits = !on && ((key === "translation" && !data.ready.translation) || (key === "offline" && !data.ready.offline));
    const due = key === "photo_deletion" || key === "voice_deletion" || key === "account_erasure" ? data.due[key] : null;
    const closed = key === "maintenance" && !on;
    return (
      <li key={key} className={`setting-row${closed ? " tone-danger is-flagged" : ""}`}>
        <ToneIcon tone={closed ? "tone-danger" : on ? "tone-success" : "tone-neutral"}>{ICONS[key]}</ToneIcon>
        <div className="setting-copy">
          <strong>{item.title}</strong>
          <p>{on ? item.on : item.off}</p>
          {due !== null ? <p className="setting-fact">{fill(copy.dueNow, { count: number.format(due) })}</p> : null}
          {waits ? <p className="setting-fact">{key === "translation" ? copy.needsKey : copy.needsTable}</p> : null}
          {says(key)}
        </div>
        <Switch checked={on} label={item.title} state={busy === key ? copy.saving : on ? words.on : words.off} busy={busy === key} disabled={!data.usable || waits || busy !== null} onChange={(next) => flip(key, next)} />
        {key === "offline" && data.ready.offline ? (
          <div className="setting-roles" role="group" aria-label={copy.offlineRoles}>
            <span>{copy.offlineRoles}</span>
            {OFFLINE_CHOICES.map((role) => {
              const chosen = offlineRolesOf(controls);
              const has = chosen.includes(role);
              return <button key={role} type="button" className="chip" aria-pressed={has} disabled={!data.usable || busy !== null} onClick={() => void save("offline", has ? chosen.filter((entry) => entry !== role) : [...chosen, role])}>{messages.navigation.roles[role]}</button>;
            })}
          </div>
        ) : null}
      </li>
    );
  };

  const time = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE }).format(new Date(iso));
  const card = (id: string, words: Readonly<{ title: string; description: string }>, children: ReactNode) => (
    <Card key={id} kind="content" className="developer-settings-group" titleId={`settings-${id}`} title={words.title} description={words.description} aria-labelledby={`settings-${id}`}>
      <ul className="setting-list">{children}</ul>
    </Card>
  );

  return <>
    {!data.usable ? <p className="notice tone-danger" role="alert">{copy.unusable}</p> : null}
    {card("access", copy.groups.access, GROUPS.access.map((key) => row(key, copy.door)))}
    {card("services", copy.groups.services, GROUPS.services.map((key) => row(key, copy.service)))}
    {card("deletion", copy.groups.deletion, GROUPS.deletion.map((key) => row(key, copy.service)))}
    {card("jobs", copy.groups.jobs, JOBS.map((job) => {
      const last = data.lastRuns[job];
      return (
        <li key={job} className="setting-row">
          <ToneIcon tone={last && !last.ok ? "tone-warning" : "tone-neutral"}>{ICONS[job]}</ToneIcon>
          <div className="setting-copy">
            <strong>{copy.jobs.items[job].title}</strong>
            <p>{copy.jobs.items[job].does}</p>
            <p className="setting-fact">{last ? fill(last.ok ? copy.jobs.last : copy.jobs.lastFailed, { time: time(last.at) }) : copy.jobs.never}</p>
            {says(jobRow(job))}
          </div>
          <button type="button" className="btn secondary sm" aria-busy={busy === jobRow(job) || undefined} disabled={busy !== null || (job === "translations" && !data.ready.translation)} onClick={() => start(job)}>{busy === jobRow(job) ? copy.jobs.running : copy.jobs.run}</button>
        </li>
      );
    }))}

    <FleetModal open={ask !== null} onClose={() => setAsk(null)} titleId="settings-confirm-title" title={ask?.title ?? ""} tone="danger">
      <div className="setting-confirm">
        <p>{ask?.body}</p>
        {ask?.note ? <p className="notice tone-warning">{ask.note}</p> : null}
      </div>
      <ModalActions>
        <button type="button" className="btn danger" onClick={() => ask?.go()}>{ask?.confirm}</button>
        <button type="button" className="btn secondary" onClick={() => setAsk(null)}>{copy.cancel}</button>
      </ModalActions>
    </FleetModal>
  </>;
}
