import {
  browserSupportsWebAuthn,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from "@simplewebauthn/browser";

/** A passkey step that did not finish, with a sentence for the person. */
export class PasskeyError extends Error {
  constructor(
    message: string,
    /** True when the person cancelled or the prompt timed out: offering to try again makes sense. */
    readonly cancelled: boolean,
  ) {
    super(message);
  }
}

export function passkeysSupported(): boolean {
  return typeof window !== "undefined" && browserSupportsWebAuthn();
}

function translate(err: unknown, action: "use" | "add"): PasskeyError {
  const name = (err as { name?: string })?.name;
  const code = err instanceof WebAuthnError ? err.code : undefined;
  if (code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" || name === "InvalidStateError") {
    return new PasskeyError("This device already has a passkey for your mailbox.", false);
  }
  if (name === "NotAllowedError" || name === "AbortError" || code === "ERROR_CEREMONY_ABORTED") {
    return new PasskeyError(
      action === "use" ? "The passkey request was cancelled or timed out." : "Adding the passkey was cancelled or timed out.",
      true,
    );
  }
  if (name === "SecurityError" || code === "ERROR_INVALID_DOMAIN" || code === "ERROR_INVALID_RP_ID") {
    return new PasskeyError("Passkeys only work when webmail is opened at the server's own address over HTTPS. Ask your administrator.", false);
  }
  return new PasskeyError(
    action === "use" ? "Your passkey could not be used. Try again, or use another device." : "The passkey could not be added. Try again, or use another device.",
    true,
  );
}

/** Asks the browser for a passkey answer to the server's challenge. */
export async function answerPasskey(options: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!passkeysSupported()) throw new PasskeyError("This browser cannot use passkeys. Sign in on a browser or device that can.", false);
  try {
    const result = await startAuthentication({ optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON });
    return result as unknown as Record<string, unknown>;
  } catch (err) {
    throw translate(err, "use");
  }
}

/** Asks the browser to create a passkey from the server's options. */
export async function createPasskey(options: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!passkeysSupported()) throw new PasskeyError("This browser cannot create passkeys. Try a recent browser on your phone or computer.", false);
  try {
    const result = await startRegistration({ optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON });
    return result as unknown as Record<string, unknown>;
  } catch (err) {
    throw translate(err, "add");
  }
}
