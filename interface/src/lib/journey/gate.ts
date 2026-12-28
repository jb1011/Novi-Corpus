/** While the journey runs on sample data it does not exist on the public site. `env` is Vercel's
 *  `VERCEL_ENV`: "production", "preview", "development", or nothing on a computer of ours. */
export function journeyIsOpen(env: string | undefined): boolean {
  return env !== "production";
}
