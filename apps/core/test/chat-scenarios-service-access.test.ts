import { canConnect } from "@grasp-os/shared/connector-catalog";
import type { ChatConnectionProposal } from "@grasp-os/shared/connector-catalog";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { chatOf, says, toolResults, toolStep } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { shareTestConnection } from "./brain-audiences.ts";
import { withListing } from "./chat-env-faults.ts";
import { answered, member, openTab, startChat } from "./chat-scenarios.ts";
import type { Person } from "./chat-scenarios.ts";
import { ownGmail } from "./home-mail-harness.ts";
import { mockIdp } from "./idp.ts";
import {
  connectorConnection,
  microsoftConnection,
  nativeMailConnection,
  noSharedReads,
} from "./mail-connection.ts";
import { answeringProvider } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { signedInApi } from "./sign-in.ts";
import { storedGrant } from "./stored-grants.ts";
import { setup } from "./teammate-review.ts";
import { connectDb } from "./test-env.ts";

// What a person is shown, and the model told, of an app, or of their mail,
// calendar or files, which their question needs, by
// src/chat/assistant/connecting.ts, whose threats these hold. The ways this can
// fail: one answer shows the same choice twice; an app an admin hid shows, or
// its name does; someone is asked to
// connect what is connected, or not told what is missing; one app is shown as
// if it were the only one; a sign-in that ended, or a right turned off, reads
// as never connected, or as fine; a shared account, or a tool that reads
// something else, passes for a way into theirs; a grant is said to allow what
// another does; an app nobody knows to hold it hides the one that did; a search
// is promised that no tool can do; a look that failed reads as an answer; a card
// does more than show.

const idp = mockIdp();
guardNetwork();
const slow = { timeout: 60_000 };

/** The card of a suite: one that signs them in, or opens its page. */
const card = (
  id: "google" | "microsoft",
  opens: "page" | "sign-in" = "sign-in",
  change: { connected?: boolean } = {}
) => ({
  kind: "connect_app",
  source: "native",
  id,
  name: id === "google" ? "Google Workspace" : "Microsoft 365",
  offered: true,
  connected: false,
  canConnect: true,
  ...change,
  ...(opens === "sign-in" ? { signsIn: true } : {}),
});

/** The cards of one proposal: one for each app it names. */
const appsOf = (proposal: ChatConnectionProposal) =>
  proposal.kind === "connect_one_of" ? proposal.apps : [proposal];

/** What `proposeConnectApp` is asked for. */
type Need = Record<"app" | "service", string | null>;
/** What they need: a service of whichever app, or of the one they name. */
const the = (
  service: "calendar" | "email" | "files" | "other",
  app: string | null = null
): Need => ({ service, app });

/**
 * What `person` is shown, and the model told, as a Soul of theirs calls
 * `proposeConnectApp` for each of `needs` in its answer to `text`.
 */
const shownFor = async (
  person: Person,
  text: string,
  ...needs: readonly Need[]
) => {
  const { name: _name, role: _role, playbook: _playbook, ...look } = setup;
  const { teammateId } = await person.api.teammates.create({
    ...look,
    name: "Bo",
    key: crypto.randomUUID(),
  });
  const steps = needs.map((need) => toolStep("proposeConnectApp", need));
  const provider = await answeringProvider(
    () => steps.shift() ?? says("Done.")
  );
  const chatId = await startChat(person.api.chats, text, {
    about: { kind: "teammate", id: teammateId },
  });
  const tab = await openTab(person.api.chats, chatId);
  await answered(tab, text);
  const results = await toolResults(
    workspace(env, personalWorkspaceId(person.userId)),
    chatId
  );
  const result = results.at(-1);
  const cards = tab
    .messages()
    .flatMap((message) =>
      message.role === "result" && message.connectorProposal !== undefined
        ? appsOf(message.connectorProposal)
        : []
    );
  return {
    cards,
    told: result?.text ?? "",
    failed: result?.isError ?? false,
    asked: JSON.stringify(provider.requests.map(({ body }) => body)),
  };
};

const byId = (cards: readonly { kind: string }[]) =>
  cards.toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

/** Ends the sign-in of connection `id`. */
const signedOut = async (id: string): Promise<void> => {
  await connectDb()
    .prepare("UPDATE connections SET status = 'needs_reauth' WHERE id = ?")
    .bind(id)
    .run();
};

/** A tool of an app whose tools only describe themselves. */
const searchesEmail = {
  name: "search_email",
  description: "Searches email.",
  inputSchema: { type: "object", properties: {} },
};

/** Outlook's lists that take a mailbox, which a chat may call. */
const byMailbox = ["users.mailFolders.messages.list", "users.messages.list"];
/** The one that takes a folder, which its sync reads through. */
const byFolder = "me.mailFolders.messages.list";

/** The tools `told` names that list mail. */
const mailListsIn = (told: string): string[] =>
  [
    ...new Set(told.match(/\b(?:gmail|me|users)\.[\w.]*messages\.list\b/gu)),
  ].toSorted();

/** What `told` says of the connection it names `by`, up to the next. */
const ofBinding = (told: string, by: string): string =>
  told.split('"').find((part) => part.includes(`(${by})`)) ?? "";

describe("a service that isn't connected", slow, () => {
  it.each([
    ["calendar", "When am I free on Thursday?"],
    ["files", "Find the floor plan in my files"],
  ] as const)(
    "shows each suite that has their %s, where they name none",
    async (service, text) => {
      const ann = await member(idp);
      const { cards } = await shownFor(ann, text, the(service));
      expect(byId(cards)).toStrictEqual(
        byId([card("google"), card("microsoft")])
      );
    }
  );

  it.each([
    ["Google Calendar", "calendar", "google"],
    ["Google Agenda", "calendar", "google"],
    ["Outlook Agenda", "calendar", "microsoft"],
    ["Outlook", "email", "microsoft"],
    ["OneDrive", "files", "microsoft"],
    ["Microsoft 365", "other", "microsoft"],
  ] as const)(
    "shows the one they named alone: %s for %s",
    async (app, service, suite) => {
      const ann = await member(idp);
      const { cards } = await shownFor(
        ann,
        `Look in my ${app}`,
        the(service, app)
      );
      expect(cards).toStrictEqual([card(suite)]);
    }
  );

  it("is no app whose name only looks like theirs", async () => {
    const ann = await member(idp);
    const shown = [
      await shownFor(ann, "Look in my Outlooker", the("email", "Outlooker")),
      // A service they name none of is no reason to take a suite for it.
      await shownFor(ann, "Look in Google Ads", the("other", "Google Ads")),
    ];
    expect(shown.map(({ cards, failed }) => [cards, failed])).toStrictEqual([
      [[], true],
      [[], true],
    ]);
  });

  it("is only shown: nothing is connected or started by its card", async () => {
    const ann = await member(idp);
    const before = await connectDb()
      .prepare("SELECT count(*) AS n FROM connections")
      .first("n");
    const { cards } = await shownFor(
      ann,
      "Look in my OneDrive",
      the("files", "OneDrive")
    );
    const events = await allEvents();
    expect({
      cards: cards.length,
      theirs: await ann.api.connections.list(),
      rows: await connectDb()
        .prepare("SELECT count(*) AS n FROM connections")
        .first("n"),
      recorded: events.filter(
        ({ action, actor }) =>
          action.startsWith("connection.") &&
          JSON.stringify(actor).includes(ann.userId)
      ),
    }).toStrictEqual({ cards: 1, theirs: [], rows: before, recorded: [] });
  });

  it("says that only an admin can connect it, where that is so", async () => {
    const ann = await member(idp);
    const { entries } = await env.CONNECT.catalog();
    const closed = entries.find((entry) => {
      const offered = { ...entry, offered: true };
      return (
        entry.supersededBy === undefined &&
        !canConnect(offered, { role: "user" }) &&
        canConnect(offered, { role: "admin" })
      );
    });
    const app = closed?.name ?? "";
    const { cards, told } = await shownFor(
      ann,
      `Look in ${app}`,
      the("other", app)
    );
    expect({
      app: app !== "",
      can: cards.map((each) => "canConnect" in each && each.canConnect),
      told: told.includes("admin"),
    }).toStrictEqual({ app: true, can: [false], told: true });
  });
});

describe("what one answer shows, and for whom", slow, () => {
  it("shows an app once, however often it is asked for, and one more for what that doesn't hold", async () => {
    const ann = await member(idp);
    const { cards } = await shownFor(
      ann,
      "Keep up with my Gmail and my calendar",
      the("email", "Gmail"),
      the("email"),
      the("calendar"),
      the("calendar")
    );
    // Their calendar may as well be in the other suite.
    expect(cards).toStrictEqual([card("google"), card("microsoft")]);
  });

  it("offers none an admin hid, nor says its name", async () => {
    const [ann, admin] = [await member(idp), await signedInApi(idp, "admin")];
    const { setOffered } = admin.api.connections;
    await setOffered("native", "google", false);
    const one = await shownFor(ann, "Keep up with my email", the("email"));
    await setOffered("native", "microsoft", false);
    const none = await shownFor(ann, "Keep up with my email", the("email"));
    await setOffered("native", "google", true);
    await setOffered("native", "microsoft", true);
    expect({
      cards: [one.cards, none.cards],
      named: [one, none].some(({ told }) => told.includes("Google")),
      none: none.told.includes("can be connected here now"),
    }).toStrictEqual({
      cards: [[card("microsoft")], []],
      named: false,
      none: true,
    });
  });
});

describe("a service that is connected, but not whole", slow, () => {
  it("is not called unconnected once its sign-in ended", async () => {
    const ann = await member(idp);
    const { connectionId } = await ownGmail(ann);
    await signedOut(connectionId);
    const { cards, told } = await shownFor(
      ann,
      "Am I free on Thursday?",
      the("calendar", "Google Calendar")
    );
    expect({
      cards,
      again: /sign(?:ed)? in(?: there)? again/u.test(told),
    }).toStrictEqual({ cards: [card("google")], again: true });
  });

  it("is signed in to again by an admin, where it is the company's and its sign-in ended", async () => {
    const [ann, admin] = [await member(idp), await signedInApi(idp, "admin")];
    const { id } = await nativeMailConnection();
    await shareTestConnection(id);
    await signedOut(id);
    const need = the("other", "Microsoft 365");
    const [hers, theirs] = [
      await shownFor(ann, "Look in Microsoft 365", need),
      await shownFor(admin, "Look in Microsoft 365", need),
    ];
    await noSharedReads();
    expect({
      cards: [hers.cards, theirs.cards],
      ended: [hers, theirs].map(({ told }) =>
        told.includes('The sign-in to "Microsoft 365" ended')
      ),
    }).toStrictEqual({
      // Who can't mend the company's own can connect their own.
      cards: [[card("microsoft")], [card("microsoft", "page")]],
      ended: [false, true],
    });
  });

  it.each([
    // What is left reads the company's calendars, and one event by its ID.
    ["calendar", ["calendar.calendars.primary.events.list"]],
    // What is left lists the company's shared drives.
    ["files", ["drive.files.own.list"]],
  ] as const)(
    "is not taken for a way into their %s by a tool that reads something else",
    async (service, off) => {
      const ann = await member(idp);
      const { connectionId } = await ownGmail(ann);
      await ann.api.connections.setToolChoices({
        connectionId,
        choices: off.map((tool) => ({ tool, choice: "never" as const })),
      });
      const { cards, told } = await shownFor(
        ann,
        "Look in mine",
        the(service, "Google Workspace")
      );
      expect({
        cards,
        closed: told.includes(
          `you may use no tool there that lists their ${service}`
        ),
      }).toStrictEqual({
        cards: [card("google", "page", { connected: true })],
        closed: true,
      });
    }
  );

  it("shows nothing to connect where it can be used", async () => {
    const ann = await member(idp);
    await ownGmail(ann);
    await microsoftConnection(ann.userId);
    const { cards, told } = await shownFor(
      ann,
      "Am I free on Thursday?",
      the("calendar")
    );
    expect({
      cards,
      told: told.includes("already connected"),
      // By name, as what each gives differs: Microsoft's only when they are free.
      by: [
        "calendar.calendars.primary.events.list",
        "me.calendarView.list",
      ].map((tool) => told.includes(tool)),
    }).toStrictEqual({ cards: [], told: true, by: [true, true] });
  });

  it.each(["calendar", "email"] as const)(
    "is theirs alone: a colleague's or the company's account is no %s of theirs",
    async (service) => {
      const [ann, ben] = [await member(idp), await member(idp)];
      await ownGmail(ben);
      // One she may use here, as everyone may.
      const { id } = await nativeMailConnection();
      await shareTestConnection(id);
      const { cards, asked } = await shownFor(
        ann,
        "Is there anything for Thursday?",
        the(service)
      );
      await noSharedReads();
      expect(asked).toContain(id);
      expect(byId(cards)).toStrictEqual(
        byId([card("google"), card("microsoft")])
      );
    }
  );

  it.each([
    { when: "every tool is allowed", off: [], by: byMailbox },
    { when: "its sync's list is off", off: [byFolder], by: byMailbox },
    {
      when: "one that takes a mailbox is off",
      off: ["users.messages.list"],
      by: ["users.mailFolders.messages.list"],
    },
    { when: "only its sync's list is left", off: byMailbox, by: [] },
  ])(
    "has their Outlook read by what a chat may call there, where $when",
    async ({ off, by }) => {
      const ann = await member(idp);
      const { id: connectionId } = await microsoftConnection(ann.userId);
      if (off.length > 0) {
        await ann.api.connections.setToolChoices({
          connectionId,
          choices: off.map((tool) => ({ tool, choice: "never" as const })),
        });
      }
      const { cards, told } = await shownFor(
        ann,
        "Check my Outlook inbox",
        the("email", "Outlook")
      );
      const closed = by.length === 0;
      expect({
        cards,
        by: mailListsIn(told),
        closed: told.includes(
          "you may use no tool there that lists their mail"
        ),
      }).toStrictEqual({
        cards: closed ? [card("microsoft", "page", { connected: true })] : [],
        by,
        closed,
      });
    }
  );

  it.each([
    {
      app: "OUTLOOK",
      connect: async ({ userId }: Person) => await microsoftConnection(userId),
      list: "users.messages.list",
      all: byMailbox,
    },
    {
      app: "GMAIL",
      connect: async (person: Person) => {
        const { connectionId: id } = await ownGmail(person);
        return { id };
      },
      // Its class is their own mail, and it takes any mailbox all the same.
      list: "gmail.users.messages.list",
      all: ["gmail.users.me.messages.list", "gmail.users.messages.list"],
    },
  ])(
    "is not said to be read by a grant on one mailbox, which may be a shared one: $app",
    async ({ app, connect, list, all }) => {
      const ann = await member(idp);
      const [whole, one] = [`WHOLE_${app}`, `ONE_OF_${app}`];
      const { id } = await connect(ann);
      const granted = async (binding: string) =>
        await storedGrant(
          { type: "agent", id: chatAgentId },
          { type: "connection", id },
          [list],
          binding
        );
      await granted(whole);
      await env.DB.prepare("UPDATE permissions SET resource = ? WHERE id = ?")
        .bind("invoices@acme.test", await granted(one))
        .run();
      const { cards, told } = await shownFor(
        ann,
        "Look in my inbox",
        the("email")
      );
      expect({
        cards,
        by: [id, whole, one].map((name) => mailListsIn(ofBinding(told, name))),
      }).toStrictEqual({ cards: [], by: [all, [list], []] });
    }
  );

  it.each(["email", "calendar"] as const)(
    "is not claimed to hold their %s where only the app's own tools can say so",
    async (service) => {
      const ann = await member(idp);
      const { id } = await connectorConnection(
        [searchesEmail],
        ann.userId,
        "fastmail"
      );
      const { cards, told } = await shownFor(
        ann,
        "Keep up with mine",
        the(service)
      );
      expect({
        cards,
        told: [
          told.includes("not known to read"),
          told.includes(id),
          told.includes("already connected"),
        ],
      }).toStrictEqual({ cards: [], told: [true, true, false] });
    }
  );

  it("says of each grant what that one allows, never what another does", async () => {
    const ann = await member(idp);
    const { connectionId } = await ownGmail(ann);
    const agent = { type: "agent", id: chatAgentId } as const;
    await storedGrant(
      agent,
      { type: "connection", id: connectionId },
      ["gmail.users.messages.list"],
      "ANNS_MAIL"
    );
    const tracker = await connectorConnection(
      [
        { ...searchesEmail, name: "list_issues" },
        { ...searchesEmail, name: "create_issue" },
      ],
      ann.userId,
      "linear"
    );
    await storedGrant(
      agent,
      { type: "connection", id: tracker.id },
      ["create_issue"],
      "ANNS_ISSUES"
    );
    const [inbox, issues] = [
      await shownFor(ann, "Look in my inbox", the("email")),
      await shownFor(ann, "Look in my Linear", the("other", "Linear")),
    ];
    expect({
      part: ofBinding(inbox.told, "ANNS_MAIL").match(/gmail\.[\w.]*list/gu),
      whole: ofBinding(inbox.told, connectionId)
        .match(/gmail\.[\w.]*list/gu)
        ?.toSorted(),
      changes: [
        ofBinding(issues.told, "ANNS_ISSUES").includes("not read"),
        ofBinding(issues.told, tracker.id).includes("not read"),
        ofBinding(issues.told, tracker.id) === "",
      ],
    }).toStrictEqual({
      part: ["gmail.users.messages.list"],
      whole: ["gmail.users.me.messages.list", "gmail.users.messages.list"],
      changes: [true, false, false],
    });
  });

  it("is named where its sign-in ended, beside an app nobody knows to hold it", async () => {
    const ann = await member(idp);
    const { connectionId } = await ownGmail(ann);
    await signedOut(connectionId);
    const { id } = await connectorConnection(
      [searchesEmail],
      ann.userId,
      "fastmail"
    );
    const { cards, told } = await shownFor(
      ann,
      "Am I free on Thursday?",
      the("calendar")
    );
    expect({
      cards,
      told: [
        told.includes(id),
        told.includes("not known to read"),
        told.includes('`proposeConnectApp` with "Google Workspace"'),
      ],
    }).toStrictEqual({ cards: [], told: [true, true, true] });
  });

  it("is no way to read anything by a tool that only writes", async () => {
    const ann = await member(idp);
    await connectorConnection(
      [{ ...searchesEmail, name: "send_email" }],
      ann.userId,
      "fastmail"
    );
    const { cards, told } = await shownFor(
      ann,
      "Keep up with my email",
      the("email")
    );
    expect({
      cards: cards.map((each) => "connected" in each && each.connected),
      told: told.includes("you may use no tool there that lists their mail"),
    }).toStrictEqual({ cards: [true], told: true });
  });

  it("says so where none of its tools finds their files, rather than promise a search", async () => {
    const ann = await member(idp);
    const before = await shownFor(
      ann,
      "Find the plan in my OneDrive",
      the("files", "OneDrive")
    );
    await microsoftConnection(ann.userId);
    const after = await shownFor(
      ann,
      "Find the floor plan in my files",
      the("files")
    );
    expect({
      before: [before.cards, before.told.includes("Promise no search there")],
      after: [
        after.cards,
        after.told.includes("no tool there lists their files"),
      ],
    }).toStrictEqual({
      before: [[card("microsoft")], true],
      after: [[], true],
    });
  });

  it("names a second mailbox that can't be read beside the one that can", async () => {
    const ann = await member(idp);
    const { connectionId } = await ownGmail(ann);
    await microsoftConnection(ann.userId, "needs_reauth");
    const { told, asked } = await shownFor(
      ann,
      "Keep up with my email",
      the("email")
    );
    expect({
      reads: told.includes(connectionId),
      // By the tool, or the turn's own list of connections.
      ended: /needs sign-in again|sign in there again/u.test(asked),
    }).toStrictEqual({ reads: true, ended: true });
  });
});

describe("a service that can't be looked up, or is let go", slow, () => {
  it("is said to be neither connected nor not, where connect can't say", async () => {
    const ann = await member(idp);
    await ownGmail(ann);
    const chat = await chatOf(
      ann.userId,
      says("Hello."),
      toolStep("proposeConnectApp", the("calendar", "Google Calendar")),
      says("Done.")
    );
    await chat.ask("Hi");
    await withListing(chat, "fails", async () => {
      await chat.ask("Am I free on Thursday?");
    });
    const results = await toolResults(chat.stub, chat.chat.id);
    expect(
      results.map(({ tool, isError, text }) => ({
        tool,
        isError,
        open: text.includes("couldn't be read just now"),
        claims: /can't read|not connected|already connected/u.test(text),
        shows: text.includes("under your answer"),
      }))
    ).toStrictEqual([
      {
        tool: "proposeConnectApp",
        isError: false,
        open: true,
        claims: false,
        shows: false,
      },
    ]);
  });

  it("is offered anew, and no longer listed, once they disconnected it", async () => {
    const ann = await member(idp);
    const { connectionId } = await ownGmail(ann);
    const before = await shownFor(ann, "Keep up with my email", the("email"));
    await ann.api.connections.disconnect(connectionId);
    const after = await shownFor(
      ann,
      "Keep up with my Gmail",
      the("email", "Gmail")
    );
    expect({
      before: [before.cards, before.told.includes(connectionId)],
      after: [after.cards, after.asked.includes(connectionId)],
    }).toStrictEqual({
      before: [[], true],
      after: [[card("google")], false],
    });
  });
});
