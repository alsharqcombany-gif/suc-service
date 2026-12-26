/** The flag of a country (ISO code). An image, because Windows shows flag emoji as two letters. */
export function CountryFlag({ code }: Readonly<{ code: string }>) {
  // eslint-disable-next-line @next/next/no-img-element -- a tiny static SVG; image optimization does not apply
  return <img className="country-flag" src={`/flags/${code}.svg`} alt="" width={24} height={16} loading="lazy" />;
}
