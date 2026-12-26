"use client";

import { fill } from "@/components/fleet/format";
import { currentPlatform } from "@/features/device-access/browser";
import type { DevicePermission, Refusal } from "@/features/device-access/model";
import type { Messages } from "@/i18n/types";

/**
 * What to do after the browser refused Location, the Camera or the Microphone. A closed question is simply
 * asked again; a blocked one shows the steps for this device (the installed app has no address bar).
 * Rendered only after a refusal, so always in the browser.
 */
export function PermissionHelp({ messages, permission, refusal }: Readonly<{ messages: Messages; permission: DevicePermission; refusal: Refusal }>) {
  const copy = messages.permissionHelp;
  const values = { permission: copy.names[permission], site: window.location.host };
  if (refusal === "ask") return <p className="permission-help">{fill(copy.ask, values)}</p>;
  return (
    <div className="permission-help">
      {refusal === "blocked" ? (
        <>
          <p>{fill(copy.blocked, values)}</p>
          <ol>{copy.steps[currentPlatform()].map((step) => <li key={step}>{fill(step, values)}</li>)}</ol>
        </>
      ) : null}
      <p className="hint">{fill(refusal === "blocked" ? copy.stillBlocked : copy.device, values)}</p>
    </div>
  );
}
