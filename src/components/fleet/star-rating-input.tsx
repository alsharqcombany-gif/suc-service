"use client";

/**
 * 1–`max` star picker (radio group, 5 by default). Used by workshop ratings
 * (1–5) and Follow-up's task rating (1–10). With `clearable`, choosing the
 * selected star again clears it.
 */
export function StarRatingInput({ value, onChange, labelledBy, starLabel, max = 5, clearable = false, disabled = false }: Readonly<{
  value: number | null;
  onChange: (value: number | null) => void;
  labelledBy: string;
  starLabel: (value: number) => string;
  max?: number;
  clearable?: boolean;
  disabled?: boolean;
}>) {
  return (
    <div className="fleet-stars" role="radiogroup" aria-labelledby={labelledBy}>
      {Array.from({ length: max }, (_, index) => index + 1).map((star) => {
        const selected = (value ?? 0) >= star;
        return (
          <button
            key={star}
            type="button"
            role="radio"
            aria-checked={value === star}
            aria-label={starLabel(star)}
            className={selected ? "is-selected" : undefined}
            disabled={disabled}
            onClick={() => onChange(clearable && value === star ? null : star)}
          >{selected ? "★" : "☆"}</button>
        );
      })}
    </div>
  );
}
