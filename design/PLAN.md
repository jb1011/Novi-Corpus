# Plan

Target is option B. Replace the Next.js home at `interface/src/app/page.tsx`.

Other routes keep the current `Nav`, `Footer`, and `Wordmark`. This pass builds the home page only.

## Decisions

- Links to pages that are not built yet stay unwired. Labels stay. Destinations are `#` until those pages exist. Listed in `NOTES.md`.
- Drop the Mockup badge in the top bar and the sample data line in the footer. Listed in `NOTES.md`.

## Inventory

Mockup pages: `index.html`, `home.html`, `formation.html`, `pricing.html`, `record.html`, `app.html`. Only `home.html` is in scope.

Home sections, in order:

1. Top bar: lockup, Products, How it works, Pricing, Records, theme switch, Sign in, Get started.
2. Products mega menu: Company, Agents, Money, and a promo.
3. Hero, with the seal and four orbit chips.
4. How it works: tabs for Guardian, Company, Legal body, Money.
5. What it can do: six acts and six pills.
6. Proof block with the record card.
7. Pricing teaser.
8. Closing call to action.
9. Footer.

Behaviour to port, from `home.js` and `mock.js`, only where `home.html` has the markup:

- Top bar scrolled state after 8px.
- Mega menu: hover, click, Escape, click outside, close on scroll past 60px.
- Theme on `<html>`, saved in localStorage, no flash on first paint.
- Scroll reveals. Off under `prefers-reduced-motion: reduce` and when `?static` is set.
- Tabs, including arrow keys.
- Record card lights up when it scrolls into view.

`home.js` also animates a rail, a chain, a payment bar, and a stage. Those nodes are not in `home.html`, so they stay out.

## CSS

Copy `mock.css` and `home.css` as plain CSS. Scope every rule under `.home2`.

The mockup sets `--ink` and `body` on `:root`. This app already uses `--ink` in Tailwind. An unscoped import would restyle `/personhood`, `/founding-5`, `/brand`, and `/transparency`.

Token values stay the ones in `CURSOR_TOKENS.md`. Archivo 400, 500, and 600, plus the lockup and the mark, are copied into the Next public folder and used on the home route only.

## Order

Phase 1 is this file, `.cursor/rules/novi.mdc`, `.cursor/rules/novi-css.mdc`, and `NOTES.md`. No app code.

Phase 2 is the shell: fonts, tokens, top bar, mega menu, theme switch, footer. Check 1440, 1024, 768, and 390 before calling it done.

Then one section per step: hero, How it works, What it can do, proof, pricing teaser, closing call to action.

Then the interactions listed above.

Then compare the build to the mockup at 1440 and 390, both themes, and write every visual difference into `NOTES.md`.
