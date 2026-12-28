"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { lastChangeAt, liveState } from "@/components/layout/live-connection";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { fetchValue, sharedParts } from "@/components/layout/shared-parts";
import { FEED_AREAS, FEED_SOURCES, mergePulse, pulseTone, sourcesOf, touchesFeed, urgentRepeatDue, type AlertTone as Tone, type FeedPulse, type FeedSource, type PulseArrival } from "@/features/notifications/model";
import type { LiveSignal } from "@/features/live/model";
import type { Messages } from "@/i18n/types";

/**
 * Sidebar notification counts and the alert sound (user decisions 2026-12-12, 2026-12-17):
 * a soft chime for a new notification, the stronger tone once for a new urgent
 * one, and a mute switch on the notifications page remembered per device.
 * Only critical items (level-3 delays, road incidents) repeat their tone
 * (`URGENT_REPEAT_MS`) until acknowledged; reading them, opening them or the
 * Notifications page, or closing their pop-up does not stop it. One loop per
 * browser: the last play time is shared between tabs. One sound at a time: a
 * new tone cuts the one playing; `stopAlertSound` cuts it when its pop-up
 * ends or is opened.
 *
 * Every page of a role with a notifications feed reads the pulse while it is
 * visible: at once when something changed (live updates; only the sources
 * concerned), and on a timer. Ids already heard are kept for the tab session, so moving between
 * pages or refreshing never repeats a sound; only new notifications sound.
 * Critical alarms waiting at sign-in are heard through the loop. Browsers only
 * allow sound after the user has interacted with the page; a tone due before
 * that plays at the first click or key press.
 */

/** Without a live connection, as before. With one, for alerts that only time raises (a task past due, a trip over 3 hours). */
const PULSE_REFRESH_MS = 30_000;
const PULSE_LIVE_MS = 120_000;
const SEEN_LIMIT = 300;
const MUTE_KEY = "suc.alert-sound";
const MUTE_EVENT = "suc:alert-sound";
const PULSE_NOW_EVENT = "suc:pulse-now";
const URGENT_LAST_KEY = "suc.urgent-last";
const URGENT_CHECK_MS = 2_000;

// ── Conversation being viewed ─────────────────────────────────────────────────
const CONVERSATION_ACTIVITY_EVENT = "suc:conversation-activity";
let viewingContact: string | null = null;

/**
 * The conversation open on the Messages page (null when none). A new message in it while the page is
 * visible is read there and then (user decision 2026-12-17): it plays no sound and shows no pop-up, and
 * `onConversationActivity` asks the page to load it now, which marks it read and lowers the badge.
 */
export function setViewingConversation(contactId: string | null) {
  viewingContact = contactId;
}

/** Calls `listener` when a new message arrives in the conversation being viewed. Returns the unsubscribe. */
export function onConversationActivity(listener: () => void): () => void {
  window.addEventListener(CONVERSATION_ACTIVITY_EVENT, listener);
  return () => window.removeEventListener(CONVERSATION_ACTIVITY_EVENT, listener);
}

const MESSAGES_ARRIVED_EVENT = "suc:messages-arrived";

/** Calls `listener` when messages arrived in any conversation (the contact list is then out of date). Returns the unsubscribe. */
export function onMessagesArrived(listener: () => void): () => void {
  window.addEventListener(MESSAGES_ARRIVED_EVENT, listener);
  return () => window.removeEventListener(MESSAGES_ARRIVED_EVENT, listener);
}

/** Leaves out (and reports) new messages of the conversation the reader is looking at. */
function withoutViewedConversation(fresh: PulseArrival[]): PulseArrival[] {
  const contact = viewingContact;
  if (!contact || document.visibilityState !== "visible") return fresh;
  const prefix = `m:${contact.toLowerCase()}#`;
  const rest = fresh.filter((item) => !item.id.toLowerCase().startsWith(prefix));
  if (rest.length !== fresh.length) window.dispatchEvent(new Event(CONVERSATION_ACTIVITY_EVENT));
  return rest;
}

type PulseNow = Readonly<{ done: () => void; sources: readonly FeedSource[] }>;

/**
 * Runs the pulse at once (sound and pop-ups included) and resolves once it has
 * run, or after `timeoutMs` when no pulse is listening. The notifications page
 * waits for it before marking newly arrived items read, so they are still heard.
 */
export function pulseNow(sources: readonly FeedSource[] = FEED_SOURCES, timeoutMs = 10_000): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, timeoutMs);
    const done = () => { window.clearTimeout(timer); resolve(); };
    window.dispatchEvent(new CustomEvent<PulseNow>(PULSE_NOW_EVENT, { detail: { done, sources } }));
  });
}


// ── Mute switch ───────────────────────────────────────────────────────────────
function readMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTE_KEY) === "off";
  } catch {
    return false;
  }
}

function subscribeMuted(callback: () => void) {
  const onStorage = (event: StorageEvent) => { if (event.key === MUTE_KEY) callback(); };
  window.addEventListener("storage", onStorage);
  window.addEventListener(MUTE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(MUTE_EVENT, callback);
  };
}

function setMuted(muted: boolean) {
  try {
    if (muted) window.localStorage.setItem(MUTE_KEY, "off");
    else window.localStorage.removeItem(MUTE_KEY);
  } catch {
    // Storage unavailable (private mode): the choice lasts for this page only.
  }
  window.dispatchEvent(new Event(MUTE_EVENT));
}

/** The alert sound switch shown on the notifications page. */
export function AlertSoundToggle({ messages }: Readonly<{ messages: Messages }>) {
  const copy = messages.notificationsCenter.sound;
  const muted = useSyncExternalStore(subscribeMuted, readMuted, () => false);
  return (
    <button
      type="button"
      className={`btn compact ${muted ? "secondary" : "primary"} alert-sound-toggle`}
      role="switch"
      aria-checked={!muted}
      title={copy.hint}
      onClick={() => {
        setMuted(!muted);
        if (muted) playTone("chime");
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 9v6h4l5 4V5L8 9H4Z" />
        {muted ? <path d="m17 9 4 6M21 9l-4 6" /> : <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />}
      </svg>
      <span>{copy.label}: {muted ? copy.off : copy.on}</span>
    </button>
  );
}

// ── Sound ─────────────────────────────────────────────────────────────────────
let audio: AudioContext | null = null;
let pending: Readonly<{ tone: Tone; critical: boolean; ids: readonly string[] }> | null = null;
/** The notes of the sound playing now (one sound at a time), and whether it is a critical alarm. */
let playing: { nodes: OscillatorNode[]; critical: boolean; startedAt: number } | null = null;

function context(): AudioContext | null {
  if (audio) return audio;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  audio = new Ctor();
  return audio;
}

function note(ctx: AudioContext, frequency: number, start: number, length: number, volume: number, type: OscillatorType): OscillatorNode {
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = type;
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  oscillator.connect(gain).connect(ctx.destination);
  oscillator.start(start);
  oscillator.stop(start + length + 0.02);
  return oscillator;
}

function render(ctx: AudioContext, tone: Tone, critical: boolean) {
  // Never two sounds over each other: the new one replaces what is playing.
  stopAlertSound({ critical: true });
  const start = ctx.currentTime + 0.02;
  const nodes: OscillatorNode[] = [];
  if (tone === "chime") {
    nodes.push(note(ctx, 880, start, 0.18, 0.12, "sine"), note(ctx, 1318.5, start + 0.14, 0.28, 0.1, "sine"));
  } else {
    // Urgent: three rising pairs, louder and harsher than the chime.
    for (let round = 0; round < 3; round += 1) {
      const at = start + round * 0.55;
      nodes.push(note(ctx, 740, at, 0.16, 0.22, "square"), note(ctx, 988, at + 0.2, 0.22, 0.22, "square"));
    }
  }
  const current = { nodes, critical, startedAt: Date.now() };
  playing = current;
  nodes[nodes.length - 1].onended = () => { if (playing === current) playing = null; };
}

/**
 * Stops the alert sound playing now, if any: a pop-up that ends, is opened or is closed stops its
 * notification's sound (`startedBy`: only a sound that started by then, never a newer arrival's).
 * A critical alarm's tone is cut only with `critical` (acknowledged).
 */
export function stopAlertSound(options: Readonly<{ critical?: boolean; startedBy?: number }> = {}) {
  if (pending && (options.critical || !pending.critical) && options.startedBy === undefined) pending = null;
  if (!playing || (playing.critical && !options.critical)) return;
  if (options.startedBy !== undefined && playing.startedAt > options.startedBy + 1_000) return;
  for (const node of playing.nodes) {
    try {
      node.stop();
    } catch {
      // Already stopped.
    }
  }
  playing = null;
}

const SOUNDED_KEY = "suc.sounded";
const SOUNDED_MS = 60_000;
const SOUND_LOCK_MS = 10_000;

/** The ids no window of this browser has sounded in the last minute; marks them as sounded. */
function notYetSounded(ids: readonly string[]): readonly string[] {
  try {
    const now = Date.now();
    const stored = JSON.parse(window.localStorage.getItem(SOUNDED_KEY) ?? "{}") as Record<string, number>;
    const recent = Object.fromEntries(Object.entries(stored).filter(([, at]) => now - at >= 0 && now - at < SOUNDED_MS));
    const fresh = ids.filter((id) => recent[id] === undefined);
    window.localStorage.setItem(SOUNDED_KEY, JSON.stringify({ ...recent, ...Object.fromEntries(fresh.map((id) => [id, now])) }));
    return fresh;
  } catch {
    // Storage unavailable: each window sounds for itself.
    return ids;
  }
}

/**
 * Whether this window is the one to sound these new items. Two open windows learn of the same message in the
 * same moment, before one sees what the other stored, so the first to take the item's browser-wide lock sounds
 * it (2026-12-24). A window that catches up later finds the item stored. No ids: always sounds.
 */
async function claimSound(ids: readonly string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  const fresh = notYetSounded(ids);
  if (fresh.length === 0) return false;
  if (!("locks" in navigator)) return true;
  const taken = await Promise.all(fresh.map((id) => new Promise<boolean>((resolve) => {
    navigator.locks.request(`suc.sound:${id}`, { ifAvailable: true }, (lock) => {
      resolve(lock !== null);
      return lock ? new Promise<void>((release) => { window.setTimeout(release, SOUND_LOCK_MS); }) : undefined;
    }).catch(() => resolve(true));
  })));
  return taken.some(Boolean);
}

function playTone(tone: Tone, critical = false, ids: readonly string[] = []) {
  if (readMuted()) return;
  const ctx = context();
  if (!ctx) return;
  if (ctx.state !== "running") {
    // Not yet allowed: keep the most important tone for the first interaction.
    if (!pending || critical || (tone === "urgent" && !pending.critical)) pending = { tone, critical, ids };
    void ctx.resume().then(() => { if (ctx.state === "running") flush(); }, () => undefined);
    return;
  }
  void claimSound(ids).then((mine) => { if (mine) render(ctx, tone, critical); });
}

function flush() {
  if (!pending || !audio || audio.state !== "running") return;
  const { tone, critical, ids } = pending;
  const ctx = audio;
  pending = null;
  if (!readMuted()) void claimSound(ids).then((mine) => { if (mine) render(ctx, tone, critical); });
}

/** Unlocks audio at the first interaction and plays a tone that was due before it. */
function useAudioUnlock(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const unlock = () => {
      const ctx = context();
      if (!ctx) return;
      void ctx.resume().then(flush, () => undefined);
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [enabled]);
}

let lastUrgentHere: number | null = null;

/** Plays the critical alarm unless any tab of this browser played it within the repeat interval. */
function ringUrgent(alarm: number) {
  const now = Date.now();
  let last: number | null = null;
  try {
    const raw = window.localStorage.getItem(URGENT_LAST_KEY);
    last = raw === null ? null : Number(raw) || null;
  } catch {
    // Storage unavailable: this tab keeps its own pace.
  }
  if (!urgentRepeatDue(alarm, readMuted(), last ?? lastUrgentHere, now)) return;
  lastUrgentHere = now;
  try {
    window.localStorage.setItem(URGENT_LAST_KEY, String(now));
  } catch {
    // See above.
  }
  playTone("urgent", true);
}

// ── Heard ids (per tab session and account) ─────────────────────────────────
function seenKey(userId: string) {
  return `suc.alerts-heard:${userId}`;
}

function loadSeen(userId: string): Set<string> | null {
  try {
    const raw = window.sessionStorage.getItem(seenKey(userId));
    return raw === null ? null : new Set(JSON.parse(raw) as string[]);
  } catch {
    return null;
  }
}

function saveSeen(userId: string, seen: Set<string>) {
  try {
    window.sessionStorage.setItem(seenKey(userId), JSON.stringify([...seen].slice(-SEEN_LIMIT)));
  } catch {
    // Without storage, every page load is a new session.
  }
}

/** The welcome of a new account pops up once in this browser, even while it stays unread. */
function withoutShownWelcome(fresh: PulseArrival[], userId: string): PulseArrival[] {
  if (!fresh.some((item) => item.welcome)) return fresh;
  const key = `suc.welcomed:${userId}`;
  try {
    if (window.localStorage.getItem(key) !== null) return fresh.filter((item) => !item.welcome);
    window.localStorage.setItem(key, "1");
  } catch {
    // Storage unavailable: once per page load at most.
  }
  return fresh;
}

// ── Shared pulse (per browser and account) ──────────────────────────────────
const store = sharedParts<FeedPulse>({
  key: "suc.pulse.v2",
  parts: FEED_SOURCES,
  fetch: (parts) => fetchValue(parts.length === FEED_SOURCES.length ? "/api/live/pulse" : `/api/live/pulse?sources=${parts.join(",")}`),
  merge: (previous, next, parts) => mergePulse(previous, next, parts as readonly FeedSource[]),
});

/**
 * The reader's notification pulse, with the alerts: the sound, and `onArrival`
 * with the items to show as pop-ups (the mute switch silences the sound only).
 * `sound` false: counts only, no sound or pop-ups (for example while viewing
 * another account). Null until loaded.
 */
export function useNotificationPulse(enabled: boolean, userId: string, sound: boolean, onArrival?: (items: PulseArrival[]) => void): FeedPulse | null {
  const [pulse, setPulse] = useState<FeedPulse | null>(null);
  const arrival = useRef(onArrival);
  const alarm = useRef(0);
  const applyRef = useRef<(value: FeedPulse) => void>(() => undefined);
  useEffect(() => { arrival.current = onArrival; }, [onArrival]);
  useAudioUnlock(enabled && sound);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const apply = (value: FeedPulse) => {
      if (!active) return;
      setPulse(value);
      if (!sound) return;
      alarm.current = value.alarm.length;
      const heard = pulseTone(value, loadSeen(userId));
      saveSeen(userId, heard.seen);
      if (heard.fresh.some((item) => item.id.startsWith("m:"))) window.dispatchEvent(new Event(MESSAGES_ARRIVED_EVENT));
      const fresh = withoutShownWelcome(withoutViewedConversation(heard.fresh), userId);
      const tone = fresh.length === heard.fresh.length ? heard.tone : fresh.some((item) => item.urgent) ? "urgent" : fresh.length > 0 ? "chime" : null;
      // A new critical item joins the shared alarm loop (at most one alarm per interval); a new urgent
      // item plays the urgent tone once, a regular one the chime.
      if (fresh.some((item) => item.critical)) ringUrgent(Math.max(1, alarm.current));
      else if (tone) playTone(tone, false, fresh.map((item) => `${userId}:${item.id}`));
      if (fresh.length > 0) arrival.current?.(fresh);
    };
    applyRef.current = apply;
    // After an action of this tab (mark read, ...): read now, whatever is known.
    const onNow = (event: Event) => {
      const { done, sources } = (event as CustomEvent<PulseNow>).detail;
      if (document.visibilityState !== "visible") return done();
      void store.read(userId, sources, Date.now()).then((value) => { if (value) apply(value); }).finally(done);
    };
    // A visible tab takes what another tab just read (hidden tabs catch up when shown).
    const stopOther = store.onOther(userId, apply);
    // The critical alarm loop also runs in a background tab: it must be heard until acknowledged.
    const loop = sound ? window.setInterval(() => ringUrgent(alarm.current), URGENT_CHECK_MS) : undefined;
    window.addEventListener(PULSE_NOW_EVENT, onNow);
    return () => {
      active = false;
      applyRef.current = () => undefined;
      alarm.current = 0;
      if (loop !== undefined) window.clearInterval(loop);
      window.removeEventListener(PULSE_NOW_EVENT, onNow);
      stopOther();
    };
  }, [enabled, userId, sound]);

  useLiveUpdates(FEED_AREAS, async (signals) => {
    const maxAge = liveState() === "live" ? PULSE_LIVE_MS : PULSE_REFRESH_MS;
    // Known since the last change is known well enough: a new page or another window reads nothing.
    const since = signals ? lastChangeAt(signals.map((signal) => signal.area)) : Math.max(Date.now() - maxAge + 1_000, lastChangeAt(FEED_AREAS));
    const value = await store.read(userId, sourcesOf(signals), since);
    if (value) return applyRef.current(value);
    // No connection: the counts as last known, without sounding or showing anything again.
    const last = store.last(userId);
    if (last) setPulse((current) => current ?? { ...last, alarm: [] });
  }, {
    enabled,
    immediate: true,
    baseMs: PULSE_REFRESH_MS,
    liveMs: PULSE_LIVE_MS,
    minGapMs: 500,
    wideGapMs: 2_000,
    match: (signal) => touchesFeed(signal, userId.toLowerCase()) && !readHere(signal),
  });
  return pulse;
}

/** A message in the conversation being looked at: it is read there and then, so no count changes. */
function readHere(signal: LiveSignal): boolean {
  return signal.chat?.event === "new" && document.visibilityState === "visible" && viewingContact?.toLowerCase() === signal.chat.contact;
}
