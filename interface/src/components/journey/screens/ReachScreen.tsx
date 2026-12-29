"use client";

import { useState, type HTMLInputAutoCompleteAttribute, type RefObject } from "react";
import {
  CODE_LENGTH,
  codeDigits,
  contactSent,
  emptyContact,
  inUnitedStates,
  phoneNumber,
  stopProblem,
  stopsOf,
  type CodeWay,
  type Contact,
  type ContactField,
  type ContactStop,
  type PostalAddress,
} from "@/lib/journey/contact";
import { CHECKS } from "@/lib/journey/state";
import { CARD, LOCKS, NAV, PREVIEW, REACH } from "@/lib/journey/words";
import { SAMPLE } from "@/lib/journey/samples";
import type { JourneyServer } from "@/lib/journey/server";
import { placeInWords } from "@/lib/legalBody/residence";
import { AddressSearch } from "../AddressSearch";
import { BigStamp, Facts, PlacePicker } from "../checks";
import { useFocusNext } from "../fields";
import { TickIcon } from "../icons";
import { Question, type Act } from "../Question";
import { SocialSecurity } from "../SocialSecurity";
import { useFounder } from "../useAnswer";
import type { JourneyActions } from "../useJourney";

/** The last of the four checks: how to reach the founder. It ends the step. */
export function ReachScreen({ journey }: { journey: JourneyActions }) {
  const [again, setAgain] = useState(false);
  if (journey.state.checks.reach !== "passed" || again)
    return <ContactForm journey={journey} onKept={() => setAgain(false)} />;
  return (
    <Question journey={journey}>
      <div className="j-four" role="status">
        <ul>
          {CHECKS.map((check) => (
            <li key={check}>
              <BigStamp check={check} size={34} />
              <span>{CARD.checks[check]}</span>
            </li>
          ))}
        </ul>
        <p className="j-made-lead">{REACH.passed}</p>
        <p>{REACH.passedNote}</p>
        <button type="button" className="j-quiet" onClick={() => setAgain(true)}>
          {REACH.again}
        </button>
      </div>
    </Question>
  );
}

type Code = { sentTo: string | null; typed: string; wrong: boolean; again: boolean };
const NO_CODE: Code = { sentTo: null, typed: "", wrong: false, again: false };
const isCodeWay = (stop: ContactStop): stop is CodeWay => stop === "email" || stop === "phone";

/**
 * Email, phone, address, and for an address in the United States the Social Security number: one
 * stop open at a time, and the button under them always does the next thing.
 *
 * Everything typed here is in the memory of this part and nowhere else. It is gone when the founder
 * leaves the screen.
 */
function ContactForm({ journey, onKept }: { journey: JourneyActions; onKept: () => void }) {
  const { server } = journey;
  /** The founder said where they live two questions ago: the address starts from it. */
  const residence = useFounder(server)?.place ?? null;
  const [typed, setContact] = useState<Contact>(() => emptyContact());
  const [placeOpen, setPlaceOpen] = useState(false);
  const contact: Contact = placeOpen
    ? typed
    : { ...typed, address: { ...typed.address, place: typed.address.place ?? residence } };
  const [at, setAt] = useState<ContactStop>("email");
  const [code, setCode] = useState<Code>(NO_CODE);
  const [busy, setBusy] = useState<"sending" | "checking" | "keeping" | null>(null);
  const [stateOpen, setStateOpen] = useState(false);
  const [field, focusField] = useFocusNext<HTMLInputElement>();
  const problem = stopProblem(contact, at);

  function open(stop: ContactStop) {
    setAt(stop);
    setCode(NO_CODE);
    focusField();
  }

  /** On to the first stop that still misses something. */
  function goOn(from: Contact) {
    open(stopsOf(from).find((stop) => stopProblem(from, stop) !== null) ?? "address");
  }

  function send(way: CodeWay, again: boolean) {
    const to = way === "email" ? contact.email.trim() : phoneNumber(contact.phone)!;
    setBusy("sending");
    void journey.after(server.sendCode(way, to), () => {
      setBusy(null);
      setCode({ ...NO_CODE, sentTo: to, again });
      focusField();
    });
  }

  function typeCode(way: CodeWay, value: string) {
    const digits = codeDigits(value);
    setCode({ ...code, typed: digits, wrong: false });
    if (digits.length < CODE_LENGTH || busy !== null) return;
    setBusy("checking");
    void journey.after(server.checkCode(way, digits), (right) => {
      setBusy(null);
      if (!right) {
        setCode({ ...code, typed: digits, wrong: true });
        focusField();
        return;
      }
      const next = { ...contact, confirmed: { ...contact.confirmed, [way]: true } };
      setContact(next);
      goOn(next);
    });
  }

  function keep() {
    setBusy("keeping");
    void journey.after(server.keepContact(contactSent(contact)), () => {
      setBusy(null);
      journey.send({ type: "check", check: "reach", result: "passed" });
      onKept();
    });
  }

  function actOn(): Act {
    if (busy !== null)
      return {
        label: busy === "sending" ? REACH.sending : REACH.confirming,
        busy: true,
        run: () => {},
      };
    const lock =
      problem === null
        ? null
        : problem.problem === "place" && stateOpen
          ? LOCKS.state
          : LOCKS.contact[problem.problem];
    if (isCodeWay(at)) {
      if (code.sentTo !== null) return { label: NAV.next, lock, run: () => {} };
      const ready = problem?.problem === "emailCode" || problem?.problem === "phoneCode";
      return { label: REACH.send, lock: ready ? null : lock, run: () => send(at, false) };
    }
    return at === "address" && inUnitedStates(contact)
      ? { label: REACH.go, lock, run: () => open("taxNumber") }
      : { label: REACH.confirm, lock, run: keep };
  }

  /** Two changes in one click both count. */
  const setAddress = (more: Partial<PostalAddress>) =>
    setContact((now) => ({
      ...now,
      address: { ...now.address, place: contact.address.place, ...more },
    }));
  const isFirst = (of: ContactField) => problem?.field === of;

  return (
    <Question journey={journey} act={actOn()}>
      <Facts check="reach" />
      <ol className="j-stops">
        {stopsOf(contact).map((stop, i) => {
          const kind =
            stop === at ? "open" : stopProblem(contact, stop) === null ? "done" : "next";
          return (
            <li key={stop} data-kind={kind}>
              <span className="j-dot">{kind === "done" ? <TickIcon size={14} /> : i + 1}</span>
              <div>
                <h2>{REACH_TITLE[stop]}</h2>
                {kind === "done" && (
                  <p className="j-stop-says">
                    <span>{summary(contact, stop)}</span>
                    <button
                      type="button"
                      className="j-quiet"
                      disabled={busy !== null}
                      aria-label={`${REACH.change}: ${REACH_TITLE[stop]}`}
                      onClick={() => {
                        if (isCodeWay(stop))
                          setContact({
                            ...contact,
                            confirmed: { ...contact.confirmed, [stop]: false },
                          });
                        open(stop);
                      }}
                    >
                      {REACH.change}
                    </button>
                  </p>
                )}
                {kind === "open" && (
                  <div className="j-stop-in j-appear">
                    {isCodeWay(stop) && (
                      <CodeStop
                        way={stop}
                        contact={contact}
                        code={code}
                        busy={busy !== null}
                        field={field}
                        onType={(value) => setContact({ ...contact, [stop]: value })}
                        onCode={(value) => typeCode(stop, value)}
                        onAgain={() => send(stop, true)}
                        onOther={() => {
                          setCode(NO_CODE);
                          focusField();
                        }}
                      />
                    )}
                    {stop === "address" && (
                      <AddressStop
                        server={server}
                        address={contact.address}
                        isFirst={isFirst}
                        field={field}
                        onType={setAddress}
                        stateOpen={stateOpen}
                        onStateOpen={setStateOpen}
                        onPlace={(place) => {
                          setPlaceOpen(false);
                          setStateOpen(false);
                          setAddress({ place });
                          focusField();
                        }}
                        onOpenPlace={() => {
                          setPlaceOpen(true);
                          setAddress({ place: null });
                        }}
                        focusField={focusField}
                      />
                    )}
                    {stop === "taxNumber" && (
                      <SocialSecurity
                        gives={contact.gives}
                        number={contact.socialSecurity}
                        first={isFirst("gives")}
                        field={field}
                        onGives={(gives) =>
                          setContact({ ...contact, gives, socialSecurity: gives === "no" ? "" : contact.socialSecurity })
                        }
                        onNumber={(socialSecurity) => setContact({ ...contact, socialSecurity })}
                      />
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Question>
  );
}

const REACH_TITLE: Record<ContactStop, string> = {
  email: REACH.stops.email.title,
  phone: REACH.stops.phone.title,
  address: REACH.address.title,
  taxNumber: REACH.taxNumber.title,
};

function summary(contact: Contact, stop: ContactStop): string {
  const { street, city, place } = contact.address;
  switch (stop) {
    case "email":
      return contact.email.trim();
    case "phone":
      return contact.phone.trim();
    case "address":
      return [street.trim(), city.trim(), place && placeInWords(place.country, place.region)]
        .filter(Boolean)
        .join(", ");
    case "taxNumber":
      return REACH.taxNumber.options[contact.gives === "yes" ? "yes" : "no"];
  }
}

function Line({
  label,
  note,
  value,
  onChange,
  type = "text",
  autoComplete,
  placeholder,
  first,
  invalid,
  field,
  wide,
}: {
  label: string;
  note?: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "email" | "tel";
  autoComplete: HTMLInputAutoCompleteAttribute;
  placeholder?: string;
  first: boolean;
  invalid?: boolean;
  field?: RefObject<HTMLInputElement | null>;
  wide?: boolean;
}) {
  return (
    <label className="j-field j-line-field" data-wide={wide}>
      <span>{label}</span>
      <input
        ref={field}
        data-first={first || undefined}
        type={type}
        value={value}
        maxLength={200}
        placeholder={placeholder}
        autoComplete={autoComplete}
        aria-invalid={invalid || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {note && <span className="j-hint">{note}</span>}
    </label>
  );
}

/** An email address or a phone, and the code that confirms it. */
function CodeStop({
  way,
  contact,
  code,
  busy,
  field,
  onType,
  onCode,
  onAgain,
  onOther,
}: {
  way: CodeWay;
  contact: Contact;
  code: Code;
  busy: boolean;
  field: RefObject<HTMLInputElement | null>;
  onType: (value: string) => void;
  onCode: (value: string) => void;
  onAgain: () => void;
  onOther: () => void;
}) {
  const says = REACH.stops[way];
  if (code.sentTo === null)
    return (
      <Line
        label={says.label}
        note={says.note}
        value={contact[way]}
        onChange={onType}
        type={way === "email" ? "email" : "tel"}
        autoComplete={way === "email" ? "email" : "tel"}
        placeholder={says.placeholder}
        first
        field={field}
      />
    );
  return (
    <>
      <p role="status">{code.again ? REACH.newCodeSent : REACH.sent(code.sentTo)}</p>
      <label className="j-field j-digits">
        <span>{REACH.code}</span>
        <input
          ref={field}
          data-first
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          value={code.typed}
          maxLength={CODE_LENGTH + 4}
          readOnly={busy}
          aria-invalid={code.wrong || undefined}
          onChange={(event) => onCode(event.target.value)}
        />
      </label>
      {code.wrong && (
        <p className="j-problem" role="alert">
          {REACH.wrong}
        </p>
      )}
      <p className="j-hint">{PREVIEW.codeIs(SAMPLE.code)}</p>
      <div className="j-doors">
        <button type="button" className="j-quiet" disabled={busy} onClick={onAgain}>
          {REACH.newCode}
        </button>
        <button type="button" className="j-quiet" disabled={busy} onClick={onOther}>
          {says.other}
        </button>
      </div>
    </>
  );
}

function AddressStop({
  server,
  address,
  isFirst,
  field,
  onType,
  stateOpen,
  onStateOpen,
  onPlace,
  onOpenPlace,
  focusField,
}: {
  server: JourneyServer;
  address: PostalAddress;
  isFirst: (field: ContactField) => boolean;
  field: RefObject<HTMLInputElement | null>;
  onType: (more: Partial<PostalAddress>) => void;
  stateOpen: boolean;
  onStateOpen: (open: boolean) => void;
  onPlace: (place: PostalAddress["place"]) => void;
  onOpenPlace: () => void;
  focusField: () => void;
}) {
  const A = REACH.address;
  const inStates = stateOpen || address.place?.country === "USA";
  /** The address is looked up first. Its fields are there once it is found, or once the founder
   *  prefers to write it. */
  const [way, setWay] = useState<"search" | "found" | "hand">(address.street === "" ? "search" : "hand");
  const search = () => {
    onType({ street: "", more: "", city: "", area: "", postalCode: "" });
    setWay("search");
  };
  return (
    <>
      <p className="j-hint">{A.note}</p>
      {address.place === null ? (
        <PlacePicker
          label={A.place}
          first={isFirst("place")}
          inUnitedStates={stateOpen}
          onUnitedStates={onStateOpen}
          onChoose={onPlace}
        />
      ) : (
        <p className="j-chosen">
          <strong>{placeInWords(address.place.country, address.place.region)}</strong>
          <button
            type="button"
            className="j-quiet"
            onClick={() => {
              // An address found in one country is not one in another.
              if (way === "found") search();
              onOpenPlace();
            }}
          >
            {A.placeChange}
          </button>
        </p>
      )}
      {way === "search" && address.place !== null && (
        <AddressSearch
          server={server}
          place={address.place}
          field={field}
          onChoose={(found) => {
            onType(found);
            setWay("found");
          }}
          onByHand={(street) => {
            onType({ street });
            setWay("hand");
            focusField();
          }}
        />
      )}
      {way !== "search" && (
        <>
          <div className="j-address-lines">
            <Line wide label={A.street} value={address.street} autoComplete="address-line1" first={isFirst("street")} field={field} onChange={(street) => onType({ street })} />
            <Line wide label={A.more} value={address.more} autoComplete="address-line2" first={false} onChange={(more) => onType({ more })} />
            <Line label={A.city} value={address.city} autoComplete="address-level2" first={isFirst("city")} onChange={(city) => onType({ city })} />
            <Line label={A.postalCode} value={address.postalCode} autoComplete="postal-code" first={isFirst("postalCode")} onChange={(postalCode) => onType({ postalCode })} />
            {!inStates && (
              <Line wide label={A.area} value={address.area} autoComplete="address-level1" first={false} onChange={(area) => onType({ area })} />
            )}
          </div>
          <button
            type="button"
            className="j-quiet"
            onClick={() => {
              search();
              focusField();
            }}
          >
            {A.searchAgain}
          </button>
        </>
      )}
    </>
  );
}
