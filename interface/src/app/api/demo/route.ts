import { DEMO_TO, demoMessage, parseDemoRequest } from "@/lib/home/demoRequest";

const FAIL = "We could not send that just now. Please try again in a moment.";

export async function POST(request: Request) {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return Response.json({ error: "Check the form and try again." }, { status: 400 });
  }
  const parsed = parseDemoRequest(input);
  if (parsed === null) return Response.json({ error: "Check the form and try again." }, { status: 400 });
  if (parsed === "bot") return Response.json({ ok: true });

  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from) {
    console.error("demo request mail is not configured");
    return Response.json({ error: FAIL }, { status: 503 });
  }

  const message = demoMessage(parsed);
  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [DEMO_TO],
        reply_to: parsed.email,
        subject: message.subject,
        text: message.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    console.error("demo request mail could not be reached");
    return Response.json({ error: FAIL }, { status: 502 });
  }
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    const name =
      failure && typeof failure === "object" && typeof (failure as { name?: unknown }).name === "string"
        ? (failure as { name: string }).name
        : `http_${response.status}`;
    const raw =
      failure && typeof failure === "object" && typeof (failure as { message?: unknown }).message === "string"
        ? (failure as { message: string }).message
        : "";
    console.error("demo request mail was refused", name);
    const unverified = name === "validation_error" && /not verified/i.test(raw);
    return Response.json(
      {
        error: unverified
          ? "This Resend key cannot send from novicorpus.com yet. Verify that domain in Resend, then try again."
          : FAIL,
      },
      { status: 502 },
    );
  }
  return Response.json({ ok: true });
}
