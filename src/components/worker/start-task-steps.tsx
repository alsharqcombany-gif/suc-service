"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { fill, nameDirection } from "@/components/fleet/format";
import { TaskTypeIcon } from "@/components/excellence/task-type-icon";
import { useContentText } from "@/components/i18n/content-text";
import { Avatar } from "@/components/people/avatar";
import { MAX_PARTICIPANTS, NEW_VEHICLE, taskTypeName, type TaskType, type TaskTypeOption } from "@/features/work/model";
import type { ParticipantChoice, VehicleChoice } from "@/features/work/server";
import { plateKey } from "@/features/vehicles/plate";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { CarPicture, CheckIcon, ChevronIcon, PeopleIcon, PersonIcon, PlusIcon } from "./task-icons";

/**
 * The parts of the "New task" form (user design, 2026-12-29): steps, each a row of
 * large tiles to press. Made for people who read little. The bar of steps above them was removed the same
 * day, and so were the numbers (user requests).
 * Fields of the maintenance card and the trip forms use the same tiles (`fleet/tile-field.tsx`, user request 2026-12-30).
 */

/** One step: what to press. Its heading is not drawn (user request 2026-12-30); screen readers still read it. */
export function StepRow({ id, title, required, children }: Readonly<{ id: string; title: string; required?: boolean; children: ReactNode }>) {
  return (
    <section id={`task-step-${id}`} className="task-step" aria-labelledby={`task-step-${id}-title`}>
      <h3 id={`task-step-${id}-title`} className="sr-only">{title}{required ? " *" : null}</h3>
      <div className="task-step-body">{children}</div>
    </section>
  );
}

/** A picture over its name; the chosen one is filled and ticked. */
export function Tile({ picture, name, note, chosen, disabled, onPress }: Readonly<{ picture: ReactNode; name: string; note?: string | null; chosen: boolean; disabled?: boolean; onPress: () => void }>) {
  return (
    <button type="button" className="task-tile" aria-pressed={chosen} disabled={disabled} onClick={onPress}>
      <span className="task-tile-picture" aria-hidden="true">{picture}</span>
      <span className="task-tile-name"><bdi dir={nameDirection(name)}>{name}</bdi>{note ? <small>{note}</small> : null}</span>
      {chosen ? <span className="task-tile-tick" aria-hidden="true"><CheckIcon size={16} /></span> : null}
    </button>
  );
}

/** Not a choice itself: opens the fields that add one. */
export function ActionTile({ icon, behind, name, onPress }: Readonly<{ icon: ReactNode; /** A faded picture under the icon: what is added. */ behind?: ReactNode; name: string; onPress: () => void }>) {
  return (
    <button type="button" className="task-tile is-action" onClick={onPress}>
      <span className="task-tile-picture" aria-hidden="true">{behind}<i>{icon}</i></span>
      <span className="task-tile-name">{name}</span>
    </button>
  );
}

/** "Add a vehicle", the same in every form: a plus over a car (user request 2026-12-30). */
export function AddCarTile({ name, onPress }: Readonly<{ name: string; onPress: () => void }>) {
  return <ActionTile icon={<PlusIcon size={24} />} behind={<CarPicture />} name={name} onPress={onPress} />;
}

/** Tiles drawn at first, and added each time the end comes near: a branch may have hundreds of vehicles. */
const BATCH = 20;

/** The line stands still after this long without moving. */
const STILL_MS = 120;

/**
 * One line of tiles. More than fit: it turns left and right, by the two arrows or by a finger (user request 2026-12-29).
 * An arrow is there only while there is something on its side (user request 2026-12-30).
 */
export function TileRow({ id, label, messages, tiles, chosenAt = -1, children }: Readonly<{ id: string; label: string; messages: Messages; tiles: readonly ReactNode[]; /** Place of the chosen tile, brought into sight. */ chosenAt?: number; /** Hidden fields. */ children?: ReactNode }>) {
  const copy = messages.monitor.work;
  const line = useRef<HTMLDivElement>(null);
  const [batches, setBatches] = useState(1);
  const [room, setRoom] = useState({ back: false, next: false });
  const drawn = tiles.slice(0, Math.max(batches * BATCH, chosenAt + BATCH));
  const count = drawn.length;
  const total = tiles.length;

  useEffect(() => {
    const node = line.current;
    if (!node) return;
    const look = () => {
      // Negative from right to left.
      const at = Math.abs(node.scrollLeft);
      const left = node.scrollWidth - node.clientWidth - at;
      if (left < node.clientWidth * 2 && count < total) setBatches(Math.ceil(count / BATCH) + 1);
      // An arrow that goes away while it has the focus leaves it to the line, not to the page.
      const focused = document.activeElement;
      if (focused && node.parentElement?.contains(focused) && ((at <= 4 && focused.classList.contains("is-back")) || (left <= 4 && focused.classList.contains("is-next")))) node.focus({ preventScroll: true });
      setRoom((now) => { const next = { back: at > 4, next: left > 4 }; return now.back === next.back && now.next === next.next ? now : next; });
    };
    // Only once the line stands still: tiles or an arrow added while it moves make it jump, from right to left as far as its end.
    let timer = 0;
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(look, STILL_MS); };
    look();
    const size = new ResizeObserver(later);
    size.observe(node);
    node.addEventListener("scroll", later, { passive: true });
    return () => { window.clearTimeout(timer); size.disconnect(); node.removeEventListener("scroll", later); };
  }, [count, total]);

  useEffect(() => {
    const node = line.current;
    const tile = node?.querySelectorAll<HTMLElement>(".task-tile")[chosenAt];
    if (!node || !tile) return;
    const [box, own] = [node.getBoundingClientRect(), tile.getBoundingClientRect()];
    if (own.left < box.left || own.right > box.right) node.scrollBy({ left: (own.left + own.right - box.left - box.right) / 2 });
  }, [chosenAt]);

  function turn(way: 1 | -1) {
    const node = line.current;
    if (node) node.scrollBy({ left: way * (getComputedStyle(node).direction === "rtl" ? -1 : 1) * node.clientWidth, behavior: "smooth" });
  }

  const turns = room.back || room.next;
  return (
    <div className={`task-line${turns ? " is-turning" : ""}`}>
      {room.back ? <button type="button" className="task-turn is-back" onClick={() => turn(-1)} aria-label={copy.turnBack} title={copy.turnBack}><ChevronIcon size={26} /></button> : null}
      <div id={id} ref={line} className="task-tiles" role="group" aria-label={label} tabIndex={-1}>{children}{drawn}</div>
      {room.next ? <button type="button" className="task-turn is-next" onClick={() => turn(1)} aria-label={copy.turnNext} title={copy.turnNext}><ChevronIcon size={26} /></button> : null}
    </div>
  );
}

/** The types the Worker does most come first. Without `onChange` the task has started: the same line, to be seen and not pressed. */
export function TypePicker({ messages, locale, types, chosen, onChange }: Readonly<{ messages: Messages; locale: Locale; types: readonly TaskTypeOption[]; chosen: TaskType; onChange?: (type: TaskType) => void }>) {
  const tx = useContentText();
  const copy = messages.monitor.work;
  return (
    <TileRow id={onChange ? "task-type" : "task-type-started"} label={copy.chooseTaskType} messages={messages} chosenAt={types.findIndex((option) => option.key === chosen)}
      tiles={types.map((option) => (
        <Tile key={option.key} picture={<TaskTypeIcon type={option.key} imageUrl={option.imageUrl} />} name={tx(taskTypeName(option.key, option.names, locale, messages.monitor.taskTypes))}
          chosen={option.key === chosen} disabled={!onChange} onPress={() => onChange?.(option.key)} />
      ))}>
      {onChange ? <input type="hidden" name="taskType" value={chosen} /> : null}
    </TileRow>
  );
}

/**
 * The vehicle, by pressing its plate: "add a vehicle" first, then the last ones worked on, then the others (user
 * requests 2026-12-29; the search was removed).
 * A registered plate typed under "add a vehicle" is found, not added twice.
 * `taken`: plates that already have the chosen task today; shown with the reason, but not to be pressed (user request 2026-12-31).
 */
export function VehiclePicker({ messages, vehicles, taken, canAdd, chosen, onChange }: Readonly<{ messages: Messages; vehicles: VehicleChoice[] | null; taken: ReadonlySet<string>; canAdd: boolean; chosen: string; onChange: (id: string) => void }>) {
  const tx = useContentText();
  const copy = messages.monitor.work;
  const all = vehicles ?? [];
  const branchNames = new Set(all.map((choice) => choice.branch)).size > 1;
  const at = all.findIndex((choice) => choice.id === chosen);
  return (
    <TileRow id="task-vehicle" label={copy.fields.chooseVehicle} messages={messages} chosenAt={at < 0 ? -1 : at + (canAdd ? 1 : 0)}
      tiles={[
        ...(canAdd ? [<AddCarTile key="add" name={copy.newVehicle.add} onPress={() => onChange(NEW_VEHICLE)} />] : []),
        ...all.map((choice) => {
          const done = taken.has(plateKey(choice.plate));
          return <Tile key={choice.id} picture={<CarPicture />} name={choice.plate} note={done ? copy.newVehicle.taken : branchNames && choice.branch ? tx(choice.branch) : null} disabled={done} chosen={choice.id === chosen} onPress={() => onChange(choice.id)} />;
        }),
      ]}>
      <input type="hidden" name="vehicleId" value={chosen} />
    </TileRow>
  );
}

/**
 * The other Workers taking part (own branch; every Sakaka branch for a Car Wash account), each pressed on their picture,
 * several at once. The step has no heading, so the tiles say it: "I work alone" first, chosen until someone is, then "With" each
 * name (user request 2026-12-30). Chosen ids are sent as hidden `participantIds` fields; the server checks every id against those Workers.
 */
export function PeoplePicker({ messages, people, chosen, onChange }: Readonly<{ messages: Messages; people: readonly ParticipantChoice[]; chosen: readonly string[]; onChange: (ids: readonly string[]) => void }>) {
  const copy = messages.monitor.work;
  const toggle = (id: string) => onChange(chosen.includes(id) ? chosen.filter((other) => other !== id) : chosen.length < MAX_PARTICIPANTS ? [...chosen, id] : [...chosen]);
  if (people.length === 0) return <p id="task-people" className="task-tiles-empty"><PeopleIcon size={26} />{copy.fields.noParticipants}</p>;
  return (
    <TileRow id="task-people" label={copy.fields.participants} messages={messages}
      tiles={[<Tile key="alone" picture={<PersonIcon size={64} />} name={copy.steps.alone} chosen={chosen.length === 0} onPress={() => onChange([])} />, ...people.map((person) => (
        <Tile key={person.id} picture={<Avatar url={person.avatarUrl} fallback={person.name.trim().charAt(0)} className="avatar task-tile-person" />} name={fill(copy.steps.withPerson, { name: person.name })} chosen={chosen.includes(person.id)} onPress={() => toggle(person.id)} />
      ))]}>
      {chosen.map((id) => <input key={id} type="hidden" name="participantIds" value={id} />)}
    </TileRow>
  );
}
