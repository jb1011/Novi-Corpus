import type { ReactNode } from "react";
import type { LegalTextReading } from "@/lib/journey/server";
import { RecordIcon, TickIcon } from "./icons";
import { Reader } from "./Reader";

/** A legal text of the review: what it is, whether it is read, and the button that opens it. */
export function ToRead({
  title,
  note,
  read,
  says,
  open,
  again,
  confirm,
  first,
  serve,
  onRead,
  children,
}: {
  title: string;
  note: string;
  read: boolean;
  /** Once it is read. */
  says: string;
  open: string;
  again: string;
  confirm: string;
  first: boolean;
  serve: () => Promise<LegalTextReading>;
  onRead: () => void;
  children?: ReactNode;
}) {
  return (
    <section className="j-charter" data-read={read}>
      <span className="j-charter-icon">
        {read ? <TickIcon size={22} /> : <RecordIcon size={26} />}
      </span>
      <div>
        <h2>{title}</h2>
        <p className="j-hint">{note}</p>
        {children}
        {read && (
          <p>
            <strong>{says}</strong>
          </p>
        )}
        <Reader
          label={read ? again : open}
          title={title}
          first={first}
          read={serve}
          confirm={confirm}
          onConfirm={onRead}
        />
      </div>
    </section>
  );
}
