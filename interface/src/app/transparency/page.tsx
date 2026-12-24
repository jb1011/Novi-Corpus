import { permanentRedirect } from "next/navigation";

/** `/transparency` retired. The public record now lives at `/records`. */
export default function TransparencyRedirect() {
  permanentRedirect("/records");
}
