"use client";

import { CircleCheck, CircleMinus, CircleX } from "lucide-react";
import type { ServiceStatus } from "@/lib/api/types";
import { relativeTime } from "@/lib/format";
import { serviceHelp } from "@/lib/help";
import { HowToFix } from "./help-link";
import { Badge } from "./ui";

/** Plain names for the software behind each service. */
export const SERVICE_INFO: Record<string, { label: string; software: string; role: string }> = {
  postgres: { label: "Database", software: "PostgreSQL", role: "Keeps your domains, mailboxes and settings." },
  redis: { label: "Short-term memory", software: "Redis", role: "Tracks sign-in attempts and what the spam filter has learned." },
  postfix: { label: "Mail delivery", software: "Postfix", role: "Sends mail out and accepts mail coming in." },
  dovecot: { label: "Mail storage", software: "Dovecot", role: "Stores mail and serves it to webmail and mail apps." },
  rspamd: { label: "Spam filter", software: "Rspamd", role: "Filters spam and signs outgoing mail." },
  clamav: { label: "Virus scanner", software: "ClamAV", role: "Scans attachments. Optional: it is off unless it was turned on with the installer." },
  // mail-ops
  resolver: { label: "DNS resolver", software: "Unbound", role: "Looks up names for the spam filter and mail delivery, so spam blocklist checks work." },
};

/**
 * A service that should be running and is not. The virus scanner switched
 * off on purpose reports `state: "disabled"` and is not a problem.
 */
export function isDown(service: ServiceStatus): boolean {
  return service.state === "down";
}

export function serviceLabel(name: string): string {
  return SERVICE_INFO[name]?.label ?? name;
}

export function ServiceBadge({ service }: { service: ServiceStatus }) {
  if (service.state === "up") {
    return (
      <Badge tone="pass" icon={CircleCheck}>
        Running
      </Badge>
    );
  }
  return service.state === "disabled" ? (
    <Badge tone="neutral" icon={CircleMinus}>
      Off
    </Badge>
  ) : (
    <Badge tone="danger" icon={CircleX}>
      Down
    </Badge>
  );
}

export function ServiceRows({ services, detailed = false }: { services: ServiceStatus[]; detailed?: boolean }) {
  return (
    <ul className="divide-y divide-line">
      {services.map((service) => {
        const info = SERVICE_INFO[service.name];
        const help = serviceHelp(service);
        return (
          <li key={service.name} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 py-4">
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-[0.95rem] font-semibold">
                {info?.label ?? service.name}
                {info ? <span className="ml-2 font-mono text-xs font-normal text-muted">{info.software}</span> : null}
              </p>
              {detailed && info ? <p className="prose-body mt-0.5 text-sm text-muted">{info.role}</p> : null}
              {service.detail && (detailed || service.state !== "up") ? (
                <p className="mt-1 break-words text-sm text-ink/80">{service.detail}</p>
              ) : null}
              {detailed ? <p className="mt-1 text-xs text-muted">Checked {relativeTime(service.checkedAt)}</p> : null}
            </div>
            <span className="flex flex-col items-end gap-1.5">
              <ServiceBadge service={service} />
              {help ? <HowToFix href={help.url} label={help.label} /> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
