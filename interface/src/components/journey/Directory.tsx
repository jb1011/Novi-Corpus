"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { industryIndex, industryMatches } from "@/lib/formation/companyIntake";
import { DIRECTORY } from "@/lib/journey/words";
import { SearchIcon, TickIcon } from "./icons";

/** A long list to choose one line from: a search, and the list under it, always in sight. `options`
 *  is null while it is being read. */
export function Directory({
  labelledBy,
  options,
  chosen,
  onChoose,
  first,
  search,
}: {
  labelledBy: string;
  options: readonly string[] | null;
  chosen: string;
  onChoose: (label: string) => void;
  first: boolean;
  search?: RefObject<HTMLInputElement | null>;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const index = useMemo(() => industryIndex(options ?? undefined), [options]);
  const found = useMemo(() => industryMatches(index, query), [index, query]);

  function move(to: number) {
    const next = Math.max(0, Math.min(found.length - 1, to));
    setAt(next);
    list.current?.children[next]?.scrollIntoView({ block: "nearest" });
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    const moves: Record<string, () => void> = {
      ArrowDown: () => move(at + 1),
      ArrowUp: () => move(at - 1),
      Enter: () => found[at] !== undefined && onChoose(found[at]),
      Escape: () => {
        setQuery("");
        setAt(0);
      },
    };
    // An empty search leaves Escape to whatever else is open.
    if (!moves[event.key] || (event.key === "Escape" && query === "")) return;
    event.preventDefault();
    moves[event.key]();
  }

  return (
    <div className="j-directory">
      <div className="j-search">
        <SearchIcon />
        <input
          ref={search}
          data-first={first || undefined}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={found[at] === undefined ? undefined : `${id}-${at}`}
          aria-labelledby={labelledBy}
          placeholder={DIRECTORY.search}
          value={query}
          maxLength={80}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setAt(0);
            list.current?.scrollTo({ top: 0 });
          }}
          onKeyDown={onKeyDown}
        />
        <span className="j-hint" role="status">
          {options === null
            ? DIRECTORY.loading
            : query.trim() === ""
              ? DIRECTORY.count(found.length)
              : DIRECTORY.found(found.length)}
        </span>
      </div>
      <ul ref={list} id={`${id}-list`} role="listbox" aria-labelledby={labelledBy}>
        {found.map((label, i) => (
          <li
            key={label}
            id={`${id}-${i}`}
            role="option"
            aria-selected={label === chosen}
            data-at={i === at}
            // The search keeps the focus, so that the keys go on working.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onChoose(label)}
          >
            {label}
            {label === chosen && <TickIcon size={15} />}
          </li>
        ))}
      </ul>
      {options !== null && found.length === 0 && (
        <p className="j-hint j-none">{DIRECTORY.none}</p>
      )}
    </div>
  );
}
