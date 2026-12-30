"use client";

import { useEffect, useRef } from "react";
import { EarlyTyping } from "@/components/layout/early-typing";
import { dropDraft, readDraft, saveDraft, type DraftKey } from "@/features/offline/client/db";
import { applyFields, fieldsOf, hasFiles, sameFiles, type DraftFields } from "./draft-fields";
import { useOffline } from "./offline-provider";

type State = Readonly<Record<string, unknown>>;
type Kept = Readonly<{ fields: DraftFields; plain: State; files: State }>;

const SAVE_AFTER_MS = 400;

/** What a form holds besides its named fields: photos and recordings apart, they are written only when they change. */
function split(state: State): Pick<Kept, "plain" | "files"> {
  const entries = Object.entries(state);
  return { plain: Object.fromEntries(entries.filter(([, value]) => !hasFiles(value))), files: Object.fromEntries(entries.filter(([, value]) => hasFiles(value))) };
}

/**
 * Put inside a form: what the person writes and the photos they add stay on the device until the form is sent, so a
 * closed browser or a dead battery costs nothing. Opened again, the form has it all, without
 * a line about it (user request 2026-12-29). The operation that sends the form removes the draft with it (`SaveOptions.draft`, the same `name`).
 *
 * Named fields are kept by themselves; `state` is the rest, given back through `restore`. Nothing where offline work is off.
 * `discarded`: true once the person has closed the form themselves, where closing it means starting over.
 */
export function FormDraft<S extends State>(props: Readonly<{ name: DraftKey; state?: S; restore?: (state: S) => void; discarded?: () => boolean }>) {
  const offline = useOffline();
  return (
    <>
      {offline?.on ? <Draft key={props.name} {...props} userId={offline.userId} /> : null}
      {/* After the draft, which then keeps this text instead of bringing an older one back over it. */}
      <EarlyTyping />
    </>
  );
}

const NOTHING = {};

function Draft<S extends State>({ name, state = NOTHING as S, restore, discarded, userId }: Readonly<{ name: DraftKey; state?: S; restore?: (state: S) => void; discarded?: () => boolean; userId: string }>) {
  const marker = useRef<HTMLSpanElement>(null);
  const latest = useRef({ state, restore, discarded });
  const work = useRef<{ changed: () => void } | null>(null);

  useEffect(() => {
    const before = latest.current.state;
    latest.current = { state, restore, discarded };
    const keys = Object.keys({ ...before, ...state });
    if (keys.some((key) => !same(before[key], state[key]))) work.current?.changed();
  });

  useEffect(() => {
    const form = marker.current?.closest("form");
    if (!form) return;
    const first: Kept = { fields: fieldsOf(form), ...split(latest.current.state) };
    const firstState = latest.current.state;
    let timer: number | undefined;
    let touched = false;
    let storedFiles: State | null = null;
    let gone = false;
    let saving: Promise<void> = Promise.resolve();
    const thrownAway = () => latest.current.discarded?.() === true;
    const busy = () => form.getAttribute("aria-busy") === "true";

    const save = () => {
      timer = undefined;
      const now: Kept = { fields: fieldsOf(form), ...split(latest.current.state) };
      if (JSON.stringify([now.fields, now.plain]) === JSON.stringify([first.fields, first.plain]) && sameFiles(now.files, first.files)) {
        storedFiles = null;
        void dropDraft(userId, name).catch(() => {});
        return;
      }
      const files = storedFiles && sameFiles(storedFiles, now.files) ? undefined : now.files;
      storedFiles = now.files;
      // No room, or no store: the form itself still has everything, and the bar above the page says so.
      saving = saveDraft(userId, name, { fields: now.fields, plain: now.plain }, files).catch(() => { storedFiles = null; });
    };
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(() => (busy() ? later() : save()), SAVE_AFTER_MS); };
    const changed = () => { touched = true; later(); };

    work.current = { changed };
    form.addEventListener("input", changed);
    form.addEventListener("change", changed);
    // The app goes to the background, where a phone may end it.
    const hidden = () => { if (document.visibilityState === "hidden" && timer !== undefined && !busy()) { window.clearTimeout(timer); save(); } };
    document.addEventListener("visibilitychange", hidden);

    void readDraft<Pick<Kept, "fields" | "plain">>(userId, name).then((draft) => {
      if (!draft || touched || gone) return;
      storedFiles = draft.files as State;
      latest.current.restore?.({ ...firstState, ...draft.value.plain, ...storedFiles } as S);
      applyFields(form, draft.value.fields);
    }).catch(() => {});

    return () => {
      gone = true;
      work.current = null;
      form.removeEventListener("input", changed);
      form.removeEventListener("change", changed);
      document.removeEventListener("visibilitychange", hidden);
      if (thrownAway()) {
        window.clearTimeout(timer);
        // After a save still on its way, which would bring it back.
        void saving.then(() => dropDraft(userId, name)).catch(() => {});
        return;
      }
      // Closed right after the last letter. A form that was just sent is busy until it goes: nothing to keep.
      if (timer !== undefined) { window.clearTimeout(timer); if (!busy()) save(); }
    };
  }, [userId, name]);

  return <span ref={marker} hidden />;
}

const same = (one: unknown, other: unknown): boolean => Object.is(one, other)
  || (Array.isArray(one) && Array.isArray(other) && one.length === other.length && one.every((item, index) => Object.is(item, other[index])));
