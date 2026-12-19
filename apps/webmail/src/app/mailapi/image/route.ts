import { HttpError } from "@/lib/server/errors";
import { authed } from "@/lib/server/http";
import { isValidImageSignature } from "@/lib/server/message-view";
import { fetchRemoteImage, UnsafeUrlError } from "@/lib/server/ssrf";

/**
 * Fetches a remote image on the user's behalf, so the sender sees our server's
 * address instead of the reader's, and never gets the reader's cookies.
 */
export const GET = authed(async ({ url, session }) => {
  const remote = url.searchParams.get("u") ?? "";
  const signature = url.searchParams.get("s") ?? "";
  if (!remote || remote.length > 4000 || !isValidImageSignature(session.address, remote, signature)) {
    throw new HttpError(403, "bad_signature", "That image link is not valid for this mailbox.");
  }
  try {
    const image = await fetchRemoteImage(remote);
    return new Response(new Uint8Array(image.body), {
      headers: {
        "content-type": image.contentType,
        "content-length": String(image.body.length),
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "cross-origin-resource-policy": "same-origin",
        // Private to this browser; saves refetching while the same message is open.
        "cache-control": "private, max-age=3600",
      },
    });
  } catch (err) {
    if (err instanceof UnsafeUrlError) throw new HttpError(422, "image_unavailable", `The image could not be loaded. ${err.message}`);
    throw err;
  }
});
