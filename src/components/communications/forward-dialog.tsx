"use client";

import { useState } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, SendIcon } from "@/components/fleet/modal-icons";
import { Avatar } from "@/components/people/avatar";
import { forwardCommunicationMessage } from "@/features/communications/actions";
import { FORWARD_MAX_CONTACTS, matchesContactSearch, type CommunicationContact, type CommunicationMessage } from "@/features/communications/model";
import type { Messages } from "@/i18n/types";
import { ForwardIcon } from "./chat-icons";

type Sent = { contactId: string; message: CommunicationMessage }[];
type Props = Readonly<{
  messages: Messages;
  /** The message to forward; null: closed. */
  message: CommunicationMessage | null;
  /** One line describing it. */
  summary: string;
  fromContactId: string | null;
  /** `fromContactId` is a group. */
  fromGroup?: boolean;
  contacts: readonly CommunicationContact[];
  /** The rest of the contacts are being read. */
  loading?: boolean;
  displayName: (contact: CommunicationContact) => string;
  onClose: () => void;
  /** Sent to these contacts, of `asked` chosen. */
  onForwarded: (sent: Sent, asked: number) => void;
}>;

/** Forward one message to up to five conversations. */
export function ForwardDialog(props: Props) {
  const copy = props.messages.communicationsPage;
  const [busy, setBusy] = useState(false);
  return (
    <FleetModal open={props.message !== null} onClose={props.onClose} busy={busy} titleId="chat-forward-title" title={copy.forwardTitle}
      description={copy.forwardDescription.replace("{count}", String(FORWARD_MAX_CONTACTS))} icon={<ForwardIcon />}>
      <ForwardForm {...props} busy={busy} setBusy={setBusy} />
    </FleetModal>
  );
}

function ForwardForm({ messages, message, summary, fromContactId, fromGroup, contacts, loading, displayName, onClose, onForwarded, busy, setBusy }: Props & Readonly<{ busy: boolean; setBusy: (busy: boolean) => void }>) {
  const copy = messages.communicationsPage;
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [failed, setFailed] = useState(false);
  const visible = contacts.filter((contact) => matchesContactSearch(contact, messages.navigation.roles[contact.role], query));
  const full = chosen.length >= FORWARD_MAX_CONTACTS;

  async function forward() {
    if (!message || !fromContactId || busy || chosen.length === 0) return;
    setBusy(true);
    setFailed(false);
    const result = await forwardCommunicationMessage(fromContactId, message.id, chosen, fromGroup === true).catch(() => null);
    setBusy(false);
    if (result?.ok) onForwarded(result.sent, chosen.length);
    else setFailed(true);
  }

  return (
    <div className="fleet-form">
      <p className="chat-forward-summary" dir="auto">{summary}</p>
      <label className="search-control">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
        <span className="sr-only">{copy.searchLabel}</span>
        <input type="search" placeholder={copy.searchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {visible.length === 0 ? <p className="field-hint" role="status">{loading ? copy.loading : copy.noSearchResults}</p> : (
        <ul className="chat-forward-list">
          {visible.map((contact) => {
            const checked = chosen.includes(contact.id);
            return (
              <li key={contact.id}>
                <label className="chat-forward-contact">
                  <input type="checkbox" checked={checked} disabled={busy || (!checked && full)}
                    onChange={() => setChosen((current) => (checked ? current.filter((id) => id !== contact.id) : [...current, contact.id]))} />
                  <Avatar className="communications-contact-avatar" url={contact.avatarUrl} fallback={displayName(contact).trim().charAt(0)} />
                  <span><strong>{displayName(contact)}</strong><small>{messages.navigation.roles[contact.role]}</small></span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {failed ? <p className="notice tone-danger" role="alert">{copy.forwardFailed}</p> : null}
      <ModalActions>
        <button type="button" className="btn primary" disabled={busy || chosen.length === 0} aria-busy={busy || undefined} onClick={() => void forward()}>
          <SendIcon />{copy.forward}{chosen.length > 0 ? ` (${chosen.length})` : ""}
        </button>
        <button type="button" className="btn secondary" disabled={busy} onClick={onClose}><CancelIcon />{copy.cancelCamera}</button>
      </ModalActions>
    </div>
  );
}
