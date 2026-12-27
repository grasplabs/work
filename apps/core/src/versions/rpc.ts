import type { FileDiff } from "@grasp-os/shared/apps";
import { draftErrors } from "@grasp-os/shared/drafts";
import type {
  DraftCheckpoint,
  SubjectVersion,
  VersionsApi,
} from "@grasp-os/shared/drafts";
import type { Subject } from "@grasp-os/shared/subject";
import { z } from "zod";

import { diffFiles } from "../apps/apps.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { CoreRpcTarget } from "../rpc/target.ts";
import { draftKinds, restoreVersion, subjectOf } from "./publish.ts";

// A signed-in person's `versions`: each App's and workflow's versions,
// read as its kind reads them (`DraftKind.versions`), their files and
// definitions by their builders alone, and restored as the draft
// (publish.ts).

/**
 * A version's definition as one entry of a diff, named `definition`, its
 * JSON laid out a member a line so a change shows where it is; none for
 * a version without one.
 */
const definitionEntry = (text: string | null): Map<string, string> =>
  text === null
    ? new Map<string, string>()
    : new Map<string, string>([
        ["definition", `${JSON.stringify(JSON.parse(text), null, 2)}\n`],
      ]);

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

  async list(subject: Subject, before?: number): Promise<SubjectVersion[]> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      return await draftKinds[kind].versions.list(this.#env, by, id, before);
    });
  }

  async get(subject: Subject, version: number): Promise<SubjectVersion> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      return await draftKinds[kind].versions.get(this.#env, by, id, version);
    });
  }

  /**
   * `version`'s own definition, exactly as published, for its builders
   * (`DraftKind.versionDefinition`); null for one Grasp no longer reads.
   */
  async definition(subject: Subject, version: number): Promise<string | null> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const found = await draftKinds[kind].readable(this.#env, by, id);
      return await draftKinds[kind].versionDefinition(
        this.#env,
        found,
        version
      );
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

  /**
   * How version `to` differs from `from`, for its builders: its files by
   * path, after its definition, as one entry named `definition`.
   */
  async diff(subject: Subject, from: number, to: number): Promise<FileDiff[]> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const found = await draftKinds[kind].readable(this.#env, by, id);
      const read = async (version: number) =>
        await Promise.all([
          draftKinds[kind].versionFiles(this.#env, found, version),
          draftKinds[kind].versionDefinition(this.#env, found, version),
        ]);
      const [[before, defined], [after, defines]] = await Promise.all([
        read(from),
        read(to),
      ]);
      return [
        ...diffFiles(definitionEntry(defined), definitionEntry(defines)),
        ...diffFiles(before, after),
      ];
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
