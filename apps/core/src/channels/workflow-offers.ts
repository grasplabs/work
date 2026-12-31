import { agentErrors } from "@grasp-os/shared/agent";
import { actorOf } from "@grasp-os/shared/audit";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { ChatRef } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { shownVisibly } from "@grasp-os/shared/visible-text";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { readableWorkflows } from "../apps/provenance.ts";
import type { Member } from "../auth/identity.ts";
import { memberOf } from "../auth/identity.ts";
import { memberMayAct } from "../auth/membership-sql.ts";
import { readableSources } from "../chat/assistant/history-access.ts";
import {
  admitEffect,
  chatAuthority,
  chatContext,
  fromChatApp,
} from "../chat/assistant/scope.ts";
import type { AgentScope } from "../chat/assistant/scope.ts";
import { requireWorkContext } from "../chat/assistant/work-contexts.ts";
import { chatRefOf, ofChat } from "../chat/ref.ts";
import { chatWorkflowOffers, workflowResources } from "../db/core/schema.ts";
import { notNullFailed } from "../db/d1.ts";
import { conversation } from "../platform/durable-objects.ts";
import { requireWorkflowRole } from "../workflows/resources.ts";
import {
  acceptedInput,
  decidedAgain,
  isStaleRefusal,
  readLiveWorkflow,
  refusalWriter,
  refusedForNow,
  startWorkflow,
} from "../workflows/starts.ts";
import { startOfferCard } from "./cards.tsx";
import { inertOn } from "./inert-text.ts";
import type { Conversation } from "./poster.ts";
import { actsAsItRuns, requireActs } from "./stephen-reach.ts";
import { keepCardsOf, pressedStart } from "./stephen-requests.ts";
import type { ChannelLocale, LineName } from "./words.ts";

// Workflows people start by asking Stephen in a chat app. A workflow's
// owner lets people ask for it (`workflow_resources.askable`); the chat's
// agent may then offer it, on a card, to anyone who could start it
// themselves, with the values it would start with; the person's press on
// Start starts it, as them, and its run's end is told where they pressed.
//
// Threat model, and how each is closed:
//
// - A workflow its owner didn't open to asking: never listed nor offered
//   (`askableFor` in askable-workflows.ts, `offerStart`), and a press after the owner closed it
//   again is refused in the statement that admits the start (`stillAskable`).
// - The agent starting something on its own: it only offers. Nothing
//   starts until the person it acts for presses Start, and the start is
//   theirs, admitted as any start of theirs is (workflows/starts.ts): their
//   role in the workflow, read then, the live version's contract, its
//   bindings.
// - A chat app where Settings › Chat apps has him only answer: nothing is
//   offered there (`admitEffect`), no card is posted for an offer made just
//   before (`postOffers`), and a press on a card from before is refused, as
//   each start is decided (`requireActs`) and in the statement
//   that admits it (`actsAsItRuns`).
// - Someone else pressing the card (it was forwarded, or a group saw it):
//   the press is the offer's person's only; anyone else gets a line and
//   starts nothing. The door names who pressed by the platform's verified
//   id, never by a name (writer.ts).
// - A press twice, or a resend: the offer is claimed once, and the start's
//   key is the offer's, so a second start of it is the same start.
// - Values changed between card and press: the press names only the
//   offer; what starts is the input kept with it, as the card showed it
//   whole, on the workflow's version live as it is pressed, as for every
//   start: an offer names the workflow, never a version, and one published
//   since checks the input again (refused if it no longer takes it).
// - Data from a chat others share carried into a run: such a chat has
//   no workflows API at all (chat/workspace.ts).
// - A stale card: an offer is good for a day unpressed.
//
// The run's end is told where it was pressed (offered-runs.ts).

/** How long an offer may be pressed. */
const offerMs = 24 * 60 * 60 * 1000;

/** The most values an offered start shows; one with more isn't offered. */
const maxOfferValues = 10;

/** The most text an offer's values may hold together, in characters. */
const maxOfferChars = 8000;

/** The person as a start of theirs acts: through the chat app. */
const actingIn = (person: Member, platform: string) => ({
  ...person,
  actor: actorOf({ userId: person.userId, staff: false }, platform),
});

/** Whether workflow `id` is live and open to asking, as a statement runs. */
const stillAskable = (id: string) =>
  sql`EXISTS (SELECT 1 FROM ${workflowResources} WHERE ${workflowResources.id} = ${id} AND ${workflowResources.askable} = 1 AND ${workflowResources.deletedAt} IS NULL)`;

/**
 * Whether `error` failed the start of an offer of workflow `workflowId`
 * for now, not for good: anything unexpected, what the workflow keeps
 * unchecked, or a decision gone stale on every try, unless the workflow
 * was closed to asking meanwhile (which its admission refuses as stale
 * too).
 */
const failedForNow = async (
  env: Env,
  workflowId: string,
  error: unknown
): Promise<boolean> => {
  if (!isExpectedError(error) || refusedForNow(error)) {
    return true;
  }
  if (!isStaleRefusal(error)) {
    return false;
  }
  const open = await drizzle(env.DB).get<{ holds: number }>(
    sql`SELECT ${stillAskable(workflowId)} AS holds`
  );
  return open.holds === 1;
};

/** What a value shows on a card: text as it is, anything else as JSON. */
const shownValue = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

/**
 * The values `input` starts with, as a card shows them: each top-level
 * field by its name. An input that isn't an object shows as one value.
 */
export const shownValues = (
  input: unknown
): { label: string; value: string }[] =>
  typeof input === "object" && input !== null && !Array.isArray(input)
    ? Object.entries(input).map(([label, value]) => ({
        label,
        value: shownValue(value),
      }))
    : [{ label: "args", value: shownValue(input) }];

/**
 * Offers workflow `workflowId` with `input` to the person the chat's
 * agent acts for, as `scope` says, for the chat's answer to put on a card.
 * Only in a chat app's chat that is its agent's
 * (chat/assistant/work-contexts.ts); only a workflow they could start
 * themselves whose owner lets people ask for it, with input its live version's
 * contract takes, few and short enough for a card;
 * the card itself offers Start only where it shows every value whole
 * (cards.tsx `startOfferCard`). Starts nothing.
 */
export const offerStart = async (
  env: Env,
  scope: AgentScope,
  person: Member,
  workflowId: unknown,
  input: unknown
): Promise<{ offer: string; workflow: string }> => {
  if (!fromChatApp(scope)) {
    throw permissionErrors.create("permission.context_invalid");
  }
  await requireWorkContext(env, chatAuthority(scope), chatContext(scope));
  // Before its input is checked, so nothing is asked for in vain.
  await requireActs(env, person.userId, scope.via);
  const workflow = await requireWorkflowRole(env, person, workflowId, "user");
  const [open] = await drizzle(env.DB)
    .select({ askable: workflowResources.askable })
    .from(workflowResources)
    .where(eq(workflowResources.id, workflow.id));
  if (open?.askable !== true || workflow.currentVersion === null) {
    throw workflowResourceErrors.create("workflow.start_denied");
  }
  const { inputDescriptor } = await readLiveWorkflow(
    env,
    workflow.id,
    workflow.currentVersion
  );
  const text = acceptedInput(inputDescriptor, input);
  const values = shownValues(JSON.parse(text));
  const chars = values.reduce(
    (sum, { label, value }) => sum + label.length + value.length,
    0
  );
  if (values.length > maxOfferValues || chars > maxOfferChars) {
    throw workflowResourceErrors.create("workflow.start_invalid", {
      issues: [
        `input: Too much to show on a card: at most ${maxOfferValues} values and ${maxOfferChars} characters.`,
      ],
    });
  }
  const id = crypto.randomUUID();
  const readable = await readableWorkflows(env, [workflow.id], person.userId);
  const destination = readable.get(workflow.id);
  if (!destination) {
    throw workflowResourceErrors.create("workflow.start_denied");
  }
  const sources = await conversation(env, scope).heldSourcesOf({ hold: id });
  if (sources === null) {
    throw agentErrors.create("agent.chat_not_found");
  }
  if (sources.length > 0) {
    const { readable: readablePins } = await readableSources(
      env,
      scope,
      sources
    );
    if (!sources.every((source) => readablePins.has(source))) {
      throw workflowResourceErrors.create("workflow.start_denied");
    }
  }
  await admitEffect(env, scope);
  const now = Date.now();
  try {
    await drizzle(env.DB)
      .insert(chatWorkflowOffers)
      .values({
        id,
        // NULL, which fails the insert, once they are no longer a member:
        // removed, or erased after, as the turn that offers it ran.
        userId: sql`(SELECT ${person.userId} WHERE ${memberMayAct(person.userId)})`,
        ...chatRefOf(scope),
        workflowId: workflow.id,
        workflowName: workflow.name,
        input: text,
        createdAt: new Date(now),
        expiresAt: new Date(now + offerMs),
      });
  } catch (error) {
    if (notNullFailed(error, "chat_workflow_offers.user_id")) {
      throw permissionErrors.create("permission.person_inactive");
    }
    throw error;
  }
  return { offer: id, workflow: workflow.id };
};

/**
 * Posts in `thread` a card for each offer chat `chat`'s turns made that
 * none was posted for yet, each once. Refused (`agent.answers_only`) when
 * there are any and Stephen only answers `userId` there by now: taken
 * first, so none of them is posted later either.
 */
export const postOffers = async (
  env: Env,
  thread: Pick<Conversation, "post">,
  {
    chat,
    userId,
    requestId,
    platform,
  }: {
    chat: ChatRef;
    /** Whose turns made them. */
    userId: string;
    requestId: string | null;
    /** Where it is posted, whose link and mention syntax is made inert. */
    platform: string;
  },
  locale: ChannelLocale
): Promise<void> => {
  const inert = inertOn(platform);
  const now = new Date();
  const offers = await drizzle(env.DB)
    .update(chatWorkflowOffers)
    .set({ postedAt: now })
    .where(
      and(
        ofChat(chatWorkflowOffers, chat),
        isNull(chatWorkflowOffers.postedAt),
        gt(chatWorkflowOffers.expiresAt, now)
      )
    )
    .returning();
  if (offers.length > 0) {
    await requireActs(env, userId, platform);
  }
  // Kept with the request whose answer posts them, so a press is its.
  await keepCardsOf(
    env,
    requestId,
    offers.map(({ id }) => `offer:${id}`)
  );
  for (const offer of offers.toSorted(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  )) {
    // oxlint-disable-next-line no-await-in-loop -- in the order offered
    await thread.post(
      // Each value as the start will take it: what the model wrote inert
      // (`inertOn`), each character nobody sees as an escape.
      startOfferCard({
        platform,
        locale,
        offerId: offer.id,
        workflow: inert(offer.workflowName),
        values: shownValues(JSON.parse(offer.input)).map(
          ({ label, value }) => ({
            label: inert(shownVisibly(label)),
            value: inert(shownVisibly(value)),
          })
        ),
      })
    );
  }
};

/** Where a press came from, as the door verified it. */
export interface StartPress {
  offerId: string;
  /** The member who pressed, by the platform's verified id. */
  userId: string;
  platform: string;
  threadId: string;
  locale: ChannelLocale;
}

/** What a press made, as one of Stephen's lines. */
export type PressLine = Extract<
  LineName,
  | "started"
  | "startGone"
  | "startRefused"
  | "startNotNow"
  | "notYours"
  | "alreadyAnswered"
  | "answersOnly"
>;

/**
 * Starts what offer `offerId` showed, as the person who pressed, if it is
 * theirs, unpressed and not expired, on the workflow's version live now:
 * once, under the offer's own key, only while its workflow is still open
 * to asking. Says how it went. A start that failed for now (a decision
 * gone stale on every try, what the workflow keeps unchecked, anything
 * unexpected) leaves the offer to be pressed again: its key keeps a
 * second press to one run.
 */
export const pressOffer = async (
  env: Env,
  press: StartPress
): Promise<{ line: PressLine; workflow?: string }> => {
  const db = drizzle(env.DB);
  const now = new Date();
  const [offer] = await db
    .update(chatWorkflowOffers)
    .set({
      pressedAt: now,
      platform: press.platform,
      threadId: press.threadId,
      locale: press.locale,
    })
    .where(
      and(
        eq(chatWorkflowOffers.id, press.offerId),
        eq(chatWorkflowOffers.userId, press.userId),
        isNull(chatWorkflowOffers.pressedAt),
        gt(chatWorkflowOffers.expiresAt, now)
      )
    )
    .returning();
  if (offer === undefined) {
    const [found] = await db
      .select({
        userId: chatWorkflowOffers.userId,
        pressedAt: chatWorkflowOffers.pressedAt,
      })
      .from(chatWorkflowOffers)
      .where(eq(chatWorkflowOffers.id, press.offerId));
    if (found !== undefined && found.userId !== press.userId) {
      return { line: "notYours" };
    }
    const pressed = found?.pressedAt !== undefined && found.pressedAt !== null;
    return { line: pressed ? "alreadyAnswered" : "startGone" };
  }
  const workflow = offer.workflowName;
  try {
    const person = await memberOf(env, offer.userId);
    if (person === undefined) {
      return { line: "startRefused", workflow };
    }
    if (
      !(await conversation(env, chatRefOf(offer)).holdReadable(
        offer.userId,
        `workflow:${offer.id}`
      ))
    ) {
      await pressedStart(env, {
        userId: offer.userId,
        offerId: offer.id,
        workflowId: offer.workflowId,
        started: false,
      });
      return { line: "startRefused", workflow };
    }
    const acting = actingIn(person, press.platform);
    /** `requireActs`, its refusal recorded unless the start's already is. */
    const requireActsHere = async (recorded: boolean) => {
      try {
        await requireActs(env, person.userId, press.platform);
      } catch (error) {
        const code = agentErrors.codeOf(error);
        if (code === "agent.answers_only" && !recorded) {
          const refuse = refusalWriter(
            env,
            acting.actor,
            offer.workflowId,
            "start"
          );
          await refuse({}, code);
        }
        throw error;
      }
    };
    // The version live as it is admitted, which the start checks the
    // input against; decided again while a decision goes stale.
    const start = await decidedAgain(async (lastDecision) => {
      await requireActsHere(false);
      try {
        return await startWorkflow(
          env,
          {
            type: "person",
            person: acting,
            offer: { ...chatRefOf(offer), id: offer.id },
          },
          offer.workflowId,
          {
            args: z.json().parse(JSON.parse(offer.input)),
            key: `chat-offer-${offer.id}`,
          },
          {
            requires: sql`${stillAskable(offer.workflowId)} AND ${actsAsItRuns(press.platform)}`,
            lastDecision,
          }
        );
      } catch (error) {
        // Stale as he only answers here since: refused as that, for good.
        // The last try's stale refusal is recorded already.
        if (isStaleRefusal(error)) {
          await requireActsHere(lastDecision);
        }
        throw error;
      }
    });
    await db
      .update(chatWorkflowOffers)
      .set({ startId: start.id, runId: start.runId })
      .where(eq(chatWorkflowOffers.id, offer.id));
    // The press is part of the request that offered it, never one of its own.
    await pressedStart(env, {
      userId: offer.userId,
      offerId: offer.id,
      workflowId: offer.workflowId,
      started: true,
    });
    return { line: "started", workflow };
  } catch (error) {
    if (await failedForNow(env, offer.workflowId, error)) {
      if (!isExpectedError(error)) {
        log.error("channel.start_failed", {
          platform: press.platform,
          ...errorFields(error),
        });
      }
      // Not the person's doing: pressable again, unless another press
      // took it since or a start was recorded.
      await db
        .update(chatWorkflowOffers)
        .set({ pressedAt: null })
        .where(
          and(
            eq(chatWorkflowOffers.id, offer.id),
            eq(chatWorkflowOffers.pressedAt, now),
            isNull(chatWorkflowOffers.startId)
          )
        );
      return { line: "startNotNow", workflow };
    }
    log.info("channel.start_refused", {
      platform: press.platform,
      ...errorFields(error),
    });
    await pressedStart(env, {
      userId: offer.userId,
      offerId: offer.id,
      workflowId: offer.workflowId,
      started: false,
    });
    if (agentErrors.codeOf(error) === "agent.answers_only") {
      return { line: "answersOnly" };
    }
    return {
      line: "startRefused",
      workflow,
    };
  }
};
