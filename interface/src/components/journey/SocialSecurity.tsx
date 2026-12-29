import { socialSecurityTyped, type SocialSecurityAnswer } from "@/lib/journey/contact";
import { TAX_NUMBER as T } from "@/lib/journey/words";
import { Segments, useFocusNext } from "./fields";

/**
 * The Social Security number of a founder in the United States, or their word that they prefer not
 * to give it.
 *
 * It is typed unseen and kept from the browser's own store of what was typed. It is in the memory of
 * the screen that shows this part, and is sent once.
 */
export function SocialSecurity({
  answer: { gives, number },
  first,
  busy,
  onChange,
}: {
  answer: SocialSecurityAnswer;
  /** This is the first thing the founder still has to give. */
  first: boolean;
  busy: boolean;
  onChange: (answer: SocialSecurityAnswer) => void;
}) {
  const [field, focusField] = useFocusNext<HTMLInputElement>();
  return (
    <div className="j-tax-in">
      <Segments
        legend={T.ask}
        first={first && gives === ""}
        options={[
          { value: "yes", label: T.options.yes },
          { value: "no", label: T.options.no },
        ]}
        value={gives}
        onChange={(chosen) => {
          if (busy) return;
          onChange({ gives: chosen, number: "" });
          if (chosen === "yes") focusField();
        }}
      />
      {gives === "yes" && (
        <label className="j-field">
          <span>{T.label}</span>
          <input
            ref={field}
            data-first={first || undefined}
            type="password"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            placeholder={T.placeholder}
            value={number}
            maxLength={11}
            readOnly={busy}
            onChange={(event) => onChange({ gives, number: socialSecurityTyped(event.target.value) })}
          />
          <span className="j-hint">{T.kept}</span>
        </label>
      )}
      {gives === "no" && <p className="j-hint">{T.without}</p>}
    </div>
  );
}
