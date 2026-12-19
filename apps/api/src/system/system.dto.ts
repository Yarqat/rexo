import { IsBoolean, IsString, MaxLength, MinLength } from 'class-validator';

/** A git commit id, whole and as the first 7 characters GitHub shows. */
export class CommitDto {
  full!: string;
  short!: string;
}

export class SystemVersionDto {
  /**
   * The installed product version, such as 1.0.0. Null when not known: a
   * server installed from a branch before the VERSION file existed, until
   * its next update (its commit is in installedCommit).
   */
  installed!: string | null;
  /** The commit of the installed source, when known. */
  installedCommit!: CommitDto | null;
  /** What it was installed from: a release tag, a branch such as main, or local. Null when not known. */
  installedRef!: string | null;
  /** True for a signed release whose signature and checksum were checked when it was installed. */
  installedSigned!: boolean;
  /** release: compared with the newest signed release. branch: with the head of the branch, while no release is published. */
  channel!: 'release' | 'branch';
  /** The newest release tag, or the commit id at the head of the branch. Null until GitHub has answered once. */
  latest!: string | null;
  /**
   * The newest product version: the release tag without "v", or on a branch
   * the version in the branch's VERSION file when it is higher than the
   * installed one. Null otherwise.
   */
  latestVersion!: string | null;
  /** Branch only: the commit at the head of the branch. */
  latestCommit!: CommitDto | null;
  /**
   * True when `sudo rexo update` (or Update now) would install something
   * newer: on a branch, when the head is a commit this server does not have;
   * on releases, when the newest release is a higher version.
   */
  updateAvailable!: boolean;
  /** Branch only: commits this install does not have yet, when GitHub could count them. */
  newChanges!: number | null;
  /** The release's name, or the branch name. */
  releaseName!: string | null;
  /** The release notes on GitHub, or the list of new changes on the branch. */
  releaseUrl!: string | null;
  /** When the release was published, or when the newest change on the branch was made. */
  publishedAt!: string | null;
  /** When GitHub last answered. Null when it never has. */
  checkedAt!: string | null;
  /** Why the last check failed, or null. The other fields then hold the last good answer. */
  checkError!: string | null;
  /** Whether the server asks GitHub every 6 hours. The owner can change this. */
  automaticCheck!: boolean;
  /** REXO_UPDATE_CHECK=off on the server: GitHub is never asked, and this cannot be changed in the admin panel. */
  checksOffOnServer!: boolean;
  /** When the next automatic check is due, or null when they are off. */
  nextCheckAt!: Date | null;
  /** Whether Update now can run on this server. */
  oneClickAvailable!: boolean;
  /**
   * Why it cannot: not_installed (the server was installed before updates
   * from the admin panel existed; `sudo rexo update` once adds them) or
   * no_scheduler (the system has neither systemd nor Alpine's periodic jobs).
   */
  oneClickReason!: 'not_installed' | 'no_scheduler' | null;
  /** How the server picks up a request: systemd (at once) or periodic (within 15 minutes). */
  oneClickMode!: 'systemd' | 'periodic' | null;
}

export class UpdateCheckSettingsDto {
  /** Ask GitHub for the latest version every 6 hours. */
  @IsBoolean()
  automaticCheck!: boolean;
}

export class StartUpdateDto {
  /** Your current password. Updating restarts every service, so it is asked for again. */
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  currentPassword!: string;
}

export class ReleaseNewsDto {
  /** The address this server last signed up for security alerts and release news, or null. */
  email!: string | null;
  /** When that sign-up was sent or tried. */
  at!: string | null;
  /** sent, or failed (rexo.email could not be reached; it is not tried again on its own). Null when never signed up. */
  status!: 'sent' | 'failed' | null;
}

export class UpdateStatusDto {
  /**
   * idle: no update has been started from the admin panel. requested: the
   * server has not picked up the request yet. running, then succeeded,
   * failed or rolled-back (the new version did not start, so the previous
   * one was put back).
   */
  state!: 'idle' | 'requested' | 'running' | 'succeeded' | 'failed' | 'rolled-back';
  /** The version the last update started from. */
  from!: string | null;
  /** The version it went to, once known. */
  to!: string | null;
  startedAt!: string | null;
  finishedAt!: string | null;
  /** One sentence about how it went. */
  message!: string | null;
  /** When Update now was last pressed, and by whom. */
  requestedAt!: Date | null;
  requestedBy!: string | null;
  /** The version installed right now: 1.2.3, 1.2.3+4be21d0 on a branch, or 4be21d0 when only the commit is known. */
  installed!: string;
  /** The last 200 lines of the update's output. */
  log!: string[];
}
