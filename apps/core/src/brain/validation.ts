import {
  principalMaxLength,
  restoringNow,
  wellFormedString,
} from "@grasp-os/brain/contract";
import { brainExportErrors } from "@grasp-os/shared/brain-exports";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import type { z } from "zod";

/** Whether `error` is the Brain's refusal while it restores an export (contract.ts `restoringNow`): a wait, not a failure. */
export const isBrainRestoring = (error: unknown): boolean =>
  error instanceof Error && error.message === restoringNow;

/**
 * `add`, its refusal while the Brain restores an export (contract.ts
 * `restoringNow`) answered as `brain.restoring`: a code a producer makes
 * the add again for, later, as after any failure of an add.
 */
export const whileNotRestoring = async <T>(
  add: () => Promise<T>
): Promise<T> => {
  try {
    return await add();
  } catch (error) {
    if (error instanceof Error && error.message === restoringNow) {
      throw brainExportErrors.create("brain.restoring");
    }
    throw error;
  }
};

/** A team's group name starts with this; the rest is the team's ID. */
export const teamPrefix = "team:";

/** A person's or a team's ID, as core passes it: never empty. */
export const idSchema = wellFormedString()
  .min(1)
  .max(principalMaxLength - teamPrefix.length);

/**
 * `input` as `schema` reads it, or refused as `brain.request_invalid`: an expected
 * error, so a caller over RPC gets that code, the audit log that reason,
 * and the log no stack. It names nothing of the input, not even its paths:
 * a key a caller sent is theirs.
 */
export const checked = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw brainSourceErrors.create("brain.request_invalid");
  }
  return result.data;
};

/**
 * A team, as the Brain's group: named by kind, so no other kind of group
 * core names later can take its name. Its ID is checked first, whether a
 * caller passed it or core's own records hold it.
 */
export const teamGroup = (teamId: string): string =>
  `${teamPrefix}${checked(idSchema, teamId)}`;
