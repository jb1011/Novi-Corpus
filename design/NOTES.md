# Notes

Deliberate differences from `design/mockup/home.html`. One line of reasoning each.

- Mockup badge removed from the top bar. It marks the static mockup, not the product home.
- Footer line "Mockup · sample data, not a live product" removed. Same reason.
- Formation, sign in, and the dashboard open the live product. Form a company opens `/start?path=form`. Bring your own company opens `/start?path=declare`. Bring your own agent, Get started, Create a legal body, and Sign in open `/start`. Open app and Open the dashboard open `/agents`. Talk to us on pricing opens `/demo`.
- The World ID step has a small Skip step for now button. It only lets this browser tab open the screens ahead. It does not put a person on record, and the server still refuses a company or an order that needs a real human.
- After that skip, Your company opens even when the orders list answers 403. The page says World ID is still needed to create a company or an order.
- `/start` and `/legal-body` use the formation frame from `design/mockup/formation.html`: the Set up bar, the theme switch, and Save and exit. `formation.css` and `formation.js` are not in the mockup folder, so the frame uses that page's structure and the home tokens. The Mockup badge stays off. The steps keep the live sentences and the live checks. The sample person, the demo filing, and the full product card stay off. Save and exit opens `/agents` when a wallet is signed in, and `/` otherwise.
- The remaining `/legal-body` steps follow the approved mock in `design/minimal-novi-steps.html`: left rail, center card, right Your setup summary, and the sandbox banner. The summary shows live facts, not the mock sample names. Payment stays hidden when the deployment does not charge. A formed company is a Wyoming DAO LLC. A declared company stays a Wyoming LLC or DAO LLC. The wizard rail is unchanged.
- The company form keeps the three names, the purpose, and the industry stacked. The mock put the names in one row and the purpose beside the industry. Those rows wrapped the labels and hints. Each hint sits under its label.
- For now, every rail step on `/start` and `/legal-body` opens its screen, including steps the thread has not reached. This is for review and will be turned off later. A preview writes nothing. The server still refuses a company or an order that needs a real human.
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
- Request a demo lives at `/demo`. The hero button opens it. The form mails martin.barral@novicorpus.com through Resend when `RESEND_API_KEY` and `EMAIL_FROM` are set. The form has an optional message, included in the mail only when it is filled.
- `/records` lists every linked legal body. `/records/:id` is one company's public record, with the public record header from `record.html`. The id is the agent id. The mockup sample Scout stays off both pages. The Mockup badge and the closing sample data line stay off. Open app opens `/agents`.
