/**
 * Which steps the first-time setup and the "Add a domain" wizard show. A
 * domain the server owner adds comes back verified, so its "Prove
 * ownership" step is left out and the wizard goes straight to the DNS
 * records. An organisation administrator's domain, or an owner's domain
 * added before this, still has the step.
 */

interface MaybeVerified {
  /** `verifiedAt` rather than `status`: a suspended domain may still be verified. */
  verifiedAt: string | null;
}

export type SetupStage = "account" | "domain" | "prove" | "dns" | "mailbox" | "ready";
export type SetupPhase = "dns" | "mailbox" | "done";

const SETUP_LABEL: Record<SetupStage, string> = {
  account: "Your account",
  domain: "Your domain",
  prove: "Prove ownership",
  dns: "DNS records",
  mailbox: "First mailbox",
  ready: "Ready",
};

/** True when the domain still needs its TXT proof. */
export function needsProof(domain: MaybeVerified | null | undefined): boolean {
  return Boolean(domain) && domain?.verifiedAt === null;
}

/** The setup stages, with "Prove ownership" only while the domain still needs it. */
export function setupStages(domain: MaybeVerified | null | undefined): SetupStage[] {
  return needsProof(domain)
    ? ["account", "domain", "prove", "dns", "mailbox", "ready"]
    : ["account", "domain", "dns", "mailbox", "ready"];
}

/** Where the signed-in owner is in setup. */
export function setupStage(domain: MaybeVerified | null | undefined, phase: SetupPhase): SetupStage {
  if (!domain) return "domain";
  if (domain.verifiedAt === null) return "prove";
  return phase === "dns" ? "dns" : phase === "mailbox" ? "mailbox" : "ready";
}

export function setupStepper(domain: MaybeVerified | null | undefined, stage: SetupStage): { steps: string[]; current: number } {
  const stages = setupStages(domain);
  return { steps: stages.map((s) => SETUP_LABEL[s]), current: Math.max(0, stages.indexOf(stage)) };
}

export type NewDomainStage = "details" | "prove" | "dns" | "done";

const NEW_DOMAIN_LABEL: Record<NewDomainStage, string> = {
  details: "Domain details",
  prove: "Prove ownership",
  dns: "DNS records",
  done: "Done",
};

/**
 * The "Add a domain" wizard. Before the domain exists the proof step is
 * shown only to someone who will need it (not the server owner).
 */
export function newDomainStages(domain: MaybeVerified | null | undefined, owner: boolean): NewDomainStage[] {
  const proof = domain ? domain.verifiedAt === null : !owner;
  return proof ? ["details", "prove", "dns", "done"] : ["details", "dns", "done"];
}

export function newDomainStage(
  domainId: string | null,
  domain: MaybeVerified | null | undefined,
  finished: boolean,
  owner: boolean,
): NewDomainStage {
  if (!domainId) return "details";
  // Still loading: the step the owner's domain will be on, or the proof.
  if (!domain) return owner ? "dns" : "prove";
  if (domain.verifiedAt === null) return "prove";
  return finished ? "done" : "dns";
}

export function newDomainStepper(
  domain: MaybeVerified | null | undefined,
  owner: boolean,
  stage: NewDomainStage,
): { steps: string[]; current: number } {
  const stages = newDomainStages(domain, owner);
  return { steps: stages.map((s) => NEW_DOMAIN_LABEL[s]), current: Math.max(0, stages.indexOf(stage)) };
}
