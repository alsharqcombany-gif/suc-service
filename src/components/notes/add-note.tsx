"use client";

import { readOrKept } from "@/features/offline/client/reads";
import { useState, useTransition, type FormEvent } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, EditIcon, SaveIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { useViewOnly } from "@/components/layout/view-only";
import { loadMyNotes, saveMyNote } from "@/features/notes/actions";
import { NOTE_BODY_MAX, RECENT_NOTES, type NoteError, type PersonalNote } from "@/features/notes/model";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useRecord } from "@/components/offline/use-local";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * "Add note" beside "Add new task" (user request 2026-12-20): a dialog to write and save a note,
 * with the person's latest notes under it. Notes are the person's own; nobody else sees them.
 * Returns the button, and the dialog and toast to render. No button while viewing another account.
 */
export function useAddNote({ locale, messages }: Readonly<{ locale: Locale; messages: Messages }>) {
  const copy = messages.operations.notes;
  const format = formatters(locale);
  const toast = useToast();
  const viewOnly = useViewOnly();
  const offline = useOffline();
  const record = useRecord();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [error, setError] = useState<NoteError | null>(null);
  /** undefined: loading; null: could not be loaded. */
  const [notes, setNotes] = useState<PersonalNote[] | null | undefined>(undefined);
  const [saving, startSaving] = useTransition();

  function show() {
    setOpen(true);
    setError(null);
    setNotes(undefined);
    readOrKept("notes", loadMyNotes).then((result) => setNotes(result.ok ? result.notes : null), () => setNotes(null));
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    startSaving(async () => {
      if (record && offline) {
        const text = body.trim();
        const sent = await record([{ kind: "note.save", payload: { body }, label: text.slice(0, 60) }], { draft: "note.save" }).catch(() => null);
        if (!sent?.ok) {
          setError(sent && sent.error in copy.errors ? sent.error as NoteError : "failed");
          if (sent?.message) toast.show(sent.message);
          return;
        }
        setError(null);
        setBody("");
        // Shown at once; from the server the next time the dialog opens.
        setNotes((current) => [{ id: crypto.randomUUID(), body: text, createdAt: new Date().toISOString() }, ...(current ?? [])].slice(0, RECENT_NOTES));
        toast.show(sent.saved ? offline.copy.saved.toast : copy.saved);
        return;
      }
      const result = await saveMyNote(body).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(result.error);
      setError(null);
      setBody("");
      setNotes((current) => (current ? [result.note, ...current].slice(0, RECENT_NOTES) : current));
      toast.show(copy.saved);
    });
  }

  const button = viewOnly ? null : <button type="button" className="btn secondary" onClick={show}><EditIcon />{copy.button}</button>;

  const node = (
    <>
      <FleetModal open={open} onClose={() => setOpen(false)} titleId="add-note-title" title={copy.title} description={copy.description} busy={saving} icon={<EditIcon />}>
        {open ? (
          <form onSubmit={save} aria-busy={saving || undefined}>
            <fieldset className="fleet-fieldset" disabled={saving}>
              <FormDraft name="note.save" state={{ body }} restore={(draft) => setBody(draft.body)} />
              <label className="field">
                <span className="field-label">{copy.label} <span className="required">*</span></span>
                <textarea className="textarea" rows={4} required maxLength={NOTE_BODY_MAX} placeholder={copy.placeholder} value={body} dir="auto" onChange={(event) => setBody(event.currentTarget.value)} aria-invalid={error === "invalid" || undefined} />
                <small className="field-hint">{fill(copy.count, { count: format.number(body.length), max: format.number(NOTE_BODY_MAX) })}</small>
              </label>
              {error ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
              <ModalActions>
                <button className="btn primary" type="submit" disabled={!body.trim()} aria-busy={saving || undefined}><SaveIcon />{saving ? copy.saving : copy.save}</button>
                <button className="btn secondary" type="button" onClick={() => setOpen(false)}><CancelIcon />{copy.close}</button>
              </ModalActions>
            </fieldset>
            <section className="personal-notes" aria-labelledby="recent-notes-title">
              <h3 id="recent-notes-title">{copy.recent}</h3>
              {notes === undefined ? <p className="field-hint" role="status">{copy.loading}</p>
                : notes === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p>
                  : notes.length === 0 ? <p className="field-hint">{copy.empty}</p> : (
                    <ol>
                      {notes.map((note) => (
                        <li key={note.id}>
                          <p dir="auto">{note.body}</p>
                          <small><time dateTime={note.createdAt}>{format.dateTime(note.createdAt)}</time></small>
                        </li>
                      ))}
                    </ol>
                  )}
            </section>
          </form>
        ) : null}
      </FleetModal>
      {toast.node}
    </>
  );

  return { button, node };
}
