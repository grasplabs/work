import { actorOf } from "@grasp-os/shared/audit";
import type { Identity } from "@grasp-os/shared/rpc";
import { teammateErrors, teammateInputs } from "@grasp-os/shared/teammates";
import type {
  Input,
  Key,
  RehearsalResult,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { teammateObject } from "./durable-objects.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import {
  createProfile,
  digest,
  eligible,
  live,
  names,
  profileOf,
  publicOf,
  refuse,
  rightsOf,
} from "./teammate-access.ts";
import type { Row } from "./teammate-access.ts";
import { pageOf, targetOf } from "./teammate-input.ts";

export class TeammatesRpc extends CoreRpcTarget implements TeammatesApi {
  readonly #env: Env;
  readonly #check: SessionCheck;
  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }
  async #run<I, T>(
    schema: z.ZodType<I>,
    input: I,
    run: (by: Identity, key: I) => Promise<T>
  ) {
    return await withPerson(this.#check, async (by) => {
      if (by.staff || by.guest) {
        return refuse("forbidden");
      }
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        return refuse("invalid");
      }
      await rightsOf(this.#env, by.userId);
      return await run(by, parsed.data);
    });
  }
  #desk(key: Key) {
    return teammateObject(this.#env, key.teammateId);
  }
  async capabilities() {
    return await withPerson(this.#check, async (by) => {
      const { canCreate } = await rightsOf(this.#env, by.userId);
      return { available: true, canCreate };
    });
  }
  async people(input: Input<"people">): ReturnType<TeammatesApi["people"]> {
    return await this.#run(teammateInputs.people, input, async (by, key) => {
      const page = await pageOf(this.#env, by.userId, "people", key);
      const rows = await drizzle(this.#env.DB).all<{
        userId: string;
        name: string;
        teams: string;
        email: string | null;
        sort: string;
      }>(
        sql`select u.id userId,u.name,case when ${eligible(by.userId, true)} then u.email else null end email,lower(u.name) sort,(select json_group_array(t.name) from teams t join team_members m on t.id=m.team_id where m.user_id=u.id) teams from users u where ${eligible(sql`u.id`)} and instr(lower(u.name),lower(${key.query ?? ""})) and (lower(u.name),u.id)>(${page.at ?? ""},${page.id}) order by sort,u.id limit ${page.limit + 1}`
      );
      const result = await page.finish(rows, (item) => [
        item.sort,
        item.userId,
      ]);
      const { admin } = await rightsOf(this.#env, by.userId);
      return {
        items: result.items.map(({ userId, name, teams, email }) => ({
          email: admin ? email : null,
          userId,
          name,
          teamNames: z.array(z.string()).parse(JSON.parse(teams)),
        })),
        next: result.next,
      };
    });
  }
  async list(input: Input<"list">): ReturnType<TeammatesApi["list"]> {
    return await this.#run(teammateInputs.list, input, async (by, key) => {
      const page = await pageOf(this.#env, by.userId, "list", key);
      const mine = key.view === "mine";
      const sort = mine ? sql`created_at` : sql`lower(name)`;
      const rows = await drizzle(this.#env.DB).all<
        Row & { sort: string | number }
      >(
        sql`select *,${names},${sort} sort from teammates where state!='erased' and ${mine ? sql`(owner_id=${by.userId} or backup_id=${by.userId})` : sql`1`} and ${key.ownerId === undefined ? sql`1` : sql`owner_id=${key.ownerId}`} and instr(lower(name||' '||role||' '||coalesce(owner_name,'')),lower(${key.query ?? ""})) and (${sort},id)>(${page.at ?? (mine ? 0 : "")},${page.id}) order by sort,id limit ${page.limit + 1}`
      );
      const result = await page.finish(rows, (item) => [item.sort, item.id]);
      await rightsOf(this.#env, by.userId);
      return { items: result.items.map(publicOf), next: result.next };
    });
  }
  async calendarOptions(
    input: Input<"calendarOptions">
  ): ReturnType<TeammatesApi["calendarOptions"]> {
    return await this.#run(
      teammateInputs.calendarOptions,
      input,
      async (by, key) => {
        const { calendarOptions } = await import("./teammate-calendar.ts");
        return await calendarOptions(this.#env, by, key);
      }
    );
  }
  async calendar(
    input: Input<"calendar">
  ): ReturnType<TeammatesApi["calendar"]> {
    return await this.#run(
      teammateInputs.calendar,
      input,
      async (by, key) => await this.#desk(key).calendar(by, key)
    );
  }
  async get(input: Input<"get">): ReturnType<TeammatesApi["get"]> {
    return await this.#run(teammateInputs.get, input, async (by, key) =>
      profileOf(await live(this.#env, by.userId, key), by.userId)
    );
  }
  async create(input: Input<"create">): ReturnType<TeammatesApi["create"]> {
    return await this.#run(
      teammateInputs.create,
      input,
      async (by, key) => await createProfile(this.#env, by, key)
    );
  }
  async rehearse(input: Input<"rehearse">): Promise<RehearsalResult> {
    return await this.#run(teammateInputs.rehearse, input, async (by, key) => {
      const read = async () => {
        if ("setup" in key) {
          const { canCreate } = await rightsOf(this.#env, by.userId);
          if (!canCreate) {
            return refuse("forbidden");
          }
          return key.setup;
        }
        const row = await live(this.#env, by.userId, key, "owner", true);
        const { items } = await this.#desk(key).playbook(by.userId, {
          teammateId: key.teammateId,
          generation: key.generation,
          limit: 1,
        });
        const [book] = items;
        if (book?.version !== key.bookVersion) {
          return refuse("conflict");
        }
        return {
          name: row.name,
          role: row.role,
          hue: row.hue,
          shape: row.shape,
          outsideMail: row.outside_mail,
          starter: row.starter,
          playbook: book.body,
        };
      };
      const setup = await read();
      const { sample } = key;
      const { audience } = await targetOf(
        this.#env,
        by,
        sample.to,
        setup.outsideMail
      );
      const check = async () => {
        await read();
        const current = await targetOf(
          this.#env,
          by,
          sample.to,
          setup.outsideMail
        );
        if (current.audience !== audience) {
          refuse("changed");
        }
      };
      try {
        const { writeDraft } = await import("./teammate-writing.ts");
        const { proof, reasons, sources } = await writeDraft(this.#env, {
          reader: by.userId,
          trigger: actorOf(by),
          provenance: [],
          setup,
          task: sample.message,
          subject: sample.subject,
          audience,
          files: [],
          sample: true,
          bookVersion: 0,
          suggestTimes: setup.starter === "demos",
          check,
        });
        if (!proof.body) {
          return refuse("unavailable");
        }
        return {
          outcome: "written" as const,
          body: [proof.body, proof.block].filter(Boolean).join("\n\n"),
          sample,
          sources,
          reasons,
          slots: proof.slots,
        };
      } catch {
        return {
          outcome: "unavailable" as const,
          code: "teammate.unavailable",
        };
      }
    });
  }
  async confirmCopy(
    input: Input<"confirmCopy">
  ): ReturnType<TeammatesApi["confirmCopy"]> {
    return await this.#run(
      teammateInputs.confirmCopy,
      input,
      async (by, key) => await this.#desk(key).confirmCopy(by, key)
    );
  }
  async copyDraft(
    input: Input<"copyDraft">
  ): ReturnType<TeammatesApi["copyDraft"]> {
    return await this.#run(
      teammateInputs.copyDraft,
      input,
      async (by, key) => await this.#desk(key).copy(by, key)
    );
  }
  async assign(input: Input<"assign">): ReturnType<TeammatesApi["assign"]> {
    return await this.#run(
      teammateInputs.assign,
      input,
      async (by, key) => await this.#desk(key).assign(by, key)
    );
  }
  async update(input: Input<"update">): ReturnType<TeammatesApi["update"]> {
    return await this.#run(
      teammateInputs.update,
      input,
      async (by, key) => await this.#desk(key).update(by, key)
    );
  }
  async erase(input: Input<"erase">): ReturnType<TeammatesApi["erase"]> {
    return await this.#run(
      teammateInputs.erase,
      input,
      async (by, key) => await this.#desk(key).erase(by, key)
    );
  }
  async eraseContact(
    input: Input<"eraseContact">
  ): ReturnType<TeammatesApi["eraseContact"]> {
    return await this.#run(
      teammateInputs.eraseContact,
      input,
      async (by, key) => await this.#desk(key).erase(by, key, key.address)
    );
  }
  async playbook(
    input: Input<"playbook">
  ): ReturnType<TeammatesApi["playbook"]> {
    return await this.#run(
      teammateInputs.playbook,
      input,
      async (by, key) => await this.#desk(key).playbook(by.userId, key)
    );
  }
  async savePlaybook(
    input: Input<"savePlaybook">
  ): ReturnType<TeammatesApi["savePlaybook"]> {
    return await this.#run(
      teammateInputs.savePlaybook,
      input,
      async (by, key) => await this.#desk(key).savePlaybook(by, key)
    );
  }
  async draft(input: Input<"draft">): ReturnType<TeammatesApi["draft"]> {
    return await this.#run(
      teammateInputs.draft,
      input,
      async (by, key) => await this.#desk(key).draft(by.userId, key)
    );
  }
  async threads(input: Input<"threads">): ReturnType<TeammatesApi["threads"]> {
    return await this.#run(
      teammateInputs.threads,
      input,
      async (by, key) => await this.#desk(key).threads(by.userId, key)
    );
  }
  async messages(
    input: Input<"messages">
  ): ReturnType<TeammatesApi["messages"]> {
    return await this.#run(
      teammateInputs.messages,
      input,
      async (by, key) => await this.#desk(key).messages(by.userId, key)
    );
  }
  async redraft(input: Input<"redraft">): ReturnType<TeammatesApi["redraft"]> {
    return await this.#run(
      teammateInputs.redraft,
      input,
      async (by, key) => await this.#desk(key).decide(by, key, "redraft")
    );
  }
  async dismissDraft(
    input: Input<"dismissDraft">
  ): ReturnType<TeammatesApi["dismissDraft"]> {
    return await this.#run(
      teammateInputs.dismissDraft,
      input,
      async (by, key) => await this.#desk(key).decide(by, key, "dismiss")
    );
  }

  async finishDraft(
    input: Input<"finishDraft">
  ): ReturnType<TeammatesApi["finishDraft"]> {
    return await this.#run(
      teammateInputs.finishDraft,
      input,
      async (by, key) => await this.#desk(key).decide(by, key, "finish")
    );
  }
  async undoDraft(
    input: Input<"undoDraft">
  ): ReturnType<TeammatesApi["undoDraft"]> {
    return await this.#run(
      teammateInputs.undoDraft,
      input,
      async (by, key) => await this.#desk(key).decide(by, key, "undo")
    );
  }
  async requests(
    input: Input<"requests">
  ): ReturnType<TeammatesApi["requests"]> {
    return await this.#run(teammateInputs.requests, input, async (by, key) => {
      const page = await pageOf(this.#env, by.userId, "requests", key);
      const requester = await digest(this.#env, ["requests", by.userId]);
      const rows = await drizzle(this.#env.DB).all<
        Key & { draftId: string; at: number }
      >(
        sql`select t.id teammateId,t.generation,d.draft_id draftId,d.requested_at at from teammate_drafts d join teammates t on t.id=d.teammate_id where d.requester_key=${requester} and t.state!='erased' and (d.requested_at,d.draft_id)<(${page.at ?? Number.MAX_SAFE_INTEGER},${page.id}) order by d.requested_at desc,d.draft_id desc limit ${page.limit + 1}`
      );
      const { items, next } = await page.finish(rows, (item) => [
        item.at,
        item.draftId,
      ]);
      const results = await Promise.all(
        items.map(async (item) => {
          try {
            return await this.#desk(item).request(by.userId, item);
          } catch (error) {
            // Contact erasure hides the receipt before the Home index drains.
            if (teammateErrors.codeOf(error) === "teammate.not_found") {
              return null;
            }
            throw error;
          }
        })
      );
      await rightsOf(this.#env, by.userId);
      return { items: results.filter((item) => item !== null), next };
    });
  }
}
