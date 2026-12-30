"use client";

import { useId, useRef, useState } from "react";
import { lookUp } from "@/components/communications/location-card";
import { fill } from "@/components/fleet/format";
import { LocationIcon } from "@/components/fleet/modal-icons";
import { useContentText } from "@/components/i18n/content-text";
import { readPlace } from "@/features/communications/text";
import { isInServiceRegion, type LatLng } from "@/features/tracking/geo";
import { matchPlaces, PLACE_RESULTS, searchPlaces } from "@/features/tracking/place-search";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { DestinationZone } from "./destination-map";

type Choice = Readonly<{ key: string; name: string; choose: () => void }>;
type State =
  | Readonly<{ status: "idle" | "finding" | "notFound" | "outside" | "failed" }>
  | Readonly<{ status: "found"; key: string; choices: readonly Choice[] }>;

/**
 * Beside a map: the place written by hand (user request 2026-12-30). A pasted map link or coordinates show on the map at
 * once; a name is looked for on Enter (the keyboard's
 * search key) or on leaving the field, the branches first; there is no search button (user request 2026-12-30). The first match is shown, the others are offered.
 * It may stand inside another form, so it is not a form itself and its field has no name.
 */
export function PlaceSearch({ locale, messages, zones, near, onPoint, onZone, onWritten }: Readonly<{
  locale: Locale;
  messages: Messages;
  zones: readonly DestinationZone[];
  /** Places around this point come first. */
  near: LatLng | null;
  onPoint: (point: LatLng, name: string | null) => void;
  onZone: (zone: DestinationZone) => void;
  /** The words in the field, "" for a link or coordinates: a name for a point pressed on the map. */
  onWritten?: (text: string) => void;
}>) {
  const tx = useContentText();
  const id = useId();
  const copy = messages.gpsTracking.placeSearch;
  const [text, setText] = useState("");
  const [state, setState] = useState<State>({ status: "idle" });
  const turn = useRef(0);

  function show(choices: readonly Choice[]) {
    if (choices.length === 0) return setState({ status: "notFound" });
    choices[0].choose();
    setState({ status: "found", key: choices[0].key, choices });
  }

  function showPoint(point: LatLng, name: string | null) {
    if (!isInServiceRegion(point)) return setState({ status: "outside" });
    show([{ key: "point", name: name ?? `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`, choose: () => onPoint(point, name) }]);
  }

  /** `search`: the person asked for it; otherwise only a link or coordinates are read. */
  async function read(value: string, search: boolean) {
    const mine = ++turn.current;
    const place = readPlace(value);
    if (place) {
      // Coordinates still being typed ("24.7, 4") are not a mistake yet.
      if (place.point) return search || isInServiceRegion(place.point) ? showPoint(place.point, place.name) : setState({ status: "idle" });
      setState({ status: "finding" });
      const found = await lookUp(place.url);
      if (mine !== turn.current) return;
      return found?.point ? showPoint(found.point, found.name) : setState({ status: "notFound" });
    }
    if (!search || !value.trim()) return setState({ status: "idle" });
    setState({ status: "finding" });
    const branches = matchPlaces(value, zones.map((zone) => ({ zone, name: `${zone.name} ${tx(zone.name)}` })))
      .map(({ zone }): Choice => ({ key: `${zone.type}:${zone.id}`, name: tx(zone.name), choose: () => onZone(zone) }));
    const places = await searchPlaces(value, locale, near);
    if (mine !== turn.current) return;
    if (places === null && branches.length === 0) return setState({ status: "failed" });
    show([...branches, ...(places ?? []).map(({ name, point }): Choice => ({ key: name, name, choose: () => onPoint(point, name) }))].slice(0, PLACE_RESULTS));
  }

  const finding = state.status === "finding";
  const wrong = state.status === "notFound" || state.status === "outside" || state.status === "failed";
  const shown = state.status === "found" ? state.choices.find((choice) => choice.key === state.key) : undefined;
  const others = state.status === "found" ? state.choices.filter((choice) => choice.key !== state.key) : [];
  return (
    <div className="place-search">
      <label className="field-label" htmlFor={id}>{copy.label}</label>
      {/* The pin says what the field is for before its words are read (user request 2026-12-30). While empty it follows the page, so the hint starts on its own side. */}
      <div className="input-unit place-search-box">
        <label className="place-search-pin" htmlFor={id} aria-hidden="true"><LocationIcon /></label>
        <input id={id} className="input" type="text" dir={text ? "auto" : undefined} autoComplete="off" enterKeyHint="search" maxLength={2000} placeholder={copy.placeholder} value={text}
          aria-describedby={`${id}-status`} aria-invalid={wrong || undefined}
          onChange={(event) => { setText(event.currentTarget.value); onWritten?.(readPlace(event.currentTarget.value) ? "" : event.currentTarget.value.trim()); void read(event.currentTarget.value, false); }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!finding) void read(text, true);
          }}
          onBlur={(event) => {
            // Not when the map or a button is pressed instead: that choice stands. An empty part of a dialog gives the focus to the dialog.
            if (state.status === "idle" && !event.relatedTarget?.closest("[role=application], button, a, input, select, textarea")) void read(text, true);
          }} />
      </div>
      <small id={`${id}-status`} className={wrong ? "field-hint is-error" : "field-hint"} role="status">
        {state.status === "idle" ? null : state.status === "found" ? fill(copy.found, { name: shown?.name ?? "" }) : copy[state.status]}
      </small>
      {others.length > 0 && state.status === "found" ? (
        <div className="place-search-results" role="group" aria-label={copy.results}>
          {others.map((choice) => (
            <button key={choice.key} type="button" className="btn secondary compact" onClick={() => { choice.choose(); setState({ ...state, key: choice.key }); }}>{choice.name}</button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
