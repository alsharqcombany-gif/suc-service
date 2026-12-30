"use client";

import { useId, useLayoutEffect, useRef } from "react";
import type { TourMessages } from "@/i18n/messages/tour";
import type { Messages } from "@/i18n/types";
import { bringTourView } from "./tour-host";
import { goToTourStep, skipTour, useTour } from "./tour-store";
import { TourView } from "./tour-view";
import { greetingOf, TourWords } from "./tour-words";

// Loaded with the page's own code, so the tour runs as soon as the page does.
bringTourView(TourView);

type Props = Readonly<{ name: string | null; words: TourMessages; messages: Messages; /** The person is past the first screen: only the code is needed. */ resumed: boolean }>;

/**
 * The first screen of the tour as part of the first-time details page itself, so it is there from the first moment
 * (user request 2026-12-28) and not after the form was seen for some seconds. The running tour takes its place, looking
 * the same (`TourView`).
 *
 * On a slow phone the buttons are seen seconds before the page's code runs, so they are checkboxes: the browser remembers
 * the press by itself, shows that it was taken, and the tour goes on, or ends, from there.
 */
export function TourOpening({ name, words, messages, resumed }: Props) {
  const id = useId();
  const { page, run, failed, open } = useTour();
  const pressed = useRef<HTMLInputElement>(null);
  const skipped = useRef<HTMLInputElement>(null);
  const started = run !== null;

  // Before the running tour takes this one's place.
  useLayoutEffect(() => {
    if (!started) return;
    if (skipped.current?.checked) skipTour();
    else if (pressed.current?.checked) goToTourStep(1);
  }, [started]);

  if (resumed || failed || open || (run ? run.index > 0 : page)) return null;
  return (
    <div className="suc-ds tour is-form">
      <section className="tour-card" data-fit="full" role="dialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}>
        <TourWords id={id} lines={words.steps.hello} title={greetingOf(words.greeting, name)} messages={messages} />
        <div className="tour-actions">
          <label className="btn primary tour-start"><input ref={pressed} type="checkbox" role="button" className="sr-only" autoComplete="off" />{words.start}</label>
          <label className="btn danger tour-start"><input ref={skipped} type="checkbox" role="button" className="sr-only" autoComplete="off" />{words.skip}</label>
        </div>
      </section>
    </div>
  );
}
