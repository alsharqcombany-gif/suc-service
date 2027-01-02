"use client";

import { useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { PhotoIcon } from "@/components/communications/chat-icons";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, RotateIcon } from "@/components/fleet/modal-icons";
import { photoTurns, subscribeToTurns, turnPhoto } from "@/features/photos/turns";
import type { Messages } from "@/i18n/types";

export type PreviewPhoto = Readonly<{ src: string; alt: string }>;

type Props = Readonly<{
  messages: Messages;
  /** All photos of the group, so the person can move between them. */
  photos: readonly PreviewPhoto[];
  /** The photo this thumbnail shows. */
  index: number;
  lazy?: boolean;
  /** A button with these words opens the photo, in place of a thumbnail (a table row). */
  label?: string;
}>;

/**
 * A photo thumbnail that opens large over the page (user report 2026-12-26: photos just taken could not be viewed).
 * Used for photos taken but not sent yet and for saved ones: a saved photo's address stops working after a few minutes,
 * so opening it in a new tab failed on a page left open, while here the picture already loaded is shown.
 */
export function PhotoPreview({ messages, photos, index, lazy, label }: Props) {
  const titleId = useId();
  const [open, setOpen] = useState(false);
  /** The dialog exists from the first opening on, and stays so that closing returns the focus here. */
  const [used, setUsed] = useState(false);
  const [current, setCurrent] = useState(index);
  const photo = photos[index];
  if (!photo) return null;

  const show = () => { setCurrent(index); setUsed(true); setOpen(true); };
  return (
    <>
      {label ? <button type="button" className="btn secondary compact" onClick={show}>{label}</button> : (
        <button type="button" className="photo-open" title={messages.monitor.work.openPhoto} onClick={show}>
          {/* Signed Storage URLs and local previews; next/image optimization does not apply. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo.src} alt={photo.alt} loading={lazy ? "lazy" : undefined} />
        </button>
      )}
      {used ? (
        // The dialog's clicks and keys are its own, not those of the card or form the thumbnail is in.
        <div className="photo-viewer-host" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          <PhotoViewer messages={messages} photos={photos} current={Math.min(current, photos.length - 1)} titleId={titleId} open={open} onMove={setCurrent} onClose={() => setOpen(false)} />
        </div>
      ) : null}
    </>
  );
}

function PhotoViewer({ messages, photos, current, titleId, open, onMove, onClose }: Readonly<{
  messages: Messages;
  photos: readonly PreviewPhoto[];
  current: number;
  titleId: string;
  open: boolean;
  onMove: (index: number) => void;
  onClose: () => void;
}>) {
  const common = messages.fleet.common;
  const photo = photos[current]!;
  const several = photos.length > 1;
  const turns = useSyncExternalStore(subscribeToTurns, () => photoTurns(photo.src), () => 0);
  const move = (step: number) => onMove((current + step + photos.length) % photos.length);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!several || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return;
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    event.preventDefault();
    move((event.key === "ArrowRight") === rtl ? -1 : 1);
  }

  // The count is isolated left to right: in Arabic "2 / 3" was shown as "3 / 2".
  return (
    <FleetModal open={open} onClose={onClose} titleId={titleId} title={photo.alt} description={several ? `\u2066${current + 1} / ${photos.length}\u2069` : undefined} icon={<PhotoIcon />} wide className="photo-viewer">
      <div onKeyDown={onKeyDown}>
        <ZoomablePhoto key={photo.src} photo={photo} turns={turns} messages={messages} />
        <ModalActions>
          <button className="btn secondary" type="button" onClick={() => turnPhoto(photo.src)}><RotateIcon />{messages.monitor.work.rotatePhoto}</button>
          {several ? <button className="btn secondary" type="button" onClick={() => move(-1)}>{common.previous}</button> : null}
          {several ? <button className="btn secondary" type="button" onClick={() => move(1)}>{common.next}</button> : null}
          <button className="btn secondary" type="button" onClick={onClose}><CancelIcon />{common.close}</button>
        </ModalActions>
      </div>
    </FleetModal>
  );
}

/** Fits the frame; a press enlarges the place pressed (a plate, a crack), and another press or a turn fits it again. */
function ZoomablePhoto({ photo, turns, messages }: Readonly<{ photo: PreviewPhoto; turns: number; messages: Messages }>) {
  const frame = useRef<HTMLDivElement>(null);
  /** The number of turns it was enlarged at: after another turn the place enlarged is no longer in view. */
  const [zoomedAt, setZoomedAt] = useState<number | null>(null);
  const zoomed = zoomedAt === turns;
  const [failed, setFailed] = useState(false);

  function toggle(event: MouseEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    // `detail` is 0 when pressed with the keyboard: the middle is enlarged.
    const x = event.detail === 0 ? 0.5 : (event.clientX - box.left) / box.width;
    const y = event.detail === 0 ? 0.5 : (event.clientY - box.top) / box.height;
    const next = !zoomed;
    flushSync(() => setZoomedAt(next ? turns : null));
    const view = frame.current;
    if (view && next) view.scrollTo(x * view.scrollWidth - view.clientWidth / 2, y * view.scrollHeight - view.clientHeight / 2);
  }

  if (failed) return <div className="photo-viewer-frame"><p role="alert">{messages.supportPage.imageUnavailable}</p></div>;
  return (
    // Left to right, so that scrolling to the pressed place is the same in every language.
    <div ref={frame} className="photo-viewer-frame" dir="ltr">
      <button type="button" className={`photo-viewer-image${zoomed ? " is-zoomed" : ""}`} aria-pressed={zoomed} aria-label={`${messages.monitor.work.zoomPhoto}: ${photo.alt}`} title={messages.monitor.work.zoomPhoto} onClick={toggle}>
        <span className="photo-viewer-turn" data-turn={turns % 4}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo.src} alt="" onError={() => setFailed(true)} />
        </span>
      </button>
    </div>
  );
}
