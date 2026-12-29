"use client";

import { useEffect, useId, useState, type KeyboardEvent, type RefObject } from "react";
import { SEARCH_FROM, type AddressSuggestion, type PostalAddress } from "@/lib/journey/contact";
import type { JourneyServer } from "@/lib/journey/server";
import { PREVIEW, REACH } from "@/lib/journey/words";
import type { ResidencePlace } from "@/lib/legalBody/residence";
import { SearchIcon } from "./icons";

const A = REACH.address;
/** How long the founder stops typing before the service is asked, in milliseconds. */
const ASK_AFTER = 220;

/** What came back for `of`: a list, or null when nobody answered. */
type Answer = { of: string; list: readonly AddressSuggestion[] | null };

/** An address looked up while it is typed. The list opens under the field, and choosing a line fills
 *  in the rest. Filling it in by hand is always possible. */
export function AddressSearch({
  server,
  place,
  field,
  onChoose,
  onByHand,
}: {
  server: JourneyServer;
  place: ResidencePlace;
  field: RefObject<HTMLInputElement | null>;
  onChoose: (address: PostalAddress) => void;
  onByHand: (typed: string) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [at, setAt] = useState(0);
  const words = typed.trim();
  const asks = words.length >= SEARCH_FROM;

  useEffect(() => {
    if (!asks) return;
    let dropped = false;
    const keep = (list: Answer["list"]) => {
      if (dropped) return;
      setAnswer({ of: words, list });
      setAt(0);
    };
    const timer = setTimeout(
      () => void server.suggestAddresses(words, place).then(keep, () => keep(null)),
      ASK_AFTER,
    );
    return () => {
      dropped = true;
      clearTimeout(timer);
    };
  }, [asks, words, place, server]);

  // While the next answer is on its way the last list stays, so that it does not blink.
  const shown = asks ? answer : null;
  const list = shown?.list ?? [];
  const waiting = asks && shown?.of !== words;

  function choose({ id: line }: AddressSuggestion) {
    void server.readAddress(line).then(onChoose, () => setAnswer({ of: words, list: null }));
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || !asks) return;
    const moves: Record<string, () => void> = {
      ArrowDown: () => setAt(Math.max(0, Math.min(list.length - 1, at + 1))),
      ArrowUp: () => setAt(Math.max(0, at - 1)),
      // While a list is on its way there is nothing to choose, and nothing to send either.
      Enter: () => !waiting && list[at] !== undefined && choose(list[at]),
      Escape: () => setTyped(""),
    };
    if (!moves[event.key]) return;
    event.preventDefault();
    moves[event.key]();
  }

  return (
    <div className="j-found">
      <p id={`${id}-label`} className="j-place-label">
        {A.search}
      </p>
      <div className="j-directory">
        <div className="j-search">
          <SearchIcon />
          <input
            ref={field}
            data-first
            type="text"
            role="combobox"
            aria-expanded={list.length > 0}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={list[at] === undefined ? undefined : `${id}-${at}`}
            aria-labelledby={`${id}-label`}
            placeholder={A.searchHint}
            value={typed}
            maxLength={120}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <span className="j-hint" role="status">
            {waiting && A.searching}
          </span>
        </div>
        {list.length > 0 && (
          <ul id={`${id}-list`} role="listbox" aria-labelledby={`${id}-label`}>
            {list.map((line, i) => (
              <li
                key={line.id}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === at}
                data-at={i === at}
                // The field keeps the focus, so that the keys go on working.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(line)}
              >
                <span>
                  <Typed words={words} line={line.street} />
                </span>
                <span className="j-hint">{line.rest}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {shown !== null && !waiting && list.length === 0 && (
        <p role="status">{shown.list === null ? A.silent : A.none}</p>
      )}
      {list.length > 0 && <p className="j-hint">{PREVIEW.sampleAddresses}</p>}
      <p className="j-hint">{A.privacy}</p>
      <button type="button" className="j-quiet" onClick={() => onByHand(words)}>
        {A.byHand}
      </button>
    </div>
  );
}

/** A line of the list, with what the founder typed in bold. */
function Typed({ words, line }: { words: string; line: string }) {
  const from = line.toLowerCase().indexOf(words.toLowerCase());
  if (from < 0) return line;
  return (
    <>
      {line.slice(0, from)}
      <strong>{line.slice(from, from + words.length)}</strong>
      {line.slice(from + words.length)}
    </>
  );
}
