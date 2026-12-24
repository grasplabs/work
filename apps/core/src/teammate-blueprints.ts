import { actorOf } from "@grasp-os/shared/audit";
import { soulSchemaUrl } from "@grasp-os/shared/definition-formats";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { blueprintIdSchema } from "@grasp-os/shared/ids";
import { canonicalText } from "@grasp-os/shared/json";
import { holdsKnownCredential } from "@grasp-os/shared/redact";
import type { Identity } from "@grasp-os/shared/rpc";
import { teammateInputs } from "@grasp-os/shared/teammates";
import type {
  Input,
  Key,
  SoulDefinition,
  TeammateBlueprint,
  TeammateBlueprintsApi,
} from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { z } from "zod";

import { auditedBatch, outboxedEventWhere } from "./audit-outbox.ts";
import { blueprints } from "./db/core/schema.ts";
import { insertWhere } from "./db/insert-where.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import {
  createProfile,
  eligible,
  eventFor,
  live,
  publicOf,
  publishedTeammate,
  readSoul,
  refuse,
} from "./teammate-access.ts";
import type { StoredSoul } from "./teammate-access.ts";
import { pageOf } from "./teammate-input.ts";
import { isOutdated } from "./versions.ts";

// Only an active owner can publish. Take the profile from that generation
// and the reviewed text from the request. Never read a desk, even to fill
// in an omitted playbook. List and Get read only this public snapshot.
// The withdrawal trigger covers loss of ownership, including removal. A
// suspended owner keeps the teammate, so their edition only hides meanwhile.
// A stale take-down or Get names the old edition, never its replacement.
const listBlueprints = async (
  env: Env,
  by: Identity,
  input: Input<"listBlueprints">
) => {
  const page = pageOf(input);
  const rows = await drizzle(env.DB).all<
    Omit<TeammateBlueprint, "definition"> & StoredSoul & { at: number }
  >(sql`
    select b.id,b.teammate_id teammateId,b.definition,b.definition_hash definitionHash,
      b.marked_by markedBy,u.name makerName,b.marked_at at
    from blueprints b join users u on u.id=b.marked_by
    where ${publishedTeammate} and ${eligible(by.userId)}
      and (b.marked_at,b.id)<(${page.at ?? Number.MAX_SAFE_INTEGER},${page.id})
    order by b.marked_at desc,b.id desc limit ${page.limit + 1}`);
  const result = page.finish(rows, (item) => [item.at, item.id]);
  const items = await Promise.all(
    result.items.map(async (row) => {
      try {
        const { id, teammateId, markedBy, makerName } = row;
        return {
          id,
          teammateId,
          markedBy,
          makerName,
          definition: await readSoul(row),
        };
      } catch (error) {
        // One old edition must not hide everyone else's current ones.
        if (!isOutdated(error)) {
          throw error;
        }
        return null;
      }
    })
  );
  return { items: items.filter((item) => item !== null), next: result.next };
};

const markBlueprint = async (
  env: Env,
  by: Identity,
  input: Input<"markBlueprint">
) => {
  const { teammateId, name, role, hue, shape, starter } = publicOf(
    await live(env, by.userId, input, "owner", true)
  );
  if (!name || !role) {
    return refuse("invalid");
  }
  const soul: SoulDefinition = {
    $schema: soulSchemaUrl,
    name,
    role,
    hue,
    shape,
    starter,
    description: input.description,
    playbook: input.playbook,
  };
  if (Object.values(soul).some(holdsKnownCredential)) {
    return refuse("credential_found");
  }
  const definition = canonicalText(soul);
  const id = blueprintIdSchema.parse(crypto.randomUUID());
  const snapshot = {
    id,
    definition,
    definitionHash: await sha256Hex(definition),
    markedBy: by.userId,
    markedAt: new Date(),
  };
  const db = drizzle(env.DB);
  const event = eventFor(actorOf(by), input, "changed", {
    field: "blueprint",
    operation: "marked",
    blueprint: id,
  });
  const [written] = await auditedBatch(env, db, [
    insertWhere(
      db,
      blueprints,
      {
        ...snapshot,
        teammateId,
        name: null,
        description: null,
        appId: null,
        version: null,
        tree: null,
        permissions: null,
        workflows: null,
      },
      sql`${eligible(by.userId)} and exists(select 1 from teammates where id=${teammateId}
      and generation=${input.generation} and owner_id=${by.userId} and state='active')`
    )
      .onConflictDoUpdate({ target: blueprints.teammateId, set: snapshot })
      .returning({ id: blueprints.id }),
    outboxedEventWhere(db, event, sql`changes()>0`),
  ]);
  return written.length ? { id } : refuse("conflict");
};

const unmarkBlueprint = async (
  env: Env,
  by: Identity,
  { blueprint }: Input<"unmarkBlueprint">
) => {
  const db = drizzle(env.DB);
  const current = async () =>
    await db.get<Key | undefined>(sql`
    select b.teammate_id teammateId,t.generation
    from blueprints b join teammates t on t.id=b.teammate_id
    where b.id=${blueprint}`);
  const source = await current();
  if (source === undefined) {
    return;
  }
  const event = eventFor(actorOf(by), source, "changed", {
    field: "blueprint",
    operation: "unmarked",
    blueprint,
  });
  const [removed] = await auditedBatch(env, db, [
    db
      .delete(blueprints)
      .where(sql`teammate_id=${source.teammateId} and id=${blueprint}
      and ((marked_by=${by.userId} and ${eligible(by.userId)}) or ${eligible(by.userId, true)})`)
      .returning({ id: blueprints.id }),
    outboxedEventWhere(db, event, sql`changes()>0`),
  ]);
  if (!removed.length && (await current()) !== undefined) {
    refuse("forbidden");
  }
};

/** Runs a call as its signed-in person, never a guest or Grasp's staff (`TeammatesRpc`). */
export type Run = <I, T>(
  schema: z.ZodType<I>,
  input: I,
  run: (by: Identity, key: I) => Promise<T>
) => Promise<T>;

export class TeammateBlueprintsRpc
  extends CoreRpcTarget
  implements TeammateBlueprintsApi
{
  readonly #env: Env;
  readonly #run: Run;

  constructor(env: Env, run: Run) {
    super();
    this.#env = env;
    this.#run = run;
  }
  async list(input: Input<"listBlueprints">) {
    return await this.#run(
      teammateInputs.listBlueprints,
      input,
      async (by, key) => await listBlueprints(this.#env, by, key)
    );
  }
  async mark(input: Input<"markBlueprint">) {
    return await this.#run(
      teammateInputs.markBlueprint,
      input,
      async (by, key) => await markBlueprint(this.#env, by, key)
    );
  }
  async unmark(input: Input<"unmarkBlueprint">) {
    await this.#run(teammateInputs.unmarkBlueprint, input, async (by, key) => {
      await unmarkBlueprint(this.#env, by, key);
    });
  }
  async create(input: Input<"createFromBlueprint">) {
    return await this.#run(
      teammateInputs.createFromBlueprint,
      input,
      async (by, key) => await createProfile(this.#env, by, key)
    );
  }
}
