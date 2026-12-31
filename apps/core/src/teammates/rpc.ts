import { actorOf } from "@grasp-os/shared/audit";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import type { Identity } from "@grasp-os/shared/rpc";
import { teammateInputs } from "@grasp-os/shared/teammates";
import type {
  Input,
  Key,
  RehearsalResult,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { RoutinesRpc } from "../chat/routines-rpc.ts";
import { teammateObject } from "../platform/durable-objects.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { CoreRpcTarget } from "../rpc/target.ts";
import {
  checkAddresses,
  createProfile,
  mayActSql,
  requireTeammate,
  profileColumns,
  profileOf,
  publicOf,
  refuse,
  requireCreator,
  rightsOf,
} from "./access.ts";
import type { Row } from "./access.ts";
import { TeammateBlueprintsRpc } from "./blueprints.ts";
import { pageOf, targetOf } from "./input.ts";

export class TeammatesRpc extends CoreRpcTarget implements TeammatesApi {
  readonly #env: Env;
  readonly #check: SessionCheck;
  readonly #blueprints: TeammateBlueprintsRpc;
  readonly #routines: RoutinesRpc;
  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
    this.#blueprints = new TeammateBlueprintsRpc(env, this.#run.bind(this));
    this.#routines = new RoutinesRpc(env, this.#run.bind(this));
  }
  get blueprints() {
    return this.#blueprints;
  }
  get routines() {
    return this.#routines;
  }
  /** `input` as the signed-in person says it, never a guest or Grasp's staff. */
  async #said<I, T>(
    schema: z.ZodType<I>,
    input: I,
    run: (by: Identity, key: I) => Promise<T>
  ) {
    return await withPerson(this.#check, async (by) => {
      if (by.staff || by.guest) {
        return refuse("forbidden");
      }
      const parsed = schema.safeParse(input);
      return parsed.success ? await run(by, parsed.data) : refuse("invalid");
    });
  }
  async #run<I, T>(
    schema: z.ZodType<I>,
    input: I,
    run: (by: Identity, key: I) => Promise<T>
  ) {
    return await this.#said(schema, input, async (by, key) => {
      await rightsOf(this.#env, by.userId);
      return await run(by, key);
    });
  }
  /** Asks the teammate's object, and only of one there is: a made-up ID would leave an empty one behind. */
  async #ask<I extends Pick<Key, "teammateId">, T>(
    schema: z.ZodType<I>,
    input: I,
    ask: (
      teammate: ReturnType<typeof teammateObject>,
      by: Identity,
      key: I
    ) => Promise<T>
  ) {
    return await this.#said(schema, input, async (by, key) => {
      const { teammateId } = key;
      const { known } = await rightsOf(this.#env, by.userId, teammateId);
      return known
        ? await ask(teammateObject(this.#env, teammateId), by, key)
        : refuse("not_found");
    });
  }
  async capabilities() {
    return await withPerson(this.#check, async (by) => {
      const { canCreate } = await rightsOf(this.#env, by.userId);
      return { canCreate };
    });
  }
  async people(input: Input<"people">): ReturnType<TeammatesApi["people"]> {
    return await this.#run(teammateInputs.people, input, async (by, key) => {
      const page = pageOf(key);
      const rows = await drizzle(this.#env.DB).all<{
        userId: string;
        name: string;
        teams: string;
        email: string | null;
        sort: string;
      }>(
        sql`select u.id userId,u.name,case when ${mayActSql(by.userId, true)} then u.email else null end email,lower(u.name) sort,(select json_group_array(t.name) from teams t join team_members m on t.id=m.team_id where m.user_id=u.id) teams from users u where ${mayActSql(sql`u.id`)} and ${mayActSql(by.userId)} and instr(lower(u.name),lower(${key.query ?? ""})) and (lower(u.name),u.id)>(${page.at ?? ""},${page.id}) order by sort,u.id limit ${page.limit + 1}`
      );
      const result = page.finish(rows, (item) => [item.sort, item.userId]);
      return {
        items: result.items.map(({ userId, name, teams, email }) => ({
          email,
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
      const page = pageOf(key);
      const mine = key.view === "mine";
      const sort = mine ? sql`created_at` : sql`lower(name)`;
      // While its owner is suspended only admins find it (`requireTeammate`).
      const found = sql`(owner_id is null or ${mayActSql(sql`teammates.owner_id`)} or ${mayActSql(by.userId, true)})`;
      const rows = await drizzle(this.#env.DB).all<
        Row & { sort: string | number }
      >(
        sql`select *,${profileColumns},${sort} sort from teammates where state!='erased' and ${mayActSql(by.userId)} and ${found} and ${mine ? sql`(owner_id=${by.userId} or backup_id=${by.userId})` : sql`1`} and ${key.ownerId === undefined ? sql`1` : sql`owner_id=${key.ownerId}`} and instr(lower(name||' '||role||' '||coalesce(owner_name,'')),lower(${key.query ?? ""})) and (${sort},id)>(${page.at ?? (mine ? 0 : "")},${page.id}) order by sort,id limit ${page.limit + 1}`
      );
      const result = page.finish(rows, (item) => [item.sort, item.id]);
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
        const { calendarOptions } = await import("./calendar.ts");
        return await calendarOptions(this.#env, by, key);
      }
    );
  }
  async calendar(
    input: Input<"calendar">
  ): ReturnType<TeammatesApi["calendar"]> {
    return await this.#ask(
      teammateInputs.calendar,
      input,
      async (teammate, by, key) => await teammate.calendar(by, key)
    );
  }
  async get(input: Input<"get">): ReturnType<TeammatesApi["get"]> {
    return await this.#run(teammateInputs.get, input, async (by, key) =>
      profileOf(await requireTeammate(this.#env, by.userId, key), by.userId)
    );
  }
  async create(input: Input<"create">): ReturnType<TeammatesApi["create"]> {
    return await this.#run(
      teammateInputs.create,
      input,
      async (by, key) => await createProfile(this.#env, by, key)
    );
  }
  async suggest(input: Input<"suggest">): ReturnType<TeammatesApi["suggest"]> {
    return await this.#run(teammateInputs.suggest, input, async (by, key) => {
      await requireCreator(this.#env, by.userId);
      const { suggestedFor } = await import("./playbook.ts");
      return await suggestedFor(this.#env, by, key);
    });
  }
  /** A saved trial uses the owner's exact playbook version for selection and writing. */
  async #trying(by: Identity, key: Input<"trial">) {
    // Whether they may, also for the address it goes to, and what is
    // rehearsed by what they may: each asked on its own, so that the first
    // can be asked last.
    const asked =
      "setup" in key
        ? {
            may: async () => {
              await requireCreator(this.#env, by.userId);
              return key.setup;
            },
            book: async () => await Promise.resolve(key.setup.playbook),
          }
        : {
            may: async (contact: string | null = null) => {
              const row = await requireTeammate(
                this.#env,
                by.userId,
                key,
                "owner",
                "working",
                {
                  parties: {
                    author: null,
                    participant: null,
                    contact_hash: contact,
                  },
                  acting: true,
                }
              );
              return { ...row, outsideMail: row.outside_mail };
            },
            book: async () => {
              const { teammateId, generation } = key;
              const { items } = await teammateObject(
                this.#env,
                teammateId
              ).playbook(by.userId, { teammateId, generation, limit: 1 });
              const [book] = items;
              return book?.version === key.bookVersion
                ? book.body
                : refuse("conflict");
            },
          };
    const { name, role, hue, shape, variant, outsideMail, starter } =
      await asked.may();
    const setup = {
      name,
      role,
      hue,
      shape,
      variant,
      outsideMail,
      starter,
      playbook: await asked.book(),
    };
    return { setup, asked };
  }
  async rehearse(input: Input<"rehearse">): Promise<RehearsalResult> {
    return await this.#run(teammateInputs.rehearse, input, async (by, key) => {
      const { setup, asked } = await this.#trying(by, key);
      const mail = async () => {
        if ("sample" in key) {
          return { sample: key.sample, provenance: [] };
        }
        const { trialMailOf } = await import("./trial.ts");
        return await trialMailOf(this.#env, by, key.mail);
      };
      const { sample, provenance, asOf } = {
        asOf: undefined,
        ...(await mail()),
      };
      const target = async () =>
        await targetOf(this.#env, sample.to, setup.outsideMail);
      const { audience, hash } = await target();
      if ("teammateId" in key) {
        await checkAddresses(this.#env, key.teammateId, [
          { kind: "address", lookup: hash },
        ]);
      }
      const check = async () => {
        // One of their own mails: gone, or its mailbox switched off meanwhile.
        await mail();
        const current = await target();
        if (current.audience !== audience) {
          refuse("changed");
        }
        await asked.book();
        await asked.may(hash);
      };
      try {
        const { writeDraft } = await import("./writing.ts");
        const { proof, reasons, sources } = await writeDraft(this.#env, {
          reader: by.userId,
          trigger: actorOf(by),
          provenance,
          setup,
          to: sample.to,
          task: sample.message,
          subject: sample.subject,
          audience,
          files: [],
          noted: [],
          sample: true,
          ...(asOf === undefined ? {} : { asOf }),
          reviewers: [],
          // A trial (on a sample or a person's own mail) looks nothing up in apps.
          lookUp: null,
          bookVersion: 0,
          suggestTimes: setup.starter === "demos",
          check,
          // Whoever asked waits for it: nothing stops it but its own time.
          signal: new AbortController().signal,
        });
        if (!proof.body) {
          return refuse("unavailable");
        }
        // Who may have it written is asked last, right before it is shown.
        await check();
        return {
          outcome: "written" as const,
          body: [proof.body, proof.block].filter(Boolean).join("\n\n"),
          sample,
          sources,
          reasons,
          slots: proof.slots,
        };
      } catch (error) {
        log.warn("teammate.rehearsal_failed", errorFields(error));
        return {
          outcome: "unavailable" as const,
          code: modelErrors.codeOf(error) ?? "teammate.unavailable",
        };
      }
    });
  }
  async trial(input: Input<"trial">): ReturnType<TeammatesApi["trial"]> {
    return await this.#run(teammateInputs.trial, input, async (by, key) => {
      const { setup, asked } = await this.#trying(by, key);
      const { readTrialMails } = await import("./trial.ts");
      const check = async (hashes: string[]) => {
        if ("teammateId" in key) {
          await checkAddresses(
            this.#env,
            key.teammateId,
            hashes.map((lookup) => ({ kind: "address", lookup }))
          );
          await asked.book();
        }
        await asked.may();
      };
      return await readTrialMails(
        this.#env,
        by,
        setup,
        check,
        "teammateId" in key ? key.teammateId : undefined
      );
    });
  }
  async mailboxes(
    input: Input<"mailboxes">
  ): ReturnType<TeammatesApi["mailboxes"]> {
    return await this.#run(teammateInputs.mailboxes, input, async (by, key) => {
      await requireTeammate(this.#env, by.userId, key, "review", "working");
      const { mailboxesOf } = await import("./mail.ts");
      return await mailboxesOf(this.#env, by);
    });
  }
  async approveSend(
    input: Input<"approveSend">
  ): ReturnType<TeammatesApi["approveSend"]> {
    return await this.#ask(
      teammateInputs.approveSend,
      input,
      async (teammate, by, key) => await teammate.approveSend(by, key)
    );
  }
  async undoSend(
    input: Input<"undoSend">
  ): ReturnType<TeammatesApi["undoSend"]> {
    return await this.#ask(
      teammateInputs.undoSend,
      input,
      async (teammate, by, key) => await teammate.reviewSend(by, key)
    );
  }
  async resolveSend(
    input: Input<"resolveSend">
  ): ReturnType<TeammatesApi["resolveSend"]> {
    return await this.#ask(
      teammateInputs.resolveSend,
      input,
      async (teammate, by, key) => await teammate.reviewSend(by, key)
    );
  }
  async confirmCopy(
    input: Input<"confirmCopy">
  ): ReturnType<TeammatesApi["confirmCopy"]> {
    return await this.#ask(
      teammateInputs.confirmCopy,
      input,
      async (teammate, by, key) => await teammate.confirmCopy(by, key)
    );
  }
  async copyDraft(
    input: Input<"copyDraft">
  ): ReturnType<TeammatesApi["copyDraft"]> {
    return await this.#ask(
      teammateInputs.copyDraft,
      input,
      async (teammate, by, key) => await teammate.copy(by, key)
    );
  }
  async assign(input: Input<"assign">): ReturnType<TeammatesApi["assign"]> {
    return await this.#ask(
      teammateInputs.assign,
      input,
      async (teammate, by, key) => await teammate.assign(by, key)
    );
  }
  async update(input: Input<"update">): ReturnType<TeammatesApi["update"]> {
    return await this.#ask(
      teammateInputs.update,
      input,
      async (teammate, by, key) => await teammate.update(by, key)
    );
  }
  async delete(input: Input<"delete">): ReturnType<TeammatesApi["delete"]> {
    return await this.#ask(
      teammateInputs.delete,
      input,
      async (teammate, by, key) => await teammate.erase(by, key)
    );
  }
  async eraseContact(
    input: Input<"eraseContact">
  ): ReturnType<TeammatesApi["eraseContact"]> {
    return await this.#ask(
      teammateInputs.eraseContact,
      input,
      async (teammate, by, key) => await teammate.erase(by, key, key.address)
    );
  }
  async playbook(
    input: Input<"playbook">
  ): ReturnType<TeammatesApi["playbook"]> {
    return await this.#ask(
      teammateInputs.playbook,
      input,
      async (teammate, by, key) => await teammate.playbook(by.userId, key)
    );
  }
  async savePlaybook(
    input: Input<"savePlaybook">
  ): ReturnType<TeammatesApi["savePlaybook"]> {
    return await this.#ask(
      teammateInputs.savePlaybook,
      input,
      async (teammate, by, key) => await teammate.savePlaybook(by, key)
    );
  }
  async learn(input: Input<"learn">): ReturnType<TeammatesApi["learn"]> {
    await this.#ask(teammateInputs.learn, input, async (teammate, by, key) => {
      await teammate.learn(by, key);
    });
  }
  async tell(input: Input<"tell">): ReturnType<TeammatesApi["tell"]> {
    await this.#ask(teammateInputs.tell, input, async (teammate, by, note) => {
      await teammate.tell(by, note);
    });
  }
  async facts(input: Input<"facts">): ReturnType<TeammatesApi["facts"]> {
    return await this.#ask(
      teammateInputs.facts,
      input,
      async (teammate, by, about) => {
        const kept = await teammate.facts(by.userId, about);
        return kept.map(({ text }) => text);
      }
    );
  }
  async draft(input: Input<"draft">): ReturnType<TeammatesApi["draft"]> {
    return await this.#ask(
      teammateInputs.draft,
      input,
      async (teammate, by, key) => await teammate.draft(by.userId, key)
    );
  }
  async threads(input: Input<"threads">): ReturnType<TeammatesApi["threads"]> {
    return await this.#ask(
      teammateInputs.threads,
      input,
      async (teammate, by, key) => await teammate.threads(by.userId, key)
    );
  }
  async redraft(input: Input<"redraft">): ReturnType<TeammatesApi["redraft"]> {
    return await this.#ask(
      teammateInputs.redraft,
      input,
      async (teammate, by, key) => await teammate.decide(by, key, "redraft")
    );
  }
  async dismissDraft(
    input: Input<"dismissDraft">
  ): ReturnType<TeammatesApi["dismissDraft"]> {
    return await this.#ask(
      teammateInputs.dismissDraft,
      input,
      async (teammate, by, key) => await teammate.decide(by, key, "dismiss")
    );
  }

  async finishDraft(
    input: Input<"finishDraft">
  ): ReturnType<TeammatesApi["finishDraft"]> {
    return await this.#ask(
      teammateInputs.finishDraft,
      input,
      async (teammate, by, key) => await teammate.decide(by, key, "finish")
    );
  }
  async undoDraft(
    input: Input<"undoDraft">
  ): ReturnType<TeammatesApi["undoDraft"]> {
    return await this.#ask(
      teammateInputs.undoDraft,
      input,
      async (teammate, by, key) => await teammate.decide(by, key, "undo")
    );
  }
  async requests(
    input: Input<"requests">
  ): ReturnType<TeammatesApi["requests"]> {
    return await this.#run(teammateInputs.requests, input, async (by, key) => {
      const { requestsOf } = await import("./lists.ts");
      return await requestsOf(this.#env, by.userId, key);
    });
  }
}
