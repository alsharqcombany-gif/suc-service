import type { ReactNode } from "react";
import { TileRow } from "@/components/worker/start-task-steps";
import type { Messages } from "@/i18n/types";

/**
 * A form field answered by pressing a picture instead of opening a list (user request 2026-12-30). Only the control
 * changes: the label, the dialog and its tabs stay those of every other form.
 */
export function TileField({ id, label, required, messages, tiles, chosenAt, over, empty, children }: Readonly<{
  id: string;
  label: string;
  required?: boolean;
  messages: Messages;
  tiles: readonly ReactNode[];
  /** Place of the chosen tile, brought into sight. */
  chosenAt?: number;
  /** Takes the place of the tiles while it is there: a plate typed instead. */
  over?: ReactNode;
  /** Said in the box when there is nothing to choose from: never an empty box. */
  empty?: string;
  /** Under the tiles: hidden inputs, a text the choice asks for, a hint. */
  children?: ReactNode;
}>) {
  return (
    <div className="field tile-field">
      <span className="field-label">{label}{required ? <> <span className="required">*</span></> : null}</span>
      <div className={`task-swap${over ? " is-new" : ""}`}>
        {tiles.length === 0 && empty ? <p id={id} className="task-tiles-empty" tabIndex={-1}>{empty}</p> : <TileRow id={id} label={label} messages={messages} chosenAt={chosenAt} tiles={tiles} />}
        {over}
      </div>
      {children}
    </div>
  );
}
