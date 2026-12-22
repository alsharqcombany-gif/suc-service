"use client";

import { useEffect, useId, useState, type ChangeEvent } from "react";
import { compressImage } from "@/components/media/compress-image";
import type { Messages } from "@/i18n/types";

/**
 * The invoice photo of a spending entry: the camera on a phone, a file elsewhere. Compressed on the
 * device before upload (global image rule, 2026-12-19). `existing`: the entry already has an invoice,
 * so a new photo is optional and replaces it.
 */
export function InvoiceInput({ messages, value, onChange, existing, invalid, disabled }: Readonly<{
  messages: Messages;
  value: File | null;
  onChange: (file: File | null) => void;
  existing?: string | null;
  invalid?: boolean;
  disabled?: boolean;
}>) {
  const copy = messages.wallet.form;
  const id = useId();
  const [preparing, setPreparing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);

  // The preview's object URL is released when it is replaced or the field goes away.
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setPreparing(true);
    setFailed(false);
    try {
      const compressed = await compressImage(file);
      setPreview(URL.createObjectURL(compressed));
      onChange(compressed);
    } catch {
      setFailed(true);
      setPreview(null);
      onChange(null);
    } finally {
      setPreparing(false);
    }
  }

  const shown = (value ? preview : null) ?? existing ?? null;
  return (
    <div className="field wallet-span">
      <span className="field-label">{copy.invoice} {existing ? null : <span className="required">*</span>}</span>
      <div className="wallet-invoice">
        {shown ? <a href={shown} target="_blank" rel="noreferrer" className="wallet-invoice-preview">
          {/* eslint-disable-next-line @next/next/no-img-element -- local preview or short-lived signed Storage URL */}
          <img src={shown} alt={copy.invoice} />
        </a> : null}
        <label htmlFor={id} className={`btn secondary${disabled || preparing ? " is-disabled" : ""}`} aria-invalid={invalid || undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
          {preparing ? copy.compressing : shown ? copy.replacePhoto : copy.takePhoto}
        </label>
        <input id={id} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => void choose(event)} disabled={disabled || preparing} />
      </div>
      {existing && !value ? <span className="hint">{copy.keepInvoice}</span> : null}
      {failed ? <span className="hint vault-hint-danger" role="alert">{messages.wallet.errors.invalidFile}</span> : null}
    </div>
  );
}
