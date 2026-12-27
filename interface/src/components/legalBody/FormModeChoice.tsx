"use client";

import { useId, useState } from "react";
import { StepNav } from "@/components/onboarding/OnboardingFlow";
import { Button, Card, StepHeader, cx } from "@/components/onboarding/primitives";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import type { FormMode } from "@/lib/legalBody/storage";

const C = LEGAL_BODY_COPY.formMode;

const MODES: readonly FormMode[] = ["simplified", "pro"];

/**
 * Simplified or Pro, asked once on the form a company path. Presentational: Continue waits for
 * a pick, and the caller remembers it.
 */
export function FormModeChoice({
  initial,
  onContinue,
}: {
  initial: FormMode | null;
  onContinue: (mode: FormMode) => void;
}) {
  const [picked, setPicked] = useState<FormMode | null>(initial);
  const group = useId();

  return (
    <div>
      <StepHeader eyebrow={C.eyebrow} title={C.title} />
      <fieldset className="path-choice">
        <legend className="sr-only">{C.title}</legend>
        <ul className="flex flex-col gap-3">
          {MODES.map((mode) => {
            const words = C[mode];
            const checked = picked === mode;
            const titleId = `${group}-${mode}-title`;
            const detailId = `${group}-${mode}-detail`;
            return (
              <li key={mode}>
                <label className="block cursor-pointer">
                  <Card
                    className={cx(
                      "path-card flex items-start gap-3.5 p-5 transition-colors",
                      "has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent/60",
                      checked && "path-card-on",
                    )}
                  >
                    <input
                      type="radio"
                      name={`${group}-mode`}
                      value={mode}
                      checked={checked}
                      onChange={() => setPicked(mode)}
                      aria-labelledby={titleId}
                      aria-describedby={detailId}
                      className="path-radio mt-0.5 shrink-0"
                    />
                    <div className="min-w-0">
                      <span id={titleId} className="text-[14px] font-medium text-ink">
                        {words.title}
                      </span>
                      <p id={detailId} className="mt-1 text-[12.5px] leading-[1.6] text-muted">
                        {words.body}
                      </p>
                    </div>
                  </Card>
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>
      <StepNav>
        <Button
          disabled={picked === null}
          onClick={() => {
            if (picked !== null) onContinue(picked);
          }}
        >
          {C.continue}
        </Button>
      </StepNav>
    </div>
  );
}

/** A quiet way from a simplified step to the full forms. */
export function SwitchToPro({ onSwitch }: { onSwitch: () => void }) {
  return (
    <p className="mt-4">
      <button
        type="button"
        onClick={onSwitch}
        className="rounded-full px-3 py-1.5 text-[12.5px] text-muted transition-colors hover:bg-paper-2 hover:text-ink"
      >
        {C.switchToPro}
      </button>
    </p>
  );
}
