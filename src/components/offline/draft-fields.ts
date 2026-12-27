/** Reading a form's named fields into a draft and writing them back (`FormDraft`). */

export type DraftFields = Readonly<Record<string, readonly string[]>>;

const isFile = (value: unknown): value is Blob => value instanceof Blob;
export const hasFiles = (value: unknown): boolean => isFile(value) || (Array.isArray(value) && value.length > 0 && value.every(isFile));

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [value]);
/** The same files, by identity: a photo is never changed in place. */
export function sameFiles(one: Readonly<Record<string, unknown>>, other: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(one);
  return keys.length === Object.keys(other).length && keys.every((key) => {
    const [mine, theirs] = [listOf(one[key]), listOf(other[key])];
    return mine.length === theirs.length && mine.every((file, index) => file === theirs[index]);
  });
}

export function fieldsOf(form: HTMLFormElement): DraftFields {
  const fields: Record<string, string[]> = {};
  for (const [name, value] of new FormData(form).entries()) if (typeof value === "string") (fields[name] ??= []).push(value);
  return fields;
}

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function write(field: Field, values: readonly string[]) {
  if (field instanceof HTMLInputElement && (field.type === "radio" || field.type === "checkbox")) {
    if (field.checked !== values.includes(field.value)) field.click();
    return;
  }
  const value = values[0] ?? "";
  if (field.value === value) return;
  if (field instanceof HTMLSelectElement && ![...field.options].some((option) => option.value === value)) return;
  // Through the element's own setter, so that React hears of it like of a typed letter.
  const prototype = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

/** Fields that appear because of others (a task type's readings) are written as soon as they are there. */
export function applyFields(form: HTMLFormElement, fields: DraftFields, passes = 8) {
  const done = new Set<Element>();
  const pass = (left: number) => {
    for (const field of form.querySelectorAll<Field>("input[name], select[name], textarea[name]")) {
      if (done.has(field) || !(field.name in fields) || ["hidden", "file"].includes(field.type)) continue;
      done.add(field);
      write(field, fields[field.name]);
    }
    if (left > 0 && form.isConnected) window.requestAnimationFrame(() => pass(left - 1));
  };
  window.requestAnimationFrame(() => pass(passes));
}
