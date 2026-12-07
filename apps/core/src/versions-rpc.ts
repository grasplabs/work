import type { FileDiff } from "@grasp-os/shared/apps";
import { draftErrors } from "@grasp-os/shared/drafts";
import type {
  DraftCheckpoint,
  Version,
  VersionsApi,
} from "@grasp-os/shared/drafts";
import type { Subject } from "@grasp-os/shared/subject";
import { z } from "zod";

import { diffFiles } from "./apps.ts";
import { draftKinds, restoreVersion, subjectOf } from "./publish.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";

// A signed-in person's `versions`: each App's and workflow's versions,
// read as its kind reads them (`DraftKind.versions`), their files by
// their builders alone, and restored as the draft (publish.ts).

/** A draft revision as the page sends it: a count of writes. */
const revisionSchema = z.int().min(0);

/** A signed-in person's `versions`. */
export class VersionsRpc extends CoreRpcTarget implements VersionsApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(subject: Subject, before?: number): Promise<Version[]> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      return await draftKinds[kind].versions.list(this.#env, by, id, before);
    });
  }

  async get(subject: Subject, version: number): Promise<Version> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      return await draftKinds[kind].versions.get(this.#env, by, id, version);
    });
  }

  /** Every file of `version`, exactly as published, for its builders. */
  async files(
    subject: Subject,
    version: number
  ): Promise<Record<string, string>> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const found = await draftKinds[kind].readable(this.#env, by, id);
      return Object.fromEntries(
        await draftKinds[kind].versionFiles(this.#env, found, version)
      );
    });
  }

  async diff(subject: Subject, from: number, to: number): Promise<FileDiff[]> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const found = await draftKinds[kind].readable(this.#env, by, id);
      const filesOf = async (version: number) =>
        await draftKinds[kind].versionFiles(this.#env, found, version);
      const [before, after] = await Promise.all([filesOf(from), filesOf(to)]);
      return diffFiles(before, after);
    });
  }

  /**
   * Makes `version` the draft again, as its next checkpoint, over the
   * `revision` the person read (publish.ts, `restoreVersion`): nothing
   * live changes until they publish it.
   */
  async restore(
    subject: Subject,
    version: number,
    revision: number
  ): Promise<DraftCheckpoint> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      return await restoreVersion(
        this.#env,
        draftKinds[kind],
        by,
        id,
        version,
        draftErrors.parse("draft.invalid", revisionSchema, revision)
      );
    });
  }
}
