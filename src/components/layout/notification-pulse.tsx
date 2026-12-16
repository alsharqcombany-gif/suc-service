"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { fetchNotificationPulse } from "@/features/notifications/actions";
import { pulseTone, urgentRepeatDue, type AlertTone as Tone, type FeedPulse, type PulseArrival } from "@/features/notifications/model";
import type { Messages } from "@/i18n/types";

/**
 * Sidebar notification counts and the alert sound (user decision 2026-12-12):
 * a soft chime for new notifications, a stronger repeating tone for urgent
 * ones, and a mute switch on the notifications page remembered per device.
 * The urgent tone repeats (`URGENT_REPEAT_MS`) while an urgent item is not
 * acknowledged, that is opened or marked read on its own; opening the
 * Notifications page alone does not stop it (user decision 2026-12-15).
 * One loop per browser: the last play time is shared between tabs.
 *
 * Every page of a role with a notifications feed polls the pulse while it is
 * visible. Ids already heard are kept for the tab session, so moving between
 * pages never repeats a sound. The first check of a session plays the urgent
 * tone once when urgent alerts are waiting, so pending critical items are
 * heard on sign-in. Browsers only allow sound after the user has interacted
 * with the page; a tone due before that plays at the first click or key press.
 */

const PULSE_REFRESH_MS = 30_000;
const SEEN_LIMIT = 300;
const MUTE_KEY = "suc.alert-sound";
const MUTE_EVENT = "suc:alert-sound";
const PULSE_NOW_EVENT = "suc:pulse-now";
const URGENT_LAST_KEY = "suc.urgent-last";
const URGENT_CHECK_MS = 2_000;
/** Pulse shared between this browser's tabs: one request per interval, whatever the number of open tabs. */
const SHARED_PULSE_KEY = "suc.pulse";
const SHARED_LOCK_MS = 10_000;

/**
 * Runs the pulse at once (sound and pop-ups included) and resolves once it has
 * run, or after `timeoutMs` when no pulse is listening. The notifications page
 * waits for it before marking newly arrived items read, so they are still heard.
 */
export function pulseNow(timeoutMs = 10_000): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, timeoutMs);
    const done = () => { window.clearTimeout(timer); resolve(); };
    window.dispatchEvent(new CustomEvent<() => void>(PULSE_NOW_EVENT, { detail: done }));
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
let pending: Tone | null = null;

function context(): AudioContext | null {
  if (audio) return audio;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  audio = new Ctor();
  return audio;
}

function note(ctx: AudioContext, frequency: number, start: number, length: number, volume: number, type: OscillatorType) {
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
}

function render(ctx: AudioContext, tone: Tone) {
  const start = ctx.currentTime + 0.02;
  if (tone === "chime") {
    note(ctx, 880, start, 0.18, 0.12, "sine");
    note(ctx, 1318.5, start + 0.14, 0.28, 0.1, "sine");
    return;
  }
  // Urgent: three rising pairs, louder and harsher than the chime.
  for (let round = 0; round < 3; round += 1) {
    const at = start + round * 0.55;
    note(ctx, 740, at, 0.16, 0.22, "square");
    note(ctx, 988, at + 0.2, 0.22, 0.22, "square");
  }
}

function playTone(tone: Tone) {
  if (readMuted()) return;
  const ctx = context();
  if (!ctx) return;
  if (ctx.state !== "running") {
    // Not yet allowed: keep the most important tone for the first interaction.
    pending = pending === "urgent" ? "urgent" : tone;
    void ctx.resume().then(() => { if (ctx.state === "running") flush(); }, () => undefined);
    return;
  }
  render(ctx, tone);
}

function flush() {
  if (!pending || !audio || audio.state !== "running") return;
  const tone = pending;
  pending = null;
  if (!readMuted()) render(audio, tone);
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

/** Plays the urgent tone unless any tab of this browser played it within the repeat interval. */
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
  playTone("urgent");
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

// ── Shared pulse (per browser and account) ──────────────────────────────────
type SharedPulse = { userId: string; at: number; value?: FeedPulse; lockAt?: number };

function readShared(userId: string): SharedPulse | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SHARED_PULSE_KEY) ?? "null") as SharedPulse | null;
    return parsed && parsed.userId === userId ? parsed : null;
  } catch {
    return null;
  }
}

function writeShared(entry: SharedPulse) {
  try {
    window.localStorage.setItem(SHARED_PULSE_KEY, JSON.stringify(entry));
  } catch {
    // Without storage every tab polls on its own, as before.
  }
}

/**
 * The reader's notification pulse (refreshed while the page is visible), with
 * the alerts: the sound, and `onArrival` with the items to show as pop-ups
 * (the mute switch silences the sound only). `sound` false: counts only, no
 * sound or pop-ups (for example while viewing another account). Null until
 * loaded.
 */
export function useNotificationPulse(enabled: boolean, userId: string, sound: boolean, onArrival?: (items: PulseArrival[]) => void): FeedPulse | null {
  const [pulse, setPulse] = useState<FeedPulse | null>(null);
  const arrival = useRef(onArrival);
  const alarm = useRef(0);
  useEffect(() => { arrival.current = onArrival; }, [onArrival]);
  useAudioUnlock(enabled && sound);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const apply = (value: FeedPulse) => {
      setPulse(value);
      if (!sound) return;
      alarm.current = value.alarm.length;
      const { tone, seen, fresh } = pulseTone(value, loadSeen(userId));
      saveSeen(userId, seen);
      // A new urgent item joins the shared loop (at most one urgent tone per interval); a chime plays once.
      if (tone === "urgent") ringUrgent(Math.max(1, alarm.current));
      else if (tone) playTone(tone);
      if (fresh.length > 0) arrival.current?.(fresh);
    };
    // `force`: after an action of this tab (mark read, ...), never served from the shared copy.
    const refresh = (done?: () => void, force = false) => {
      if (document.visibilityState !== "visible") return done?.();
      const shared = readShared(userId);
      const now = Date.now();
      if (!force && shared) {
        // Another tab fetched within the interval: use its result.
        if (shared.value && now - shared.at < PULSE_REFRESH_MS - 1_000) {
          apply(shared.value);
          return done?.();
        }
        // Another tab is fetching right now: its result arrives through the storage event.
        if (shared.lockAt && now - shared.lockAt < SHARED_LOCK_MS) return done?.();
      }
      writeShared({ userId, at: shared?.at ?? 0, value: shared?.value, lockAt: now });
      void fetchNotificationPulse().then((value) => {
        if (!value) {
          writeShared({ userId, at: shared?.at ?? 0, value: shared?.value });
          return;
        }
        writeShared({ userId, at: Date.now(), value });
        if (active) apply(value);
      }, () => writeShared({ userId, at: shared?.at ?? 0, value: shared?.value })).finally(() => done?.());
    };
    // A visible tab takes the pulse another tab just fetched (hidden tabs catch up when shown).
    const onStorage = (event: StorageEvent) => {
      if (event.key !== SHARED_PULSE_KEY || document.visibilityState !== "visible") return;
      const shared = readShared(userId);
      if (shared?.value && !shared.lockAt) apply(shared.value);
    };
    const onVisible = () => refresh();
    const onNow = (event: Event) => refresh((event as CustomEvent<() => void>).detail, true);
    refresh();
    const timer = window.setInterval(onVisible, PULSE_REFRESH_MS);
    // The urgent loop also runs in a background tab: the alarm must be heard until acknowledged.
    const loop = sound ? window.setInterval(() => ringUrgent(alarm.current), URGENT_CHECK_MS) : undefined;
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(PULSE_NOW_EVENT, onNow);
    window.addEventListener("storage", onStorage);
    return () => {
      active = false;
      alarm.current = 0;
      window.clearInterval(timer);
      if (loop !== undefined) window.clearInterval(loop);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(PULSE_NOW_EVENT, onNow);
      window.removeEventListener("storage", onStorage);
    };
  }, [enabled, userId, sound]);
  return pulse;
}
