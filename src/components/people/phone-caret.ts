import type { FocusEvent, SyntheticEvent } from "react";
import { caretAfterDialCode } from "@/lib/phone";

function moveCaret(input: HTMLInputElement) {
  const caret = caretAfterDialCode(input.value, input.selectionStart, input.selectionEnd);
  if (caret !== null) input.setSelectionRange(caret, caret);
}

/** For every phone field: the caret never stands before the country code, however the field is entered. */
export const phoneCaret = {
  // The browser places the caret only after the focus event.
  onFocus: (event: FocusEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    requestAnimationFrame(() => { if (document.activeElement === input) moveCaret(input); });
  },
  onSelect: (event: SyntheticEvent<HTMLInputElement>) => moveCaret(event.currentTarget),
};
