/** Chapter two as it is drawn: the four checks, the kit, the review, the payment and the receipt.
 *  What each screen says in each of its states, what it locks and why, without a browser. */
import { describe, expect, test } from "vitest";
import {
  codeDigits,
  contactSent,
  emailIsWhole,
  emptyContact,
  phoneNumber,
  socialSecurityTyped,
  stopProblem,
  stopsOf,
  type Contact,
} from "@/lib/journey/contact";
import { KIT_WORDS, kitMail, kitPdf, kitText, placesAsked, wordsMatch } from "@/lib/journey/kit";
import { lockOf } from "@/lib/journey/locks";
import { sampleCharter } from "@/lib/journey/sampleCharter";
import { SAMPLE, journeyAt } from "@/lib/journey/samples";
import { draftOf } from "@/lib/journey/server";
import { CHECKS, applyEvent, type CheckKey, type JourneyState } from "@/lib/journey/state";
import { goNext, isDone } from "@/lib/journey/steps";
import {
  CHECKOUT,
  FACTS,
  IDENTITY,
  KIT,
  LOCKS,
  NAV,
  PERSON,
  PRICE,
  REACH,
  RECEIPT,
  RESIDENCE,
  REVIEW,
} from "@/lib/journey/words";
import { RESIDENCE_COUNTRIES } from "@/lib/legalBody/residence";
import { count, drawn, locked } from "./journeyDrawn";

const checked = (check: CheckKey, result: "passed" | "failed"): Partial<JourneyState> => ({
  checks: { ...journeyAt(check).checks, [check]: result },
});
/** What the main button says. */
const button = (html: string): string => /class="j-go"[^>]*><span>([^<]*)</.exec(html)?.[1] ?? "";
const PROBLEM = 'class="j-problem"';

describe("the four checks", () => {
  test.each(CHECKS)("%s says how long it takes and who sees it, before it starts", (check) => {
    const html = drawn(check);
    expect(html).toContain(FACTS[check].time);
    expect(html).toContain(FACTS[check].seen);
    expect(html).not.toContain(PROBLEM);
  });

  test("the button starts what somebody else checks, and stays locked where the founder answers", () => {
    expect([button(drawn("person")), locked(drawn("person"))]).toEqual([PERSON.show, false]);
    expect([button(drawn("identity")), locked(drawn("identity"))]).toEqual([IDENTITY.start, false]);
    expect(drawn("residence")).toContain(LOCKS.check.residence);
    expect(locked(drawn("residence"))).toBe(true);
    expect(drawn("reach")).toContain(LOCKS.contact.email);
    expect(locked(drawn("reach"))).toBe(true);
  });

  test("one that passed says so and opens the way", () => {
    for (const [check, says] of [
      ["person", PERSON.passed],
      ["residence", RESIDENCE.served(null)],
      ["identity", IDENTITY.passed],
      ["reach", REACH.passed],
    ] as const) {
      const html = drawn(check, checked(check, "passed"));
      expect(html, check).toContain(says);
      expect([button(html), locked(html)], check).toEqual([NAV.next, false]);
    }
  });

  test("one that failed says what to do next, and does not let the founder on", () => {
    const person = drawn("person", checked("person", "failed"));
    expect(person).toContain(PERSON.failedNote);
    expect(button(person)).toBe(PERSON.again);
    const identity = drawn("identity", checked("identity", "failed"));
    expect(identity).toContain(IDENTITY.failedNote);
    expect(button(identity)).toBe(IDENTITY.again);
    const residence = drawn("residence", checked("residence", "failed"));
    expect(residence).toContain(RESIDENCE.notServedNote);
    expect(residence).toContain(LOCKS.notServed);
    expect(locked(residence)).toBe(true);
    for (const check of CHECKS) {
      const state = { ...journeyAt(check), ...checked(check, "failed") };
      expect(goNext(state).screen, check).toBe(check);
      expect(lockOf(state), check).not.toBeNull();
    }
  });

  test("the list of countries is whole and in order: it does not say which ones we serve", () => {
    const html = drawn("residence");
    const listed = [...html.matchAll(/role="option"[^>]*>([^<]*)</g)].map(([, name]) => name);
    expect(listed).toEqual(RESIDENCE_COUNTRIES.map(({ name }) => name));
    expect(html).not.toContain('aria-selected="true"');
  });
});

describe("where the founder can be reached", () => {
  const whole: Contact = {
    ...emptyContact({ country: "ESP", region: null }),
    email: "sam@example.com",
    phone: "+34 600 000 000",
    confirmed: { email: true, phone: true },
  };
  const at = (more: Partial<Contact["address"]>): Contact => ({
    ...whole,
    address: { ...whole.address, street: "1 Sample Street", city: "Sampletown", postalCode: "00000", ...more },
  });
  const inTexas = at({ place: { country: "USA", region: "TX" } });

  test("an email and a phone need their code, and say first what is wrong with them", () => {
    const empty = emptyContact();
    const says = (contact: Partial<Contact>, stop: "email" | "phone") =>
      stopProblem({ ...empty, ...contact }, stop)?.problem;
    expect(says({}, "email")).toBe("email");
    expect(says({ email: "sam@example" }, "email")).toBe("emailWrong");
    expect(says({ email: "sam@example.com" }, "email")).toBe("emailCode");
    expect(says({}, "phone")).toBe("phone");
    expect(says({ phone: "600 000 000" }, "phone")).toBe("phoneWrong");
    expect(says({ phone: "+34 600 000 000" }, "phone")).toBe("phoneCode");
    expect(says(whole, "email")).toBeUndefined();
    expect(says(whole, "phone")).toBeUndefined();
  });

  test("an address needs its country, street, city and postal code, one reason at a time", () => {
    // The country comes first: the addresses that are suggested are those of one country.
    expect(stopProblem({ ...whole, address: { ...whole.address, place: null } }, "address")?.field).toBe("place");
    expect(stopProblem(whole, "address")?.field).toBe("street");
    expect(stopProblem(at({ city: " " }), "address")?.field).toBe("city");
    expect(stopProblem(at({ postalCode: "" }), "address")?.field).toBe("postalCode");
    expect(stopProblem(at({ place: null }), "address")?.field).toBe("place");
    expect(stopProblem(at({}), "address")).toBeNull();
  });

  test("the Social Security number is asked of an address in the United States only", () => {
    expect(stopsOf(at({}))).toEqual(["email", "phone", "address"]);
    expect(stopsOf(inTexas)).toEqual(["email", "phone", "address", "taxNumber"]);
    expect(stopProblem(inTexas, "taxNumber")?.problem).toBe("gives");
    expect(stopProblem({ ...inTexas, gives: "no" }, "taxNumber")).toBeNull();
    const gives = { ...inTexas, gives: "yes" as const };
    expect(stopProblem({ ...gives, socialSecurity: "000-00" }, "taxNumber")?.problem).toBe("socialSecurity");
    expect(stopProblem({ ...gives, socialSecurity: "000-00-0000" }, "taxNumber")).toBeNull();
  });

  test("the number is sent only when it is asked for and given", () => {
    const typed = { gives: "yes" as const, socialSecurity: "000-00-0000" };
    expect(contactSent({ ...inTexas, ...typed }).socialSecurity).toBe("000-00-0000");
    expect(contactSent({ ...inTexas, ...typed, gives: "no" }).socialSecurity).toBeNull();
    expect(contactSent({ ...at({}), ...typed }).socialSecurity).toBeNull();
  });

  test("what is typed is read the way people type it", () => {
    expect(codeDigits(" 246 810 7")).toBe("246810");
    expect(["+34 600 00 00 00", "0034600000000", "+34 (600) 000-000"].map(phoneNumber)).toEqual(
      Array(3).fill("+34600000000"),
    );
    expect(["600000000", "+0 123 456 789", "+34"].map(phoneNumber)).toEqual([null, null, null]);
    expect(["a@b.co", " a.b@c.d.eu "].every(emailIsWhole)).toBe(true);
    expect(["a@b", "a b@c.de", "@c.de", "a@.de"].some(emailIsWhole)).toBe(false);
    expect(["0", "0000", "000000", "000 00 00001"].map(socialSecurityTyped)).toEqual([
      "0",
      "000-0",
      "000-00-0",
      "000-00-0000",
    ]);
  });
});

describe("the recovery kit", () => {
  const { kit } = SAMPLE;

  test("shows twelve words that say they are a sample, and three ways to keep them", () => {
    const html = drawn("kit");
    expect(kit.words).toHaveLength(KIT_WORDS);
    expect(kit.words.join(" ")).toContain("only a sample");
    for (const word of kit.words) expect(html).toContain(`</span>${word}</li>`);
    for (const says of [KIT.page.sample, KIT.download, KIT.print, KIT.mail, KIT.both])
      expect(html).toContain(says);
    expect([button(html), locked(html)]).toEqual([KIT.kept, false]);
  });

  test("once it is kept the words are gone, and another kit can be made", () => {
    const html = drawn("kit", { kitKept: true });
    expect(html).not.toContain("anywhere</li>");
    expect(html).toContain(KIT.another);
    expect(html).toContain(KIT.anotherNote);
    expect([button(html), locked(html)]).toEqual([NAV.next, false]);
  });

  test("says more to a founder whose sign-in is on one device only", () => {
    expect(drawn("kit")).not.toContain(KIT.oneDevice);
    const account = { way: "faceId", keptOn: "thisDevice", address: null } as const;
    expect(drawn("kit", { account })).toContain(KIT.oneDevice);
  });

  test("asks for two different places, the lower one first, and each can come", () => {
    const seen = new Set<number>();
    for (let a = 0; a < KIT_WORDS; a++)
      for (let b = 0; b < KIT_WORDS - 1; b++) {
        const random = [(a + 0.5) / KIT_WORDS, (b + 0.5) / (KIT_WORDS - 1)];
        const [first, second] = placesAsked(() => random.shift()!);
        expect(first).toBeGreaterThanOrEqual(1);
        expect(second).toBeGreaterThan(first);
        expect(second).toBeLessThanOrEqual(KIT_WORDS);
        seen.add(first).add(second);
      }
    expect(seen.size).toBe(KIT_WORDS);
  });

  test("takes the words with a capital or a space, and no other words", () => {
    expect(wordsMatch(kit, [1, 12], [" These", "ANYWHERE "])).toBe(true);
    expect(wordsMatch(kit, [1, 12], ["anywhere", "these"])).toBe(false);
    expect(wordsMatch(kit, [1, 12], ["these"])).toBe(false);
  });

  test("the file is a PDF whose table points at its own parts, with every word on the page", () => {
    const file = kitPdf(kit);
    expect(file.startsWith("%PDF-1.4\n")).toBe(true);
    expect(file).toMatch(/^[\x20-\x7e\n]*$/);
    const starts = [...file.matchAll(/^(\d{10}) 00000 n $/gm)].map(([, start]) => Number(start));
    starts.forEach((start, i) => expect(file.slice(start)).toMatch(new RegExp(`^${i + 1} 0 obj\n`)));
    expect(file.slice(Number(/startxref\n(\d+)/.exec(file)![1]))).toMatch(/^xref\n/);
    const stream = /\/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/.exec(file)!;
    expect(stream[2]).toHaveLength(Number(stream[1]));
    for (const word of kit.words) expect(file).toContain(`(${word}) Tj`);
  });

  test("the message is to nobody, and carries the whole page", () => {
    const mail = new URL(kitMail(kit));
    expect(mail.pathname).toBe("");
    expect(mail.searchParams.get("body")).toBe(kitText(kit).replaceAll("\n", "\r\n"));
    for (const says of [KIT.page.sample, "12. anywhere"]) expect(kitText(kit)).toContain(says);
  });
});

describe("the review", () => {
  const read = applyEvent(journeyAt("review"), { type: "charterRead" });

  test("says everything back, with a way to change each part", () => {
    const html = drawn("review");
    for (const says of [
      SAMPLE.agentDoes,
      "5 things allowed, each with its own limit",
      "Atlas Freight DAO LLC",
      SAMPLE.companyIndustry,
      REVIEW.kit,
      REVIEW.final,
    ])
      expect(html).toContain(says);
    expect(count(html, /aria-label="Change: /g)).toBe(3);
  });

  test("the price is a placeholder, and the button says it", () => {
    const html = drawn("review");
    expect(html).toContain(`<p class="j-price-number">${PRICE}</p>`);
    expect(button(html)).toContain(PRICE);
  });

  test("the long text is behind a button, never on the page", () => {
    const html = drawn("review");
    expect(html).toContain(REVIEW.open);
    expect(html).not.toContain("Sample text for this preview");
    expect(html).not.toContain(REVIEW.confirm);
  });

  test("asks for the Charter, then for a way to pay, and proposes neither", () => {
    expect(drawn("review")).toContain(LOCKS.charter);
    expect(drawn("review")).not.toContain('checked=""');
    expect(lockOf(read)).toBe(LOCKS.payMethod);
    const ready = applyEvent(read, { type: "payMethod", value: "usdc" });
    expect(lockOf(ready)).toBeNull();
    expect(goNext(ready).screen).toBe("checkout");
    const first = applyEvent(journeyAt("review"), { type: "payMethod", value: "usdc" });
    expect(lockOf(first)).toBe(LOCKS.charter);
  });

  test("an answer changed after the reading makes another Charter, and it is read again", () => {
    const changed = applyEvent(read, { type: "agentName", value: "Mercury" });
    expect(isDone(changed, "review")).toBe(false);
    expect(lockOf(changed, "review")).toBe(LOCKS.charterChanged);
    const html = drawn("review", { ...changed, screen: "review" });
    expect(html).toContain(REVIEW.charterChanged);
    expect(html).toContain('data-read="false"');
  });

  test("the sample of the Charter says what it is in its first line, and carries the answers", () => {
    const text = sampleCharter(draftOf(journeyAt("review")));
    expect(text.split("\n")[0]).toMatch(/^Sample text.*not the Charter.*binds nobody/);
    expect(text).toContain(`Its name: ${SAMPLE.agentName}`);
    expect(text).toContain("- Send invoices up to 5,000\n");
    expect(text).toContain("- Buy up to 300 (2,000 over thirty days)\n");
  });
});

describe("the payment", () => {
  test("by card it goes to Stripe; in USDC it first asks which wallet pays", () => {
    const card = drawn("checkout", { payMethod: "card" });
    expect([button(card), locked(card)]).toEqual([CHECKOUT.card.go, false]);
    expect(card).toContain(CHECKOUT.card.other);
    const usdc = drawn("checkout", { payMethod: "usdc" });
    expect(usdc).toContain(CHECKOUT.usdc.only);
    expect(usdc).toContain(LOCKS.payer);
    expect(locked(usdc)).toBe(true);
  });

  test("how it was paid can no longer change once it is paid", () => {
    const paid = journeyAt("receipt");
    expect(applyEvent(paid, { type: "payMethod", value: "usdc" })).toEqual(paid);
  });

  test("the receipt says what, how and under which reference, and what happens now", () => {
    const html = drawn("receipt", { payMethod: "usdc" });
    for (const says of [PRICE, CHECKOUT.item, RECEIPT.methods.usdc, SAMPLE.reference])
      expect(html).toContain(says);
    for (const { lead } of RECEIPT.steps(SAMPLE.agentName)) expect(html).toContain(lead);
    expect(html).toContain(RECEIPT.copy(null));
    expect(html).not.toContain(NAV.back);
    expect(locked(html)).toBe(false);
  });
});
