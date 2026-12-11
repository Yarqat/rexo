/** Filters and automatic replies, as they cross the wire between the browser and `/mailapi/mail-rules`. */

export type TextMatch = "contains" | "is" | "notContains";

export type FilterCondition =
  | { field: "from" | "to" | "subject"; match: TextMatch; value: string }
  | { field: "header"; name: string; match: TextMatch; value: string }
  | { field: "size"; comparison: "over" | "under"; kb: number }
  | { field: "attachment" };

export type FilterAction =
  | { type: "move"; folder: string }
  | { type: "markRead" }
  | { type: "flag" }
  | { type: "forward"; to: string; keepCopy: boolean }
  | { type: "discard" }
  | { type: "stop" };

export interface FilterRule {
  id: string;
  name: string;
  enabled: boolean;
  /** "all": every condition must match; "any": one is enough. */
  match: "all" | "any";
  conditions: FilterCondition[];
  actions: FilterAction[];
}

export interface VacationSettings {
  enabled: boolean;
  /** First and last day, "YYYY-MM-DD", in the person's time zone; null for no limit. */
  startDate: string | null;
  endDate: string | null;
  /** UTC offsets ("+0100") for those days, from the browser. */
  startZone: string;
  endZone: string;
  subject: string;
  message: string;
  /** Reply to the same sender at most once in this many days. */
  days: number;
  /** Only reply to people this mailbox has sent mail to. */
  onlyContacts: boolean;
}

export interface OtherScript {
  name: string;
  active: boolean;
  /** Runs after Rexo's filters because it was the active filter set before. */
  included: boolean;
}

export interface MailRulesState {
  address: string;
  rules: FilterRule[];
  vacation: VacationSettings;
  /** The organisation allows forwarding; otherwise forward actions are not offered and do not run. */
  forwardingAllowed: boolean;
  /** Aliases that deliver to this mailbox; automatic replies answer mail sent to them too. */
  aliases: string[];
  /** False when another app has made its own filter set the active one. */
  active: boolean;
  /** Rexo's filter set was changed in another app since webmail last saved it. */
  modifiedElsewhere: boolean;
  otherScripts: OtherScript[];
  /** How many addresses "only people I have written to" currently covers. */
  contactsCount: number;
}

export interface MailRulesUpdate {
  rules?: FilterRule[];
  vacation?: VacationSettings;
}

export const LIMITS = {
  rules: 100,
  conditions: 10,
  actions: 10,
  forwards: 4,
  text: 200,
  subject: 200,
  message: 4000,
  minDays: 1,
  maxDays: 30,
  maxKb: 1024 * 1024,
} as const;

export const DEFAULT_VACATION: VacationSettings = {
  enabled: false,
  startDate: null,
  endDate: null,
  startZone: "+0000",
  endZone: "+0000",
  subject: "",
  message: "",
  days: 7,
  onlyContacts: false,
};
