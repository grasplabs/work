import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { describe, expect, it, vi } from "vite-plus/test";

import { routineKeyPrefix } from "../src/chat/entries.ts";
import {
  chatObjectOf,
  codeStep,
  connectBefore,
  model,
  pausedReply,
  personalChatsOf,
  says,
  setObjectEnv,
  toolStep,
  turnEnded,
} from "./agent-chat.ts";
import {
  connectionRequestsOf,
  openedChat,
  routineAskedIn,
} from "./chat-follow.ts";
import { startChat } from "./chat-scenarios.ts";
import { consentCode } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import type { ProviderReply } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { acmeTenant, clientOrigin, signInConfig } from "./sign-in-config.ts";
import { routed, signedInApi } from "./sign-in.ts";
import { setup } from "./teammate-review.ts";

// A chat that goes on by itself once its person signed in from the card its
// agent showed them (chat/connections.ts `goOnConnected`), through core's own
// callback and connect's real flow, with connect's fake provider behind it.
// These start from the ways it can fail: a callback opened again, or brought
// by someone else, has it go on; a sign-in started for someone else's chat
// has that one go on, or for no chat any; one that didn't connect anything
// does, or one the chat's last answer didn't offer; it goes on twice, over
// what the person said or stopped meanwhile, or while it waits for another
// answer of theirs; a sign-in that lands while the turn still runs is lost.

const idp = mockIdp();
guardNetwork();

/** Signing people in, connecting and running turns can be slow on CI. */
const slow = { timeout: 90_000 };

const asked = "Which mail needs an answer today?";
const offered = "Connect it below, then I look.";
/** Offers `app` for their mail; with none, each that has it. */
const offers = (app: string | null = "Outlook") =>
  toolStep("proposeConnectApp", { service: "email", app });
/** What the agent is told, and asked, once they connected it. */
const note = "it is connected now";
const goOn = "connected what you asked them to";

/** Someone whose chat answers `replies`, the first of which offers them their mail's app. */
const offeredBy = async (...replies: ProviderReply[]) => {
  const person = await signedInApi(idp, "user");
  const chats = await personalChatsOf(person.userId, ...replies);
  const { chat, ask } = await chats.newChat();
  return { ...person, ...chats, chat, ask };
};
/** Someone whose chat offered them Outlook, and then answers `replies`. */
const offeredOutlook = async (...replies: ProviderReply[]) =>
  await offeredBy(offers(), ...replies);
type Someone = Pick<
  Awaited<ReturnType<typeof offeredOutlook>>,
  "api" | "person" | "session"
>;

/** `who` starts signing in to Outlook, or to `provider`, to come back to `returnTo`: what the provider sends back. */
const signingIn = async (
  who: Someone,
  returnTo: string,
  provider: "microsoft" | "google" = "microsoft"
) => {
  const { url } = await who.api.connections.start({
    provider,
    scope: "personal",
    returnTo,
  });
  const authorization = new URL(url);
  return {
    code:
      provider === "microsoft"
        ? consentCode(authorization, acmeTenant, String(who.person.oid))
        : consentCode(
            authorization,
            signInConfig.google.hostedDomain,
            String(who.person.email).replace(/@.*$/u, ""),
            authorization.searchParams.get("scope") ?? ""
          ),
    state: authorization.searchParams.get("state") ?? "",
  };
};

/** The provider's redirect back with `query`, in `session`'s browser, and all it starts: where that is sent on to. */
const back = async (
  { session }: Pick<Someone, "session">,
  query: Record<string, string>
): Promise<string> => {
  const ctx = createExecutionContext();
  const response = await routed(
    `/api/connections/callback?${new URLSearchParams(query).toString()}`,
    { headers: { cookie: session } },
    undefined,
    ctx
  );
  await waitOnExecutionContext(ctx);
  return (response.headers.get("location") ?? "").replace(clientOrigin, "");
};

/** How often the last request the model was sent holds each of `words`. */
const lastHolds = (
  { provider }: Pick<Awaited<ReturnType<typeof offeredOutlook>>, "provider">,
  ...words: string[]
): number[] => {
  const last = JSON.stringify(provider.requests.at(-1)?.body);
  return words.map((each) => last.split(each).length - 1);
};

/** Time for a turn to begin, where none should; its last words. */
const rested = async (
  chat: Parameters<typeof turnEnded>[0]
): Promise<string> => {
  await turnEnded(chat);
  await scheduler.wait(300);
  return await turnEnded(chat);
};

describe("a chat whose person signs in from its card", slow, () => {
  it("goes on with what they asked once they are back, once however often the callback is opened, with nothing typed", async () => {
    const ann = await offeredOutlook(
      says(offered),
      says("Two need an answer."),
      says("Once too often.")
    );
    await ann.ask(asked);
    const [told] = lastHolds(ann, "you go on here by yourself once they did");
    const query = await signingIn(ann, `/chats/${ann.chat.id}`);

    const to = await back(ann, query);
    const answer = await rested(ann);
    const again = await back(ann, query);
    const last = await rested(ann);

    const { messages } = await openedChat(
      chatObjectOf(ann.stub, ann.chat.id),
      ann.userId
    );
    const connected = await ann.api.connections.list();
    expect({
      told,
      to,
      answer,
      again: again.split("&")[0],
      last,
      requests: ann.provider.requests.length,
      heard: lastHolds(ann, note, goOn),
      // What they may use now is in what the turn starts from.
      lists: /<connected.*Microsoft 365/u.test(
        JSON.stringify(ann.provider.requests.at(-1)?.body)
      ),
      typed: messages.flatMap((message) =>
        message.role === "user" ? [message.text] : []
      ),
      connected: connected.map(({ status }) => status),
    }).toStrictEqual({
      told: 1,
      to: `/chats/${ann.chat.id}`,
      answer: "Two need an answer.",
      again: "/connectors?connectionError=connection.flow_invalid",
      last: "Two need an answer.",
      requests: 3,
      heard: [1, 1],
      lists: true,
      typed: [asked],
      connected: ["active"],
    });
  });

  it.each([
    {
      name: "goes on once its turn is over, where they were back before its last words",
      meanwhile: "nothing" as const,
      wentOn: 1,
      last: "Went on.",
      heard: [1, 1],
    },
    {
      name: "answers what they typed meanwhile, and starts nothing beside that",
      meanwhile: "types" as const,
      wentOn: 1,
      last: "Went on.",
      heard: [1, 0],
    },
    {
      name: "starts nothing where they stopped it meanwhile",
      meanwhile: "stops" as const,
      wentOn: 0,
      last: "",
      heard: [0, 0],
    },
  ])("$name", async ({ meanwhile, wentOn, last, heard }) => {
    const words = pausedReply(says(offered), 4);
    const ann = await offeredBy(
      // A card for each app that has their mail: they pick one.
      offers(null),
      words.reply,
      says("Went on."),
      says("Once too often.")
    );
    const asking = ann.ask(asked);
    await words.reached;
    await back(ann, await signingIn(ann, `/chats/${ann.chat.id}`));
    const before = ann.provider.requests.length;
    if (meanwhile === "stops") {
      await ann.api.chats.cancel(ann.chat.id);
    } else if (meanwhile === "types") {
      await ann.api.chats.send(ann.chat.id, { text: "Only mine.", model });
    }
    words.release();
    await asking;
    await vi.waitFor(
      () => {
        expect(ann.provider.requests).toHaveLength(before + wentOn);
      },
      { timeout: 10_000, interval: 20 }
    );

    const answer = await rested(ann);
    expect({
      answer,
      requests: ann.provider.requests.length - before,
      heard: lastHolds(ann, note, goOn),
    }).toStrictEqual({ answer: last, requests: wentOn, heard });
  });

  it.each([
    {
      chat: "that answered something else they asked since",
      asks: "here",
      provider: "microsoft",
    },
    {
      chat: "of theirs that offered them nothing",
      asks: "elsewhere",
      provider: "microsoft",
    },
    {
      chat: "that offered them another app",
      asks: "nothing",
      provider: "google",
    },
  ] as const)(
    "says nothing of it and starts nothing in a chat $chat",
    async ({ asks, provider }) => {
      const ann = await offeredOutlook(
        says(offered),
        ...(asks === "nothing" ? [] : [says("Nothing today.")]),
        says("Right."),
        says("Once too often.")
      );
      await ann.ask(asked);
      const { chat, ask } = asks === "elsewhere" ? await ann.newChat() : ann;
      if (asks !== "nothing") {
        await ask("What is on today?");
      }
      const before = ann.provider.requests.length;
      const to = await back(
        ann,
        await signingIn(ann, `/chats/${chat.id}`, provider)
      );
      await rested({ ...ann, chat });
      const started = ann.provider.requests.length - before;
      const connected = await ann.api.connections.list();
      await ask("Fine.");

      expect({
        connected: connected.map((each) => each.provider),
        to,
        started,
        heard: lastHolds(ann, note, goOn),
      }).toStrictEqual({
        connected: [provider],
        to: `/chats/${chat.id}`,
        started: 0,
        heard: [0, 0],
      });
    }
  );

  it.each(["prepared", "written"] as const)(
    "says nothing of it to a turn that answers something else they asked since, still being %s, and starts nothing after it",
    async (still) => {
      const words = pausedReply(says("Nothing today."), 4);
      const ann = await offeredOutlook(
        says(offered),
        still === "written" ? words.reply : says("Nothing today."),
        says("Right."),
        says("Once too often.")
      );
      await ann.ask(asked);
      // Whose key pays for the question, read only once the test says.
      const payer = { held: still === "prepared", asked: false };
      const query = await signingIn(ann, `/chats/${ann.chat.id}`);
      const restore = await setObjectEnv(chatObjectOf(ann.stub, ann.chat.id), {
        CONNECT: connectBefore("aiProviderKeys", async () => {
          payer.asked = true;
          await vi.waitFor(
            () => {
              if (payer.held) {
                throw new Error("Not to be read yet");
              }
            },
            { timeout: 9000, interval: 5 }
          );
        }),
      });
      let asking: Promise<unknown> | undefined;
      try {
        asking = ann.ask("What is on today?");
        await vi.waitFor(
          () => {
            expect(payer.asked).toBeTruthy();
          },
          { timeout: 9000, interval: 5 }
        );
        if (still === "written") {
          await words.reached;
        }
        await back(ann, query);
      } finally {
        payer.held = false;
        words.release();
        await asking;
        await restore();
      }
      const last = await rested(ann);
      await ann.ask("Fine.");

      expect({
        last,
        requests: ann.provider.requests.length,
        heard: lastHolds(ann, note, goOn),
      }).toStrictEqual({ last: "Nothing today.", requests: 4, heard: [0, 0] });
    }
  );

  it.each([
    { press: "grantConnection", was: "granted, in", meanwhile: false },
    { press: "declineConnection", was: "denied: this", meanwhile: false },
    { press: "grantConnection", was: "granted, in", meanwhile: true },
    { press: "declineConnection", was: "denied: this", meanwhile: true },
  ] as const)(
    "waits for what else it asked them to allow, then goes on once with both: $was, while it still wrote: $meanwhile",
    async ({ press, was, meanwhile }) => {
      const person = await signedInApi(idp, "user");
      const mail = await appConnection([], mailWithSearch, {
        owner: person.userId,
      });
      const words = pausedReply(says(offered), 4);
      const chats = await personalChatsOf(
        person.userId,
        offers(),
        codeStep(
          `return await tools.requestConnection(${JSON.stringify({
            connectionId: mail.id,
            actions: ["mail.search"],
            binding: "MAIL",
            reason: "To look there too.",
          })});`
        ),
        meanwhile ? words.reply : says(offered),
        says("Went on."),
        says("Once too often.")
      );
      const { chat, ask } = await chats.newChat();
      const ann = { ...person, ...chats, chat };
      const asking = ask(asked);
      await (meanwhile ? words.reached : asking);
      const [request] = await connectionRequestsOf(person.api.chats, chat.id);
      await back(ann, await signingIn(ann, `/chats/${chat.id}`));
      if (!meanwhile) {
        await rested(ann);
      }
      const before = chats.provider.requests.length;
      await person.api.chats[press](chat.id, request?.id ?? "");
      words.release();
      await asking;
      await vi.waitFor(
        () => {
          expect(chats.provider.requests).toHaveLength(4);
        },
        { timeout: 10_000, interval: 20 }
      );
      const last = await rested(ann);

      expect({
        before,
        last,
        requests: chats.provider.requests.length,
        heard: lastHolds(ann, note, goOn, `was ${was}`),
      }).toStrictEqual({
        before: 3,
        last: "Went on.",
        requests: 4,
        heard: [1, 1, 1],
      });
    }
  );

  it("starts nothing beside a routine it proposed too: that turn goes on once they answered the card, and hears of it", async () => {
    const ann = await signedInApi(idp, "user");
    const chats = await personalChatsOf(
      ann.userId,
      offers(),
      toolStep("proposeRoutine", {
        act: "make",
        name: "Morning inbox",
        task: "Say which mail needs an answer.",
        days: "weekdays",
        time: "08:00",
      }),
      says("Two need an answer."),
      says("Once too often.")
    );
    const { teammateId } = await ann.api.teammates.create({
      ...setup,
      key: crypto.randomUUID(),
    });
    const id = await startChat(ann.api.chats, asked, {
      about: { kind: "teammate", id: teammateId },
    });
    const routine = await routineAskedIn(ann.api.chats, id);
    await back(ann, await signingIn(ann, `/chats/${id}`));
    await scheduler.wait(300);
    const before = chats.provider.requests.length;
    await ann.api.chats.decideRoutine(id, routine.id, true, "Europe/Amsterdam");

    const last = await rested({ ...chats, chat: { id } });
    expect({
      before,
      last,
      requests: chats.provider.requests.length,
      heard: lastHolds(chats, note, goOn),
    }).toStrictEqual({
      before: 2,
      last: "Two need an answer.",
      requests: 3,
      heard: [1, 0],
    });
  });

  it("starts nothing where a routine asked last, whose agent has them write once they did, and answers that", async () => {
    const ann = await offeredOutlook(says(offered), says("Two need one."));
    await ann.stub.send(
      ann.chat.id,
      ann.userId,
      { text: asked, model },
      `${routineKeyPrefix}${crypto.randomUUID()}`
    );
    await turnEnded(ann);
    const told = lastHolds(
      ann,
      "you go on here by yourself once they did",
      "have them write here once done"
    );
    const to = await back(ann, await signingIn(ann, `/chats/${ann.chat.id}`));
    const last = await rested(ann);
    const { answer } = await ann.ask("Done.");

    expect({
      told,
      to,
      last,
      answer,
      heard: lastHolds(ann, note, goOn),
    }).toStrictEqual({
      told: [0, 1],
      to: `/chats/${ann.chat.id}`,
      last: offered,
      answer: "Two need one.",
      heard: [1, 0],
    });
  });

  it("starts nothing by a sign-in that connected nothing, and says why in the chat", async () => {
    const ann = await offeredOutlook(says(offered), says("Never said."));
    await ann.ask(asked);
    const at = `/chats/${ann.chat.id}`;
    const { state: refused } = await signingIn(ann, at);
    const { url } = await ann.api.connections.start({
      provider: "microsoft",
      scope: "personal",
      returnTo: at,
    });
    const other = new URL(url);

    const to = [
      // They said no at the provider, or signed in with an account that isn't theirs.
      await back(ann, { error: "access_denied", state: refused }),
      await back(ann, {
        code: consentCode(other, acmeTenant, `oid-${crypto.randomUUID()}`),
        state: other.searchParams.get("state") ?? "",
      }),
    ];
    expect({
      to: to.map((each) => each.split("&")[0]),
      last: await rested(ann),
      requests: ann.provider.requests.length,
    }).toStrictEqual({
      to: [
        `${at}?connectionError=connection.provider_refused`,
        `${at}?connectionError=connection.not_own_account`,
      ],
      last: offered,
      requests: 2,
    });
  });

  it("goes on for nobody else: not by another's browser, nor in another's chat, nor by a sign-in started elsewhere", async () => {
    const ann = await offeredOutlook();
    // The model the tests have answers them both, in turn.
    const mallory = await offeredOutlook(
      says(offered),
      offers(),
      says(offered),
      says("Never said.")
    );
    await ann.ask(asked);
    await mallory.ask(asked);

    // Mallory's browser brings Ann's sign-in back: refused, and spent.
    const annsOwn = await signingIn(ann, `/chats/${ann.chat.id}`);
    const stolen = await back(mallory, annsOwn);
    const spent = await back(ann, annsOwn);
    // Mallory connects their own, and names Ann's chat to go back to.
    const toAnns = await back(
      mallory,
      await signingIn(mallory, `/chats/${ann.chat.id}`)
    );
    // Ann connects from the Connectors page, as ever.
    const elsewhere = await back(ann, await signingIn(ann, "/connectors"));

    expect({
      refused: [stolen, spent].map((each) => each.split("&")[0]),
      toAnns,
      elsewhere: elsewhere.startsWith("/connectors?connection="),
      last: [await rested(ann), await rested(mallory)],
      requests: mallory.provider.requests.length,
    }).toStrictEqual({
      refused: [
        "/connectors?connectionError=connection.flow_invalid",
        "/connectors?connectionError=connection.flow_invalid",
      ],
      toAnns: `/chats/${ann.chat.id}`,
      elsewhere: true,
      last: [offered, offered],
      requests: 4,
    });
  });
});
