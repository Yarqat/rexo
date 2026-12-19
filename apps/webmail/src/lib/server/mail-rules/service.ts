import type { ImapFlow } from "imapflow";
import type { FilterRule, MailRulesState, VacationSettings } from "@/lib/shared/mail-rules";
import { HttpError } from "../errors";
import { internalApi } from "../internal-api";
import { gatherContacts } from "./contacts";
import { type ManageSieveClient, type ScriptInfo, SieveServerError, withManageSieve } from "./managesieve";
import {
  checkScriptSize,
  EMPTY_DATA,
  generateScript,
  isIncludableName,
  MANAGED_SCRIPT,
  parseScript,
  type ScriptData,
  toWire,
  validateRules,
  validateVacation,
} from "./sieve";

interface Session {
  address: string;
  password: string;
}

interface OrgRules {
  allowForwarding: boolean;
  aliases: string[];
  /** False when the API could not be asked; then nothing is assumed. */
  known: boolean;
}

/**
 * The forwarding switch and the mailbox's aliases come from the API. Filters
 * keep working when it cannot be reached: forwarding is then simply not
 * offered, and the aliases saved last time are kept.
 */
async function orgRules(address: string): Promise<OrgRules> {
  try {
    const r = await internalApi<{ allowForwarding: boolean; aliases: string[] }>(address, "/mail-rules", { timeoutMs: 5000 });
    return { allowForwarding: r.allowForwarding === true, aliases: Array.isArray(r.aliases) ? r.aliases : [], known: true };
  } catch {
    return { allowForwarding: false, aliases: [], known: false };
  }
}

interface Loaded {
  scripts: ScriptInfo[];
  mine: ScriptInfo | undefined;
  text: string | null;
  data: ScriptData;
  /** Webmail's script exists but was not written by webmail at all. */
  foreign: boolean;
  modified: boolean;
}

async function load(ms: ManageSieveClient): Promise<Loaded> {
  const scripts = await ms.listScripts();
  const mine = scripts.find((s) => s.name === MANAGED_SCRIPT);
  if (!mine) return { scripts, mine, text: null, data: EMPTY_DATA, foreign: false, modified: false };
  const text = await ms.getScript(MANAGED_SCRIPT);
  const parsed = parseScript(text);
  return { scripts, mine, text, data: parsed.data ?? EMPTY_DATA, foreign: parsed.data === null && text.trim() !== "", modified: parsed.modified };
}

/** Other filter sets that keep running after webmail's: the ones already included, and whichever is active now. */
function includesFor(loaded: Loaded, extra: string[] = []): string[] {
  const existing = new Set(loaded.scripts.map((s) => s.name));
  const active = loaded.scripts.filter((s) => s.active && s.name !== MANAGED_SCRIPT).map((s) => s.name);
  return [...new Set([...loaded.data.includes, ...active, ...extra])].filter((n) => isIncludableName(n) && (existing.has(n) || extra.includes(n))).slice(0, 5);
}

function toState(address: string, loaded: Loaded, org: OrgRules, data: ScriptData = loaded.data): MailRulesState {
  const includes = new Set(includesFor({ ...loaded, data }));
  return {
    address,
    rules: data.rules,
    vacation: data.vacation,
    forwardingAllowed: org.allowForwarding,
    aliases: org.known ? org.aliases : data.addresses,
    active: loaded.mine ? loaded.mine.active : true,
    modifiedElsewhere: loaded.modified,
    otherScripts: loaded.scripts
      .filter((s) => s.name !== MANAGED_SCRIPT)
      .map((s) => ({ name: s.name, active: s.active, included: includes.has(s.name) })),
    contactsCount: data.contacts.length,
  };
}

export async function loadMailRules(session: Session): Promise<MailRulesState> {
  const org = await orgRules(session.address);
  return withManageSieve(session, async (ms) => toState(session.address, await load(ms), org));
}

function freeName(scripts: ScriptInfo[], base: string): string {
  const taken = new Set(scripts.map((s) => s.name));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i += 1) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  throw new HttpError(409, "filters_name_taken", "There are too many filter sets on this mailbox. Delete some old ones in your mail app and try again.");
}

export interface SaveDeps {
  /** Runs a function on one of the session's IMAP connections (for the list of people written to). */
  imap: <R>(fn: (client: ImapFlow) => Promise<R>) => Promise<R>;
}

/**
 * Saves filters and/or the automatic reply into webmail's script, makes it
 * the active one, and keeps any filter set the person made in another app
 * running by including it.
 */
export async function saveMailRules(session: Session, body: unknown, deps: SaveDeps): Promise<MailRulesState> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "invalid_request", "The settings could not be read.");
  }
  const input = body as Record<string, unknown>;
  const unknown = Object.keys(input).filter((k) => k !== "rules" && k !== "vacation");
  if (unknown.length > 0 || (input.rules === undefined && input.vacation === undefined)) {
    throw new HttpError(400, "invalid_request", "Send filters or an automatic reply to save.");
  }

  const org = await orgRules(session.address);
  const newRules: FilterRule[] | undefined = input.rules === undefined ? undefined : validateRules(input.rules, { forwardingAllowed: org.allowForwarding });
  const newVacation: VacationSettings | undefined = input.vacation === undefined ? undefined : validateVacation(input.vacation);

  let contacts: string[] | null = null;
  if (newVacation?.enabled && newVacation.onlyContacts) {
    contacts = await deps.imap((client) => gatherContacts(client, [session.address, ...org.aliases]));
  }

  return withManageSieve(session, async (ms) => {
    const after = await persist(ms, org, (loaded, includes) => {
      let rules = newRules ?? loaded.data.rules;
      if (!org.allowForwarding) {
        // Dovecot refuses a filter set with forwarding while the organisation
        // does not allow it, which would stop every filter. Pause those filters.
        rules = rules.map((r) => (r.enabled && r.actions.some((a) => a.type === "forward") ? { ...r, enabled: false } : r));
      }
      const vacation = newVacation ?? loaded.data.vacation;
      return {
        v: 1,
        rules,
        vacation,
        includes,
        contacts: vacation.enabled && vacation.onlyContacts ? (contacts ?? loaded.data.contacts) : [],
        addresses: (org.known ? org.aliases : loaded.data.addresses).slice(0, 100),
        // Muted conversations and blocked senders live in the same script; saving filters keeps them.
        ...(loaded.data.mutes ? { mutes: loaded.data.mutes } : {}),
        ...(loaded.data.blocks ? { blocks: loaded.data.blocks } : {}),
      };
    });
    return toState(session.address, after, org);
  });
}

/**
 * Writes webmail's script from data built on what is stored now, makes it
 * the active one, and returns what was stored. A script with webmail's name
 * that webmail did not write is kept under another name (and kept running);
 * one edited elsewhere is kept as "-previous" before it is replaced.
 */
async function persist(ms: ManageSieveClient, org: OrgRules, build: (loaded: Loaded, includes: string[]) => ScriptData): Promise<Loaded> {
  {
    let loaded = await load(ms);
    const extraIncludes: string[] = [];

    if (loaded.mine && loaded.foreign) {
      // A script with webmail's name that webmail did not write: keep it
      // under another name, and keep it running if it was the active one.
      const keep = freeName(loaded.scripts, `${MANAGED_SCRIPT}-own`);
      await ms.renameScript(MANAGED_SCRIPT, keep);
      if (loaded.mine.active) extraIncludes.push(keep);
      loaded = { ...(await load(ms)) };
    } else if (loaded.mine && loaded.modified && loaded.text) {
      // Someone edited webmail's script elsewhere. Keep that version as a
      // separate, inactive script before replacing it.
      try {
        await ms.putScript(`${MANAGED_SCRIPT}-previous`, toWire(loaded.text));
      } catch {
        // A version Dovecot cannot compile was not running anyway.
      }
    }

    const data = build(loaded, includesFor(loaded, extraIncludes));
    if (!org.allowForwarding) {
      // Dovecot refuses a filter set with forwarding while the organisation
      // does not allow it, which would stop every filter. Pause those filters.
      data.rules = data.rules.map((r) => (r.enabled && r.actions.some((a) => a.type === "forward") ? { ...r, enabled: false } : r));
    }

    const script = generateScript(data);
    checkScriptSize(script);
    try {
      await ms.putScript(MANAGED_SCRIPT, toWire(script));
      await ms.setActive(MANAGED_SCRIPT);
    } catch (err) {
      if (err instanceof SieveServerError && err.status === "NO") {
        if (/QUOTA/i.test(err.code)) {
          throw new HttpError(400, "filters_too_large", "There is no room for more filters on this mailbox. Remove some filters or shorten the automatic reply.");
        }
        throw new HttpError(400, "filters_refused", `The mail server did not accept these filters: ${err.message.slice(0, 300)}`);
      }
      throw err;
    }
    return load(ms);
  }
}

/* ------------------- Reserved section: mute and block -------------------- */

/** Muted conversations and blocked senders, as stored in webmail's script. */
export async function loadReserved(session: Session): Promise<Required<Pick<ScriptData, "mutes" | "blocks">>> {
  return withManageSieve(session, async (ms) => {
    const { data } = await load(ms);
    return { mutes: data.mutes ?? [], blocks: data.blocks ?? [] };
  });
}

/**
 * Changes the reserved section and writes the script again, keeping the
 * filters and the automatic reply exactly as they are. `change` returns the
 * new lists from the stored ones.
 */
export async function changeReserved(
  session: Session,
  change: (current: Required<Pick<ScriptData, "mutes" | "blocks">>) => Pick<ScriptData, "mutes" | "blocks">,
): Promise<Required<Pick<ScriptData, "mutes" | "blocks">>> {
  const org = await orgRules(session.address);
  return withManageSieve(session, async (ms) => {
    const after = await persist(ms, org, (loaded, includes) => {
      const next = change({ mutes: loaded.data.mutes ?? [], blocks: loaded.data.blocks ?? [] });
      // The same key order as a script read back, so it is not taken for one changed elsewhere.
      return {
        v: 1,
        rules: loaded.data.rules,
        vacation: loaded.data.vacation,
        includes,
        contacts: loaded.data.contacts,
        addresses: (org.known ? org.aliases : loaded.data.addresses).slice(0, 100),
        ...(next.mutes && next.mutes.length > 0 ? { mutes: next.mutes } : {}),
        ...(next.blocks && next.blocks.length > 0 ? { blocks: next.blocks } : {}),
      };
    });
    return { mutes: after.data.mutes ?? [], blocks: after.data.blocks ?? [] };
  });
}
