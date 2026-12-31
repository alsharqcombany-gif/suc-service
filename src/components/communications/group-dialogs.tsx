"use client";

import { nowOrLater } from "@/features/offline/client/later";
import type { ContentText } from "@/features/translation/model";
import { useEffect, useState } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, EditIcon, PlusIcon, SaveIcon, TrashIcon } from "@/components/fleet/modal-icons";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import {
  addChatGroupMembers, chatGroupCandidates, chatGroupMembers, closeChatGroup, createChatGroup,
  editChatMessage, leaveChatGroup, removeChatGroupMember, renameChatGroup,
} from "@/features/communications/group-actions";
import {
  GROUP_MAX_MEMBERS, GROUP_NAME_MAX_LENGTH, MESSAGE_MAX_LENGTH, matchesContactSearch,
  type CommunicationGroup, type CommunicationMessage, type GroupCandidate, type GroupMember,
} from "@/features/communications/model";
import { isSystemRoleKey } from "@/lib/roles";
import type { Messages } from "@/i18n/types";
import { GroupIcon } from "./chat-icons";
import { useContentText } from "@/components/i18n/content-text";

/**
 * Group chat dialogs (2026-12-22): making a group (Admin), its members (everyone in it; Admin adds, removes,
 * renames, closes; a member leaves), and editing a message (Admin). The database decides every one of them.
 */

type Copy = Messages["communicationsPage"];

const roleName = (messages: Messages, role: string | null) => (role && isSystemRoleKey(role) ? messages.navigation.roles[role] : "");
const personName = (copy: Copy, person: Readonly<{ name: string | null; username: string | null }>) => person.name ?? person.username ?? copy.unnamedContact;

/** Role, then the branch when the person has one: people of different branches may share a name. */
const personDetail = (tx: ContentText, messages: Messages, person: Readonly<{ role: string | null; branchName: string | null }>) => [roleName(messages, person.role), tx(person.branchName)].filter(Boolean).join(" · ");

/** People to tick, searched by name or role and filtered by role and branch. `chosen` is kept by the caller, whatever the filters show. */
function PeoplePicker({ messages, people, chosen, onToggle, max, busy }: Readonly<{
  messages: Messages; people: readonly GroupCandidate[] | null; chosen: readonly string[]; onToggle: (id: string) => void; max: number; busy: boolean;
}>) {
  const tx = useContentText();
  const copy = messages.communicationsPage;
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("all");
  const [branch, setBranch] = useState("all");
  if (people === null) return <p className="field-hint" role="status">{copy.groupChat.candidatesLoading}</p>;
  const visible = people.filter((person) => (role === "all" || person.role === role) && (branch === "all" || (person.branchId ?? "none") === branch) && matchesContactSearch(person, roleName(messages, person.role), query));
  const full = chosen.length >= max;
  const roles = [...new Set(people.map((person) => person.role))].filter((value) => value !== null);
  const branches = [...new Map(people.flatMap((person) => (person.branchId && person.branchName ? [[person.branchId, tx(person.branchName)] as const] : [])))].sort((a, b) => a[1].localeCompare(b[1]));
  return (
    <>
      <label className="search-control">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
        <span className="sr-only">{copy.searchLabel}</span>
        <input type="search" placeholder={copy.searchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="chat-group-filters">
        <select className="select" aria-label={copy.roleFilter} value={role} onChange={(event) => setRole(event.target.value)}>
          <option value="all">{copy.allRoles}</option>
          {roles.map((value) => <option key={value} value={value}>{roleName(messages, value)}</option>)}
        </select>
        <select className="select" aria-label={copy.branchFilter} value={branch} onChange={(event) => setBranch(event.target.value)}>
          <option value="all">{copy.allBranches}</option>
          {branches.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          {people.some((person) => !person.branchId) ? <option value="none">{copy.noBranch}</option> : null}
        </select>
      </div>
      {people.length === 0 ? <p className="field-hint" role="status">{copy.groupChat.candidatesEmpty}</p> : visible.length === 0 ? <p className="field-hint" role="status">{copy.noSearchResults}</p> : (
        <ul className="chat-forward-list">
          {visible.map((person) => {
            const checked = chosen.includes(person.id);
            return (
              <li key={person.id}>
                <label className="chat-forward-contact">
                  <input type="checkbox" checked={checked} disabled={busy || (!checked && full)} onChange={() => onToggle(person.id)} />
                  <span><strong>{personName(copy, person)}</strong><small>{personDetail(tx, messages, person)}</small></span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {full ? <p className="field-hint" role="status">{copy.groupChat.tooMany.replace("{count}", String(GROUP_MAX_MEMBERS))}</p> : null}
    </>
  );
}

/** Who can be added to a new group (`groupId` null) or to `groupId`, read once when `enabled`. Null: still reading. */
function useCandidates(groupId: string | null, enabled: boolean) {
  const [people, setPeople] = useState<GroupCandidate[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void chatGroupCandidates(groupId).then((result) => { if (current) setPeople(result.ok ? result.value : []); }, () => { if (current) setPeople([]); });
    return () => { current = false; };
  }, [groupId, enabled]);
  return people;
}

export function CreateGroupDialog({ open, messages, onClose, onCreated }: Readonly<{
  open: boolean; messages: Messages; onClose: () => void; onCreated: (groupId: string) => void;
}>) {
  const copy = messages.communicationsPage;
  const [busy, setBusy] = useState(false);
  return (
    <FleetModal open={open} onClose={onClose} busy={busy} titleId="chat-group-new-title" title={copy.groupChat.newGroup} description={copy.groupChat.newGroupDescription} icon={<GroupIcon />}>
      {open ? <CreateGroupForm messages={messages} onClose={onClose} onCreated={onCreated} busy={busy} setBusy={setBusy} /> : null}
    </FleetModal>
  );
}

function CreateGroupForm({ messages, onClose, onCreated, busy, setBusy }: Readonly<{
  messages: Messages; onClose: () => void; onCreated: (groupId: string) => void; busy: boolean; setBusy: (busy: boolean) => void;
}>) {
  const copy = messages.communicationsPage;
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [failed, setFailed] = useState(false);
  const people = useCandidates(null, true);

  async function create() {
    if (busy || !name.trim() || chosen.length === 0) return;
    setBusy(true);
    setFailed(false);
    const result = await createChatGroup(name, chosen).catch(() => null);
    setBusy(false);
    if (result?.ok) onCreated(result.value);
    else setFailed(true);
  }

  return (
    <div className="fleet-form">
      <label className="field">
        <span>{copy.groupChat.groupName}</span>
        <input className="input" value={name} maxLength={GROUP_NAME_MAX_LENGTH} onChange={(event) => setName(event.target.value)} dir="auto" autoFocus />
      </label>
      <fieldset className="field">
        <legend>{copy.groupChat.members}{chosen.length > 0 ? ` · ${copy.groupChat.selectedCount.replace("{count}", String(chosen.length))}` : ""}</legend>
        <PeoplePicker messages={messages} people={people} chosen={chosen} busy={busy} max={GROUP_MAX_MEMBERS - 1}
          onToggle={(id) => setChosen((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]))} />
      </fieldset>
      {failed ? <p className="notice tone-danger" role="alert">{copy.groupChat.failed}</p> : null}
      <ModalActions>
        <button type="button" className="btn primary" disabled={busy || !name.trim() || chosen.length === 0} aria-busy={busy || undefined} onClick={() => void create()}>
          <CheckIcon />{copy.groupChat.create}
        </button>
        <button type="button" className="btn secondary" disabled={busy} onClick={onClose}><CancelIcon />{copy.cancelCamera}</button>
      </ModalActions>
    </div>
  );
}

/** The members of a group, and what the reader may do there. `onChanged`: something changed (list and thread read again); `onGone`: the reader left. */
export function MembersDialog({ group, messages, currentUserId, isAdmin, onClose, onChanged, onGone, notify }: Readonly<{
  group: CommunicationGroup | null; messages: Messages; currentUserId: string; isAdmin: boolean;
  onClose: () => void; onChanged: () => void; onGone: () => void; notify: (text: string) => void;
}>) {
  const tx = useContentText();
  const copy = messages.communicationsPage;
  const [busy, setBusy] = useState(false);
  return (
    <FleetModal open={group !== null} onClose={onClose} busy={busy} titleId="chat-group-members-title" title={tx(group?.name) ?? copy.groupChat.membersTitle}
      description={group ? [tx(group.branchName), copy.groupChat.membersTitle].filter(Boolean).join(" · ") : undefined} icon={<GroupIcon />}>
      {group ? <MembersPanel key={group.id} {...{ group, messages, currentUserId, isAdmin, onClose, onChanged, onGone, notify, busy, setBusy }} /> : null}
    </FleetModal>
  );
}

function MembersPanel({ group, messages, currentUserId, isAdmin, onClose, onChanged, onGone, notify, busy, setBusy }: Readonly<{
  group: CommunicationGroup; messages: Messages; currentUserId: string; isAdmin: boolean;
  onClose: () => void; onChanged: () => void; onGone: () => void; notify: (text: string) => void; busy: boolean; setBusy: (busy: boolean) => void;
}>) {
  const tx = useContentText();
  const copy = messages.communicationsPage;
  const text = copy.groupChat;
  const [members, setMembers] = useState<GroupMember[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [name, setName] = useState(group.name);
  const [confirm, confirmNode] = useConfirm();
  const manage = isAdmin && group.isMember && !group.closed;
  const people = useCandidates(group.id, adding && manage);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let current = true;
    void chatGroupMembers(group.id).then((result) => { if (current) setMembers(result.ok ? result.value : []); }, () => { if (current) setMembers([]); });
    return () => { current = false; };
  }, [group.id, version]);

  async function act(task: () => Promise<{ ok: boolean }>, done: string | null, after?: () => void) {
    setBusy(true);
    setFailed(false);
    const result = await task().catch(() => ({ ok: false }));
    setBusy(false);
    if (!result.ok) return setFailed(true);
    if (done) notify(done);
    onChanged();
    setVersion((value) => value + 1);
    after?.();
  }

  async function remove(member: GroupMember) {
    if (!(await confirm({ title: text.removeConfirmTitle.replace("{name}", personName(copy, member)), message: text.removeConfirmMessage, confirmLabel: text.remove, cancelLabel: copy.cancelCamera }))) return;
    await act(() => removeChatGroupMember(group.id, member.id), null);
  }

  async function leave() {
    if (!(await confirm({ title: text.leaveConfirmTitle, message: text.leaveConfirmMessage, confirmLabel: text.leave, cancelLabel: copy.cancelCamera }))) return;
    await act(() => leaveChatGroup(group.id), text.left, onGone);
  }

  async function close() {
    if (!(await confirm({ title: text.closeConfirmTitle, message: text.closeConfirmMessage, confirmLabel: text.closeGroup, cancelLabel: copy.cancelCamera }))) return;
    await act(() => closeChatGroup(group.id), null, onClose);
  }

  return (
    <div className="fleet-form">
      {manage ? (
        <div className="chat-group-rename">
          <label className="field">
            <span>{text.groupName}</span>
            <input className="input" value={name} maxLength={GROUP_NAME_MAX_LENGTH} onChange={(event) => setName(event.target.value)} dir="auto" disabled={busy} />
          </label>
          <button type="button" className="btn secondary" disabled={busy || !name.trim() || name.trim() === group.name} onClick={() => void act(() => renameChatGroup(group.id, name), text.renamed)}>
            <SaveIcon />{text.renameSave}
          </button>
        </div>
      ) : null}
      {members === null ? <p className="field-hint" role="status">{copy.loading}</p> : (
        <ul className="chat-forward-list chat-group-members">
          {members.map((member) => (
            <li key={member.id} className="chat-forward-contact">
              <span><strong>{member.id === currentUserId ? text.youMember : personName(copy, member)}</strong><small>{personDetail(tx, messages, member)}</small></span>
              {manage && member.id !== currentUserId ? (
                <button type="button" className="communications-icon-button is-quiet" disabled={busy} onClick={() => void remove(member)} aria-label={`${text.remove} ${personName(copy, member)}`} title={text.remove}><TrashIcon /></button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {manage && adding ? (
        <fieldset className="field">
          <legend>{text.addMembers}{chosen.length > 0 ? ` · ${text.selectedCount.replace("{count}", String(chosen.length))}` : ""}</legend>
          <PeoplePicker messages={messages} people={people} chosen={chosen} busy={busy} max={Math.max(0, GROUP_MAX_MEMBERS - (members?.length ?? 0))}
            onToggle={(id) => setChosen((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]))} />
        </fieldset>
      ) : null}
      {failed ? <p className="notice tone-danger" role="alert">{text.failed}</p> : null}
      <ModalActions>
        {manage && adding ? (
          <button type="button" className="btn primary" disabled={busy || chosen.length === 0} onClick={() => void act(() => addChatGroupMembers(group.id, chosen), null, () => { setChosen([]); setAdding(false); })}>
            <PlusIcon />{text.add}
          </button>
        ) : manage ? <button type="button" className="btn secondary" disabled={busy} onClick={() => setAdding(true)}><PlusIcon />{text.addMembers}</button> : null}
        {group.isMember && !group.closed ? <button type="button" className="btn secondary" disabled={busy} onClick={() => void leave()}>{text.leave}</button> : null}
        {manage ? <button type="button" className="btn danger" disabled={busy} onClick={() => void close()}><TrashIcon />{text.closeGroup}</button> : null}
      </ModalActions>
      {confirmNode}
    </div>
  );
}

/** Admin: a message's new text. */
export function EditMessageDialog({ message, group, messages, onClose, onSaved }: Readonly<{
  message: CommunicationMessage | null; group: boolean; messages: Messages; onClose: () => void; onSaved: (message: CommunicationMessage, body: string) => void;
}>) {
  const copy = messages.communicationsPage;
  const [busy, setBusy] = useState(false);
  return (
    <FleetModal open={message !== null} onClose={onClose} busy={busy} titleId="chat-edit-title" title={copy.groupChat.editTitle} icon={<EditIcon />}>
      {message ? <EditForm key={message.id} {...{ message, group, messages, onClose, onSaved, busy, setBusy }} /> : null}
    </FleetModal>
  );
}

function EditForm({ message, group, messages, onClose, onSaved, busy, setBusy }: Readonly<{
  message: CommunicationMessage; group: boolean; messages: Messages; onClose: () => void; onSaved: (message: CommunicationMessage, body: string) => void; busy: boolean; setBusy: (busy: boolean) => void;
}>) {
  const copy = messages.communicationsPage;
  const [body, setBody] = useState(message.body);
  const [failed, setFailed] = useState(false);
  async function save() {
    const text = body.trim();
    if (busy || !text) return;
    setBusy(true);
    setFailed(false);
    const result = await nowOrLater({ action: "chat.edit", args: [group, message.id, text], entityId: message.id, label: text }, () => editChatMessage(group, message.id, text)).catch(() => null);
    setBusy(false);
    if (result?.ok) onSaved(message, text);
    else setFailed(true);
  }
  return (
    <div className="fleet-form">
      <label className="field">
        <span className="sr-only">{copy.composerLabel}</span>
        <textarea className="input" rows={4} dir="auto" value={body} maxLength={MESSAGE_MAX_LENGTH} onChange={(event) => setBody(event.target.value)} autoFocus />
      </label>
      {failed ? <p className="notice tone-danger" role="alert">{copy.groupChat.moderationFailed}</p> : null}
      <ModalActions>
        <button type="button" className="btn primary" disabled={busy || !body.trim() || body.trim() === message.body} aria-busy={busy || undefined} onClick={() => void save()}><SaveIcon />{copy.groupChat.editSave}</button>
        <button type="button" className="btn secondary" disabled={busy} onClick={onClose}><CancelIcon />{copy.cancelCamera}</button>
      </ModalActions>
    </div>
  );
}
