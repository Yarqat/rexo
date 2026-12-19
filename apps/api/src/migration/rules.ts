import { type FieldErrors, validationFailed } from '../common/errors';
import type { FolderMapping } from './presets';

/*
 * The same rules the migration agent applies (deployment/dovecot/migration-agent.py),
 * checked here first so a mistake is shown when the form is sent rather
 * than when the copy starts.
 */

const HOST_RE = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const SPECIAL_USE_RE = /^\\[A-Za-z]{2,20}$/;
const IPV4_RE = /^\d+\.\d+\.\d+\.\d+$/;

export interface SourceInput {
  host: string;
  port: number;
  tls: string;
  username: string;
  password?: string;
  listPrefix?: string;
}

function folderProblem(value: string): string | null {
  if (!value || value.length > 200) return 'A folder name is 1 to 200 characters.';
  if (CONTROL_RE.test(value)) return 'This folder name contains characters that are not allowed.';
  if (value.startsWith('-') || value.trim() !== value) return 'A folder name cannot start with a dash or a space.';
  return null;
}

export function sourceProblems(source: SourceInput, prefix = 'source'): FieldErrors {
  const fields: FieldErrors = {};
  const host = source.host.trim().toLowerCase();
  if (!HOST_RE.test(host) || IPV4_RE.test(host)) {
    fields[`${prefix}.host`] = 'Enter the old server\'s name, for example imap.example.com.';
  }
  if (!(source.port === 143 || source.port === 993 || (source.port >= 1024 && source.port <= 65535))) {
    fields[`${prefix}.port`] = 'The port must be 993, 143, or a number from 1024 to 65535.';
  }
  if (CONTROL_RE.test(source.username)) fields[`${prefix}.username`] = 'The user name contains characters that are not allowed.';
  if (source.password !== undefined && CONTROL_RE.test(source.password)) {
    fields[`${prefix}.password`] = 'The password contains characters that are not allowed.';
  }
  if (source.listPrefix) {
    const problem = folderProblem(source.listPrefix) ?? (/[*%]/.test(source.listPrefix) ? 'The folder prefix cannot contain * or %.' : null);
    if (problem) fields[`${prefix}.listPrefix`] = problem;
  }
  return fields;
}

export function folderRuleProblems(exclude: string[], folderMap: FolderMapping[]): FieldErrors {
  const fields: FieldErrors = {};
  exclude.forEach((mask, i) => {
    if (SPECIAL_USE_RE.test(mask)) return;
    const problem = folderProblem(mask);
    if (problem) fields[`exclude.${i}`] = problem;
  });
  folderMap.forEach((item, i) => {
    const from = folderProblem(item.from) ?? (/[*%]/.test(item.from) ? 'A folder to map cannot contain * or %.' : null);
    if (from) fields[`folderMap.${i}.from`] = from;
    const to = folderProblem(item.to) ?? (/[*%]/.test(item.to) ? 'A folder to copy into cannot contain * or %.' : null);
    if (to) fields[`folderMap.${i}.to`] = to;
    else if (item.from === item.to) fields[`folderMap.${i}.to`] = 'A folder cannot be mapped onto itself.';
  });
  return fields;
}

export function assertValid(fields: FieldErrors): void {
  if (Object.keys(fields).length > 0) throw validationFailed(fields);
}
