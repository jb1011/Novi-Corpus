import { permanentRedirect } from "next/navigation";

/** `/proof` retired. Guardianship is the live explainer. */
export default function ProofRedirect() {
  permanentRedirect("/guardianship");
}
