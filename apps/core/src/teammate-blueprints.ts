import { actorOf } from "@grasp-os/shared/audit";
import { soulSchemaUrl } from "@grasp-os/shared/definition-formats";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { blueprintIdSchema } from "@grasp-os/shared/ids";
import { canonicalText } from "@grasp-os/shared/json";
import { playbookToShare } from "@grasp-os/shared/playbook-parts";
import { holdsKnownCredential } from "@grasp-os/shared/redact";
import type { Identity } from "@grasp-os/shared/rpc";
import { teammateInputs } from "@grasp-os/shared/teammates";
import type {
  Input,
  Key,
  SoulDefinition,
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
  mayActSql,
  eventFor,
  requireTeammate,
  publicOf,
  refuse,
} from "./teammate-access.ts";

// Only an active owner can publish. Take the profile from that generation
// and the reviewed text from the request. Never read a teammate's object,
// even to fill in an omitted playbook. What everyone sees of it is its ID and
// what it says it does (teammate-access.ts `publicOf`); Get alone reads the
// rest.
// The withdrawal trigger covers loss of ownership, including removal. A
// suspended owner keeps the teammate, so their edition only hides meanwhile.
// A stale take-down or Get names the old edition, never its replacement.
const markBlueprint = async (
  env: Env,
  by: Identity,
  input: Input<"markBlueprint">
) => {
  const { teammateId, name, role, hue, shape, variant, starter } = publicOf(
    await requireTeammate(env, by.userId, input, "owner", "working")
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
    variant,
    starter,
    description: input.description,
    // Reviewed or not, what the owner noted is about them.
    playbook: playbookToShare(input.playbook),
  };
  const texts = [name, role, input.description, input.playbook];
  if (texts.some(holdsKnownCredential)) {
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
      sql`${mayActSql(by.userId)} and exists(select 1 from teammates where id=${teammateId}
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
      and ((marked_by=${by.userId} and ${mayActSql(by.userId)}) or ${mayActSql(by.userId, true)})`)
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
