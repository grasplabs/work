import { actorOf } from "@grasp-os/shared/audit";
import { isExpectedError } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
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

import { draftToldSchema } from "./draft-followers.ts";
import { teammateObject } from "./durable-objects.ts";
import { PageFollows } from "./page-follows.ts";
import { RoutinesRpc } from "./routines-rpc.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import type { Subscription } from "./subscription.ts";
import {
  createProfile,
  eligible,
  live,
  names,
  profileOf,
  publicOf,
  refuse,
  requireCreator,
  rightsOf,
  seesWork,
} from "./teammate-access.ts";
import type { Row } from "./teammate-access.ts";
import { TeammateBlueprintsRpc } from "./teammate-blueprints.ts";
import { pageOf, targetOf } from "./teammate-input.ts";

/** The most Souls one connection follows at once: a page follows those at work on it. */
const maxFollows = 10;
/** The most a slow page's follow holds for it: a telling is a number. */
const maxQueuedTellings = 64 * 1024;
/** How a push to a page that follows a Soul is refused. */
const refusals = {
  invalid: () => teammateErrors.create("teammate.invalid"),
  closed: () => teammateErrors.create("teammate.forbidden"),
};

export class TeammatesRpc extends CoreRpcTarget implements TeammatesApi {
  readonly #env: Env;
  readonly #check: SessionCheck;
  readonly #blueprints: TeammateBlueprintsRpc;
  readonly #routines: RoutinesRpc;
  /** This connection's follows of Souls, each until it's let go of. */
  readonly #follows: PageFollows;
  /** `closed`: aborted once the connection closes, which lets go of every follow of it. */
  constructor(env: Env, check: SessionCheck, closed: AbortSignal) {
    super();
    this.#env = env;
    this.#check = check;
    this.#follows = new PageFollows(closed, maxFollows);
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
      desk: ReturnType<typeof teammateObject>,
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
        sql`select u.id userId,u.name,case when ${eligible(by.userId, true)} then u.email else null end email,lower(u.name) sort,(select json_group_array(t.name) from teams t join team_members m on t.id=m.team_id where m.user_id=u.id) teams from users u where ${eligible(sql`u.id`)} and ${eligible(by.userId)} and instr(lower(u.name),lower(${key.query ?? ""})) and (lower(u.name),u.id)>(${page.at ?? ""},${page.id}) order by sort,u.id limit ${page.limit + 1}`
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
      // While its owner is suspended only admins find it (`live`).
      const found = sql`(owner_id is null or ${eligible(sql`teammates.owner_id`)} or ${eligible(by.userId, true)})`;
      const rows = await drizzle(this.#env.DB).all<
        Row & { sort: string | number }
      >(
        sql`select *,${names},${sort} sort from teammates where state!='erased' and ${eligible(by.userId)} and ${found} and ${mine ? sql`(owner_id=${by.userId} or backup_id=${by.userId})` : sql`1`} and ${key.ownerId === undefined ? sql`1` : sql`owner_id=${key.ownerId}`} and instr(lower(name||' '||role||' '||coalesce(owner_name,'')),lower(${key.query ?? ""})) and (${sort},id)>(${page.at ?? (mine ? 0 : "")},${page.id}) order by sort,id limit ${page.limit + 1}`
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
        const { calendarOptions } = await import("./teammate-calendar.ts");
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
      async (desk, by, key) => await desk.calendar(by, key)
    );
  }
  async get(input: Input<"get">): ReturnType<TeammatesApi["get"]> {
    return await this.#run(teammateInputs.get, input, async (by, key) =>
      profileOf(await live(this.#env, by.userId, key), by.userId)
    );
  }
  async about(input: Input<"about">): ReturnType<TeammatesApi["about"]> {
    return await this.#ask(
      teammateInputs.about,
      input,
      async (desk, by, key) => {
        const { aboutTeammate } = await import("./teammate-about.ts");
        return await aboutTeammate(this.#env, by.userId, key, desk);
      }
    );
  }
  /**
   * Follows the Soul for one page, over a socket to its object that hibernates
   * with it (draft-followers.ts). What the person may see is asked again before
   * each telling: one of a draft that isn't theirs to see is kept from the
   * page, as that others ask the Soul for something says something of them,
   * and once they may see nothing of it the follow ends. The page is told no
   * number, which would count everybody's.
   */
  async follow(input: Input<"get">, onTold: () => void): Promise<Subscription> {
    return await this.#run(teammateInputs.get, input, async (by, key) => {
      const { teammateId } = key;
      if (!(await seesWork(this.#env, by.userId, teammateId))) {
        return refuse("forbidden");
      }
      /** Whether they, as they are now, may see `draft`, or any. */
      const sees = async (draft?: string): Promise<boolean> => {
        try {
          const { userId } = await this.#check();
          return await seesWork(this.#env, userId, teammateId, draft);
        } catch (error) {
          if (isExpectedError(error)) {
            return false;
          }
          throw error;
        }
      };
      return await this.#follows.follow(onTold, {
        stillOpen: async () => await sees(),
        parse: (frame) => draftToldSchema.parse(frame),
        // Each time its socket opens the page is told once, whatever changed:
        // the object keeps the latest telling alone, so one of theirs may be
        // behind somebody else's. One who may see nothing any more goes on to
        // `stillOpen`, which ends it.
        wanted: async ({ draft = "", opened }) =>
          opened === true || (await sees(draft)) || !(await sees()),
        refusals,
        open: async () =>
          await teammateObject(this.#env, teammateId).fetch(
            `https://draft-followers/?${new URLSearchParams({ person: by.userId }).toString()}`,
            { headers: { Upgrade: "websocket" } }
          ),
        toPage: async () => {
          await Promise.resolve();
        },
        maxQueued: maxQueuedTellings,
        logged: { teammateId },
      });
    });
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
      // Whether they may, and what is rehearsed by what they may: each asked
      // on its own, so that the first can be asked last.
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
              may: async () => {
                const row = await live(
                  this.#env,
                  by.userId,
                  key,
                  "owner",
                  true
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
      const mail = async () => {
        if ("sample" in key) {
          return { sample: key.sample, provenance: [] };
        }
        const { trialMailOf } = await import("./teammate-trial.ts");
        return await trialMailOf(this.#env, by, key.mail);
      };
      const { sample, provenance, asOf } = {
        asOf: undefined,
        ...(await mail()),
      };
      const { audience } = await targetOf(
        this.#env,
        by,
        sample.to,
        setup.outsideMail
      );
      const check = async () => {
        const current = await targetOf(
          this.#env,
          by,
          sample.to,
          setup.outsideMail
        );
        if (current.audience !== audience) {
          refuse("changed");
        }
        await asked.book();
        // One of their own mails: gone, or its mailbox switched off meanwhile.
        await mail();
        await asked.may();
      };
      try {
        const { writeDraft } = await import("./teammate-writing.ts");
        const { proof, reasons, sources } = await writeDraft(this.#env, {
          reader: by.userId,
          trigger: actorOf(by),
          provenance,
          setup,
          to: sample.to,
          earlier: [],
          task: sample.message,
          subject: sample.subject,
          audience,
          files: [],
          sample: true,
          ...(asOf === undefined ? {} : { asOf }),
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
    return await this.#run(
      teammateInputs.trial,
      input,
      async (by, { setup }) => {
        await requireCreator(this.#env, by.userId);
        const { trialMailsOf } = await import("./teammate-trial.ts");
        const mails = await trialMailsOf(this.#env, by, setup);
        await requireCreator(this.#env, by.userId);
        return mails;
      }
    );
  }
  async mailboxes(
    input: Input<"mailboxes">
  ): ReturnType<TeammatesApi["mailboxes"]> {
    return await this.#run(teammateInputs.mailboxes, input, async (by, key) => {
      await live(this.#env, by.userId, key, "review", true);
      const { mailboxesOf } = await import("./teammate-mail.ts");
      return await mailboxesOf(this.#env, by);
    });
  }
  async approveSend(
    input: Input<"approveSend">
  ): ReturnType<TeammatesApi["approveSend"]> {
    return await this.#ask(
      teammateInputs.approveSend,
      input,
      async (desk, by, key) => await desk.approveSend(by, key)
    );
  }
  async undoSend(
    input: Input<"undoSend">
  ): ReturnType<TeammatesApi["undoSend"]> {
    return await this.#ask(
      teammateInputs.undoSend,
      input,
      async (desk, by, key) => await desk.reviewSend(by, key)
    );
  }
  async resolveSend(
    input: Input<"resolveSend">
  ): ReturnType<TeammatesApi["resolveSend"]> {
    return await this.#ask(
      teammateInputs.resolveSend,
      input,
      async (desk, by, key) => await desk.reviewSend(by, key)
    );
  }
  async confirmCopy(
    input: Input<"confirmCopy">
  ): ReturnType<TeammatesApi["confirmCopy"]> {
    return await this.#ask(
      teammateInputs.confirmCopy,
      input,
      async (desk, by, key) => await desk.confirmCopy(by, key)
    );
  }
  async copyDraft(
    input: Input<"copyDraft">
  ): ReturnType<TeammatesApi["copyDraft"]> {
    return await this.#ask(
      teammateInputs.copyDraft,
      input,
      async (desk, by, key) => await desk.copy(by, key)
    );
  }
  async assign(input: Input<"assign">): ReturnType<TeammatesApi["assign"]> {
    return await this.#ask(
      teammateInputs.assign,
      input,
      async (desk, by, key) => await desk.assign(by, key)
    );
  }
  async update(input: Input<"update">): ReturnType<TeammatesApi["update"]> {
    return await this.#ask(
      teammateInputs.update,
      input,
      async (desk, by, key) => await desk.update(by, key)
    );
  }
  async erase(input: Input<"erase">): ReturnType<TeammatesApi["erase"]> {
    return await this.#ask(
      teammateInputs.erase,
      input,
      async (desk, by, key) => await desk.erase(by, key)
    );
  }
  async eraseContact(
    input: Input<"eraseContact">
  ): ReturnType<TeammatesApi["eraseContact"]> {
    return await this.#ask(
      teammateInputs.eraseContact,
      input,
      async (desk, by, key) => await desk.erase(by, key, key.address)
    );
  }
  async playbook(
    input: Input<"playbook">
  ): ReturnType<TeammatesApi["playbook"]> {
    return await this.#ask(
      teammateInputs.playbook,
      input,
      async (desk, by, key) => await desk.playbook(by.userId, key)
    );
  }
  async savePlaybook(
    input: Input<"savePlaybook">
  ): ReturnType<TeammatesApi["savePlaybook"]> {
    return await this.#ask(
      teammateInputs.savePlaybook,
      input,
      async (desk, by, key) => await desk.savePlaybook(by, key)
    );
  }
  async learn(input: Input<"learn">): ReturnType<TeammatesApi["learn"]> {
    await this.#ask(teammateInputs.learn, input, async (desk, by, key) => {
      await desk.learn(by, key);
    });
  }
  async draft(input: Input<"draft">): ReturnType<TeammatesApi["draft"]> {
    return await this.#ask(
      teammateInputs.draft,
      input,
      async (desk, by, key) => await desk.draft(by.userId, key)
    );
  }
  async threads(input: Input<"threads">): ReturnType<TeammatesApi["threads"]> {
    return await this.#ask(
      teammateInputs.threads,
      input,
      async (desk, by, key) => await desk.threads(by.userId, key)
    );
  }
  async redraft(input: Input<"redraft">): ReturnType<TeammatesApi["redraft"]> {
    return await this.#ask(
      teammateInputs.redraft,
      input,
      async (desk, by, key) => await desk.decide(by, key, "redraft")
    );
  }
  async dismissDraft(
    input: Input<"dismissDraft">
  ): ReturnType<TeammatesApi["dismissDraft"]> {
    return await this.#ask(
      teammateInputs.dismissDraft,
      input,
      async (desk, by, key) => await desk.decide(by, key, "dismiss")
    );
  }

  async finishDraft(
    input: Input<"finishDraft">
  ): ReturnType<TeammatesApi["finishDraft"]> {
    return await this.#ask(
      teammateInputs.finishDraft,
      input,
      async (desk, by, key) => await desk.decide(by, key, "finish")
    );
  }
  async undoDraft(
    input: Input<"undoDraft">
  ): ReturnType<TeammatesApi["undoDraft"]> {
    return await this.#ask(
      teammateInputs.undoDraft,
      input,
      async (desk, by, key) => await desk.decide(by, key, "undo")
    );
  }
  async requests(
    input: Input<"requests">
  ): ReturnType<TeammatesApi["requests"]> {
    return await this.#run(teammateInputs.requests, input, async (by, key) => {
      const { requestsOf } = await import("./teammate-lists.ts");
      return await requestsOf(this.#env, by.userId, key);
    });
  }
}
