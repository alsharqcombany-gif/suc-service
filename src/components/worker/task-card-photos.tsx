"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { fill } from "@/components/fleet/format";
import { nextCarPart, photoLimit, type CarPart, type PhotoPhase } from "@/features/work/model";
import { PLATE_FRAME } from "@/features/vehicles/read-plate";
import type { Messages } from "@/i18n/types";
import { CheckIcon, CameraIcon, CloseIcon } from "./task-icons";
import { usePhotoPicker } from "./task-photos";

/**
 * The photos of a task as the Worker's card shows them (user design, 2027-01-02): one large place for the photo to take now, the plate's
 * before the start and then the car's. The boxes of "before" and "after" photos are gone: they distracted the Worker (user requests
 * 2027-01-02). Made for people who read little.
 */

type Example = "plate-top" | `${CarPart}-${"dirty" | "clean"}`;

/** A real photo of what to photograph, with the camera's words in its middle (user request 2027-01-02); the plate's is cut so that the plate stands above them. The car is dirty before the work and clean after it (user request 2027-01-02). Where they come from: `docs/PHOTO_GUIDE.md`. */
function ExamplePhoto({ of }: Readonly<{ of: Example }>) {
  // eslint-disable-next-line @next/next/no-img-element -- a small file of the app itself, kept by the service worker for work without a connection
  return <img className="task-example" src={`/photo-guide/${of}.webp`} alt="" width={960} height={640} draggable={false} />;
}

/** The large box with a camera: nothing photographed yet. */
function FirstPhoto({ title, hint, example, picker }: Readonly<{ title: string; hint: string; example: Example; picker: ReturnType<typeof usePhotoPicker> }>) {
  return (
    <div className={`task-shot${picker.dragging ? " is-dragging" : ""}${picker.blocked ? " is-disabled" : ""}`} {...picker.drop}>
      <label htmlFor={picker.inputId} className="task-shot-main" onClick={picker.openCamera}>
        <ExamplePhoto key={example} of={example} />
        <span className="task-ask">
          <span className="task-next-camera" aria-hidden="true"><CameraIcon size={36} /></span>
          <span><strong>{title}</strong><small>{hint}</small></span>
        </span>
      </label>
      {picker.input}
    </div>
  );
}

/**
 * The photo that starts the task: the plate's. `photo`: taken, and being read or asked about; shown whole beside the words, in one box
 * that takes another one when pressed (user request 2027-01-02).
 */
export function PlateStage({ messages, photo, taken, busy, disabledHint, onPhoto }: Readonly<{ messages: Messages; photo: string | null; /** Read, but that vehicle cannot have this task: another one is photographed. */ taken: boolean; /** What is happening now. */ busy: string | null; /** Why it cannot be taken yet. */ disabledHint: string | null; /** `framed`: taken through the camera's frame. */ onPhoto: (photo: File, framed: boolean) => void }>) {
  const copy = messages.monitor.work.card;
  const picker = usePhotoPicker({
    messages, title: copy.plate, min: 1, count: 0, max: 1, single: true, disabled: busy !== null || disabledHint !== null,
    overlay: <span className="plate-frame" aria-hidden="true" style={{ "--plate-width": `${PLATE_FRAME.width * 100}%`, "--plate-height": `${PLATE_FRAME.height * 100}%` } as CSSProperties} />,
    onFiles: (files, camera) => onPhoto(files[0], camera),
  });
  return (
    <>
      {photo ? (
        <div className={`task-shot${picker.dragging ? " is-dragging" : ""}`} {...picker.drop}>
          <label htmlFor={picker.inputId} className={`task-shot-main is-taken${picker.blocked ? " is-disabled" : ""}`} onClick={picker.openCamera}>
            {/* eslint-disable-next-line @next/next/no-img-element -- a local preview */}
            <img className="task-taken-photo" src={photo} alt={copy.plate} draggable={false} />
            <span className="task-ask">
              <span className="task-next-camera" aria-hidden="true"><CameraIcon size={36} /></span>
              <span role="status"><strong>{busy ?? (taken ? copy.otherPlate : copy.retake)}</strong>{busy || taken ? null : <small>{copy.retakeHint}</small>}</span>
            </span>
          </label>
          {picker.input}
        </div>
      ) : <FirstPhoto title={copy.plate} hint={disabledHint ?? busy ?? copy.plateHint} example="plate-top" picker={picker} />}
      {picker.camera}
    </>
  );
}

/**
 * While working: the place the plate had, asking for the next photo of the car, in the same size. Nothing under it: the count, the bar
 * and the photos taken were removed, and the plate's number went to the card's heading (user requests 2027-01-02).
 */
export function PhotoStage({ messages, side, min, count, note, otherSide, busyLabel, disabled, onFiles }: Readonly<{
  messages: Messages; side: PhotoPhase; /** 0 = optional. */ min: number; count: number; /** Under what to photograph: when, or what comes after it. */ note: string;
  /** The side that asks for no photos, or the way back from it. */ otherSide: Readonly<{ name: string; open: () => void }> | null; busyLabel: string | null; disabled: boolean; onFiles: (files: File[]) => void;
}>) {
  const work = messages.monitor.work;
  const copy = work.card;
  const nameOf = (shot: number) => { const part = nextCarPart(shot, min); return part ? copy.parts[part] : copy.take[side]; };
  const picker = usePhotoPicker({ messages, title: nameOf, min, count, max: photoLimit(min), disabled, onFiles });
  const full = count >= photoLimit(min);
  const part = nextCarPart(count, min);
  return (
    <>
      {full ? (
        <div className="task-shot is-complete"><span className="task-next-tick" aria-hidden="true"><CheckIcon size={34} /></span><strong role="status">{busyLabel ?? copy.complete}</strong></div>
      ) : <FirstPhoto title={nameOf(count)} hint={busyLabel ?? note} example={`${part ?? "front"}-${side === "before" ? "dirty" : "clean"}`} picker={picker} />}
      {picker.leftOut > 0 && full ? <p className="field-hint tone-warning-text" role="status">{fill(work.photosLeftOut, { max: photoLimit(min), count: picker.leftOut })}</p> : null}
      {otherSide ? <button type="button" className="btn secondary task-other-side" onClick={otherSide.open}><CameraIcon size={20} />{otherSide.name}</button> : null}
      {picker.camera}
    </>
  );
}

/** How long "the photo was taken" stands over the task's name. */
const SAID_MS = 4_000;

/** Said in the card itself, over `children`, which keep their place under it. */
export function SaidOver({ messages, text, children }: Readonly<{ messages: Messages; /** A new object says it again. */ text: Readonly<{ text: string }> | null; children: ReactNode }>) {
  const [closed, setClosed] = useState<typeof text>(null);
  const shown = text !== null && text !== closed ? text : null;
  useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(() => setClosed(shown), SAID_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);
  return (
    <div className={`task-swap${shown ? " is-new" : ""}`}>
      <div>{children}</div>
      <div className="task-said-place" role="status">
        {shown ? (
          <p className="task-said">
            <span aria-hidden="true"><CheckIcon size={22} /></span>
            <strong>{shown.text}</strong>
            <button type="button" onClick={() => setClosed(shown)} aria-label={messages.fleet.common.close}><CloseIcon size={18} /></button>
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** "Photo taken" each time there is one more, whatever side; `first` is said when the card opens. */
export function useSaid(total: number, captured: string, first: string | null): Readonly<{ text: string }> | null {
  const [said, setSaid] = useState<Readonly<{ text: string }> | null>(() => (first === null ? null : { text: first }));
  const before = useRef(total);
  useEffect(() => {
    if (total > before.current) setSaid({ text: captured });
    before.current = total;
  }, [total, captured]);
  return said;
}
