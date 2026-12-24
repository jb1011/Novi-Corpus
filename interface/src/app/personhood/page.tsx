import { permanentRedirect } from "next/navigation";

/** `/personhood` retired. Guardianship is the live explainer. */
export default function PersonhoodRedirect() {
  permanentRedirect("/guardianship");
}
