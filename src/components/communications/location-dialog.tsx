"use client";

import { useCallback, useEffect, useState } from "react";
import { DestinationMap, type DestinationZone } from "@/components/driver/destination-map";
import { PlaceSearch } from "@/components/driver/place-search";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, LocationIcon, SendIcon } from "@/components/fleet/modal-icons";
import { useContentText } from "@/components/i18n/content-text";
import { PermissionHelp } from "@/components/media/permission-help";
import { refusalFor } from "@/features/device-access/browser";
import type { Refusal } from "@/features/device-access/model";
import type { MapPoint } from "@/features/communications/text";
import { NO_BRANCH_PLACES, readBranchPlaces, type BranchPlaces } from "@/features/tracking/branch-places";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  open: boolean;
  locale: Locale;
  messages: Messages;
  onClose: () => void;
  onSend: (point: MapPoint) => void;
  /** Wording when the place is chosen for something other than a chat message. */
  labels?: Readonly<{ title: string; hint: string; picked: string; submit: string }>;
  /** The place chosen earlier. */
  initial?: MapPoint | null;
  /** Ask for the device's position only when the person presses the button, not on opening. */
  positionOnRequest?: boolean;
  /** The branch the map opens on; the person's own when not given. */
  branchId?: string;
}>;

/** Choose a location: the device's position at first (unless `positionOnRequest`), or any point tapped on the map or written above it. */
export function LocationDialog({ open, locale, messages, onClose, onSend, labels, initial, positionOnRequest, branchId }: Props) {
  const copy = messages.communicationsPage;
  return (
    <FleetModal open={open} onClose={onClose} titleId="chat-location-title" title={labels?.title ?? copy.locationShare} description={labels?.hint ?? copy.locationHint} icon={<LocationIcon />} wide className="driver-destination-modal">
      <LocationPicker locale={locale} messages={messages} onClose={onClose} onSend={onSend} labels={labels} initial={initial} positionOnRequest={positionOnRequest} branchId={branchId} />
    </FleetModal>
  );
}

type Position = { status: "idle" } | { status: "locating" } | { status: "denied"; refusal: Refusal } | { status: "unavailable" } | { status: "found"; point: MapPoint; accuracy: number };

/** Reads the device's position once. */
function readPosition(done: (position: Position) => void) {
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => done({ status: "found", point: { lat: coords.latitude, lng: coords.longitude }, accuracy: coords.accuracy }),
    (error) => {
      if (error.code !== error.PERMISSION_DENIED) return done({ status: "unavailable" });
      void refusalFor("location").then((refusal) => done({ status: "denied", refusal }));
    },
    { enableHighAccuracy: true, timeout: 20_000, maximumAge: 10_000 },
  );
}

function LocationPicker({ locale, messages, onClose, onSend, labels, initial = null, positionOnRequest = false, branchId }: Omit<Props, "open">) {
  const copy = messages.communicationsPage;
  const tx = useContentText();
  const [position, setPosition] = useState<Position>(() => ({ status: positionOnRequest ? "idle" : typeof navigator !== "undefined" && navigator.geolocation ? "locating" : "unavailable" }));
  const [picked, setPicked] = useState<MapPoint | null>(initial);
  /** The name of the picked place, over its pin; a point pressed on the map has none. */
  const [name, setName] = useState<string | null>(null);
  /** Null while they are read: the map is drawn after, so it opens on the branch at once. */
  const [places, setPlaces] = useState<BranchPlaces | null>(null);

  useEffect(() => {
    let active = true;
    void readBranchPlaces().then((read) => { if (active) setPlaces(read); });
    return () => { active = false; };
  }, []);

  // Mounted on each opening: the position is asked for only then, once (or by the button).
  useEffect(() => {
    if (positionOnRequest || !navigator.geolocation) return;
    let active = true;
    readPosition((next) => { if (active) setPosition(next); });
    return () => { active = false; };
  }, [positionOnRequest]);

  function takeMyPosition() {
    if (position.status === "found") return setPicked(null);
    if (!navigator.geolocation) return setPosition({ status: "unavailable" });
    setPosition({ status: "locating" });
    readPosition((next) => {
      setPosition(next);
      if (next.status === "found") setPicked(null);
    });
  }

  const pick = useCallback((point: MapPoint, found: string | null = null) => { setPicked(point); setName(found); }, []);
  const pickZone = useCallback((zone: DestinationZone) => pick({ lat: zone.lat, lng: zone.lng }, tx(zone.name)), [pick, tx]);
  const home = places?.branches.find((branch) => branch.id === (branchId ?? places.homeId)) ?? null;
  const current = position.status === "found" ? position.point : null;
  const chosen = picked ?? current;
  return (
    <div className="fleet-form">
      <PlaceSearch locale={locale} messages={messages} zones={places?.branches ?? NO_BRANCH_PLACES.branches} near={current ?? home} onPoint={pick} onZone={pickZone} />
      {places ? (
        <DestinationMap label={labels?.title ?? copy.locationShare} attribution={messages.gpsTracking.mapAttribution} zones={places.branches} home={home} start={current} destination={chosen} destinationName={picked ? name : null} route={false} onPickPoint={pick} onPickZone={pickZone} />
      ) : <div className="driver-destination-map" aria-busy="true" />}
      <p className="field-hint chat-location-status" role="status">
        {picked && !(positionOnRequest && position.status === "locating") ? labels?.picked ?? copy.locationPicked
          : position.status === "locating" ? copy.locationLocating
            : position.status === "idle" ? labels?.hint ?? copy.locationHint
              : position.status === "denied" ? copy.locationDenied
                : position.status === "unavailable" ? copy.locationUnavailable
                  : copy.locationAccuracy.replace("{meters}", String(Math.max(1, Math.round(position.accuracy))))}
        {/* After a refusal the same button asks the browser again. */}
        {(picked && current) || (!current && (positionOnRequest || position.status === "denied" || position.status === "unavailable")) ? <button type="button" className="btn secondary compact" disabled={position.status === "locating"} onClick={takeMyPosition}>{copy.locationMine}</button> : null}
      </p>
      {position.status === "denied" ? (
        <details className="permission-details">
          <summary>{messages.permissionHelp.how}</summary>
          <PermissionHelp messages={messages} permission="location" refusal={position.refusal} />
        </details>
      ) : null}
      <ModalActions>
        <button type="button" className="btn primary" disabled={!chosen} onClick={() => { if (chosen) onSend(chosen); }}>{labels ? <LocationIcon /> : <SendIcon />}{labels?.submit ?? copy.locationSend}</button>
        <button type="button" className="btn secondary" onClick={onClose}><CancelIcon />{copy.cancelCamera}</button>
      </ModalActions>
    </div>
  );
}
