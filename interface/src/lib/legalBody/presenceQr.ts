/**
 * The QR code of the link World App opens for a presence check, as an image's address
 * (`data:image/png;base64,...`), drawn in the browser. The encoder is loaded here, by the click that
 * needs it, never in the first load of the legal-body pages (the vouch dialog loads it the same
 * way). Null where it cannot be drawn: the card then offers the link alone.
 */
export async function presenceQrCode(link: string): Promise<string | null> {
  try {
    const QRCode = (await import("qrcode")).default;
    return await QRCode.toDataURL(link, { margin: 1, width: 240 });
  } catch {
    return null;
  }
}
