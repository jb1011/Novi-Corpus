import type { Ref } from "react";
import { EditIcon } from "./icons";

/**
 * The one way the journey says that an answer can be changed: a small pencil, with no word beside
 * it. Inside a row marked `j-editable` the whole row answers the pointer and a press anywhere on it
 * is a press on the pencil. `label` is what a screen reader hears, as "Edit: …".
 */
export function Edit({
  label,
  onClick,
  disabled,
  ref,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className="j-edit"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <EditIcon />
    </button>
  );
}
