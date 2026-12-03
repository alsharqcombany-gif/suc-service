"use client";

import { useState, type InputHTMLAttributes } from "react";

type PasswordInputProps = Readonly<
  Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
    showLabel: string;
    hideLabel: string;
  }
>;

export function PasswordInput({ showLabel, hideLabel, ...inputProps }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="password-control">
      <input {...inputProps} type={visible ? "text" : "password"} />
      <button
        className="password-visibility-toggle"
        type="button"
        aria-label={visible ? hideLabel : showLabel}
        aria-pressed={visible}
        onClick={() => setVisible((current) => !current)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {visible && <path d="m3 3 18 18" />}
        </svg>
      </button>
    </div>
  );
}
