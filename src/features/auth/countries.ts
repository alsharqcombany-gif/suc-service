import type { Locale } from "../../i18n/config";

/**
 * Countries a nationality is chosen from (user request 2026-12-26): the UN members plus Palestine, the Vatican, Kosovo
 * and Taiwan. The profile stores the ISO 3166-1 code; each code has its flag in `public/flags`.
 */
export const COUNTRY_CODES: readonly string[] = (
  "AF AL DZ AD AO AG AR AM AU AT AZ BS BH BD BB BY BE BZ BJ BT BO BA BW BR BN BG BF BI CV KH CM CA CF TD CL CN CO KM CG CD " +
  "CR CI HR CU CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FJ FI FR GA GM GE DE GH GR GD GT GN GW GY HT HN HU IS IN ID IR IQ " +
  "IE IL IT JM JP JO KZ KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MG MW MY MV ML MT MH MR MU MX FM MD MC MN ME MA MZ MM " +
  "NA NR NP NL NZ NI NE NG MK NO OM PK PW PA PG PY PE PH PL PT QA RO RU RW KN LC VC WS SM ST SA SN RS SC SL SG SK SI SB SO " +
  "ZA SS ES LK SD SR SE CH SY TJ TZ TH TL TG TO TT TN TR TM TV UG UA AE GB US UY UZ VU VE VN YE ZM ZW PS VA XK TW"
).split(" ");

const KNOWN = new Set(COUNTRY_CODES);

export function isCountryCode(value: string): boolean {
  return KNOWN.has(value);
}

export type Country = Readonly<{ id: string; label: string }>;

/** The name of a saved nationality in this language; text typed before the list existed is returned as it is. */
export function nationalityLabel(value: string, locale: Locale): string {
  if (!isCountryCode(value)) return value;
  // The short name is the usual one here: "فلسطين", not "الأراضي الفلسطينية".
  return new Intl.DisplayNames([locale], { type: "region", style: value === "PS" ? "short" : "long" }).of(value) ?? value;
}

/**
 * Every country by name, Saudi Arabia first. Built on the server and handed to the form: a browser may name or
 * sort a country differently, and the two would then not match.
 */
export function countryChoices(locale: Locale): Country[] {
  const { compare } = new Intl.Collator(locale);
  return COUNTRY_CODES
    .map((id) => ({ id, label: nationalityLabel(id, locale) }))
    .sort((a, b) => Number(b.id === "SA") - Number(a.id === "SA") || compare(a.label, b.label));
}
