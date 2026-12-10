import { permanentRedirect } from "next/navigation";

/** The old "Getting started" page. Installation replaced it; old links keep working. */
export default function GettingStarted() {
  permanentRedirect("/docs/installation");
}
