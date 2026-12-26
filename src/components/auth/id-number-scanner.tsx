"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { PhotoIcon } from "@/components/communications/chat-icons";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CameraIcon, CancelIcon, CheckIcon } from "@/components/fleet/modal-icons";
import { CameraCapture, cameraSupported } from "@/components/media/camera-capture";
import { isValidIdNumber } from "@/features/auth/profile";
import { toWesternDigits } from "@/features/id-scan/number";
import { CARD_RATIO, CHECK_WIDTH, checkCardPhoto, FRAME_MARGIN, toGray, type PhotoProblem } from "@/features/id-scan/quality";
import { prepareIdReader, readIdNumber, releaseIdReader } from "@/features/id-scan/reader";
import type { Messages } from "@/i18n/types";
import { AuthNotice } from "./auth-notice";

/** Longest width kept of a photo: enough for small print without slowing the phone. */
const MAX_PHOTO_WIDTH = 2000;
/** Checks in a row that must pass before the photo can be taken (a steady hand). */
const STEADY_CHECKS = 2;

type Area = Readonly<{ x: number; y: number; width: number; height: number }>;

type Source = "camera" | "device";

/** The part of a picture that is checked: the card's shape with a margin, centred, inside the 4:3 preview. */
function checkedArea(width: number, height: number, preview: boolean): Area {
  const areaWidth = Math.min(width, height * (preview ? 4 / 3 : CARD_RATIO));
  const areaHeight = areaWidth / CARD_RATIO;
  return { x: (width - areaWidth) / 2, y: (height - areaHeight) / 2, width: areaWidth, height: areaHeight };
}

function cutOut(source: CanvasImageSource, area: Area, maxWidth: number, reuse?: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = reuse ?? document.createElement("canvas");
  canvas.width = Math.round(Math.min(maxWidth, area.width));
  canvas.height = Math.round(canvas.width / CARD_RATIO);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("canvas unavailable");
  context.drawImage(source, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function grayOf(canvas: HTMLCanvasElement) {
  const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
  return toGray(pixels.data, canvas.width, canvas.height);
}

type Review = Readonly<
  | { step: "rejected"; image: string; problems: readonly PhotoProblem[] }
  /** The photo is good; `number` null: it could not be read for certain and is typed by the person. */
  | { step: "reading"; image: string }
  | { step: "accepted"; image: string; number: string | null }
>;

type Preview = Readonly<{ width: number; height: number; problem: PhotoProblem | null; ready: boolean }>;

/** Under the ID number once typing starts: how many of the 10 digits are in, and `error` when there is one to show. */
export function IdNumberGuide({ id, value, error }: Readonly<{ id: string; value: string; error?: string | null }>) {
  if (!value) return null;
  const done = isValidIdNumber(value);
  return (
    <span className="id-guide" id={id}>
      {error ? <span className="id-guide-error" role="alert">{error}</span> : null}
      <span className={`id-guide-count${done ? " is-done" : ""}`}>{done ? <CheckIcon /> : null}<bdi dir="ltr">{value.length}/10</bdi></span>
    </span>
  );
}

/**
 * The iqama / national ID field (`children`: its input) with one camera button beside it, named in words
 * (user request 2026-12-26, it was a "+"): photograph the card or choose a picture of it, and its number fills the field (user request 2026-12-23). The photo must pass the quality
 * checks first; whether the number can then be read is a separate question (user decision
 * 2026-12-23). Everything runs on this device and the photo is dropped when the dialog closes.
 */
export function IdNumberScanner({ messages, disabled, onNumber, children }: Readonly<{ messages: Messages; disabled?: boolean; onNumber: (value: string) => void; children: ReactNode }>) {
  const copy = messages.onboarding.idScan;
  const id = useId();
  const [cameraOpen, setCameraOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [typed, setTyped] = useState("");
  const [notice, setNotice] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [source, setSource] = useState<Source>("camera");
  const fileRef = useRef<HTMLInputElement>(null);
  /** The phone's own camera app, for a browser that cannot show a preview. */
  const captureRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const checkCanvas = useRef<HTMLCanvasElement | null>(null);
  const steady = useRef(0);
  /** Bumped when a photo is dropped, so a late reading is ignored. */
  const attempt = useRef(0);
  useEffect(() => () => { attempt.current += 1; releaseIdReader(); }, []);

  // The menu closes on a press outside it or Escape, which returns to the button.
  useEffect(() => {
    if (!menuOpen) return;
    const onPress = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      menuRef.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", onPress);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPress); document.removeEventListener("keydown", onKey); };
  }, [menuOpen]);

  function start(from: Source) {
    setMenuOpen(false);
    setSource(from);
    setNotice("");
    setReview(null);
    setPreview(null);
    steady.current = 0;
    attempt.current += 1;
    prepareIdReader();
    if (from === "device") fileRef.current?.click();
    else if (cameraSupported()) setCameraOpen(true);
    else captureRef.current?.click();
  }

  function onPreviewFrame(video: HTMLVideoElement) {
    const { videoWidth: width, videoHeight: height } = video;
    checkCanvas.current = cutOut(video, checkedArea(width, height, true), CHECK_WIDTH, checkCanvas.current ?? undefined);
    const problem = checkCardPhoto(grayOf(checkCanvas.current)).problems[0] ?? null;
    steady.current = problem ? 0 : steady.current + 1;
    setPreview({ width, height, problem, ready: steady.current >= STEADY_CHECKS });
  }

  async function check(source: CanvasImageSource, area: Area) {
    const current = ++attempt.current;
    const canvas = cutOut(source, area, MAX_PHOTO_WIDTH);
    const gray = grayOf(canvas);
    const image = canvas.toDataURL("image/jpeg", 0.85);
    // The photo itself is judged again: the hand may have moved since the last preview check.
    const { problems, card } = checkCardPhoto(gray);
    if (problems.length || !card) {
      setReview({ step: "rejected", image, problems: problems.length ? problems : ["edges"] });
      return;
    }
    setReview({ step: "reading", image });
    const number = await readIdNumber(gray, card).catch(() => null);
    if (current !== attempt.current) return;
    setTyped(number ?? "");
    setReview({ step: "accepted", image, number });
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setNotice("");
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      try { await check(bitmap, checkedArea(bitmap.width, bitmap.height, false)); } finally { bitmap.close(); }
    } catch {
      setNotice(copy.fileFailed);
    }
  }

  function close() {
    attempt.current += 1;
    setReview(null);
    setTyped("");
    releaseIdReader();
  }

  function use() {
    if (!isValidIdNumber(typed)) return;
    onNumber(typed);
    close();
  }

  const frame = preview && checkedArea(preview.width, preview.height, true);
  const card = frame && preview && { width: frame.width / FRAME_MARGIN, height: frame.height / FRAME_MARGIN };
  const cardX = card && preview ? (preview.width - card.width) / 2 : 0, cardY = card && preview ? (preview.height - card.height) / 2 : 0;
  const guidance = !preview ? copy.starting : preview.problem ? copy.problems[preview.problem] : preview.ready ? copy.ready : copy.holdStill;

  return (
    <div className="id-scan">
      <div className="id-scan-field">
        {children}
        <div className="id-scan-add" ref={menuRef}>
          <button type="button" disabled={disabled} aria-haspopup="menu" aria-expanded={menuOpen} title={copy.add} onClick={() => setMenuOpen((value) => !value)}><CameraIcon />{copy.short}</button>
          {menuOpen ? (
            <div className="communications-photo-menu id-scan-menu" role="menu" aria-label={copy.add}>
              <button type="button" role="menuitem" autoFocus onClick={() => start("camera")}><CameraIcon />{copy.scan}</button>
              <button type="button" role="menuitem" onClick={() => start("device")}><PhotoIcon />{copy.chooseFile}</button>
              <p className="hint">{copy.privacy}</p>
            </div>
          ) : null}
        </div>
      </div>
      {notice ? <AuthNotice tone="warning">{notice}</AuthNotice> : null}
      <input ref={fileRef} type="file" accept="image/*" hidden tabIndex={-1} aria-label={copy.chooseFile} onChange={(event) => void onFile(event)} />
      <input ref={captureRef} type="file" accept="image/*" capture="environment" hidden tabIndex={-1} aria-label={copy.scan} onChange={(event) => void onFile(event)} />
      <CameraCapture
        open={cameraOpen}
        title={copy.title}
        messages={messages}
        onChooseFile={() => start("device")}
        captureLabel={copy.capture}
        cancelLabel={copy.cancel}
        highResolution
        captureDisabled={!preview?.ready}
        onPreviewFrame={onPreviewFrame}
        onRawCapture={(photo) => void check(photo, checkedArea(photo.width, photo.height, true)).catch(() => setNotice(copy.fileFailed))}
        onClose={() => setCameraOpen(false)}
        onProblem={(problem) => setNotice(copy.camera[problem])}
        overlay={preview && card ? (
          <svg className={`id-scan-frame${preview.problem ? "" : " is-good"}`} viewBox={`0 0 ${preview.width} ${preview.height}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
            <path fillRule="evenodd" d={`M0 0H${preview.width}V${preview.height}H0ZM${cardX} ${cardY}v${card.height}h${card.width}v${-card.height}Z`} />
            <rect x={cardX} y={cardY} width={card.width} height={card.height} rx={card.width * 0.035} />
          </svg>
        ) : <span />}
        guidance={<p className={`notice id-scan-guidance tone-${preview && !preview.problem ? "success" : "info"}`} role="status">{guidance}</p>}
      />
      <FleetModal open={review !== null} onClose={close} titleId={`${id}-review`} title={copy.reviewTitle} icon={<CameraIcon />} tone={review?.step === "rejected" ? "danger" : "brand"}>
        {review ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- in-memory photo, never uploaded */}
            <img className="id-scan-photo" src={review.image} alt={copy.photoAlt} />
            {review.step === "rejected" ? (
              <div className="notice tone-danger id-scan-result" role="alert">
                <strong>{copy.rejected}</strong>
                <ul>{review.problems.map((problem) => <li key={problem}>{copy.problems[problem]}</li>)}</ul>
              </div>
            ) : review.step === "reading" ? <p className="notice tone-info id-scan-result" role="status">{copy.reading}</p> : (
              <>
                <p className={`notice id-scan-result tone-${review.number ? "success" : "warning"}`} role="status">{review.number ? copy.found : copy.notRead}</p>
                <label className="field">
                  <span className="field-label">{messages.onboarding.idNumber}</span>
                  <input className="input" type="text" inputMode="numeric" autoComplete="off" dir={typed ? "ltr" : undefined} maxLength={10} placeholder={messages.onboarding.idNumberPlaceholder} value={typed}
                    onChange={(event) => setTyped(toWesternDigits(event.currentTarget.value).replace(/[^0-9]/g, ""))}
                    onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); use(); } }} />
                  <span className="hint">{messages.onboarding.idNumberHint}</span>
                </label>
              </>
            )}
            <ModalActions>
              {review.step === "accepted" ? <button className="btn primary" type="button" disabled={!isValidIdNumber(typed)} onClick={use}>{copy.use}</button> : null}
              <button className={`btn ${review.step === "rejected" ? "primary" : "secondary"}`} type="button" onClick={() => start(source)}>{source === "camera" ? <><CameraIcon />{copy.retake}</> : <><PhotoIcon />{copy.chooseAnother}</>}</button>
              <button className="btn secondary" type="button" onClick={close}><CancelIcon />{copy.cancel}</button>
            </ModalActions>
          </>
        ) : null}
      </FleetModal>
    </div>
  );
}
