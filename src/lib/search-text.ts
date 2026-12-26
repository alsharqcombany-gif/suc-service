/** Text as compared by a list's search field: case, accents, and the Arabic spellings people mix (أ إ آ ا, ة ه, ى ي) do not matter. */
export function foldSearchText(value: string): string {
  return value.normalize("NFD").replace(/\p{Mn}/gu, "").replace(/ة/g, "ه").replace(/ى/g, "ي").toLocaleLowerCase().trim();
}
