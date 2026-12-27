/**
 * Whom a session says it runs for, and what its process may be kept for: an
 * owner, its sub-owner, a platform program or an App release, each read
 * from the headers core sends (apps/core/src/sandbox/headers.ts) and
 * refused where core couldn't have named it so.
 */
import type { IncomingMessage } from "node:http";

import {
  sandboxProgramHeader,
  sandboxReleaseHeader,
  sandboxSubOwnerHeader,
} from "../../../apps/core/src/sandbox/headers.ts";

/** An owner as core names one: an App's ID, or `person:` and a person's. */
export const ownerPattern = /^[A-Za-z0-9:_.-]{1,200}$/u;

/**
 * A sub-owner's key, under its owner: the same App's builds and its own
 * code are two owners' sub-owners, never one. The separator is outside
 * `ownerPattern`, so no two pairs share a key.
 */
export const placeOf = (owner: string, subOwner: string): string =>
  `${owner} ${subOwner}`;

/** A platform program's key as core names one (`sandboxProgramHeader`). */
const programPattern = /^[A-Za-z0-9:_.-]{1,200}$/u;

/**
 * The program a session names (`sandboxProgramHeader`): undefined for none, null
 * for one it may not name, as it is no key, or the session is a child or
 * not a platform owner's.
 */
const programOf = (
  request: IncomingMessage,
  owner: string,
  parent: string | undefined,
  platformOwners: readonly string[]
): string | undefined | null => {
  const named = request.headers[sandboxProgramHeader];
  if (named === undefined) {
    return undefined;
  }
  return typeof named === "string" &&
    programPattern.test(named) &&
    parent === undefined &&
    platformOwners.includes(owner)
    ? named
    : null;
};

/** What every App release's kept key starts with: no program's key holds a space. */
const releasePrefix = "release ";

/**
 * The key a session names an App release by (`sandboxReleaseHeader`), as the
 * supervisor keeps its process: undefined for none, null for one it may
 * not name, as it is no key or the session is a child (which runs on its
 * parent's reserve, never kept). Bound to the session's owner: the key
 * holds the owner, apart from the release by a space, outside both
 * patterns, so one owner's release is never another's, nor a program's.
 */
const releaseOf = (
  request: IncomingMessage,
  owner: string,
  parent: string | undefined
): string | undefined | null => {
  const named = request.headers[sandboxReleaseHeader];
  if (named === undefined) {
    return undefined;
  }
  return typeof named === "string" &&
    programPattern.test(named) &&
    parent === undefined
    ? `${releasePrefix}${owner} ${named}`
    : null;
};

/** Whether `key`, a process's kept key, is an App release's (`releaseOf`), not a program's. */
export const isRelease = (key: string): boolean =>
  key.startsWith(releasePrefix);

/** What a kept key's events are named by: `program` or `release`. */
export const keptKind = (key: string): "program" | "release" =>
  isRelease(key) ? "release" : "program";

/**
 * What a session's process is kept for, if anything (processes.ts): core's
 * own program, by its key, for a top-level session of a platform owner
 * only, never App code's (`programOf`); or the owner's App release, by its
 * key, for a top-level session that names no program (`releaseOf`). Why
 * the session is refused when it names one it may not.
 */
export const keptKeyOf = (
  request: IncomingMessage,
  owner: string,
  parent: string | undefined,
  platformOwners: readonly string[]
): string | undefined | [number, string] => {
  const named = programOf(request, owner, parent, platformOwners);
  if (named === null) {
    return [
      400,
      `Only a platform owner's own session may name ${sandboxProgramHeader}.`,
    ];
  }
  const release = releaseOf(request, owner, parent);
  if (release === null || (release !== undefined && named !== undefined)) {
    return [
      400,
      `Only a top-level session that names no program may name ${sandboxReleaseHeader}.`,
    ];
  }
  return named ?? release;
};

/**
 * The sub-owner a session names (`sandboxSubOwnerHeader`): undefined for none,
 * null for one that is no owner's name.
 */
export const subOwnerOf = (
  request: IncomingMessage
): string | undefined | null => {
  const named = request.headers[sandboxSubOwnerHeader];
  if (named === undefined) {
    return undefined;
  }
  return typeof named === "string" && ownerPattern.test(named) ? named : null;
};
