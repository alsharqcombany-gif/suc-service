"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { SaveIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { Card } from "@/components/layout/card";
import { useViewOnly } from "@/components/layout/view-only";
import { appealRulesLine } from "@/components/worker/appeal-controls";
import { saveAppealThresholds } from "@/features/appeals/actions";
import type { AppealRules } from "@/features/appeals/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * Admin profile → "Appeal thresholds" (2026-12-22): when an approved task counts as poor, so its Workers
 * may appeal it (a rejected one always may). Empty: that measure is not used. `rules` null: not loaded.
 */
export function AppealThresholdsCard({ locale, messages, rules }: Readonly<{ locale: Locale; messages: Messages; rules: AppealRules | null }>) {
  const copy = messages.appeals.settings;
  const router = useRouter();
  const toast = useToast();
  const viewOnly = useViewOnly();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await saveAppealThresholds(form.get("points"), form.get("stars")).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(messages.appeals.errors[result.error]);
      setError(null);
      toast.show(copy.saved);
      router.refresh();
    });
  }

  return (
    <Card kind="content" className="evaluation-cards" titleId="appeal-thresholds-title" aria-labelledby="appeal-thresholds-title" title={copy.title} description={copy.description}>
      <div className="evaluation-cards-body">
        {rules === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : (
          <form className="fleet-form" onSubmit={submit} aria-busy={pending || undefined}>
            <fieldset className="fleet-fieldset" disabled={pending || viewOnly}>
              <div className="form-row">
                <label className="field">
                  <span className="field-label">{copy.points}</span>
                  <input className="input" name="points" type="number" inputMode="numeric" min={1} max={10} step={1} defaultValue={rules.pointsBelow ?? ""} />
                  <small className="field-hint">{copy.pointsHint}</small>
                </label>
                <label className="field">
                  <span className="field-label">{copy.stars}</span>
                  <input className="input" name="stars" type="number" inputMode="numeric" min={2} max={10} step={1} defaultValue={rules.starsBelow ?? ""} />
                  <small className="field-hint">{copy.starsHint}</small>
                </label>
              </div>
              <p className="evaluation-cards-note">{appealRulesLine(rules, messages, locale)}</p>
              {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
              {viewOnly ? null : (
                <div className="form-actions">
                  <button className="btn primary" type="submit" aria-busy={pending || undefined}><SaveIcon />{pending ? copy.saving : copy.save}</button>
                </div>
              )}
            </fieldset>
          </form>
        )}
      </div>
      {toast.node}
    </Card>
  );
}
