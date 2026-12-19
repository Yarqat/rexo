/**
 * Pure helpers for the identity screens: passkeys, app passwords, webhooks
 * and single sign-on. Nothing here talks to the API or the browser, so all
 * of it is unit tested.
 */

import type { MailboxAppPassword, WebhookDelivery, WebhookDeliveryStatus } from "./api/types";
import type { Check } from "./validate";

/** What to tell someone when the browser's passkey prompt did not finish. */
export function passkeyErrorMessage(error: unknown): string {
  const name = typeof error === "object" && error !== null && "name" in error ? String((error as { name: unknown }).name) : "";
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : "";
  if (code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" || name === "InvalidStateError") {
    return "This device already holds a passkey for your account. Use another device or password manager, or remove the old passkey first.";
  }
  if (name === "NotAllowedError" || name === "AbortError") {
    return "The passkey prompt was closed or timed out. Try again when you are ready.";
  }
  if (name === "SecurityError") {
    return "Passkeys only work when the panel is opened at its own address over HTTPS.";
  }
  if (name === "NotSupportedError") {
    return "This browser or device cannot use passkeys. Try an up-to-date browser, or your phone.";
  }
  return "The passkey could not be used. Try again, or use another way to sign in.";
}

/** Plain-English message for the `sso_error` the API adds when single sign-on fails. */
export function ssoErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  switch (code) {
    case "sso_no_account":
      return "Your identity provider signed you in, but no administrator on this server uses that email address. Ask the server owner to add you.";
    case "sso_disabled_account":
      return "Your administrator account on this server has been turned off. Ask the server owner to turn it back on.";
    case "sso_email_unverified":
      return "Your identity provider has not confirmed your email address, so it cannot be used to sign in here.";
    case "sso_expired":
      return "The sign-in took too long or was started in another browser. Start again.";
    case "campaigns_off":
      return "Marketing is turned off on this server, so campaign access cannot sign in. Ask the server owner to turn it back on.";
    default:
      return "Single sign-on did not work. Try again, or ask the server owner to check the settings.";
  }
}

/** A quick check before the API's own (which also refuses private addresses). */
export function checkWebhookUrl(value: string): Check {
  const text = value.trim();
  if (!text) return "Enter the address that should receive the events.";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "Enter a full address that starts with https://.";
  }
  if (url.protocol !== "https:") return "The address must start with https:// so events are encrypted on the way.";
  if (!url.hostname) return "Enter a full address that starts with https://.";
  if (url.username || url.password) return "Leave the user name and password out of the address.";
  return null;
}

/** Shown when an event type list is empty or a pattern is used. */
export function describeEventTypes(types: string[]): string {
  if (types.length === 0) return "No events";
  if (types.includes("*")) return "Every event";
  if (types.length <= 2) return types.join(", ");
  return `${types.slice(0, 2).join(", ")} and ${types.length - 2} more`;
}

/** Adds or removes one type from a selection, keeping the order stable. */
export function toggleEventType(selected: string[], type: string): string[] {
  if (selected.includes(type)) return selected.filter((item) => item !== type);
  // "Every event" stands alone: choosing it replaces the rest, and choosing anything else drops it.
  if (type === "*") return ["*"];
  return [...selected.filter((item) => item !== "*"), type];
}

export const DELIVERY_STATUS_LABEL: Record<WebhookDeliveryStatus, string> = {
  pending: "Waiting",
  delivered: "Delivered",
  failed: "Failed",
};

/** One line about the last attempt, for the deliveries table. */
export function describeDelivery(delivery: WebhookDelivery): string {
  if (delivery.status === "delivered") {
    return delivery.lastStatusCode ? `Answered ${delivery.lastStatusCode}` : "Delivered";
  }
  const detail = delivery.lastError ?? (delivery.lastStatusCode ? `Answered ${delivery.lastStatusCode}` : null);
  if (delivery.attempts === 0) return "Not sent yet";
  const tries = `${delivery.attempts} attempt${delivery.attempts === 1 ? "" : "s"}`;
  return detail ? `${tries}: ${detail}` : tries;
}

/** Whether an app password still works, and how to say so. */
export function appPasswordState(item: MailboxAppPassword, now: Date = new Date()): { working: boolean; label: string } {
  if (item.stoppedReason === "password_changed") return { working: false, label: "Stopped: the mailbox password was changed" };
  if (item.expiresAt && new Date(item.expiresAt).getTime() <= now.getTime()) return { working: false, label: "Expired" };
  return { working: true, label: "Working" };
}

