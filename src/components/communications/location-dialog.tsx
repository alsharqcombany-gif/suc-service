"use client";

import { useCallback, useEffect, useState } from "react";
import { DestinationMap } from "@/components/driver/destination-map";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, LocationIcon, SendIcon } from "@/components/fleet/modal-icons";
import type { MapPoint } from "@/features/communications/text";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{ open: boolean; messages: Messages; onClose: () => void; onSend: (point: MapPoint) => void }>;

const NO_ZONES: [] = [];
const ignore = () => {};

/** Share a location: the device's position at first, or any point tapped on the map. */
export function LocationDialog({ open, messages, onClose, onSend }: Props) {
  const copy = messages.communicationsPage;
  return (
    <FleetModal open={open} onClose={onClose} titleId="chat-location-title" title={copy.locationShare} description={copy.locationHint} icon={<LocationIcon />} wide className="driver-destination-modal">
      <LocationPicker messages={messages} onClose={onClose} onSend={onSend} />
    </FleetModal>
  );
}

type Position = { status: "locating" } | { status: "denied" } | { status: "unavailable" } | { status: "found"; point: MapPoint; accuracy: number };

function LocationPicker({ messages, onClose, onSend }: Omit<Props, "open">) {
  const copy = messages.communicationsPage;
  const [position, setPosition] = useState<Position>(() => ({ status: typeof navigator !== "undefined" && navigator.geolocation ? "locating" : "unavailable" }));
  const [picked, setPicked] = useState<MapPoint | null>(null);

  // Mounted on each opening: the position is asked for only then, once.
  useEffect(() => {
    if (!navigator.geolocation) return;
    let active = true;
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => { if (active) setPosition({ status: "found", point: { lat: coords.latitude, lng: coords.longitude }, accuracy: coords.accuracy }); },
      (error) => { if (active) setPosition(error.code === error.PERMISSION_DENIED ? { status: "denied" } : { status: "unavailable" }); },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 10_000 },
    );
    return () => { active = false; };
  }, []);

  const pick = useCallback((point: MapPoint) => setPicked(point), []);
  const current = position.status === "found" ? position.point : null;
  const chosen = picked ?? current;
  return (
    <div className="fleet-form">
      <DestinationMap label={copy.locationShare} attribution={messages.gpsTracking.mapAttribution} zones={NO_ZONES} start={current} destination={chosen} route={false} onPickPoint={pick} onPickZone={ignore} />
      <p className="field-hint chat-location-status" role="status">
        {picked ? copy.locationPicked
          : position.status === "locating" ? copy.locationLocating
            : position.status === "denied" ? copy.locationDenied
              : position.status === "unavailable" ? copy.locationUnavailable
                : copy.locationAccuracy.replace("{meters}", String(Math.max(1, Math.round(position.accuracy))))}
        {picked && current ? <button type="button" className="btn secondary compact" onClick={() => setPicked(null)}>{copy.locationMine}</button> : null}
      </p>
      <ModalActions>
        <button type="button" className="btn primary" disabled={!chosen} onClick={() => { if (chosen) onSend(chosen); }}><SendIcon />{copy.locationSend}</button>
        <button type="button" className="btn secondary" onClick={onClose}><CancelIcon />{copy.cancelCamera}</button>
      </ModalActions>
    </div>
  );
}
