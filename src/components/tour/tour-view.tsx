"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { fill } from "@/components/fleet/format";
import { partSteps, tourSentences, tourTextParts } from "@/features/tour/model";
import type { Locale } from "@/i18n/config";
import { loadTourMessages, type TourMessages } from "@/i18n/messages/tour";
import type { Messages } from "@/i18n/types";
import { isPhoneFixed, missingDetail, profileView } from "./profile-steps";
import { appDialog, boxOf, bringIntoView, placeCard, prepareScreen, seen, visibleArea, type Box } from "./tour-screen";
import { finishTour, giveUpTour, goToTourStep, isDrawerLayout, setTourOpen, type TourPage, type TourRun } from "./tour-store";

/** Only the steps on the example task need it; without it they are explained in words alone. */
const Practice = dynamic(() => import("./tour-practice").then((module) => module.TourPractice).catch(() => () => null), { ssr: false });

const LOOK_EVERY_MS = 100;
/** Between two presses, so a menu or form has the time to open. */
const PRESS_EVERY_MS = 700;
/** A control that is not on the page: how long it is waited for before the words are shown without it. */
const ABSENT_MS = 2_500;
/** One that is there but not shown at this width, or is optional. */
const HIDDEN_MS = 700;
/** A page that does not open: asked for again, and in the end explained without it, so nobody is stuck. */
const PAGE_AGAIN_MS = 8_000;
const PAGE_GIVE_UP_MS = 20_000;
const RING = 6;
/** Sizes of the card, largest first (tour.css). */
const FITS = ["huge", "larger", "large", "medium", "small"] as const;

type Shown = Readonly<{ step: string; lit: boolean; problem: "refused" | "blocked" | null; phoneFixed: boolean }>;

/** The words, with the app's own labels standing out as they do on the buttons. */
function Words({ text, messages }: Readonly<{ text: string; messages: Messages }>): ReactNode {
  return tourTextParts(text, messages).map((part, index) => (part.label ? <strong className="tour-label" key={index}>{part.text}</strong> : part.text));
}

/** Each sentence on a line of its own. */
function Sentences({ text, messages }: Readonly<{ text: string; messages: Messages }>) {
  return tourSentences(text).map((sentence) => <span className="tour-sentence" key={sentence}><Words text={sentence} messages={messages} />{" "}</span>);
}

/**
 * One step of the tour: everything is dimmed except the control being explained, with a card beside it. In the
 * application it is a modal dialog over the real page, so nothing can be pressed by mistake; on the first-time details
 * form only the lit part can be used, because the person fills it in as they go.
 */
export function TourView({ run, page }: Readonly<{ run: TourRun; page: TourPage | null }>) {
  // Kept while the next page is on its way.
  const [context, setContext] = useState<Readonly<{ locale: Locale; messages: Messages; name: string | null }> | null>(page);
  if (page && page.messages !== context?.messages) setContext(page);
  const locale = context?.locale ?? null;
  const [copy, setCopy] = useState<Readonly<{ locale: Locale; words: TourMessages }> | null>(null);

  useEffect(() => {
    if (!locale) return;
    let current = true;
    const load = (tries: number) => {
      loadTourMessages(locale).then((words) => { if (current) setCopy({ locale, words }); }, () => {
        if (!current) return;
        if (tries > 0) window.setTimeout(() => load(tries - 1), 2_000);
        else giveUpTour();
      });
    };
    load(3);
    return () => { current = false; };
  }, [locale]);

  if (!context || copy?.locale !== context.locale) return null;
  return <TourStage run={run} pageReady={page !== null} words={copy.words} locale={context.locale} messages={context.messages} name={context.name} rtl={context.locale === "ar" || context.locale === "ur"} />;
}

function TourStage({ run, pageReady, words, locale, messages, name, rtl }: Readonly<{ run: TourRun; pageReady: boolean; words: TourMessages; locale: Locale; messages: Messages; name: string | null; rtl: boolean }>) {
  const router = useRouter();
  const id = useId();
  const step = run.steps[run.index];
  const modal = run.part === "app";
  const dialog = useRef<HTMLDialogElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const forward = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const ready = shown?.step === step.id;
  /** The part of the details form that can be used now. */
  const usable = useRef<HTMLElement | null>(null);

  const isPageReady = useEffectEvent(() => pageReady);
  const openPage = useEffectEvent((path: string) => router.push(path));

  // The dialog stays open for as long as the tour runs: a browser may close one on Escape or Back all the same.
  const isOver = useRef<HTMLDialogElement | null>(null);
  const raise = useCallback(() => {
    const element = dialog.current;
    if (!element) return;
    const under = appDialog();
    // A form the tour opened came up over it.
    if (element.open && under && under !== isOver.current) element.close();
    isOver.current = under;
    if (!element.open) element.showModal();
  }, []);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    raise();
    // Pages close an open menu on any press outside it; a press on the tour is not one.
    const stop = (event: Event) => event.stopPropagation();
    element.addEventListener("pointerdown", stop);
    return () => element.removeEventListener("pointerdown", stop);
  }, [raise]);

  useLayoutEffect(() => {
    setTourOpen(true);
    return () => setTourOpen(false);
  }, []);

  // Finds the control, keeps the light on it and the card beside it.
  useEffect(() => {
    let frame = 0;
    let lookedAt = -Infinity;
    let pressedAt = -Infinity;
    let askedPageAt = -Infinity;
    let startedAt = 0;
    let arrivedAt = 0;
    let element: HTMLElement | null = null;
    let current: Shown | null = null;
    let outOfViewSince = 0;
    let fitted = "";
    let missingSince = 0;
    usable.current = null;

    const cardSize = () => ({ width: card.current?.offsetWidth ?? 0, height: card.current?.offsetHeight ?? 0 });
    const show = (next: Omit<Shown, "step">, target: HTMLElement | null) => {
      if (target && target !== element) {
        if (card.current) card.current.dataset.fit = FITS[0];
        fitted = "";
        bringIntoView(target, cardSize());
      }
      element = target;
      usable.current = target;
      if (current && current.lit === next.lit && current.problem === next.problem && current.phoneFixed === next.phoneFixed) return;
      const first = current === null;
      current = { step: step.id, ...next };
      setShown(current);
      if (!first) return;
      if (modal) forward.current?.focus({ preventScroll: true });
      // Not on touch screens, where it would raise the keyboard before the words are read.
      else if (target && window.matchMedia("(pointer: fine)").matches) target.querySelector<HTMLElement>("input:not([type=hidden], [type=file]), select, button")?.focus({ preventScroll: true });
    };
    const press = (control: HTMLElement | null, how: (control: HTMLElement) => void = (target) => target.click()) => {
      const now = performance.now();
      if (!control || now - pressedAt < PRESS_EVERY_MS) return;
      pressedAt = now;
      how(control);
    };
    const plain = { lit: false, problem: null, phoneFixed: false } as const;

    const lookAtForm = (now: number) => {
      // Once the step is shown, a form that goes on was sent on by the person.
      const view = profileView(step.id, current ? 1 : run.direction);
      if (view.kind === "go") return goToTourStep(run.steps.findIndex((item) => item.id === view.step), 1);
      if (view.kind === "previous") return press(view.control);
      if (view.kind === "busy") { current = null; return setShown(null); }
      if (view.kind === "problem") return show({ lit: true, problem: view.reason, phoneFixed: false }, view.target);
      const target = step.target ? seen(step.target) : null;
      // Gone for a moment, or with the whole page (another language was chosen): the card waits as it is.
      if (step.target && !target) {
        missingSince ||= now;
        if (now - missingSince < (seen(".account-profile-form") ? ABSENT_MS : PAGE_GIVE_UP_MS)) return;
      } else missingSince = 0;
      show({ lit: target !== null, problem: null, phoneFixed: step.id === "phone" && isPhoneFixed() }, target);
    };

    const lookAtApp = (now: number) => {
      raise();
      if (window.location.pathname !== step.page || !isPageReady()) {
        arrivedAt = 0;
        if (current) return;
        if (window.location.pathname !== step.page && now - askedPageAt > PAGE_AGAIN_MS) { askedPageAt = now; openPage(step.page ?? "/"); }
        if (now - startedAt > PAGE_GIVE_UP_MS) show(plain, null);
        return;
      }
      arrivedAt ||= now;
      const waited = now - arrivedAt;
      const prepared = prepareScreen(step, press);
      if (!step.target) return prepared || waited > ABSENT_MS ? show(plain, null) : undefined;
      const target = prepared ? seen(step.target) : null;
      if (target) {
        missingSince = 0;
        return show({ ...plain, lit: true }, target);
      }
      missingSince ||= now;
      // It was lit a moment ago: the page is refreshing.
      if (element?.isConnected && current) return;
      const patience = step.optional || (prepared && document.querySelector(step.target)) ? HIDDEN_MS : ABSENT_MS + (step.open ? PRESS_EVERY_MS * 2 : 0);
      if (Math.min(waited, now - missingSince) < patience) return;
      if (step.optional) return goToTourStep(Math.max(0, run.index + run.direction), run.direction);
      show(plain, null);
    };

    /** As large as it can be without lying on the control; what fills the window is covered at any size. */
    const fit = (box: Box | null, area: Box) => {
      if (!card.current || !current) return;
      const known = [box?.top, box?.bottom, box?.left, box?.right, area.right, area.bottom, card.current.childElementCount].map((value) => Math.round(value ?? 0)).join();
      if (known === fitted) return;
      fitted = known;
      const long = box !== null && box.bottom - box.top >= (area.bottom - area.top) / 2;
      const sizes = !box ? ["full"] : long ? ["large"] : FITS;
      for (const size of sizes) {
        card.current.dataset.fit = size;
        if (!placeCard(cardSize(), box, area, rtl).covers) return;
      }
    };
    const place = (now: number) => {
      // The page is replacing the control: all stays where it is until the next look.
      if (element && !element.isConnected) return;
      const box = element ? boxOf(element) : null;
      const area = visibleArea();
      if (ring.current && box) {
        Object.assign(ring.current.style, {
          top: `${Math.max(area.top - RING, box.top - RING)}px`, left: `${Math.max(-RING, box.left - RING)}px`,
          width: `${Math.min(area.right + RING, box.right + RING) - Math.max(-RING, box.left - RING)}px`,
          height: `${Math.max(0, Math.min(area.bottom + RING, box.bottom + RING) - Math.max(area.top - RING, box.top - RING))}px`,
        });
      }
      if (!card.current) return;
      const typing = document.activeElement instanceof HTMLInputElement && element?.contains(document.activeElement);
      card.current.classList.toggle("is-compact", Boolean(typing) && area.bottom - area.top < 480);
      fit(box, area);
      if (card.current.dataset.fit === "full") { card.current.style.transform = "none"; card.current.classList.remove("is-aside"); return; }
      const { top, left, covers } = placeCard(cardSize(), box, area, rtl);
      card.current.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
      // The list being chosen from is what matters; the card comes back once it closes.
      card.current.classList.toggle("is-aside", Boolean(box?.listOpen) && covers);
      // The page grew above the control. On the details form the person scrolls as they like.
      const away = modal && box !== null && (box.bottom < area.top + 40 || box.top > area.bottom - 40);
      if (!away) outOfViewSince = 0;
      else if (!outOfViewSince) outOfViewSince = now;
      else if (now - outOfViewSince > 300 && element) { outOfViewSince = 0; bringIntoView(element, cardSize()); }
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      startedAt ||= now;
      if (now - lookedAt >= LOOK_EVERY_MS) {
        lookedAt = now;
        if (modal) lookAtApp(now);
        else lookAtForm(now);
      }
      place(now);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [step, run, modal, rtl, raise]);

  // The details form: only the lit part, the card, and dialogs opened from the lit part (camera, scanned card) answer.
  useEffect(() => {
    if (modal) return;
    const allowed = (target: EventTarget | null) => target instanceof Element && (usable.current?.contains(target) || card.current?.contains(target) || target.closest("dialog") !== null);
    const onPress = (event: Event) => {
      if (allowed(event.target)) return;
      // The form's own code presses its controls too (choosing a picture, sending).
      if (event.type === "click" && !event.isTrusted) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== "click") return;
      if (document.activeElement instanceof HTMLElement && usable.current?.contains(document.activeElement)) document.activeElement.blur();
      ring.current?.animate?.([{ outlineOffset: "0px" }, { outlineOffset: "8px" }, { outlineOffset: "0px" }], 320);
    };
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.closest(".auth-page") && !allowed(event.target)) card.current?.focus({ preventScroll: true });
    };
    const kinds = ["pointerdown", "mousedown", "click"] as const;
    for (const kind of kinds) document.addEventListener(kind, onPress, true);
    document.addEventListener("focusin", onFocus);
    return () => {
      for (const kind of kinds) document.removeEventListener(kind, onPress, true);
      document.removeEventListener("focusin", onFocus);
    };
  }, [modal]);

  function next() {
    if (!ready) return;
    const missing = modal ? null : missingDetail(step.id);
    if (missing) {
      setAsked(missing);
      return usable.current?.querySelector<HTMLElement>("input:not([type=hidden], [type=file]), select, button")?.focus({ preventScroll: true });
    }
    setAsked(null);
    goToTourStep(run.index + 1);
  }

  function back() {
    if (!ready) return;
    setAsked(null);
    goToTourStep(run.index - 1);
  }

  const problem = ready ? shown.problem : null;
  const [title, text, ...actions] = words.steps[problem ?? (step.id === "phone" && shown?.phoneFixed ? "phoneFixed" : step.id)];
  // Kept apart from the words around it: a name may be written in the other direction.
  const greeting = step.id === "hello" && name ? fill(words.greeting, { name: `\u2068${name}\u2069` }) : null;
  const before = run.mode === "first" && modal ? partSteps(run.role, "profile", isDrawerLayout()).length : 0;
  const after = modal ? 0 : partSteps(run.role, "app", isDrawerLayout()).length;
  const number = before + run.index + 1;
  const total = before + run.steps.length + after;
  const last = modal && run.index === run.steps.length - 1;
  const lit = ready && shown.lit;
  const missing = asked === step.id ? messages.onboarding.firstTime.missing[asked as keyof typeof messages.onboarding.firstTime.missing] : null;

  const content = (
    <>
      <div ref={ring} className={lit ? "tour-ring" : "tour-ring is-off"} aria-hidden="true" />
      {ready ? null : <span className="tour-wait" role="status"><span className="sr-only">{words.wait}</span></span>}
      <section ref={card} data-step={ready ? step.id : undefined} className={`tour-card${ready ? "" : " is-moving"}`} tabIndex={-1} role={modal ? undefined : "dialog"} aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}>
        <div className="tour-progress" hidden={step.id === "hello"} role="progressbar" aria-label={words.progress} aria-valuemin={1} aria-valuemax={total} aria-valuenow={number}><span style={{ inlineSize: `${(number / total) * 100}%` }} /></div>
        {run.mode === "replay" ? <div className="tour-card-head"><button type="button" className="btn sm secondary" onClick={finishTour}>{words.close}</button></div> : null}
        <div className="tour-words" aria-live="polite">
          <h2 id={`${id}-title`}>{greeting ?? <Words text={title} messages={messages} />}</h2>
          <div id={`${id}-text`}>
            <p><Sentences text={text} messages={messages} /></p>
            {actions.length > 0 ? <ol>{actions.map((action) => <li key={action}><span><Sentences text={action} messages={messages} /></span></li>)}</ol> : null}
          </div>
        </div>
        {missing ? <p className="notice tone-danger" role="alert">{missing}</p> : null}
        {step.press && !problem ? <p className="tour-press">{words.press}</p> : null}
        <div className="tour-actions">
          {step.press ? null : <button ref={forward} type="button" className="btn primary" onClick={next}>{last ? words.finish : run.index === 0 ? words.start : words.next}</button>}
          {run.index > 0 ? <button type="button" className="btn secondary" onClick={back}>{words.back}</button> : null}
        </div>
      </section>
    </>
  );

  if (!modal) return <div className="suc-ds tour is-form">{content}</div>;
  return (
    <>
      {step.practice ? <Practice scene={step.practice} locale={locale} messages={messages} words={words.practice} /> : null}
      <dialog ref={dialog} className="suc-ds tour" aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}
        // The tour has to be finished: Escape and Back do not close it.
        {...{ closedby: "none" }} onCancel={(event) => event.preventDefault()} onClose={raise}>
        {content}
      </dialog>
    </>
  );
}
