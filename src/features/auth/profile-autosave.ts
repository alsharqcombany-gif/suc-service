import type { ProfileError, ProfileField } from "./profile";

/** How long after the last key a value is saved without leaving the field. */
export const TYPING_MS = 900;

export type FieldNote = "saving" | "saved" | ProfileError;
export type AutosaveState = Readonly<{
  notes: Readonly<Partial<Record<ProfileField, FieldNote>>>;
  /** Something typed is not stored yet: waiting, on its way, or refused. */
  unsaved: boolean;
}>;

type Options = Readonly<{
  saved: Readonly<Record<ProfileField, string>>;
  check: (field: ProfileField, value: string) => ProfileError | null;
  send: (field: ProfileField, value: string) => Promise<ProfileError | null>;
}>;

/**
 * Saves the details of a profile one by one as they change (user decision 2026-12-26: no Save button): a pause in the
 * typing or leaving the field saves it. One save runs at a time, in order, and always with the latest value. A value
 * that cannot be accepted is never sent; its reason shows once the person leaves the field, not while still typing.
 */
export class ProfileAutosave {
  private readonly saved: Record<ProfileField, string>;
  private readonly waiting = new Map<ProfileField, string>();
  /** Waiting values whose typing ended. */
  private readonly due = new Set<ProfileField>();
  private sending: { field: ProfileField; value: string } | null = null;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private notes: Partial<Record<ProfileField, FieldNote>> = {};
  private state: AutosaveState = { notes: {}, unsaved: false };
  private readonly listeners = new Set<() => void>();
  /** At least one detail was stored. */
  savedAny = false;

  constructor(private readonly options: Options) {
    this.saved = { ...options.saved };
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly snapshot = () => this.state;

  change(field: ProfileField, value: string) {
    this.due.delete(field);
    // While this detail is on its way, what will be stored is not known yet: the value waits for the answer.
    const sending = this.sending?.field === field;
    if (!sending && value.trim() === this.saved[field].trim()) this.waiting.delete(field);
    else this.waiting.set(field, value);
    if (!sending) this.note(field, undefined);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(false), TYPING_MS);
    this.publish();
  }

  /** Saves what is waiting now (a field was left, a choice made, the page is closing). True when nothing is left unsaved. */
  flush(): Promise<boolean> {
    return this.run(true);
  }

  private async run(reveal: boolean): Promise<boolean> {
    clearTimeout(this.timer);
    for (const [field, value] of this.waiting) {
      const refused = this.options.check(field, value);
      if (!refused) this.due.add(field);
      else if (reveal) this.note(field, refused);
    }
    this.publish();
    this.running ??= this.drain();
    await this.running;
    return this.waiting.size === 0;
  }

  private async drain() {
    // `running` is set before the first step, and cleared with the last one.
    await Promise.resolve();
    for (let field = first(this.due); field !== undefined; field = first(this.due)) {
      this.due.delete(field);
      const value = this.waiting.get(field);
      if (value === undefined) continue;
      this.sending = { field, value };
      this.note(field, "saving");
      this.publish();
      const refused = await this.options.send(field, value).catch(() => "failed" as const);
      this.sending = null;
      if (!refused) {
        this.saved[field] = value;
        this.savedAny = true;
      }
      const latest = this.waiting.get(field);
      if (latest === value && !refused) this.waiting.delete(field);
      this.note(field, latest === value ? refused ?? "saved" : undefined);
      this.publish();
    }
    this.running = null;
  }

  private note(field: ProfileField, note: FieldNote | undefined) {
    this.notes = { ...this.notes, [field]: note };
  }

  private publish() {
    this.state = { notes: this.notes, unsaved: this.waiting.size > 0 || this.sending !== null };
    this.listeners.forEach((listener) => listener());
  }
}

const first = <T,>(set: ReadonlySet<T>): T | undefined => set.values().next().value;
