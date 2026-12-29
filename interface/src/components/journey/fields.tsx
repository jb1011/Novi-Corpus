"use client";

import { useId, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";

/** For a button that is replaced by what it opens: the focus goes there instead of being lost. Give
 *  the ref to what appears, and call the function in the click. */
export function useFocusNext<T extends HTMLElement>(): [RefObject<T | null>, () => void] {
  const next = useRef<T>(null);
  return [next, () => requestAnimationFrame(() => next.current?.focus({ preventScroll: true }))];
}

/** What opens under an answer. It is always in the page, so it slides; closed, nobody can reach it. */
export function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="j-reveal" data-open={open} inert={!open}>
      <div>
        <div className="j-reveal-in">{children}</div>
      </div>
    </div>
  );
}

/** A line written on a rule, which grows with what is written. Enter goes on, as in one line. */
export function WriteLine({
  label,
  value,
  onChange,
  placeholder,
  max,
  first,
  invalid,
  describedBy,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  max?: number;
  first?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  return (
    <div className="j-write j-write-text">
      {/* The same words behind the field give it its height. */}
      <div className="j-grow" data-words={value || placeholder}>
        <textarea
          data-first={first || undefined}
          rows={1}
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          placeholder={placeholder}
          value={value}
          maxLength={max}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value.replace(/\s*\n\s*/g, " "))}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
        />
      </div>
      <span className="j-write-line" aria-hidden="true" />
    </div>
  );
}

/** A field as wide as what is in it, for an amount inside a sentence. */
export function Amount({
  label,
  value,
  onChange,
  placeholder,
  first,
  invalid,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  first?: boolean;
  invalid?: boolean;
}) {
  return (
    <span className="j-fit j-amount" data-words={value || placeholder}>
      <input
        data-first={first || undefined}
        type="text"
        inputMode="numeric"
        size={1}
        aria-label={label}
        aria-invalid={invalid || undefined}
        placeholder={placeholder}
        value={value}
        maxLength={14}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
      />
    </span>
  );
}

/** One act, on or off. */
export function ActSwitch({
  on,
  title,
  note,
  onToggle,
  first,
}: {
  on: boolean;
  title: string;
  note: string;
  onToggle: () => void;
  first?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      className="j-act"
      data-first={first || undefined}
      onClick={onToggle}
    >
      <span>
        <span className="j-act-name">{title}</span>
        <span className="j-act-note">{note}</span>
      </span>
      <span className="j-knob" aria-hidden="true" />
    </button>
  );
}

/** Two or three answers side by side, none of them chosen at first. */
export function Segments<T extends string>({
  legend,
  options,
  value,
  onChange,
  first,
}: {
  legend: string;
  options: readonly { value: T; label: string }[];
  value: T | "";
  onChange: (value: T) => void;
  first?: boolean;
}) {
  const name = useId();
  const at = options.findIndex((option) => option.value === value);
  return (
    <fieldset
      className="j-segments"
      data-chosen={at >= 0}
      style={{ "--of": options.length, "--at": Math.max(at, 0) } as CSSProperties}
    >
      <legend className="j-sr">{legend}</legend>
      {options.map((option, i) => (
        <label key={option.value} data-on={i === at}>
          <input
            type="radio"
            name={name}
            data-first={(first && i === 0) || undefined}
            checked={i === at}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}
