/**
 * The QR code of the link World App opens for a presence check: an image's address the card puts
 * in an `img`, or null where none can be drawn, so the card offers the link alone. The link here
 * is made up for this test.
 */
import { describe, expect, test } from "vitest";
import { presenceQrCode } from "@/lib/legalBody/presenceQr";

describe("presenceQrCode", () => {
  test("a link is drawn as a PNG image's address", async () => {
    const qr = await presenceQrCode("https://world.example.test/verify?t=made-up&i=made-up-request");
    expect(qr).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/);
  });

  test("the same link, the same image", async () => {
    const link = "https://world.example.test/verify?t=made-up&i=made-up-request";
    expect(await presenceQrCode(link)).toBe(await presenceQrCode(link));
  });

  test("a text too long for any QR code: null, never a throw", async () => {
    await expect(presenceQrCode(`https://world.example.test/${"x".repeat(8_000)}`)).resolves.toBeNull();
  });
});
