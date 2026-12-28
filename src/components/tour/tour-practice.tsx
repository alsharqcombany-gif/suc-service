"use client";

import { useEffect, useRef, useState } from "react";
import { ActiveTripCard } from "@/components/dashboard/active-task-view";
import { EndDriverTripDialog } from "@/components/driver/driver-trips";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { ActiveReportCard } from "@/components/worker/active-report-card";
import { FaultReportButton } from "@/components/worker/fault-report-dialog";
import { FinishTaskDialog } from "@/components/worker/finish-task-dialog";
import { HoldDialog } from "@/components/worker/hold-dialog";
import type { useTaskActions } from "@/components/worker/work-task-row";
import type { TourPractice as Scene } from "@/features/tour/steps";
import type { MyTrip } from "@/features/trips/model";
import { NO_HOLDS } from "@/features/work/holds";
import type { WorkReport } from "@/features/work/model";
import { locales, type Locale } from "@/i18n/config";
import type { TourMessages } from "@/i18n/messages/tour";
import type { Messages } from "@/i18n/types";

const nothing = () => {};
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
/** What the buttons of a real task do: nothing here. */
const NO_ACTIONS: ReturnType<typeof useTaskActions> = { actions: () => <></>, node: <></>, pending: false, finish: nothing, askPause: nothing, resume: nothing, error: null };
const inEvery = (text: string) => Object.fromEntries(locales.map((locale) => [locale, text])) as Record<Locale, string>;

const PLATE = "1234 ا ب ج";
const ODOMETER = { start: 45_200, end: 45_236 };

/** A drawn car, so the example has photos without a file of anyone's. */
const picture = (body: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" fill="#cfe3fb"/><rect y="112" width="160" height="48" fill="#8b95a5"/>${body}</svg>`)}`;
const wheels = '<circle cx="48" cy="114" r="14" fill="#1f2937"/><circle cx="48" cy="114" r="6" fill="#e5e7eb"/><circle cx="114" cy="114" r="14" fill="#1f2937"/><circle cx="114" cy="114" r="6" fill="#e5e7eb"/>';
const side = '<path d="M14 112V90l22-8 20-24h42l24 24 24 6v24z" fill="#264a9b"/><path d="M46 82l14-18h16v18zM82 64h14l18 18H82z" fill="#eaf3ff"/>';
const front = '<path d="M30 118V84l16-30h68l16 30v34z" fill="#264a9b"/><path d="M52 60h56l10 24H42z" fill="#eaf3ff"/><circle cx="46" cy="98" r="8" fill="#fde68a"/><circle cx="114" cy="98" r="8" fill="#fde68a"/><rect x="62" y="94" width="36" height="10" rx="3" fill="#fff"/><rect x="34" y="116" width="18" height="14" rx="3" fill="#1f2937"/><rect x="108" y="116" width="18" height="14" rx="3" fill="#1f2937"/>';
const mud = '<g fill="#8a5a2b" opacity=".75"><circle cx="38" cy="100" r="7"/><circle cx="66" cy="96" r="5"/><circle cx="92" cy="103" r="8"/><circle cx="118" cy="92" r="5"/></g>';
const BEFORE = [picture(side + wheels + mud), picture(front + mud)];
const AFTER = [picture(side + wheels), picture(front)];

function exampleReport(words: TourMessages["practice"]): WorkReport {
  return {
    id: "tour-practice", workerId: "tour-practice", title: words.description, taskType: "tour_practice", taskTypeNames: inEvery(words.name), minPhotos: { before: BEFORE.length, after: AFTER.length },
    startedAt: ago(25), durationMinutes: null, allottedMinutes: null, completedAt: null, notes: null, vehicle: PLATE, status: "in_progress",
    reviewNote: null, followupRating: null, followupStars: null, reviewedBy: null, reviewedAt: null, createdAt: ago(25),
    beforePhotoUrls: BEFORE, afterPhotoUrls: AFTER, participants: [], carWashParticipants: [], voiceUrl: null, notesVoiceUrl: null, inspection: null, interrupts: null, holds: NO_HOLDS,
  };
}

function exampleTrip(words: TourMessages["practice"]): MyTrip {
  return {
    id: "tour-practice", number: 1, travelerId: "tour-practice", traveler: "", isMine: true, vehicleId: null, plate: PLATE, vehicleDescription: null, vehicleStatus: null, cardId: null, cardNumber: null,
    origin: words.from, destination: words.to, branchId: null, branchName: null, startedAt: ago(25), endedAt: null, expectedArrivalAt: null, startOdometerKm: ODOMETER.start, endOdometerKm: null,
    assignedTaskId: null, purpose: "client_delivery", purposeNote: null, status: "active", remainingM: null, speedMps: null, estimatedArrivalAt: null,
  };
}

/**
 * The example task (user request 2026-12-28): the real "Your current task" screen and its real dialogs, filled with an
 * example named "الشرح", shown only while the tour explains them. It exists on this screen alone: it is inert, so
 * nothing in it can be pressed, sent or saved, and it is gone with the step.
 */
export function TourPractice({ scene, locale, messages, words }: Readonly<{ scene: Scene; locale: Locale; messages: Messages; words: TourMessages["practice"] }>) {
  const root = useRef<HTMLDivElement>(null);
  const [report] = useState(() => exampleReport(words));
  // Written by the end only: the microphone being explained is there while nothing is written.
  const [finished] = useState(() => ({ ...report, notes: words.notes }));
  const [trip] = useState(() => exampleTrip(words));
  const [fault] = useState(() => ({ categories: [{ id: "tour-practice", names: inEvery(words.faultType), level: "normal" as const, hidden: false, updatedAt: ago(0) }], action: "continue" as const, plate: PLATE, reportedAt: null }));
  const lock = messages.operations.lock;
  const holds = messages.operations.hold;

  // The example's own answers, in fields that keep their value themselves.
  useEffect(() => {
    const answers: Readonly<Record<string, string>> = { reason: words.urgent, description: words.fault, odometer: String(ODOMETER.end) };
    for (const [name, value] of Object.entries(answers)) {
      const input = root.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`dialog [name="${name}"]`);
      if (input) input.value = value;
    }
  }, [scene, words]);

  return (
    <div ref={root} className={`suc-ds locale-${locale} sidebar-closed tour-practice`} inert>
      <div className="workspace">
        <main>
          <DashboardHeader title={lock.title} description={lock.description} messages={messages} showControls={false} showHeaderImage={false} action={<span className="status tone-warning">{words.badge}</span>} />
          <section className="active-task-cards">
            {scene === "trip" || scene === "tripEnd" ? (
              <>
                <ActiveTripCard locale={locale} messages={messages} role="driver" data={{ open: [trip], activeTripId: trip.id, start: { assignments: [] } }} onEnded={nothing} />
                <EndDriverTripDialog open={scene === "tripEnd"} trip={trip} task={null} locale={locale} messages={messages} onClose={nothing} onEnded={nothing} />
              </>
            ) : (
              <>
                <ActiveReportCard report={report} behind={null} locale={locale} messages={messages} addTask={null}
                  actions={NO_ACTIONS} />
                <HoldDialog open={scene === "hold"} title={holds.add} description={holds.startsNow} quarterHint={holds.quarterFree} openEndedHint={holds.openEndedHint} reasonPlaceholder={holds.reasonPlaceholder}
                  openEnded={false} onOpenEndedChange={nothing} error={null} pending={false} onSubmit={(event) => event.preventDefault()} onClose={nothing} messages={messages} />
                {scene === "fault" ? <FaultReportButton report={report} locale={locale} messages={messages} example={fault} /> : null}
                <FinishTaskDialog messages={messages} report={scene === "finish" ? finished : null} onClose={nothing} onFinished={nothing} />
              </>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}
