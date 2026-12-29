import type { RefObject } from "react";
import { socialSecurityTyped, type Contact } from "@/lib/journey/contact";
import { REACH } from "@/lib/journey/words";
import { Segments } from "./fields";

const T = REACH.taxNumber;

/**
 * The Social Security number of a founder in the United States, or their word that they prefer not
 * to give it. A part of its own, so that it can be asked at another step without being rewritten.
 *
 * It is typed unseen and kept from the browser's own store of what was typed. It is in the memory of
 * the screen that shows this part, and is sent once.
 */
export function SocialSecurity({
  gives,
  number,
  first,
  field,
  onGives,
  onNumber,
}: {
  gives: Contact["gives"];
  number: string;
  /** The choice is what is missing. */
  first: boolean;
  field?: RefObject<HTMLInputElement | null>;
  onGives: (gives: "yes" | "no") => void;
  onNumber: (number: string) => void;
}) {
  return (
    <>
      <p>{T.note}</p>
      <Segments
        legend={T.ask}
        first={first}
        options={[
          { value: "yes", label: T.options.yes },
          { value: "no", label: T.options.no },
        ]}
        value={gives}
        onChange={onGives}
      />
      {gives === "yes" && (
        <label className="j-field">
          <span>{T.label}</span>
          <input
            ref={field}
            data-first={!first || undefined}
            type="password"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            placeholder={T.placeholder}
            value={number}
            maxLength={11}
            onChange={(event) => onNumber(socialSecurityTyped(event.target.value))}
          />
          <span className="j-hint">{T.kept}</span>
        </label>
      )}
      {gives === "no" && <p className="j-hint">{T.without}</p>}
    </>
  );
}
