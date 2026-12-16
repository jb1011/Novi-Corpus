# Notes

Deliberate differences from `design/mockup/home.html`. One line of reasoning each.

- Mockup badge removed from the top bar. It marks the static mockup, not the product home.
- Footer line "Mockup · sample data, not a live product" removed. Same reason.
- Links to formation, sign in, and the dashboard point at `#`. Those pages are not in this pass.
- Home CSS is scoped under `.home2` instead of `:root` and `body`. The app already uses `--ink`, and unscoped resets would restyle other routes.
- The logo points at `/`. This route is the home.
- Products opens when the pointer enters the button, and on click. The mockup script opens it on click and keeps it open while the pointer is on the menu. The brief also asks for hover.
- A first visit opens in light mode. A saved choice still wins. The mockup opens in dark.
- The money diagram shows the USDC mark. The mockup shows the word USDC.
- The theme switch shows a moon and a sun. The mockup shows the words Dark and Light.
- The section title is "The four parts of a legal body." The mockup says "Four pieces. No jargon." Other lines that set a thing against what it is not were rewritten the same way.
- The HUMAN and FILED stamps rotate around themselves. The mockup rotates them around the corner of the diagram, which clips the border.
- The payment dot travels along the line by its center. The mockup shifts it with a CSS translation, which lands it outside the diagram.
- The legal body diagram is a seal. The mockup is two cards joined by a plus.
- Pricing lives at `/pricing` and uses the home shell. `design/mockup/pricing.css` is not in the folder, so the layout is built from `pricing.html` and the home tokens. The sample pricing line on the page stays. The mockup badge and the sample data footer line stay off.
- Request a demo lives at `/demo`. The hero button opens it. The form mails martin.barral@novicorpus.com through Resend when `RESEND_API_KEY` and `EMAIL_FROM` are set.
- `/records` lists every linked legal body. `/records/:id` is one company's public record, with the public record header from `record.html`. The id is the agent id. The mockup sample Scout stays off both pages. The Mockup badge and the closing sample data line stay off. Open app stays unwired.
