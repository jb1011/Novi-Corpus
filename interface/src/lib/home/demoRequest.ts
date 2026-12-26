export const DEMO_TO = "martin.barral@novicorpus.com";

export const COMPANY_SIZES = ["Just me", "2 to 10", "11 to 50", "51 to 200", "More than 200"] as const;

export type CompanySize = (typeof COMPANY_SIZES)[number];

export type DemoRequest = {
  firstName: string;
  lastName: string;
  email: string;
  jobTitle: string;
  companyName: string;
  companySize: CompanySize;
  message: string;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\r\n]+/g, " ").trim();
  if (!text || text.length > max) return null;
  return text;
}

/** An optional note. Empty is fine. A missing field is empty. Anything else out of shape is refused. */
function optionalMessage(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const text = value.replace(/\r\n/g, "\n").trim();
  if (text.length > 2000) return null;
  return text;
}

/** A form body the mail may carry, or null when a field is missing or out of shape. */
export function parseDemoRequest(input: unknown): DemoRequest | "bot" | null {
  if (input === null || typeof input !== "object") return null;
  const body = input as Record<string, unknown>;
  if (typeof body.website === "string" && body.website.trim() !== "") return "bot";
  const firstName = clean(body.firstName, 80);
  const lastName = clean(body.lastName, 80);
  const email = clean(body.email, 200);
  const jobTitle = clean(body.jobTitle, 80);
  const companyName = clean(body.companyName, 120);
  const companySize = clean(body.companySize, 40);
  const message = optionalMessage(body.message);
  if (!firstName || !lastName || !email || !jobTitle || !companyName || !companySize || message === null) return null;
  if (!EMAIL.test(email)) return null;
  if (!COMPANY_SIZES.includes(companySize as CompanySize)) return null;
  return { firstName, lastName, email, jobTitle, companyName, companySize: companySize as CompanySize, message };
}

export function demoMessage(request: DemoRequest): { subject: string; text: string } {
  return {
    subject: `Demo request from ${request.companyName}`,
    text: [
      "Demo request",
      "",
      `Name: ${request.firstName} ${request.lastName}`,
      `Email: ${request.email}`,
      `Job title: ${request.jobTitle}`,
      `Company: ${request.companyName}`,
      `Company size: ${request.companySize}`,
      ...(request.message ? ["", "Message:", request.message] : []),
    ].join("\n"),
  };
}
