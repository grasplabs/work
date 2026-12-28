import { brainUploadErrors } from "@grasp-os/shared/brain-sources";
import type { BrainSourceRef } from "@grasp-os/shared/brain-sources";
import { i18n } from "@lingui/core";

import type { CoreConnection } from "../core/core-connection.ts";
import { changeFailureText } from "../core/core-dropped-error.ts";
import type { Session } from "../core/core.ts";
import { loadFromCore, notLoadedText } from "../core/load-from-core.tsx";

// How the Sources page's parts ask core for the person's sources: a read or
// a change, its refusal said in the person's language.

type CoreSources = Session["brainSources"];

/** What a read from core came to. */
export type Read<T> =
  | { state: "loading" }
  | { state: "refused"; message: string; code?: string }
  | { state: "ready"; data: T };

/**
 * What `read` answers on the person's session, or why not, as every read
 * from core is (`loadFromCore`): within its deadline, and out of reach or
 * not found said in the person's language, with the reference to quote.
 */
export const readFrom = async <T>(
  core: CoreConnection,
  read: (sources: CoreSources) => Promise<T>
): Promise<Read<T>> => {
  const loaded = await loadFromCore(
    core,
    async (session) => await read(session.brainSources)
  );
  return loaded.state === "ready"
    ? loaded
    : { state: "refused", message: notLoadedText(loaded, i18n) ?? "" };
};

/**
 * What `change` answers on the person's session, or why not, with core's
 * code for an upload it refused. Outside the components, as the React
 * Compiler can't compile `try`.
 */
export const changeIn = async <T>(
  core: CoreConnection,
  change: (sources: CoreSources) => Promise<T>
): Promise<Read<T>> => {
  try {
    const data = await core.withSession(
      async (session) => await change(session.brainSources)
    );
    return { state: "ready", data };
  } catch (error) {
    const code = brainUploadErrors.codeOf(error);
    return {
      state: "refused",
      message: changeFailureText(error),
      ...(code === undefined ? {} : { code }),
    };
  }
};

/**
 * Whether `answer` is a delete refused as not found: one done before, its
 * answer lost, or one they may no longer make (an admin no longer one).
 * The page reads again what is there, rather than say which.
 */
export const notFound = (answer: Read<unknown>): boolean =>
  answer.state === "refused" && answer.code === "brain.upload_not_found";

/** A source's key, for React. */
export const keyOf = ({ producer, id }: BrainSourceRef): string =>
  `${producer}:${id}`;
