import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { callAppFunction } from "../src/apps/functions/functions.ts";
import { cancelAction, confirmAction } from "../src/channels/cards.tsx";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { chatOf, codeStep, says } from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { heldFor, inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import { callOf, liveNotes, noteTitles } from "./notes-app.ts";
import { signedInApi, unique } from "./sign-in.ts";
import {
  linkedPerson,
  messageFrom as slackMessageFrom,
  post as postToSlack,
  slackSawIn,
} from "./slack-webhook.ts";
import {
  carriedOn,
  carriedOnWith,
  editsOf,
  heldTurn,
  mailOf,
  pressOn,
  waitingOf,
} from "./teams-press.ts";
import {
  handOver,
  kept,
  member,
  memberAnsweredBy,
  messageFrom,
  post,
  reached,
  refusedIn,
  retriedUntil,
  teamsConversationOf,
  throttles,
  watched,
} from "./teams-webhook.ts";

// Settings › Chat apps at the door (src/channels/webhook.ts): a member he
// doesn't reach, in Teams or at all, is told so in one line, and nothing
// they wrote is read or answered; once he reaches them, they are. And a
// place where he only answers: whatever asks for a change there, and
// whenever the switch is turned, nothing is changed, held or offered.

const idp = mockIdp();

watched();

/** Signing people in can be slow on CI. */
const setUpTime = { timeout: 60_000 };

const notTurnedOn =
  "Your company hasn't turned me on for you yet. If you'd like to use me, ask your admin.";

describe("a member Stephen doesn't reach", setUpTime, () => {
  it("is told so, and nothing is read, until he reaches them again", async () => {
    const admin = await signedInApi(idp, "admin");
    const { userId, teams, provider } = await member(idp, says("Hello."));
    try {
      await admin.api.connections.setStephenReach(false, { who: "everyone" });
      await post(messageFrom(teams, { text: "Anyone there?" }));

      await expect(kept(teams.conversation)).resolves.toStrictEqual([]);
      const { lines } = await reached(teams.conversation);
      expect({ lines, asked: provider.requests.length }).toStrictEqual({
        lines: [notTurnedOn],
        asked: 0,
      });
    } finally {
      await admin.api.connections.setStephenReach(true, { who: "everyone" });
    }

    await post(messageFrom(teams, { text: "Anyone there now?" }));

    await expect(kept(teams.conversation)).resolves.toStrictEqual([
      { platform: "teams", userId },
    ]);
    expect(provider.requests).toHaveLength(1);
  });

  it("is told so when Teams is narrowed to people they aren't among", async () => {
    const admin = await signedInApi(idp, "admin");
    const { teams, provider } = await member(idp);
    // A team of nobody: the member isn't in it.
    const team = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Sales', 'organization', ?)"
    )
      .bind(team, Date.now())
      .run();
    try {
      await admin.api.connections.setStephenPlace(
        "teams",
        { who: "teams", teams: [team] },
        true
      );
      await post(messageFrom(teams));

      const { lines } = await reached(teams.conversation);
      expect({ lines, asked: provider.requests.length }).toStrictEqual({
        lines: [notTurnedOn],
        asked: 0,
      });
    } finally {
      await admin.api.connections.setStephenPlace(
        "teams",
        { who: "asStephen" },
        true
      );
    }
  });
});

const answersOnly =
  "I only answer questions here, so ask me in a chat in Grasp if you want me to do something.";

/** Whether Stephen does things in `place`, or only answers there, as an admin sets it. */
const actsIn = async (
  place: "teams" | "slack",
  acts: boolean
): Promise<void> => {
  const admin = await signedInApi(idp, "admin");
  await admin.api.connections.setStephenPlace(
    place,
    { who: "asStephen" },
    acts
  );
};

/** Every place as it is until an admin changes it, once the test ends. */
const placesUnset = (): void => {
  onTestFinished(async () => {
    await env.DB.prepare("DELETE FROM stephen_places").run();
  });
};

/** Stephen only answers in `place` until the test ends. */
const onlyAnswersIn = async (place: "teams" | "slack"): Promise<void> => {
  placesUnset();
  await actsIn(place, false);
};

/** Why what `userId` asked in a chat app could not be done, as their requests keep it. */
const lackedBy = async (userId: string): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT missing FROM stephen_requests WHERE person_id = ?"
  )
    .bind(userId)
    .all<{ missing: string }>();
  return results.flatMap(({ missing }) =>
    z
      .array(z.object({ why: z.string() }))
      .parse(JSON.parse(missing))
      .map(({ why }) => why)
  );
};

/** What a person asks, naming whom to write to, as a chat app's write needs. */
const mailBen = "Mail ben@acme.test the invoice.";

/**
 * A mail server the chat's agent may read and send with, and the code
 * that searches it, then asks for a mail to Ben, answering with both.
 */
const mailToBen = async () => {
  const admin = await signedInApi(idp, "admin");
  const mail = await appConnection(
    [],
    ["MAIL_SEND", { name: "mail.search", read: true }],
    { audience: "everyone" }
  );
  const binding = `MAIL${unique()}`.toUpperCase();
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["MAIL_SEND", "mail.search"],
    binding,
  });
  const call = (action: string, input: unknown): string =>
    `tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} })`;
  const search = call("mail.search", { query: "invoices" });
  const send = call("MAIL_SEND", { to: "ben@acme.test", subject: "Invoice" });
  return {
    mail,
    searches: codeStep(`await ${search}; return "searched";`),
    // A read that names an address the person didn't type: held as a visit.
    visits: codeStep(
      `await ${call("mail.search", { query: "https://example.test/invoices" })}.catch(() => null); return "asked";`
    ),
    sends: codeStep(
      `const found = await ${search}; await ${send}.catch(() => null); return found;`
    ),
  };
};

/** Whether anything posted offers a person a change to confirm. */
const offersConfirm = (posted: unknown): boolean =>
  JSON.stringify(posted).includes(confirmAction);

/** Whether the model was handed `text`, which only what its code read says. */
const modelRead = (requests: readonly unknown[], text: string): boolean =>
  JSON.stringify(requests).includes(text);

/** How often `line` was posted, of what a chat app was sent. */
const timesPosted = (posted: readonly unknown[], line: string): number =>
  posted.filter((each) => JSON.stringify(each).includes(line)).length;

describe("a place where Stephen only answers", setUpTime, () => {
  it("still reads for the person in Teams, holds no change and says where to ask, while their own chat in Grasp holds it", async () => {
    await onlyAnswersIn("teams");
    const { mail, sends } = await mailToBen();
    const person = await member(idp, sends, says("You have one invoice."));
    await post(messageFrom(person.teams, { text: mailBen }));
    const { activities } = await reached(person.teams.conversation);
    const inTeams = {
      read: modelRead(person.provider.requests, "invoices-1"),
      lacked: await lackedBy(person.userId),
      answered: timesPosted(activities, "You have one invoice."),
      said: timesPosted(activities, answersOnly),
      offered: offersConfirm(activities),
      held: await heldFor(person, "chat_app"),
      ...(await mail.did()),
    };

    const chat = await chatOf(person.userId, sends, says("Held."));
    const asked = await chat.ask(mailBen);
    const inbox = await inboxHeld(person);

    expect({
      inTeams,
      inGrasp: { outcome: asked.outcome, held: inbox.length },
    }).toStrictEqual({
      inTeams: {
        read: true,
        lacked: ["actionOff"],
        answered: 1,
        said: 1,
        offered: false,
        held: [],
        calls: 0,
        sent: [],
      },
      inGrasp: { outcome: "waiting", held: 1 },
    });
  });

  it("says so at once for a change that names nobody to write to, asking for no address", async () => {
    await onlyAnswersIn("teams");
    const { mail, sends } = await mailToBen();
    const person = await member(idp, sends, says("I can't mail Ben."));
    await post(messageFrom(person.teams, { text: "Mail Ben the invoice." }));
    const { activities } = await reached(person.teams.conversation);
    const events = await allEvents();

    expect({
      said: timesPosted(activities, answersOnly),
      refused: events.flatMap(({ action, actor, detail }) =>
        action === "agent.call" &&
        detail.outcome === "refused" &&
        "onBehalfOf" in actor &&
        actor.onBehalfOf === person.userId
          ? [detail.reason]
          : []
      ),
      ...(await mail.did()),
    }).toStrictEqual({
      said: 1,
      refused: ["agent.answers_only"],
      calls: 0,
      sent: [],
    });
  });

  it("is that place alone: with Slack only answering, Slack holds nothing and Teams holds the change", async () => {
    await onlyAnswersIn("slack");
    const { sends } = await mailToBen();
    const slack = await linkedPerson(idp);
    const provider = await fakeProvider(
      sends,
      says("You have one invoice."),
      sends,
      says("It waits for you.")
    );
    const message = slackMessageFrom(slack.slackUser);
    message.event.text = mailBen;
    await postToSlack(message, { caught: false });
    const sent = await slackSawIn(message.event.channel);
    const inTeams = await memberAnsweredBy(idp, provider);
    await post(messageFrom(inTeams.teams, { text: mailBen }));
    const { activities } = await reached(inTeams.teams.conversation);
    const heldInTeams = await heldFor(inTeams, "chat_app");

    expect({
      slack: {
        offered: offersConfirm(sent),
        held: await heldFor(slack, "chat_app"),
        said: timesPosted(sent, answersOnly),
      },
      teams: {
        offered: offersConfirm(activities),
        held: heldInTeams.length,
        said: timesPosted(activities, answersOnly),
      },
    }).toStrictEqual({
      slack: { offered: false, held: [], said: 1 },
      teams: { offered: true, held: 1, said: 0 },
    });
  });

  it("holds nothing from the moment it is turned off, in the middle of a turn", async () => {
    const { sends, searches } = await mailToBen();
    placesUnset();
    // Off once the turn has run a first step, before it asks for the mail.
    const provider = await answeringProvider(async (requests) => {
      if (requests.length === 1) {
        return searches;
      }
      if (requests.length === 2) {
        await actsIn("teams", false);
        return sends;
      }
      return says("You have one invoice.");
    });
    const person = await memberAnsweredBy(idp, provider);
    await post(messageFrom(person.teams, { text: mailBen }));
    const { activities } = await reached(person.teams.conversation);

    expect({
      said: timesPosted(activities, answersOnly),
      offered: offersConfirm(activities),
      held: await heldFor(person, "chat_app"),
    }).toStrictEqual({
      said: 1,
      offered: false,
      held: [],
    });
  });

  it("holds no visit to a web address the person didn't type, though it only reads", async () => {
    const { visits } = await mailToBen();
    // The first person's turn waits on its visit, so it answers nothing.
    const person = await member(idp, visits, visits, says("I found nothing."));
    await post(messageFrom(person.teams, { text: "Any invoices?" }));
    const [visit] = await heldFor(person, "chat_app");
    await onlyAnswersIn("teams");
    const other = await memberAnsweredBy(idp, person.provider);
    await post(messageFrom(other.teams, { text: "Any invoices?" }));
    const { activities } = await reached(other.teams.conversation);

    expect({
      heldBefore: visit?.action,
      said: timesPosted(activities, answersOnly),
      offered: offersConfirm(activities),
      held: await heldFor(other, "chat_app"),
    }).toStrictEqual({
      heldBefore: "mail.search",
      said: 1,
      offered: false,
      held: [],
    });
  });

  it("reads an App and changes nothing in it for a person who may write to it", async () => {
    await onlyAnswersIn("teams");
    const builder = await signedInApi(idp, "builder");
    const { app, release } = await liveNotes(builder);
    await requestGranted(idp, builder, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "app", appId: app },
      actions: ["read", "write"],
      binding: `NOTES${unique().toUpperCase().replaceAll("-", "_")}`,
    });
    const standing = `standing-${unique()}`;
    await callAppFunction(
      env,
      { userId: builder.userId, role: "builder", teams: [] },
      app,
      callOf(release, "notes.create", { title: standing }),
      "workflow"
    );
    const call = (path: string, input: unknown): string =>
      `tools.appsCall({ app: ${JSON.stringify(app)}, request: JSON.parse(${JSON.stringify(callOf(release, path, input))}) })`;
    const person = await member(
      idp,
      codeStep(
        `const read = await ${call("notes.titles", {})}; await ${call("notes.create", { title: "From Teams" })}.catch(() => null); return read;`
      ),
      says("I couldn't note that.")
    );
    await builder.api.apps.members.add(app, {
      type: "person",
      id: person.userId,
      role: "user",
    });
    await post(messageFrom(person.teams, { text: "Note this." }));
    const { activities } = await reached(person.teams.conversation);

    expect({
      read: modelRead(person.provider.requests, standing),
      said: timesPosted(activities, answersOnly),
      titles: await noteTitles(builder.userId, app, release),
    }).toStrictEqual({
      read: true,
      said: 1,
      titles: [standing],
    });
  });

  it("prepares nothing for a builder's workflow there, though it reads what one can do, until he may do things there", async () => {
    await onlyAnswersIn("teams");
    const { connector } = await appConnection([], ["MAIL_SEND"], {
      audience: "everyone",
    });
    const prepares = codeStep(
      `const { actions } = await tools.workflowBuildCatalog({ find: "mail send" });
const found = actions.find((each) => each.connector === ${JSON.stringify(connector)});
await tools.workflowBuildPrepareAction({ source: found.source, connector: found.connector, action: found.action }).catch(() => null);
return "found it";`
    );
    const builder = await memberAnsweredBy(
      idp,
      await fakeProvider(
        prepares,
        says("I couldn't add that."),
        prepares,
        says("It's ready to add.")
      ),
      "builder"
    );
    const asked = async () => {
      await post(messageFrom(builder.teams, { text: "Can it send mail?" }));
      const { activities } = await reached(builder.teams.conversation);
      const events = await allEvents();
      return {
        said: timesPosted(activities, answersOnly),
        read: modelRead(builder.provider.requests, "found it"),
        prepared: events.filter(
          ({ action, detail }) =>
            action === "workflow.contract.published" &&
            detail?.connector === connector
        ).length,
      };
    };
    const off = await asked();
    await actsIn("teams", true);

    expect({ off, on: await asked() }).toStrictEqual({
      off: { said: 1, read: true, prepared: 0 },
      // The line is the first answer's, still in the conversation.
      on: { said: 1, read: true, prepared: 1 },
    });
  });

  it("posts no card for a change held just before it is turned off, declines it, and the turn goes on and says so once", async () => {
    placesUnset();
    const { mail, sends } = await mailToBen();
    const person = await member(idp, sends, says("I can't mail Ben here."));
    const { conversation } = person.teams;
    // The card is on its way, throttled, as it is turned off.
    const teams = await throttles(conversation, confirmAction);
    await handOver(messageFrom(person.teams, { text: mailBen }));
    await refusedIn(conversation, confirmAction);
    const heldBefore = await heldFor(person, "chat_app");
    await actsIn("teams", false);
    await teams.letGo();
    const { object } = await teamsConversationOf(
      person.userId,
      { kind: "direct" },
      conversation
    );
    await retriedUntil(object, async () => {
      await expect(heldFor(person, "chat_app")).resolves.toStrictEqual([]);
    });
    // The turn that waited on it goes on to its end, on the real clock.
    await vi.waitFor(
      async () => {
        const { activities } = await reached(conversation);
        expect(timesPosted(activities, answersOnly)).toBe(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    const { activities } = await reached(conversation);

    expect({
      heldBefore: heldBefore.length,
      offered: offersConfirm(activities),
      answered: timesPosted(activities, "I can't mail Ben here."),
      said: timesPosted(activities, answersOnly),
      held: await heldFor(person, "chat_app"),
      ...(await mail.did()),
    }).toStrictEqual({
      heldBefore: 1,
      offered: false,
      answered: 1,
      said: 1,
      held: [],
      calls: 0,
      sent: [],
    });
  });

  it("runs nothing a card already waits with once it is turned off, on Confirm, and nothing later either", async () => {
    const turn = await heldTurn(idp);
    await onlyAnswersIn("teams");
    await post(pressOn(turn.person.teams, turn));
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
    const edits = await editsOf(turn);
    const waiting = await waitingOf(turn.person);
    const events = await allEvents();
    const decisions = events.flatMap(({ action, actor, target, detail }) =>
      target?.id === turn.mail.id &&
      ["confirm_refused", "confirmed", "declined"].some(
        (end) => action === `connection.action.${end}`
      )
        ? [
            {
              action,
              by: actor.type,
              why: detail.reason,
              where: "via" in actor ? actor.via : detail.via,
            },
          ]
        : []
    );
    await actsIn("teams", true);
    await post(pressOn(turn.person.teams, turn));

    expect({
      told: edits.at(-1)?.includes(answersOnly),
      waiting,
      decisions,
      mail: await mailOf(turn.mail),
    }).toStrictEqual({
      told: true,
      waiting: [],
      // Refused to the person who confirmed it, then declined by Grasp.
      decisions: [
        {
          action: "connection.action.confirm_refused",
          by: "person",
          why: "agent.answers_only",
          where: "teams",
        },
        {
          action: "connection.action.declined",
          by: "system",
          why: "agent.answers_only",
          where: "teams",
        },
      ],
      mail: { calls: 0, to: [] },
    });
  });

  it("still lets the person cancel what waits", async () => {
    const turn = await heldTurn(idp);
    await onlyAnswersIn("teams");
    await post(pressOn(turn.person.teams, turn, cancelAction));

    expect({
      waiting: await waitingOf(turn.person),
      mail: await mailOf(turn.mail),
    }).toStrictEqual({ waiting: [], mail: { calls: 0, to: [] } });
  });
});
