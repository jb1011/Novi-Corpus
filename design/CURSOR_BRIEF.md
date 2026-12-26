# CURSOR_BRIEF.md — build Novi Corpus from the mockup

Read this whole file before writing any code. Then work in phases, and stop at the end of each phase so I can review.

## 1. What you have

`mockup/` is a finished, pixel-accurate static design of the Novi Corpus site and app. It is the **source of truth for design, copy and behaviour**. Six pages:

| file | what it is |
|---|---|
| `index.html` | mockup index, links to everything |
| `home.html` | marketing home: hero, how it works rail, products, pricing teaser, CTA |
| `formation.html` | company formation flow |
| `pricing.html` | pricing |
| `record.html` | public record page for one agent company |
| `app.html` | signed-in dashboard |

Shared: `mock.css` (design system, both themes), `home.css` (page styles), `home.js` (nav, theme switch, reveal on scroll, rail animation), `assets/` (Archivo 400/500/600, `lockup.svg`, `mark.svg`).

`CURSOR_TOKENS.md` lists every colour, type size, radius, breakpoint and motion rule. Use those values. Do not introduce a new palette, a new font, or a new spacing scale.

## 2. Non-negotiable rules

1. **The mockup is read-only.** Never edit files in `mockup/`. Copy what you need into the app.
2. **Do not redesign.** No new sections, no reordered content, no "improved" spacing, no icon set of your own invention. If something looks wrong to you, write it in `NOTES.md` and leave the code alone.
3. **Copy is final.** Take headings, labels and body text verbatim from the mockup, including capitalisation and punctuation. Do not rewrite marketing copy. Do not add lorem ipsum.
4. **Both themes must work.** Dark is the default. The switch writes `data-theme` on `<html>`, persists to localStorage, and must not flash on first paint.
5. **Match these viewports:** 1440 wide, 1024, 768, 390. Check each one before saying a page is done.
6. **Accessibility:** keep the semantics already in the markup (nav landmarks, `aria-expanded` on the Products button, `aria-controls`, `role="menu"`, alt text on logos). Keyboard: Escape closes the mega menu, focus states stay visible.
7. **Motion:** reveals via IntersectionObserver exactly as in `home.js`, all of it disabled under `prefers-reduced-motion: reduce`, and `?static` must still disable reveals.
8. No new dependency without a one-line justification in `NOTES.md`.

## 3. Choose the target, then say which you chose

**Option A, static site (recommended first).** Keep it as plain HTML/CSS/JS, one folder, no build step. Fastest route to something Martin can open and click. Deploy as-is.

**Option B, Next.js app.** Port to Next.js App Router with React components, one route per page, CSS Modules or plain CSS with the same tokens. Choose this only if we are about to build real functionality on top: auth, formation flow, dashboard data.

If you pick B, do it in this order: tokens and layout shell first, then home, then the other pages, then interactions. Never port two pages in one step.

## 4. Phases

**Phase 1, inventory.** List every page, every component you can identify, and every interactive behaviour. Write it to `PLAN.md`. Do not write app code yet.

**Phase 2, shell.** Fonts, tokens, base styles, top bar, mega menu, theme switch, footer. One page (home) rendered correctly at all four viewports.

**Phase 3, remaining pages.** One page per step, each checked at 1440 and 390 before moving on.

**Phase 4, interactions.** Mega menu, reveals, rail animation, tabs on `app.html`, any form states in `formation.html`.

**Phase 5, QA.** Side-by-side screenshots, mockup against build, at 1440 and 390, both themes. Fix differences. Write the list of what still differs into `NOTES.md`.

## 5. How to work in Cursor

- Put `mockup/` and this brief inside the repo, e.g. `design/mockup/` and `design/CURSOR_BRIEF.md`.
- Add a rule file so it applies everywhere: `.cursor/rules/novi.mdc`, globs `**/*.{tsx,jsx,css,html}`, containing the eight rules from section 2 verbatim.
- Start in **Plan mode** with this prompt:

> Read `design/CURSOR_BRIEF.md` and `design/CURSOR_TOKENS.md`, then look at `design/mockup/home.html`, `home.css` and `mock.css`. Produce `PLAN.md` per Phase 1. Do not write app code yet. Ask me which target (A or B) before Phase 2.

- Then, per page, reference the actual files rather than describing them: `@design/mockup/pricing.html @design/mockup/home.css`.
- Ask for one page or one component per message. Multi-page requests in one go is how fidelity gets lost.
- After each phase, ask it to self-check: "compare your output to the mockup at 1440 and 390 and list every visual difference".
- Never let it "clean up" the CSS into Tailwind unless you ask for it. That is the single most common way this design gets destroyed.

## 6. Definition of done

- All six pages reachable and navigable, links working.
- Identical type, colour, spacing and section order to the mockup at 1440 and 390.
- Theme switch works on every page and survives a reload.
- Mega menu opens on hover and click, closes on Escape, click-outside and scroll.
- No console errors, no horizontal scroll at 390.
- `NOTES.md` lists every deliberate deviation, with one line of reasoning each.
