import { unstable_rethrow } from "next/navigation";

const RESET_WITHIN_MS = 1_000;

/**
 * For `useActionState`: a server action whose call fails (no connection) would replace the whole page with the error
 * screen, and what was typed with it. Here the form stays as it was filled in and shows `lost`.
 */
export function keepForm<S>(action: (previous: S, form: FormData) => Promise<S>, lost: (form: FormData) => S): (previous: S, form: FormData) => Promise<S> {
  return async (previous, form) => {
    try {
      return await action(previous, form);
    } catch (error) {
      // A redirect is not a failure.
      unstable_rethrow(error);
      // React empties a form when its action ends; not this time.
      const keep = (event: Event) => event.preventDefault();
      window.addEventListener("reset", keep, true);
      window.setTimeout(() => window.removeEventListener("reset", keep, true), RESET_WITHIN_MS);
      return lost(form);
    }
  };
}
