import "server-only";
import { withdrawWorkAppeal } from "@/features/appeals/actions";
import { assignCardDriver, assignTask } from "@/features/assignments/actions";
import { deleteChatMessage, editChatMessage, setChatArchived, setChatPinned } from "@/features/communications/group-actions";
import { requestCardUpdateAction } from "@/features/monitor/actions";
import { announce } from "@/features/notifications/announcement-actions";
import { toggleSavedItem } from "@/features/saved/actions";
import { changeSupportTicket } from "@/features/support/actions";
import { saveLastService } from "@/features/vehicle-service/actions";
import { changeWorkshopActive, saveWorkshop, saveWorkshopRating } from "@/features/workshops/actions";
import type { LaterAction } from "./later";

/**
 * The page's own actions, for a change that waited on a device (`page.save`). Each checks by itself who is signed in,
 * what they may do now, and every argument, exactly as when its button is pressed.
 */
type Action = (...args: unknown[]) => Promise<{ ok: true } | { ok: false; error: string }>;

export const LATER_HANDLERS: Readonly<Record<LaterAction, Action>> = {
  "tasks.assign": (input) => assignTask(input as Record<string, unknown>),
  "tasks.assignDriver": (input) => assignCardDriver(input as Record<string, unknown>),
  "workshops.save": saveWorkshop,
  "workshops.active": changeWorkshopActive,
  "workshops.rate": saveWorkshopRating,
  "cards.requestUpdate": requestCardUpdateAction,
  "service.last": saveLastService,
  "appeals.withdraw": withdrawWorkAppeal,
  "saved.toggle": toggleSavedItem,
  "support.change": changeSupportTicket,
  "chat.edit": editChatMessage,
  "chat.delete": deleteChatMessage,
  "chat.pin": setChatPinned,
  "chat.archive": setChatArchived,
  "announcements.send": announce,
};
