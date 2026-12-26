"use client";

import type { Messages } from "@/i18n/types";
import { PermissionHelp } from "./permission-help";
import type { VoiceRecorderProblem } from "./use-voice-recorder";

/** Why recording did not start, and what to do: pressing the microphone again asks the browser again. */
export function VoiceProblem({ messages, problem, unsupported, className }: Readonly<{ messages: Messages; problem: VoiceRecorderProblem; unsupported: string; className: string }>) {
  return (
    <div className={className} role="status">
      {problem === "unsupported" ? unsupported : problem === "unavailable" ? messages.permissionHelp.noMicrophone : <PermissionHelp messages={messages} permission="microphone" refusal={problem} />}
    </div>
  );
}
