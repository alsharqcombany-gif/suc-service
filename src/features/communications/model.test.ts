import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLE_KEYS } from "../../lib/roles";
import {
  communicationPairAllowed, eligibleContacts, isAttachmentKind, isCommunicationContactRole, isContactId, matchesContactSearch, parseCaption, parseForwardTargets, parseMessageBody, MESSAGE_MAX_LENGTH, addMessages, markReadUpTo, hideDeletedQuotes, matchesGroupSearch, parseGroupName, isGroupEvent, openingContacts, type CommunicationContact, type CommunicationMessage,
} from "./model";

const account = (role: "admin" | "followup" | "supervisor" | "worker" | "driver" | "carwash" | "applications" | "developer", branchId: string | null = null, branchName: string | null = null) => ({ role, branchId, branchName });

test("every role may be contacted, Worker and Driver included (2026-12-17)", () => {
  const allowed = ROLE_KEYS.filter((role) => isCommunicationContactRole(role));
  assert.deepEqual(allowed, [...ROLE_KEYS]);
  assert.equal(isCommunicationContactRole("worker"), true);
  assert.equal(isCommunicationContactRole("driver"), true);
  assert.equal(isCommunicationContactRole("Worker"), false);
  assert.equal(isCommunicationContactRole("manager"), false);
  assert.equal(isCommunicationContactRole(null), false);
});

test("drops ineligible rows even if a source returns them", () => {
  const rows = [{ role: "followup" }, { role: "worker" }, { role: "Driver" }, { role: "supervisor" }, { role: undefined }, { role: "owner" }];
  assert.deepEqual(eligibleContacts(rows).map((row) => row.role), ["followup", "worker", "supervisor"]);
});

test("Car Wash and Workers in both Sakaka branches can communicate in either direction", () => {
  const carwash = account("carwash", "wash-anchor", "Sakaka Main");
  const sakakaWorkerA = account("worker", "sakaka-a", "Sakaka North");
  const sakakaWorkerB = account("worker", "sakaka-b", "فرع سكاكا الجنوب");
  for (const worker of [sakakaWorkerA, sakakaWorkerB]) {
    assert.equal(communicationPairAllowed(carwash, worker), true, "Car Wash can contact every Sakaka Worker");
    assert.equal(communicationPairAllowed(worker, carwash), true, "every Sakaka Worker can contact Car Wash");
  }
});

test("Workers outside Sakaka cannot read or start a Car Wash conversation", () => {
  const carwash = account("carwash", "wash-anchor", "Sakaka Main");
  const outsideWorker = account("worker", "outside", "Tabuk");
  const outsideCarwash = account("carwash", "outside-wash", "Tabuk");
  const sakakaWorker = account("worker", "sakaka-a", "Sakaka North");
  assert.equal(communicationPairAllowed(outsideWorker, carwash), false);
  assert.equal(communicationPairAllowed(carwash, outsideWorker), false);
  assert.equal(communicationPairAllowed(outsideCarwash, sakakaWorker), false);
  assert.equal(communicationPairAllowed(sakakaWorker, outsideCarwash), false);
});

test("existing Driver, Supervisor, Admin, and Developer communication rules remain", () => {
  const worker = account("worker", "sakaka-a", "Sakaka North");
  const sameBranchDriver = account("driver", "sakaka-a", "Sakaka North");
  const otherBranchDriver = account("driver", "sakaka-b", "Sakaka South");
  const sameBranchSupervisor = account("supervisor", "sakaka-a", "Sakaka North");
  const otherBranchSupervisor = account("supervisor", "sakaka-b", "Sakaka South");
  const admin = account("admin");
  const developer = account("developer");

  assert.equal(communicationPairAllowed(worker, sameBranchDriver), true);
  assert.equal(communicationPairAllowed(sameBranchDriver, worker), true);
  assert.equal(communicationPairAllowed(worker, otherBranchDriver), false);
  assert.equal(communicationPairAllowed(worker, sameBranchSupervisor), true);
  assert.equal(communicationPairAllowed(sameBranchSupervisor, worker), true);
  assert.equal(communicationPairAllowed(sameBranchSupervisor, otherBranchSupervisor), false);
  for (const role of ["worker", "driver", "supervisor", "carwash", "followup"] as const) {
    const colleague = account(role, "other", role === "carwash" ? "Riyadh" : null);
    assert.equal(communicationPairAllowed(admin, colleague), true, `Admin can contact ${role}`);
    assert.equal(communicationPairAllowed(colleague, admin), true, `${role} can contact Admin`);
  }
  assert.equal(communicationPairAllowed(developer, admin), true);
  assert.equal(communicationPairAllowed(admin, developer), true);
  assert.equal(communicationPairAllowed(developer, worker), false);
  assert.equal(communicationPairAllowed(worker, developer), false);
  assert.equal(communicationPairAllowed(account("followup"), account("supervisor")), true);
});

test("Follow-up reaches Workers of every branch, still not Drivers or Car Wash (2026-12-22)", () => {
  const followup = account("followup");
  for (const branch of ["sakaka-a", "riyadh", null]) {
    const worker = account("worker", branch, branch === "sakaka-a" ? "Sakaka North" : "Riyadh");
    assert.equal(communicationPairAllowed(followup, worker), true);
    assert.equal(communicationPairAllowed(worker, followup), true);
  }
  assert.equal(communicationPairAllowed(followup, account("driver", "riyadh")), false);
  assert.equal(communicationPairAllowed(account("driver", "riyadh"), followup), false);
  assert.equal(communicationPairAllowed(followup, account("carwash", "sakaka-a", "Sakaka North")), false);
  assert.equal(communicationPairAllowed(account("carwash", "sakaka-a", "Sakaka North"), followup), false);
});

test("validates contact ids", () => {
  assert.equal(isContactId("4f6c1e1a-1c2b-4c3d-8e9f-0a1b2c3d4e5f"), true);
  assert.equal(isContactId("4f6c1e1a"), false);
  assert.equal(isContactId(42), false);
});

test("trims messages and rejects empty or oversized ones", () => {
  assert.equal(parseMessageBody("  مرحبا  "), "مرحبا");
  assert.equal(parseMessageBody("   "), null);
  assert.equal(parseMessageBody(undefined), null);
  assert.equal(parseMessageBody("x".repeat(MESSAGE_MAX_LENGTH)), "x".repeat(MESSAGE_MAX_LENGTH));
  assert.equal(parseMessageBody("x".repeat(MESSAGE_MAX_LENGTH + 1)), null);
});

test("searches by name, username, and role label", () => {
  const contact = { name: "Sara Ahmed", username: "emp1002" };
  assert.equal(matchesContactSearch(contact, "قسم المتابعة", "sara"), true);
  assert.equal(matchesContactSearch(contact, "قسم المتابعة", "EMP1002"), true);
  assert.equal(matchesContactSearch(contact, "قسم المتابعة", "المتابعة"), true);
  assert.equal(matchesContactSearch(contact, "قسم المتابعة", "  "), true);
  assert.equal(matchesContactSearch({ name: null, username: null }, "مشرف الصيانة", "sara"), false);
});

test("an attachment's caption is optional, trimmed, and limited like a message", () => {
  assert.equal(parseCaption(null), "");
  assert.equal(parseCaption(undefined), "");
  assert.equal(parseCaption("   "), "");
  assert.equal(parseCaption("  صورة العطل  "), "صورة العطل");
  assert.equal(parseCaption("a".repeat(MESSAGE_MAX_LENGTH)), "a".repeat(MESSAGE_MAX_LENGTH));
  assert.equal(parseCaption("a".repeat(MESSAGE_MAX_LENGTH + 1)), null);
  assert.equal(parseCaption(42), null);
});

test("only image and voice attachments are recognized", () => {
  assert.equal(isAttachmentKind("image"), true);
  assert.equal(isAttachmentKind("voice"), true);
  assert.equal(isAttachmentKind("video"), false);
  assert.equal(isAttachmentKind(null), false);
});

test("line breaks inside a message are kept, whatever the browser sends", () => {
  assert.equal(parseMessageBody("\n first\r\nsecond\n\nthird \n"), "first\nsecond\n\nthird");
  assert.equal(parseCaption("a\r\nb"), "a\nb");
});

test("forward targets: one to five different contacts", () => {
  const id = (n: number) => `4f6c1e1a-1c2b-4c3d-8e9f-0a1b2c3d4e5${n}`;
  assert.deepEqual(parseForwardTargets([id(1), id(2), id(1)]), [id(1), id(2)]);
  assert.equal(parseForwardTargets([1, 2, 3, 4, 5, 6].map(id)), null);
  assert.equal(parseForwardTargets([]), null);
  assert.equal(parseForwardTargets([id(1), "x"]), null);
  assert.equal(parseForwardTargets(id(1)), null);
});

test("new messages join the thread in order, once; ticks follow the time read", () => {
  const message = (id: string, minute: number, senderId = "me") => ({ id, senderId, createdAt: `2026-12-21T10:0${minute}:00.000Z`, read: false }) as CommunicationMessage;
  const thread = [message("a", 1), message("c", 3)];
  assert.equal(addMessages(thread, [message("a", 1)]), thread, "nothing new: the same thread, no render");
  assert.deepEqual(addMessages(thread, [message("b", 2, "you"), message("a", 1)]).map((entry) => entry.id), ["a", "b", "c"]);
  const read = markReadUpTo([message("a", 1), message("b", 2, "you"), message("c", 3)], "me", "2026-12-21T10:02:30.000Z");
  assert.deepEqual(read.map((entry) => entry.read), [true, false, false]);
  assert.equal(markReadUpTo(read, "me", "2026-12-21T10:02:30.000Z"), read);
  assert.equal(markReadUpTo(thread, "me", null), thread);
});

test("the Applications Department reaches Drivers of every branch, Admin and Follow-up only (2026-12-22)", () => {
  const apps = account("applications", "hq", "Riyadh");
  const allowed = [account("driver", "tabuk", "Tabuk"), account("driver", "sakaka", "Sakaka North"), account("admin", null, null), account("followup", "hq", "Riyadh")];
  const refused = [account("worker", "hq", "Riyadh"), account("supervisor", "hq", "Riyadh"), account("carwash", "sakaka", "Sakaka North"), account("developer", null, null), account("applications", "hq", "Riyadh")];
  for (const other of allowed) {
    assert.equal(communicationPairAllowed(apps, other), true, other.role);
    assert.equal(communicationPairAllowed(other, apps), true, `${other.role} → applications`);
  }
  for (const other of refused) {
    assert.equal(communicationPairAllowed(apps, other), false, other.role);
    assert.equal(communicationPairAllowed(other, apps), false, `${other.role} → applications`);
  }
  // Follow-up still does not reach Drivers.
  assert.equal(communicationPairAllowed(account("followup", "hq", "Riyadh"), account("driver", "hq", "Riyadh")), false);
});

test("edited and deleted messages replace the shown ones; quotes of deleted ones are emptied (2026-12-22)", () => {
  const base = { senderId: "you", read: false, edited: false, deleted: false, event: null, eventTarget: null, forwarded: false, replyTo: null } as const;
  const shown: CommunicationMessage[] = [
    { ...base, id: "a", body: "first", createdAt: "2026-12-22T10:00:00.000Z", attachment: { kind: "image", url: "https://signed/a" } },
    { ...base, id: "b", body: "reply", createdAt: "2026-12-22T10:01:00.000Z", attachment: null, replyTo: { id: "a", senderId: "you", body: "first", kind: "image" } },
  ];
  const edited = addMessages(shown, [{ ...shown[1], body: "changed", edited: true }]);
  assert.equal(edited[1].body, "changed");
  assert.equal(edited[1].edited, true);
  assert.equal(edited.length, 2);
  assert.equal(addMessages(shown, [{ ...shown[0], attachment: { kind: "image", url: "https://signed/new" } }]), shown, "same content: the same thread");
  const kept = addMessages(shown, [{ ...shown[0], body: "first!", edited: true, attachment: { kind: "image", url: "https://signed/new" } }]);
  assert.equal(kept[0].attachment?.url, "https://signed/a", "the link in use stays");
  const deleted = hideDeletedQuotes(addMessages(shown, [{ ...shown[0], body: "", deleted: true, attachment: null }]));
  assert.equal(deleted[0].deleted, true);
  assert.equal(deleted[0].attachment, null);
  assert.deepEqual(deleted[1].replyTo, { id: "a", senderId: "you", body: "", kind: null });
  assert.equal(hideDeletedQuotes(deleted), deleted, "nothing more to hide: the same thread");
});

test("groups: names, search and events", () => {
  assert.equal(parseGroupName("  فريق   الرياض "), "فريق الرياض");
  assert.equal(parseGroupName("   "), null);
  assert.equal(parseGroupName("x".repeat(81)), null);
  assert.equal(parseGroupName(5), null);
  assert.equal(matchesGroupSearch({ name: "Night shift", branchName: "Sakaka 1" }, "sakaka"), true);
  assert.equal(matchesGroupSearch({ name: "Night shift", branchName: null }, "day"), false);
  assert.equal(isGroupEvent("auto_removed"), true);
  assert.equal(isGroupEvent("typing"), false);
});

test("pinned chats come first, the latest pinned on top; the rest keep their order (2026-12-22)", async () => {
  const { pinnedFirst } = await import("./model");
  const pins = new Map([["c", "2026-12-22T10:00:00Z"], ["a", "2026-12-22T12:00:00Z"]]);
  assert.deepEqual(pinnedFirst(["a", "b", "c", "d"], (id) => id, pins), ["a", "c", "b", "d"]);
  assert.deepEqual(pinnedFirst(["b", "d"], (id) => id, new Map()), ["b", "d"]);
});

const person = (id: string, more: Partial<CommunicationContact> = {}): CommunicationContact => ({
  id, name: id, username: null, avatarUrl: null, role: "worker", branchId: null, branchName: null, lastMessage: null, lastMessageAt: null,
  lastMessageMine: false, lastMessageKind: null, unreadCount: 0, lastMessageDeleted: false, archived: false, ...more,
});

test("the page opens with every conversation, the kept people and the first others, in order", () => {
  const list = [
    person("talk", { lastMessageAt: "2026-12-23T10:00:00Z" }), person("a"), person("b"), person("c", { role: "driver", branchId: "x", branchName: "Tabuk" }),
    person("kept"), person("old", { lastMessageAt: "2026-12-01T10:00:00Z", archived: true }),
  ];
  const opening = openingContacts(list, new Set(["kept"]), 2);
  assert.deepEqual(opening.contacts.map((contact) => contact.id), ["talk", "a", "b", "kept", "old"]);
  // The filters still offer what only the people left out have.
  assert.deepEqual(opening.directory, { total: 6, roles: ["worker", "driver"], branches: [{ id: "x", name: "Tabuk" }], unbranched: true });
});

test("a short list is sent whole", () => {
  const list = [person("a"), person("b")];
  assert.deepEqual(openingContacts(list, new Set(), 2), { contacts: list, directory: null });
});
