import { z } from "zod";

import { catalogSourceSchema } from "./connector-catalog.ts";
import type { ModelEffort, ChatQuestionCredential } from "./models.ts";
import type { SoulProposal, SoulMade } from "./teammates.ts";
import { askLine } from "./visible-text.ts";

/**
 * Making something, in any chat: when the person asks for something new
 * (from "Make something", which starts a chat with what to make,
 * `ChatMake`, or in their own words anywhere), the agent asks at most
 * {@link chatMakeLimits.questions} questions with answers to tap, only
 * when the answer changes what gets made, then proposes a plan
 * (`proposePlan`): a page the team opens (an App), something that runs on
 * its own (a workflow), or both, each with a name and one plain sentence,
 * the connections each needs, and who gets it. Nothing new is made until
 * the person says Build it (`ChatsApi.build`). Of a Soul it needs
 * only the job, which it is told to ask for in words: it looks at what the
 * company has, then proposes it whole (`proposeSoul`), and makes it on a yes
 * (`ChatsApi.makeSoul`). Should it ask with answers to tap all the same,
 * core takes at most {@link chatMakeLimits.soulQuestions} question there.
 */
export const chatMakeLimits = {
  questions: 2,
  soulQuestions: 1,
  nameLength: 100,
  sentenceLength: 300,
  whoLength: 100,
  needs: 4,
  needNameLength: 80,
  blueprintLength: 256,
} as const;

/** What a plan makes: a page the team opens (an App), or what runs on its own (a workflow). */
export const chatPlanKinds = ["app", "workflow"] as const;

export type ChatPlanKind = (typeof chatPlanKinds)[number];

/** What a chat can be started to make: what a plan makes, or a Soul. */
export const chatMakeKinds = [...chatPlanKinds, "soul"] as const;

/** What a new chat is started to make. */
export const chatMakeSchema = z.strictObject({ kind: z.enum(chatMakeKinds) });

export type ChatMake = z.infer<typeof chatMakeSchema>;

/**
 * What a chat was started to make, as kept with it: also the agents once
 * set up in a chat, which is only read since.
 */
export type KeptChatMake = ChatMake | { kind: "agent" };

/**
 * One thing a plan makes: its kind, its name, one plain sentence of what
 * it does, the apps it needs connected to do that (sending mail through
 * Outlook, say), each by the name the person knows it by, and, for an App,
 * the blueprint it starts from (`apps.blueprints.list`), if any. Which app
 * a name is, core says ({@link chatPlanNeedsSchema}), never the agent.
 */
const planPartSchema = z
  .strictObject({
    kind: z.enum(chatPlanKinds),
    name: askLine(chatMakeLimits.nameLength),
    does: askLine(chatMakeLimits.sentenceLength),
    needs: z
      .array(askLine(chatMakeLimits.needNameLength))
      .max(chatMakeLimits.needs)
      .optional(),
    blueprint: z.string().min(1).max(chatMakeLimits.blueprintLength).optional(),
  })
  .refine(({ kind, blueprint }) => blueprint === undefined || kind === "app", {
    message: "Only an App starts from a blueprint",
  });

export type ChatPlanPart = z.infer<typeof planPartSchema>;

/**
 * How long the words of an App's plan may be (`proposePlan` for a new one,
 * `writeAppPlan` for a change to one): a short title, and Markdown the
 * person reads whole before they build or approve it.
 */
export const chatAppPlanLimits = {
  titleLength: 120,
  markdownLength: 12_000,
} as const;

/** An App's plan in Markdown, as the person reads it whole. */
const planMarkdownSchema = z
  .string()
  .trim()
  .min(1)
  .max(chatAppPlanLimits.markdownLength);

/** Whether a plan of `parts` makes an App. */
const makesApp = (parts: readonly ChatPlanPart[]): boolean =>
  parts.some(({ kind }) => kind === "app");

/**
 * A plan, as a chat keeps it (`proposePlan`): one or two parts, at most
 * one of each kind, who gets it, in the person's words, and, for one that
 * makes an App, the whole plan in Markdown, which the person reviews full
 * size. Build it makes the parts, never what the Markdown says.
 */
export const chatPlanSchema = z
  .strictObject({
    parts: z
      .array(planPartSchema)
      .min(1)
      .max(chatPlanKinds.length)
      .refine(
        (parts) => new Set(parts.map(({ kind }) => kind)).size === parts.length,
        { message: "A plan makes at most one App and one workflow" }
      ),
    who: askLine(chatMakeLimits.whoLength),
    markdown: planMarkdownSchema.optional(),
  })
  .refine(({ parts, markdown }) => markdown === undefined || makesApp(parts), {
    message: "A plan of a workflow alone has no `markdown`",
    path: ["markdown"],
  })
  .refine(({ parts, markdown }) => markdown !== undefined || !makesApp(parts), {
    message: "A plan with an App has the whole plan in `markdown`",
    path: ["markdown"],
  });

export type ChatPlan = z.infer<typeof chatPlanSchema>;

/**
 * The apps a plan's parts need connected, each once: what core found the
 * names in the parts' `needs` to be as the plan was proposed, kept with the
 * call's result, so the card and Build it read the same. `source` and
 * `provider` name the app as the catalog and its connections do, `name` is
 * the app's or its product's own, and `parts` are the parts that need it.
 */
export const chatPlanNeedsSchema = z.array(
  z.strictObject({
    source: catalogSourceSchema,
    provider: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    parts: z.array(z.enum(chatPlanKinds)).min(1),
  })
);

export type ChatPlanNeed = z.infer<typeof chatPlanNeedsSchema>[number];

/** Whether a part of `plan` needs an app connected. */
export const planNeedsApps = ({ parts }: ChatPlan): boolean =>
  parts.some(({ needs = [] }) => needs.length > 0);

/** A plan the agent proposed: data, never commands, made only on Build it. */
export interface ChatPlanned extends ChatPlan {
  /** The call that proposed it: what Build it names (`ChatBuild.plan`). */
  callId: string;
}

/**
 * A plan of a change to an App, as the agent writes it in Plan mode
 * (`ChatQuestion.planMode`, `writeAppPlan`): a title, and the plan in
 * Markdown. It changes nothing: the person reviews it, comments on it
 * and approves it, and only a turn after that builds it.
 */
export const chatAppPlanSchema = z.strictObject({
  title: z.string().trim().min(1).max(chatAppPlanLimits.titleLength),
  markdown: planMarkdownSchema,
});

export type ChatAppPlan = z.infer<typeof chatAppPlanSchema>;

/** A plan of a change to an App the agent wrote (`writeAppPlan`): data, never commands. */
export interface ChatAppPlanned extends ChatAppPlan {
  /** The call that wrote it: each revision is a call of its own. */
  callId: string;
}

/** A Soul the agent proposed (`proposeSoul`): data, never commands, made only on a yes. */
export interface ChatSoul extends SoulProposal {
  /** The call that proposed it. */
  callId: string;
  /** What the yes made of it; none while it waits for one. */
  made?: SoulMade;
}

/**
 * Those of a plan's `needs` none of `connections` meets: a need is met by
 * an active connection to its app the person can use. Build it waits until
 * there are none (`agent.plan_needs_connection`).
 */
export const unmetNeeds = (
  needs: readonly ChatPlanNeed[],
  connections: readonly {
    source: string;
    provider: string;
    status: string;
  }[]
): ChatPlanNeed[] =>
  needs.filter(
    (need) =>
      !connections.some(
        ({ source, provider, status }) =>
          status === "active" &&
          source === need.source &&
          provider === need.provider
      )
  );

/** Build it, for a chat's plan (`ChatsApi.build`). */
export interface ChatBuild {
  /** The plan, by the call that proposed it (`ChatPlanned.callId`). */
  plan: string;
  /** What the person said, in their words: their message in the chat. */
  text: string;
  /** One of `ChatsApi.offered()`'s models, as a question names it. */
  model: string;
  effort?: ModelEffort;
  /** Explicit payer when switching between Personal AI and the company's AI in chat. */
  credential?: ChatQuestionCredential;
}

/** Approve, for a chat's plan of a change to its App (`ChatsApi.approvePlan`). */
export interface ChatPlanApproval {
  /** The plan, by the call that wrote it (`ChatPlanStanding.callId`). */
  plan: string;
  /** The draft's revision the person approves it at (`ChatPlanStanding.revision`). */
  revision: number;
  /** What the person said, in their words: their message in the chat. */
  text: string;
  /** One of `ChatsApi.offered()`'s models, as a question names it. */
  model: string;
  effort?: ModelEffort;
  /** Explicit payer when switching between Personal AI and the company's AI in chat. */
  credential?: ChatQuestionCredential;
}

/** What Build it made, each by its ID and name. */
export interface ChatBuilt {
  app?: { id: string; name: string };
  workflow?: { id: string; name: string };
}
