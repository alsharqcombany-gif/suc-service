import type { TermsMessages } from "@/i18n/types";

export const terms: TermsMessages = {
  gate: {
    title: "Welcome to SUC Services",
    lines: [
      "We are glad to have you with us, and we wish you an easy and pleasant time working in the system.",
      "To improve our services, organise the work and protect everyone's rights, we have updated the terms and conditions for using the system.",
      "Please read the new terms and conditions and agree to them, so you can go on using the system and all of its services.",
    ],
    noteLabel: "Important:",
    note: "Every account must agree to the new terms and conditions. You cannot go on using the system before you do.",
    read: "Read the full terms and conditions",
    agree: "I agree to the terms and conditions",
    saving: "Saving your agreement…",
    failed: "Your agreement was not saved. Check your internet connection, then press the button again.",
    changed: "There are newer terms. The page will open again.",
    signOut: "Sign out",
    signOutFailed: "You were not signed out. Check your internet connection, then press the button again.",
  },
  notice: {
    title: "Action required: agree to the new terms and conditions",
    text: "The terms and conditions of SUC Services have been updated. Please sign in, read the new terms and agree to them to go on using the system.",
  },
  approvals: {
    title: "Terms agreements",
    description: "Who has agreed to the terms and conditions, and who has not yet. Current version: {version}",
    stats: { total: "All accounts", agreed: "Agreed", waiting: "Not agreed", percent: "Completed" },
    off: "Nobody is asked to agree yet. The window is shown to no account.",
    trial: "{count} accounts are asked to agree now, not everyone.",
    done: "Every account has agreed.",
    left: "Not counted, because they cannot use the system: {closed} suspended or deleted, {noRole} without a role.",
    tabs: { agreed: "Agreed", waiting: "Not agreed" },
    listTitle: "Accounts",
    columns: { name: "Account name", username: "Username", role: "Role", branch: "Branch", acceptedAt: "Agreed at", version: "Version", state: "Status", seenAt: "Last seen" },
    notAgreed: "Not agreed",
    noBranch: "No branch",
    never: "Never signed in",
    noneAgreed: "Nobody has agreed yet.",
    error: "The agreements could not be loaded. Refresh the page in a moment.",
  },
};
