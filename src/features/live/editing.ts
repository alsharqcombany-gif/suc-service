/**
 * Which forms are being filled in (user report 2026-12-26: a page refreshed by itself while a new record was being
 * added). A form counts from the last touch, wherever the focus went since: a chosen photo, a pressed button and a
 * closed phone keyboard all leave the field without finishing the form.
 *
 * Plain logic with the clock passed in, so it can be tested; `page-idle.ts` feeds it from the page.
 */

/** A form left half filled stops holding the page's updates after this long. */
export const TOUCHED_MS = 15 * 60_000;
/** After sending: the save itself, its uploads, and reading a refusal. */
export const SENT_MS = 60_000;

/** `value`: the text of a box standing alone. */
export type Held = Readonly<{ isConnected: boolean; value?: unknown }>;

export class FormsInHand<T extends Held = Held> {
  private readonly until = new Map<T, number>();

  touched(form: T, now: number) {
    this.until.set(form, now + TOUCHED_MS);
  }

  sent(form: T, now: number) {
    this.until.set(form, now + SENT_MS);
  }

  cleared(form: T) {
    this.until.delete(form);
  }

  /** Whether any form still on the page is in hand; closed, expired and emptied (sent) ones are forgotten. */
  any(now: number): boolean {
    for (const [form, until] of this.until) if (!form.isConnected || until <= now || form.value === "") this.until.delete(form);
    return this.until.size > 0;
  }
}
