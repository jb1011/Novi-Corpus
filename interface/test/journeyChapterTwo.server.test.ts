/** Chapter two as it is drawn: the four checks, the kit, the review, the payment and the receipt.
 *  What each screen says in each of its states, what it locks and why, without a browser. */
import { describe, expect, test } from "vitest";
import {
  NO_ANSWER,
  codeDigits,
  emailIsWhole,
  emptyContact,
  inUnitedStates,
  phoneNumber,
  socialSecurityProblem,
  socialSecurityTyped,
  stopProblem,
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
  TAX_NUMBER,
} from "@/lib/journey/words";
import { RESIDENCE_COUNTRIES } from "@/lib/legalBody/residence";
import { button, count, drawn, locked } from "./journeyDrawn";

const checked = (check: CheckKey, result: "passed" | "failed"): Partial<JourneyState> => ({
  checks: { ...journeyAt(check).checks, [check]: result },
});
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

  test("asks for no Social Security number: that comes with the payment", () => {
    expect(drawn("reach")).not.toContain("Social Security");
    expect(inUnitedStates(at({ place: { country: "USA", region: "TX" } }).address)).toBe(true);
    expect(inUnitedStates(at({}).address)).toBe(false);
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
    expect(count(html, /aria-label="Edit: /g)).toBe(3);
    expect(html).not.toMatch(/>Change</);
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

  test("asks a founder in the United States for their Social Security number, between the Charter and the price", () => {
    const asked = { ...read, taxNumber: "asked" as const };
    const html = drawn("review", asked);
    const places = [REVIEW.charter, TAX_NUMBER.title, REVIEW.price].map((says) => html.indexOf(says));
    expect([...places].sort((a, b) => a - b)).toEqual(places);
    expect(places[0]).toBeGreaterThan(0);
    expect(html).toContain(LOCKS.number.gives);
    expect(html).not.toContain('checked=""');
    expect(locked(html)).toBe(true);
    // Its own choice comes before the way to pay, and after the Charter.
    expect(lockOf(asked)).toBe(LOCKS.number.gives);
    expect(lockOf({ ...asked, charterReadOf: null })).toBe(LOCKS.charter);
    expect(goNext({ ...asked, payMethod: "card" }).screen).toBe("review");
  });

  test("says what the founder answered about the number, without it, and lets them change it", () => {
    for (const [taxNumber, says] of [
      ["given", TAX_NUMBER.given],
      ["declined", TAX_NUMBER.declined],
    ] as const) {
      const html = drawn("review", { ...read, taxNumber });
      expect(html).toContain(says);
      expect(html).toContain(`aria-label="${TAX_NUMBER.change(TAX_NUMBER.title)}"`);
      expect(html).not.toContain('type="password"');
      expect(lockOf({ ...read, taxNumber })).toBe(LOCKS.payMethod);
    }
  });

  test("does not speak of it to a founder who lives elsewhere", () => {
    for (const taxNumber of ["form", "unknown"] as const)
      expect(drawn("review", { taxNumber })).not.toContain(TAX_NUMBER.title);
  });

  test("the number has nine digits, or the founder prefers not to give it", () => {
    expect(socialSecurityProblem(NO_ANSWER)).toBe("gives");
    expect(socialSecurityProblem({ gives: "no", number: "" })).toBeNull();
    expect(socialSecurityProblem({ gives: "yes", number: "000-00" })).toBe("socialSecurity");
    expect(socialSecurityProblem({ gives: "yes", number: "000-00-0000" })).toBeNull();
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
    expect(text).toContain("- Send invoices: up to 5,000 US dollars per act. Above that, with your signature.\n");
    expect(text).toContain("- Buy: up to 300 US dollars per act, 2,000 over thirty days.");
    const final = sampleCharter(draftOf(journeyAt("sign")), { name: "X DAO LLC", number: "N-1" });
    expect(final.split("\n")[0]).toBe(text.split("\n")[0]);
    for (const says of ["Its filed name: X DAO LLC", "Its filing number: N-1"]) expect(final).toContain(says);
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
