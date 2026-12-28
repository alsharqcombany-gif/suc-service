import type { ReactNode } from "react";
import { fill } from "@/components/fleet/format";
import { tourSentences, tourTextParts } from "@/features/tour/model";
import type { TourText } from "@/i18n/messages/tour";
import type { Messages } from "@/i18n/types";

/** The words, with the app's own labels standing out as they do on the buttons. */
function Words({ text, messages }: Readonly<{ text: string; messages: Messages }>): ReactNode {
  return tourTextParts(text, messages).map((part, index) => (part.label ? <strong className="tour-label" key={index}>{part.text}</strong> : part.text));
}

/** Each sentence on a line of its own. */
function Sentences({ text, messages }: Readonly<{ text: string; messages: Messages }>) {
  return tourSentences(text).map((sentence) => <span className="tour-sentence" key={sentence}><Words text={sentence} messages={messages} />{" "}</span>);
}

/** The very first title, with the person's name kept apart from the words around it: it may be written in the other direction. */
export const greetingOf = (greeting: string, name: string | null) => (name ? fill(greeting, { name: `\u2068${name}\u2069` }) : null);

/** What the card of one step says; `title` in place of the step's own. */
export function TourWords({ id, lines: [ownTitle, text, ...actions], title, messages }: Readonly<{ id: string; lines: TourText; title: string | null; messages: Messages }>) {
  return (
    <div className="tour-words" aria-live="polite">
      <h2 id={`${id}-title`}>{title ?? <Words text={ownTitle} messages={messages} />}</h2>
      <div id={`${id}-text`}>
        <p><Sentences text={text} messages={messages} /></p>
        {actions.length > 0 ? <ol>{actions.map((action) => <li key={action}><span><Sentences text={action} messages={messages} /></span></li>)}</ol> : null}
      </div>
    </div>
  );
}
