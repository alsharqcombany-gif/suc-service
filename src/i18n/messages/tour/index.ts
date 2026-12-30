import type { TourStepId } from "@/features/tour/steps";
import type { Locale } from "@/i18n/config";

/** Title, what it is for, then what to do, one action each. `{path.to.label}` is one of the app's own labels. */
export type TourText = readonly [title: string, text: string, ...actions: string[]];

/** Besides the steps: the registered number that cannot be changed, and a details form that cannot be sent. */
export type TourMessages = Readonly<{
  steps: Readonly<Record<TourStepId | "phoneFixed" | "refused" | "blocked", TourText>>;
  /** The very first title, with the person's own `{name}`; without a name, that of the step. */
  greeting: string;
  progress: string;
  start: string;
  next: string;
  back: string;
  finish: string;
  close: string;
  /** Ends the first-time tour before its last step. */
  skip: string;
  /** The example task and trip: their name, and what a person would have written in them. */
  practice: Readonly<Record<"badge" | "name" | "notes" | "urgent" | "faultType" | "fault" | "from" | "to", string>>;
  /** Under a step where the person presses the lit button itself. */
  press: string;
  wait: string;
}>;

const loaders: Readonly<Record<Locale, () => Promise<TourMessages>>> = {
  ar: () => import("./ar").then(({ tour }) => tour),
  en: () => import("./en").then(({ tour }) => tour),
  hi: () => import("./hi").then(({ tour }) => tour),
  ur: () => import("./ur").then(({ tour }) => tour),
};

/** Apart from the other dictionaries: these words load only while a tour runs. */
export function loadTourMessages(locale: Locale): Promise<TourMessages> {
  return loaders[locale]();
}
