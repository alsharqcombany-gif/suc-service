"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "@/components/offline/router";
import { FormSection } from "@/components/fleet/form-layout";
import { SaveIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { SectionToolbar } from "@/components/layout/record-tile";
import { saveServiceDistances } from "@/features/vehicle-service/actions";
import type { ServiceSettings } from "@/features/vehicle-service/model";
import type { Messages } from "@/i18n/types";

/** A tab of "Fault management" (user request 2026-12-29): kilometres between periodic services, and how early the Supervisor is told. */
export function ServiceDistancesSection({ messages, settings }: Readonly<{ messages: Messages; settings: ServiceSettings | null }>) {
  const copy = messages.vehicleService;
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (settings === null) return <p className="notice tone-warning" role="status">{copy.loadError}</p>;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await saveServiceDistances(form.get("interval"), form.get("lead")).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.errors[result.error]);
      toast.show(copy.admin.saved);
      router.refresh();
    });
  }

  const fields = [
    { name: "interval", label: copy.admin.interval, hint: copy.admin.intervalHint, value: settings.intervalKm },
    { name: "lead", label: copy.admin.lead, hint: copy.admin.leadHint, value: settings.leadKm },
  ];

  return (
    <>
      <SectionToolbar description={copy.admin.description} />
      <form className="fleet-form" onSubmit={save} aria-busy={pending || undefined}>
        <fieldset className="fleet-fieldset" disabled={pending}>
          <FormSection title={copy.title} columns={2}>
            {fields.map(({ name, label, hint, value }) => (
              <label className="field" key={name}>
                <span className="field-label">{label} <span className="required">*</span></span>
                <input className="input" name={name} inputMode="numeric" autoComplete="off" required maxLength={7} dir="ltr" defaultValue={value} aria-describedby={`service-${name}-hint`} />
                <small className="field-hint" id={`service-${name}-hint`}>{hint}</small>
              </label>
            ))}
          </FormSection>
          {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
          <div><button className="btn primary" type="submit" aria-busy={pending || undefined}><SaveIcon />{pending ? copy.form.saving : copy.form.save}</button></div>
        </fieldset>
      </form>
      {toast.node}
    </>
  );
}
