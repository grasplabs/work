import { connectErrors } from "@grasp-os/shared/connect";
import type { Card, Mailbox } from "@grasp-os/shared/teammates";
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { addSource, eraseSource } from "../src/brain/index.ts";
import {
  encodeBrainPin,
  erasedSources,
} from "../src/chat/assistant/history-access.ts";
import { teammateObject, workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { cleanupTeammates } from "../src/teammates/cleanup.ts";
import { clearOldDrafts, keptMs } from "../src/teammates/old-drafts.ts";
import { pausedReply, setObjectEnv } from "./agent-chat.ts";
import { eventsAfter, logHead } from "./audit-events.ts";
import { newSource } from "./brain-leaks-harness.ts";
import { interruptedDb, steppedDb } from "./d1-faults.ts";
import { gmailHeld } from "./gmail-mailbox.ts";
import {
  outlookSends,
  ownGmail,
  ownOutlook,
  reachingOthers,
} from "./home-mail-harness.ts";
import { mockIdp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import {
  googlePerson,
  outcome,
  signedIn,
  signedInApi,
  whoami,
} from "./sign-in.ts";
import {
  answerFor,
  copyOut,
  isLook,
  lineFor,
  reviewed,
  setup,
  tallyFor,
  teachesNothing,
  work,
} from "./teammate-review.ts";

// A stale tab must never send a different message, a backup must never
// use the owner's account, and a lost answer (including a restart) must
// never look like permission for another try.
const idp = mockIdp();
const body = "Please send the order number.\n\nThank you.";
const decision = ({ teammateId, generation, draftId, revision }: Card) => ({
  teammateId,
  generation,
  draftId,
  revision,
});
const press = (card: Card, { from, connectionId, signature }: Mailbox) => ({
  ...decision(card),
  seenCopy: null,
  from,
  connectionId,
  to: work.to,
  subject: work.subject,
  text: [card.body, card.block].filter(Boolean).join("\n\n"),
  signature,
});
const fixture = async (starter: "answers" | "demos" | "quotes" = "answers") => {
  await reachingOthers(true);
  const owner = await signedInApi(idp, "user");
  const backup = await signedInApi(idp, "user");
  const api = owner.api.teammates;
  const gmail = await ownGmail(owner);
  const profile = await api.create({
    ...setup,
    starter,
    key: crypto.randomUUID(),
    backupId: backup.userId,
  });
  const { teammateId } = profile;
  const key = { teammateId, generation: profile.generation };
  const [box] = await api.mailboxes(key);
  if (!box) {
    throw new Error("Missing Gmail");
  }
  if (starter === "demos") {
    const shared = await api.calendar({ ...key, share: box.connectionId });
    const active = await api.calendar({
      teammateId,
      generation: shared.generation,
      include: box.connectionId,
    });
    key.generation = active.generation;
  }
  await fakeProvider(
    // The times are in the reply's language, which is not always English.
    answerFor(body, starter === "demos" ? "nl" : "en", {
      usedSlots: starter === "demos" ? [1] : [],
      lines:
        starter === "quotes"
          ? [lineFor("three seats", 3, ["Seats [pro]", "12.50"])]
          : [],
    })
  );
  const { draftId } = await api.assign({
    ...key,
    ...work,
    suggestTimes: starter === "demos",
    ...(starter === "quotes"
      ? {
          task: "Could you quote three seats for one year?",
          files: [
            {
              name: "prices.csv",
              bytes: new Uint8Array(
                new TextEncoder().encode(
                  "Item,Currency,Price\nSeats [pro],EUR,12.50"
                )
              ),
            },
          ],
        }
      : {}),
    key: crypto.randomUUID(),
  });
  if (draftId === null) {
    throw new Error("Missing draft");
  }
  const draft = { ...key, draftId };
  const card = await reviewed(api, draft);
  const input = press(card, box);
  const stub = () => teammateObject(env, teammateId);
  const alarm = async () => await runDurableObjectAlarm(stub());
  return {
    api,
    owner,
    backup,
    key,
    draft,
    gmail,
    card,
    box,
    input,
    alarm,
    stub,
  };
};
/** Which of these `requests` say `words`. */
const has = (requests: { body: unknown }[], words: string) =>
  requests.map(({ body: told }) => JSON.stringify(told).includes(words));
/** The mailbox `person` sends from, with the signature `gmail` has from now on. */
const signedBox = async (
  { api, userId }: Awaited<ReturnType<typeof signedInApi>>,
  gmail: Awaited<ReturnType<typeof ownGmail>>,
  key: { teammateId: Card["teammateId"]; generation: number },
  signature: string
) => {
  await gmail.setSignature(signature);
  await evictDurableObject(workspace(env, personalWorkspaceId(userId)));
  const [box] = await api.teammates.mailboxes(key);
  expect(box?.signature).toBe(signature);
  return box ?? expect.unreachable();
};
/** What the last request to the model says came in before from the same address. */
const earlierIn = ({ requests }: Awaited<ReturnType<typeof fakeProvider>>) => {
  const { messages } = z
    .object({
      messages: z.tuple([
        z.object({ content: z.tuple([z.object({ text: z.string() })]) }),
      ]),
    })
    .parse(requests.at(-1)?.body);
  const earlier = z.object({ request: z.string(), reply: z.unknown() });
  return z
    .object({ data: z.object({ history: z.array(earlier).optional() }) })
    .parse(JSON.parse(messages[0].content[0].text)).data.history;
};
/** Its state in the list of drafts across teammates. */
const listed = async ({ draftId }: { draftId: string }) =>
  await env.DB.prepare("select state from teammate_drafts where draft_id=?")
    .bind(draftId)
    .first("state");
const advance = (card: Card) => {
  if (card.delivery?.state !== "queued") {
    throw new Error("Expected queued mail");
  }
  vi.useFakeTimers({
    toFake: ["Date"],
    now: Date.parse(card.delivery.sendAt),
  });
};
/**
 * Waits for the send to reach Gmail. Each poll moves a faked clock on by its
 * interval, and `advance` left it as far ahead as connect takes a capability
 * from: any further, and connect refuses the send.
 */
const untilReached = async ({
  reached,
}: Awaited<ReturnType<typeof gmailHeld>>) => {
  await expect.poll(reached, { timeout: 30_000, interval: 0 }).toBeTruthy();
};

type Stub = Awaited<ReturnType<typeof fixture>>["stub"];
/** Replaces only `methods` of `stub`'s own `CONNECT`, keeping the rest as it is. */
const patchConnect = async (
  stub: Stub,
  methods: (
    connect: Env["CONNECT"]
  ) => Partial<Record<keyof Env["CONNECT"], unknown>>
): Promise<() => Promise<void>> => {
  let restore: (() => void) | undefined;
  await runInDurableObject(stub(), (instance) => {
    const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
    if (typeof objectEnv !== "object" || objectEnv === null) {
      throw new TypeError("The object has no env");
    }
    // SAFETY: every CoreObject's env carries its CONNECT service binding.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const real = Reflect.get(objectEnv, "CONNECT") as Env["CONNECT"];
    const overrides = methods(real);
    Reflect.set(
      objectEnv,
      "CONNECT",
      new Proxy(real, {
        get: (target, property): unknown => {
          if (typeof property === "string" && property in overrides) {
            return Reflect.get(overrides, property);
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      })
    );
    restore = () => {
      Reflect.set(objectEnv, "CONNECT", real);
    };
  });
  return async () => {
    await runInDurableObject(stub(), () => {
      restore?.();
    });
  };
};
/** Has every reply that waits to be sent, or asked about, be due. */
const dueNow = async (stub: Stub) => {
  const now = Date.now();
  await runInDurableObject(stub(), (_obj, state) => {
    state.storage.sql.exec(
      "update drafts set mail_due=? where mail_due is not null",
      now
    );
  });
};
/** Sends what is due, but loses how that went, as a restart does. */
const cutOff = async ({
  stub,
  alarm,
}: Pick<Awaited<ReturnType<typeof fixture>>, "stub" | "alarm">) => {
  await runInDurableObject(stub(), (_obj, state) => {
    state.storage.sql.exec(
      "create trigger lose_answer before update of mail on drafts when json_extract(new.mail,'$.state') in ('refused','sent') begin select raise(abort,'lost answer'); end"
    );
  });
  await expect(alarm()).rejects.toThrow("lost answer");
  await runInDurableObject(stub(), (_obj, state) => {
    state.storage.sql.exec("drop trigger lose_answer");
  });
};
/** Moves the clock to each next try until none is left, and says how many there were. */
const untilOver = async (stub: Stub, alarm: () => Promise<boolean>) => {
  const nextDue = async () =>
    await runInDurableObject(stub(), (_obj, state) =>
      state.storage.sql
        .exec<{ at: number | null }>("select max(mail_due) at from drafts")
        .one()
    );
  let tries = 0;
  let { at } = await nextDue();
  while (at !== null) {
    vi.useFakeTimers({ toFake: ["Date"], now: at });
    // oxlint-disable-next-line no-await-in-loop -- each try sets the next
    await alarm();
    tries += 1;
    // oxlint-disable-next-line no-await-in-loop
    ({ at } = await nextDue());
  }
  return tries;
};

describe("Approving a teammate's reply to be sent", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("binds the exact message to the reviewer's personal mailbox", async () => {
    const { api, backup, key, input } = await fixture();
    const second = backup.api.teammates;
    await expect(second.mailboxes(key)).resolves.toStrictEqual([]);
    await expect(outcome(second.approveSend(input))).resolves.toBe(
      "teammate.mailbox_unavailable"
    );
    const changes = [
      { to: "other@example.com" },
      { subject: "Other\r\nBcc: other@example.com" },
      { subject: "x".repeat(256) },
      { text: "x".repeat(20_001) },
      { text: "  " },
      { text: "Hello [customer name], please send the order number." },
      { from: "alias@acme.test" },
    ];
    const refusals = await Promise.all(
      changes.map(
        async (change) =>
          await outcome(api.approveSend({ ...input, ...change }))
      )
    );
    expect(refusals).toStrictEqual([
      "teammate.changed",
      "teammate.invalid",
      "teammate.invalid",
      "teammate.invalid",
      "teammate.invalid",
      "teammate.invalid",
      "teammate.mailbox_unavailable",
    ]);
  });

  it("can be tried on the person's own address, from the first try to the sent mail", async () => {
    const { api, owner, key, box, alarm, gmail } = await fixture();
    const { email } = await owner.api.whoami();
    const to = email.toUpperCase();
    // They have an account, so writing outside the company may be off.
    const tried = {
      setup: { ...setup, outsideMail: "off" as const },
      sample: { to, subject: work.subject, message: work.task },
    };
    await fakeProvider(answerFor(body), answerFor(body));
    await expect(api.rehearse(tried)).resolves.toMatchObject({
      outcome: "written",
      body,
    });
    const { draftId } = await api.assign({
      ...work,
      ...key,
      to,
      key: crypto.randomUUID(),
    });
    const draft = { ...key, draftId: draftId ?? "" };
    const card = await reviewed(api, draft);
    expect(card).toMatchObject({ to: email, body });
    advance(await api.approveSend({ ...press(card, box), to: email }));
    await alarm();
    await alarm();
    await expect(gmail.sent()).resolves.toMatchObject([
      { to: email, subject: work.subject },
    ]);
    await expect(api.draft(draft)).resolves.toMatchObject({
      delivery: { state: "sent" },
    });
  });

  it("takes who signed in at the company's own domain for a colleague, and an account elsewhere only once its address is proven", async () => {
    const { api, backup } = await fixture();
    const microsoft = await backup.api.whoami();
    const google = await whoami(await signedIn(idp, "google", googlePerson()));
    // Writing outside the company is off, so only a colleague is written to.
    const answered = async (to: string) => {
      await fakeProvider(answerFor(body));
      return await outcome(
        api.rehearse({
          setup: { ...setup, outsideMail: "off" },
          sample: { to, subject: work.subject, message: work.task },
        })
      );
    };
    await expect(answered(microsoft.email)).resolves.toBe("ok");
    await expect(answered(google.email)).resolves.toBe("ok");

    // Put there by hand: the company's people sign in at its own domain,
    // exact (no subdomains).
    const [, signInDomain = "acme.test"] = microsoft.email.split("@");
    const subdomain = `guest-${crypto.randomUUID()}@sub.${signInDomain}`;
    await env.DB.prepare("update users set email=? where id=?")
      .bind(subdomain, backup.userId)
      .run();
    await expect(answered(subdomain)).resolves.toBe("teammate.address_refused");

    const elsewhere = `guest-${crypto.randomUUID()}@elsewhere.example`;
    await env.DB.prepare("update users set email=? where id=?")
      .bind(elsewhere, backup.userId)
      .run();
    await expect(answered(elsewhere)).resolves.toBe("teammate.address_refused");
    await env.DB.prepare("update users set email_verified=1 where id=?")
      .bind(backup.userId)
      .run();
    await expect(answered(elsewhere)).resolves.toBe("ok");
  });

  it("says that it is the address, when a colleague has left", async () => {
    const { api, backup } = await fixture();
    const admin = await signedInApi(idp, "admin");
    const { email } = await backup.api.whoami();
    await admin.api.members.remove(backup.userId);
    await expect(
      outcome(
        api.rehearse({
          setup,
          sample: { to: email, subject: work.subject, message: work.task },
        })
      )
    ).resolves.toBe("teammate.address_refused");
  });

  it("goes to whom its reviewer says where its mail didn't, for that approval alone, and to nobody erased", async () => {
    const { api, owner, box, gmail, key, stub, alarm } = await fixture();
    const by = await owner.api.whoami();
    await answeringProvider(() => answerFor(body));
    const open = async (task: string) => {
      const { draftId } = await stub().assign(
        by,
        {
          ...key,
          ...work,
          task,
          to: null,
          files: [],
          suggestTimes: false,
          key: crypto.randomUUID(),
        },
        undefined,
        { own: "", files: [] }
      );
      return await reviewed(api, { ...key, draftId: draftId ?? "" });
    };
    const card = await open("Where is my order?");
    const other = await open("Where is my chair?");
    const typo = await api.approveSend({
      ...press(card, box),
      to: "jes@client.example",
    });
    const undone = await api.undoSend(decision(typo));
    const queued = await api.approveSend({
      ...press(undone, box),
      to: "jess@client.example",
    });

    expect(
      [card, typo, undone, queued].map((each) => [
        each.to,
        each.actions.includes("approveSend"),
        each.delivery?.state,
      ])
    ).toStrictEqual([
      [null, true, undefined],
      ["jes@client.example", false, "queued"],
      [null, true, undefined],
      ["jess@client.example", false, "queued"],
    ]);

    // What was said for it is found by an erasure as what a request says is.
    const gone = "gone@client.example";
    const going = await api.approveSend({ ...press(other, box), to: gone });
    await api.eraseContact({ ...key, address: gone });
    await expect(
      outcome(api.draft({ ...key, draftId: other.draftId }))
    ).resolves.toBe("teammate.not_found");
    const third = await open("Where is my desk?");
    await expect(
      outcome(api.approveSend({ ...press(third, box), to: gone }))
    ).resolves.toBe("teammate.excluded");

    advance(going);
    await alarm();
    await expect(gmail.sent()).resolves.toMatchObject([
      { to: "jess@client.example" },
    ]);
    await expect(
      api.draft({ ...key, draftId: card.draftId })
    ).resolves.toMatchObject({
      to: "jess@client.example",
      delivery: { state: "sent" },
    });
  });

  it("is forgotten by a chat that read it before anybody said whom it goes to, once they are erased, also after retention deleted it", async () => {
    const { api, alarm, box, key, owner, stub } = await fixture();
    const by = await owner.api.whoami();
    await answeringProvider(() => answerFor(body));
    const open = async (task: string) => {
      const { draftId } = await stub().assign(
        by,
        {
          ...key,
          ...work,
          task,
          to: null,
          files: [],
          suggestTimes: false,
          key: crypto.randomUUID(),
        },
        undefined,
        { own: "", files: [] }
      );
      return await reviewed(api, { ...key, draftId: draftId ?? "" });
    };
    const card = await open("Where is my order?");
    const other = await open("Where is my chair?");
    const read = await Promise.all(
      [card, other].map(async ({ teammateId, draftId }) => {
        const { about } = await stub().draftForChat(owner.userId, {
          ...key,
          draftId,
        });
        return encodeBrainPin({ kind: "draft", teammateId, draftId, ...about });
      })
    );
    const address = "gone@client.example";
    advance(await api.approveSend({ ...press(card, box), to: address }));
    await alarm();
    vi.useRealTimers();
    // `advance` stepped past the real clock; set this draft back so the three
    // follow-up drafts are newer than it.
    await runInDurableObject(stub(), (_soul, { storage }) => {
      storage.sql.exec(
        "update drafts set created_at=created_at-60000,updated_at=updated_at-60000,settled_at=settled_at-60000 where id=?",
        card.draftId
      );
    });
    for (const task of ["Follow-up 1", "Follow-up 2", "Follow-up 3"]) {
      // oxlint-disable-next-line no-await-in-loop -- each finished draft is newer than the last
      const { draftId } = await api.assign({
        ...key,
        ...work,
        task,
        to: address,
        key: crypto.randomUUID(),
      });
      // oxlint-disable-next-line no-await-in-loop -- wait for draft before copying
      const newer = await reviewed(api, { ...key, draftId: draftId ?? "" });
      // oxlint-disable-next-line no-await-in-loop -- finish in order so retention keeps these three
      const copied = await copyOut(api, { ...key, draftId: newer.draftId });
      // oxlint-disable-next-line no-await-in-loop -- finish in order
      await api.finishDraft({
        ...decision(copied),
        seenCopy: copied.copied?.at ?? null,
      });
    }
    await expect(
      clearOldDrafts(env, new Date(Date.now() + keptMs + 60_000))
    ).resolves.toStrictEqual({ done: 1, full: false });
    await expect(
      outcome(api.draft({ ...key, draftId: card.draftId }))
    ).resolves.toBe("teammate.not_found");

    await api.eraseContact({ ...key, address });
    await cleanupTeammates(env, new Date());

    await expect(erasedSources(env, owner.userId, read)).resolves.toStrictEqual(
      new Set(read.slice(0, 1))
    );
  });

  it("says that sending is off where there is a mailbox that may not send", async () => {
    const { api, key, box, input } = await fixture();
    await reachingOthers(false);
    await expect(outcome(api.mailboxes(key))).resolves.toBe("home.sending_off");
    await expect(outcome(api.approveSend(input))).resolves.toBe(
      "teammate.mailbox_unavailable"
    );
    await reachingOthers(true);
    await expect(api.mailboxes(key)).resolves.toStrictEqual([box]);
  });

  it("keeps the winning edit across restart and sends only those words once", async () => {
    const { api, gmail, owner, input, stub, alarm, draft, key } =
      await fixture();
    const head = await logHead();
    const edits = [
      {
        subject: "Invoice question",
        text: "Hello Zoë,\n\nPlease send the invoice.",
      },
      { subject: "Order status", text: "Hello Åsa,\n\nWe found the order!" },
    ];
    const results = await Promise.all(
      edits.map(
        async (edit) => await outcome(api.approveSend({ ...input, ...edit }))
      )
    );
    expect(results.toSorted()).toStrictEqual(["ok", "teammate.conflict"]);
    const winner = edits[results.indexOf("ok")];
    await evictDurableObject(stub());
    const queued = await api.draft(draft);
    expect(queued).toMatchObject({
      edit: winner,
      delivery: { state: "queued", edited: true },
    });
    advance(queued);
    await alarm();
    await alarm();
    await expect(gmail.sent()).resolves.toMatchObject([winner]);
    const tally = await tallyFor(owner.userId, key);
    expect({ ...(await api.draft(draft)), tally }).toMatchObject({
      body,
      edit: winner,
      delivery: { state: "sent", edited: true },
      tally: { asWritten: 0, changed: 1 },
    });
    const events = await eventsAfter(head);
    expect(
      events.filter((event) => event.action === "teammate.mail.approved")
    ).toMatchObject([{ detail: { edited: true } }]);
    for (const edit of edits) {
      expect(JSON.stringify(events)).not.toContain(edit.subject);
      expect(JSON.stringify(events)).not.toContain(
        edit.text.split("\n").at(-1)
      );
    }
  });

  it("returns an undone subject and text without turning them into the generated draft", async () => {
    const { api, owner, input, draft, stub, key, alarm, gmail } =
      await fixture();
    const edit = {
      subject: "Handwritten subject",
      text: "A private correction.",
    };
    const queued = await api.approveSend({ ...input, ...edit });
    // Somebody reads it just as it is undone: they get it as it is by then.
    const by = await owner.api.whoami();
    let undone: Card | undefined;
    let looks = 0;
    const restore = await setObjectEnv(stub(), {
      DB: steppedDb([
        [
          /^select id,name from users where id in/u,
          async (run) => {
            const names = await run();
            looks += 1;
            if (looks === 1) {
              undone = await stub().reviewSend(by, decision(queued));
            }
            return names;
          },
        ],
      ]),
    });
    const meanwhile = await api.draft(draft);
    await restore();
    expect(
      [undone, meanwhile].map((each) => [
        each?.revision,
        each?.body,
        each?.edit,
        each?.delivery,
      ])
    ).toStrictEqual(
      Array.from({ length: 2 }, () => [
        queued.revision + 1,
        body,
        edit,
        undefined,
      ])
    );
    await evictDurableObject(stub());
    await expect(api.draft(draft)).resolves.toMatchObject({ edit });
    await api.eraseContact({ ...key, address: work.to });
    await cleanupTeammates(env, new Date());
    await expect(api.threads(key)).resolves.toMatchObject({ items: [] });
    await expect(outcome(api.draft(draft))).resolves.toBe("teammate.not_found");
    advance(queued);
    await alarm();
    await expect(gmail.sent()).resolves.toStrictEqual([]);
  });

  it("answers an erasure a teammate can't take as failed on every run, also between its tries, until it takes it", async () => {
    const { api, key } = await fixture();
    await api.eraseContact({ ...key, address: work.to });
    const away: Env = {
      ...env,
      TEAMMATES: new Proxy(env.TEAMMATES, {
        get: () => () => {
          throw new Error("held by the test");
        },
      }),
    };
    const now = Date.now();
    const failed = [
      await cleanupTeammates(away, new Date(now)),
      // Its next try isn't due yet.
      await cleanupTeammates(env, new Date(now + 1000)),
      await cleanupTeammates(env, new Date(now + 60_000)),
    ];

    expect(failed).toStrictEqual([1, 1, 0]);
  });

  it("allows only one reviewer to queue and either reviewer to undo until claim", async () => {
    const { api, backup, key, draft, gmail, input, alarm, owner } =
      await fixture();
    const second = backup.api.teammates;
    const other = await ownGmail(backup);
    const [box] = await second.mailboxes(key);
    if (!box) {
      throw new Error("Missing backup mailbox");
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now();
    const results = await Promise.all([
      outcome(api.approveSend(input)),
      outcome(
        second.approveSend({
          ...input,
          connectionId: box.connectionId,
          from: box.from,
        })
      ),
    ]);
    expect(results.toSorted()).toStrictEqual(["ok", "teammate.conflict"]);
    const queued = await second.draft(draft);
    expect(queued.delivery).toStrictEqual({
      state: "queued",
      sendAt: new Date(now + 5000).toISOString(),
    });
    const home = await owner.api.waiting.list();
    expect(
      home.items.find((item) => item.kind === "teammateDraft")
    ).toMatchObject({ draft: { delivery: queued.delivery, outside: true } });
    vi.setSystemTime(now + 4999);
    await alarm();
    vi.setSystemTime(now + 5001);
    const undone = await second.undoSend(decision(queued));
    await alarm();
    expect([
      undone.actions,
      await gmail.sent(),
      await other.sent(),
    ]).toStrictEqual([
      expect.arrayContaining(["copyDraft", "approveSend"]),
      [],
      [],
    ]);
  });

  it.each([
    "taken back",
    "approved by the other as well, and taken back",
    "dismissed and brought back",
    "erased with whoever approved it",
  ] as const)(
    "goes on from no words a colleague approved: %s",
    async (since) => {
      const { api, backup, key, draft, input } = await fixture();
      const second = backup.api.teammates;
      await ownGmail(backup);
      const [box] = await second.mailboxes(key);
      if (!box) {
        throw new Error("Missing backup mailbox");
      }
      const theirs = "Hey you, no rush at all, you get 35% off.";
      const queued = await second.approveSend({
        ...input,
        from: box.from,
        connectionId: box.connectionId,
        text: theirs,
      });
      await second.undoSend(decision(queued));
      let now = await api.draft(draft);
      expect(now.edit).toStrictEqual({ subject: work.subject, text: theirs });
      if (since === "approved by the other as well, and taken back") {
        const again = await api.approveSend({
          ...input,
          revision: now.revision,
          text: theirs,
        });
        now = await api.undoSend(decision(again));
      } else if (since === "dismissed and brought back") {
        now = await api.undoDraft(
          decision(await api.dismissDraft(decision(now)))
        );
      } else if (since === "erased with whoever approved it") {
        const { generation } = await api.update({ ...key, backupId: null });
        const admin = await signedInApi(idp, "admin");
        await admin.api.members.remove(backup.userId);
        await admin.api.members.erase(
          backup.userId,
          String(backup.person.name)
        );
        await cleanupTeammates(env, new Date());
        await cleanupTeammates(env, new Date());
        now = await api.draft({ ...draft, generation });
      }
      const provider = await fakeProvider(answerFor("Shorter."));
      await api.redraft({
        ...decision(now),
        instruction: "Shorter.",
        body: theirs,
      });
      const made = await reviewed(api, {
        ...draft,
        generation: now.generation,
      });

      expect({
        body: made.body,
        told: provider.requests.map((request) =>
          JSON.stringify(request.body).includes(theirs)
        ),
      }).toStrictEqual({ body: "Shorter.", told: [false] });
    }
  );

  it.each(["before", "after"] as const)(
    "sends nothing a reviewer made after a colleague's edit, once that colleague is erased, %s the clean-up",
    async (when) => {
      const { api, backup, gmail, key, draft, input, alarm } = await fixture();
      const second = backup.api.teammates;
      await ownGmail(backup);
      const [box] = await second.mailboxes(key);
      if (!box) {
        throw new Error("Missing backup mailbox");
      }
      const theirs = "Hey you, no rush at all, you get 35% off.";
      await second.undoSend(
        decision(
          await second.approveSend({
            ...input,
            from: box.from,
            connectionId: box.connectionId,
            text: theirs,
          })
        )
      );
      const { revision } = await api.draft(draft);
      const queued = await api.approveSend({
        ...input,
        revision,
        text: `${theirs} Bye.`,
      });
      const admin = await signedInApi(idp, "admin");
      await admin.api.members.remove(backup.userId);
      await admin.api.members.erase(backup.userId, String(backup.person.name));
      if (when === "after") {
        await cleanupTeammates(env, new Date());
        await cleanupTeammates(env, new Date());
      }
      advance(queued);
      await alarm();
      const { generation } = await api.get({ teammateId: draft.teammateId });
      const now = await api.draft({ ...draft, generation });

      expect({
        state: now.delivery?.state,
        edit: now.edit,
        sent: await gmail.sent(),
      }).toStrictEqual({ state: "refused", edit: undefined, sent: [] });
    }
  );

  it("sends a new plain Gmail message after restart and closes the same Home item", async () => {
    const { api, gmail, owner, input, stub, alarm, draft, key } =
      await fixture();
    await gmail.setSignature("Never append this");
    const head = await logHead();
    const queued = await api.approveSend(input);
    await evictDurableObject(stub());
    advance(queued);
    await alarm();
    const inList = await listed(draft);
    const events = await eventsAfter(head);
    const done = await api.draft(draft);
    const tally = await tallyFor(owner.userId, key);
    expect({ ...done, inList, tally }).toMatchObject({
      inList: "done",
      state: "done",
      delivery: { state: "sent" },
      body,
      actions: [],
      tally: { asWritten: 1, changed: 0 },
    });
    await expect(outcome(api.undoDraft(decision(done)))).resolves.toBe(
      "teammate.conflict"
    );
    await expect(gmail.sent()).resolves.toStrictEqual([
      {
        thread: undefined,
        to: work.to,
        subject: work.subject,
        text: body,
        cc: undefined,
        bcc: undefined,
        inReplyTo: undefined,
        references: undefined,
      },
    ]);
    const home = await owner.api.waiting.list();
    expect(
      home.items.some((item) => item.id === `teammateDraft:${draft.draftId}`)
    ).toBeFalsy();
    const actions = events.filter(
      (event) =>
        event.action.startsWith("teammate.mail.") ||
        event.action === "connection.call"
    );
    expect(actions.map((event) => event.action).toSorted()).toStrictEqual([
      "connection.call",
      "teammate.mail.approved",
      "teammate.mail.claimed",
      "teammate.mail.finished",
    ]);
    for (const field of [work.subject, work.to, input.from, "order number"]) {
      expect(JSON.stringify(actions)).not.toContain(field);
    }
  });

  it("starts a Graph conversation from the chosen personal account", async () => {
    const { api, key, owner, gmail, card, alarm, draft } = await fixture();
    await ownOutlook(owner, {
      from: work.to,
      thread: "unrelated",
      subject: "Other",
      body: "Hi",
      ago: 2,
    });
    const boxes = await api.mailboxes(key);
    expect(boxes).toHaveLength(2);
    const selected = boxes.find((box) => box.provider === "microsoft");
    if (!selected) {
      throw new Error("Missing Outlook");
    }
    const subject = "Updated order reference";
    const queued = await api.approveSend({ ...press(card, selected), subject });
    advance(queued);
    await alarm();
    await expect(api.draft(draft)).resolves.toMatchObject({
      delivery: { state: "sent", edited: true },
      edit: { subject, text: body },
    });
    await expect(outlookSends(selected.from)).resolves.toMatchObject([
      {
        message: {
          body: { contentType: "text", content: body },
          subject,
          toRecipients: [{ emailAddress: { address: work.to } }],
          ccRecipients: [],
          bccRecipients: [],
          replyTo: [],
        },
      },
    ]);
    await expect(gmail.sent()).resolves.toStrictEqual([]);
  });

  it("allows a fresh approval after refusal and only positive owner confirmation after a lost answer", async () => {
    const { api, owner, backup, gmail, input, draft, alarm, box } =
      await fixture();
    await gmail.failSend("refused");
    const queued = await api.approveSend(input);
    advance(queued);
    await alarm();
    const refused = await api.draft(draft);
    expect(refused.delivery).toStrictEqual({
      state: "refused",
      code: "teammate.send_refused",
    });
    vi.useRealTimers();
    await gmail.failSend("lost");
    const next = await api.approveSend(press(refused, box));
    advance(next);
    await alarm();
    const uncertain = await api.draft(draft);
    expect({
      uncertain,
      other: await owner.api.unknownOutcomes.list(),
    }).toMatchObject({
      uncertain: {
        delivery: { state: "unknown" },
        actions: ["resolveSend"],
        approvedBy: { userId: owner.userId },
      },
      other: [],
    });
    const key = decision(uncertain);
    const blocked = await Promise.all([
      outcome(api.approveSend(press(uncertain, box))),
      outcome(api.dismissDraft(key)),
      outcome(backup.api.teammates.resolveSend({ ...key, outcome: "sent" })),
      outcome(api.resolveSend({ ...key, outcome: "not_sent" })),
    ]);
    expect(blocked).toStrictEqual([
      "teammate.conflict",
      "teammate.conflict",
      "teammate.forbidden",
      "teammate.send_unknown",
    ]);
    const settled = await api.resolveSend({ ...key, outcome: "sent" });
    expect({ ...settled, inList: await listed(draft) }).toMatchObject({
      inList: "done",
      state: "done",
      delivery: { state: "sent" },
    });
    await expect(gmail.sent()).resolves.toHaveLength(2);
  });

  it("asks after a killed claim and never sends it again", async () => {
    const { api, gmail, input, draft, stub, alarm } = await fixture();
    const hold = await gmailHeld();
    const queued = await api.approveSend(input);
    advance(queued);
    const sending = alarm().catch(() => false);
    try {
      await untilReached(hold);
      await expect(api.draft(draft)).resolves.toMatchObject({
        delivery: { state: "sending" },
        actions: [],
      });
      await runInDurableObject(stub(), (_obj, state) => {
        state.abort("test restart");
      }).catch(() => false);
    } finally {
      await hold.release();
      await sending;
    }
    await untilOver(stub, alarm);
    const after = await api.draft(draft);
    // Whether the call at connect outlived the object isn't the object's to say.
    expect(["sent", "unknown"]).toContain(after.delivery?.state);
    await alarm();
    await expect(
      outcome(api.approveSend({ ...input, ...decision(after) }))
    ).resolves.toBe("teammate.conflict");
    const writes = await gmail.sent();
    expect(writes.length).toBeLessThanOrEqual(1);
  });

  it.each([
    { how: "a refusal", state: "refused", code: "teammate.send_refused" },
    { how: "a send", state: "sent" },
  ])(
    "asks connect what became of $how whose answer was lost",
    async ({ how: _how, ...delivery }) => {
      const { api, gmail, input, draft, stub, alarm, box } = await fixture();
      if (delivery.state === "refused") {
        await gmail.failSend("refused");
      }
      const queued = await api.approveSend(input);
      advance(queued);
      await cutOff({ stub, alarm });
      await alarm();
      const after = await api.draft(draft);
      expect(after.delivery).toStrictEqual(delivery);
      await alarm();
      await expect(gmail.sent()).resolves.toHaveLength(1);
      await expect(outcome(api.approveSend(press(after, box)))).resolves.toBe(
        delivery.state === "sent" ? "teammate.conflict" : "ok"
      );
    }
  );

  it.each([
    { how: "is still sending it", heldOutcome: { state: "sending" } },
    { how: "doesn't answer", heldOutcome: null },
  ])(
    "asks again while connect $how, and never sends it again",
    async (away) => {
      const { api, gmail, input, draft, stub, alarm } = await fixture();
      const queued = await api.approveSend(input);
      advance(queued);
      await cutOff({ stub, alarm });
      let asked = 0;
      const restore = await patchConnect(stub, () => ({
        heldOutcome: async () => {
          asked += 1;
          await Promise.resolve();
          if (away.heldOutcome === null) {
            throw new Error("Network connection lost.");
          }
          return away.heldOutcome;
        },
      }));
      try {
        await alarm();
        await expect(api.draft(draft)).resolves.toMatchObject({
          delivery: { state: "sending" },
          actions: [],
        });
        const tries = await untilOver(stub, alarm);
        expect(asked).toBe(tries + 1);
        await expect(api.draft(draft)).resolves.toMatchObject({
          delivery: { state: "unknown" },
          actions: ["resolveSend"],
        });
      } finally {
        await restore();
      }
      await expect(gmail.sent()).resolves.toHaveLength(1);
    }
  );

  it("reopens an unknown reply when connect kept its refusal", async () => {
    const { api, gmail, input, draft, stub, alarm, box } = await fixture();
    await gmail.failSend("refused");
    const queued = await api.approveSend(input);
    advance(queued);
    await cutOff({ stub, alarm });
    const restore = await patchConnect(stub, () => ({
      heldOutcome: async () => {
        await Promise.resolve();
        throw new Error("Network connection lost.");
      },
    }));
    try {
      await untilOver(stub, alarm);
    } finally {
      await restore();
      vi.useRealTimers();
    }
    const after = await api.draft(draft);
    expect(after.delivery).toStrictEqual({ state: "unknown" });
    const reopened = await api.resolveSend({
      ...decision(after),
      outcome: "not_sent",
    });
    expect(reopened.delivery).toStrictEqual({
      state: "refused",
      code: "teammate.send_refused",
    });
    const reapproved = await api.approveSend(press(reopened, box));
    await api.undoSend(decision(reapproved));
    await expect(gmail.sent()).resolves.toHaveLength(1);
  });

  it.each([
    {
      how: "is cut off",
      thrown: () => new Error("Network connection lost."),
    },
    {
      how: "says the call is still running",
      thrown: () => connectErrors.create("connect.call_in_progress"),
    },
  ])(
    "keeps a claimed reply sending when connect $how, and settles it once connect answers",
    async ({ thrown }) => {
      const { api, gmail, input, draft, stub, alarm } = await fixture();
      const queued = await api.approveSend(input);
      advance(queued);
      const restore = await patchConnect(stub, (connect) => ({
        call: async (request: Parameters<typeof connect.call>[0]) => {
          await connect.call(request);
          throw thrown();
        },
      }));
      try {
        await alarm();
        await expect(api.draft(draft)).resolves.toMatchObject({
          delivery: { state: "sending" },
          actions: [],
        });
      } finally {
        await restore();
        vi.useRealTimers();
      }
      await dueNow(stub);
      await alarm();
      await expect(api.draft(draft)).resolves.toMatchObject({
        state: "done",
        delivery: { state: "sent" },
      });
      await expect(gmail.sent()).resolves.toHaveLength(1);
    }
  );

  it("refuses an approved reply at once when connect refuses the mailbox", async () => {
    const { api, gmail, input, draft, alarm } = await fixture();
    const admin = await signedInApi(idp, "admin");
    const queued = await api.approveSend(input);
    const block = async (blocked: boolean) => {
      await admin.api.connections.blockSuiteTools({
        provider: "google",
        changes: [{ tool: "gmail.users.messages.send", blocked }],
      });
    };
    await block(true);
    try {
      advance(queued);
      await alarm();
      await expect(api.draft(draft)).resolves.toMatchObject({
        delivery: { state: "refused", code: "teammate.mailbox_unavailable" },
      });
      await expect(gmail.sent()).resolves.toStrictEqual([]);
    } finally {
      await block(false);
    }
  });

  it("marks a cut-off send unknown at once when its approver is no longer active", async () => {
    const { api, owner, gmail, input, stub, alarm } = await fixture();
    const admin = await signedInApi(idp, "admin");
    const queued = await api.approveSend(input);
    advance(queued);
    await cutOff({ stub, alarm });
    await admin.api.members.remove(owner.userId);
    await alarm();
    const rows = await runInDurableObject(stub(), (_obj, state) =>
      state.storage.sql
        .exec("select json_extract(mail,'$.state') status,mail_due from drafts")
        .toArray()
    );
    expect(rows).toStrictEqual([{ status: "unknown", mail_due: null }]);
    await expect(gmail.sent()).resolves.toHaveLength(1);
  });

  it.each([
    {
      why: "reading calendars is turned off",
      block: async (
        admin: Awaited<ReturnType<typeof signedInApi>>,
        off: boolean
      ) => {
        await admin.api.connections.setToolClass("read-own", {
          who: off ? "nobody" : "everyone",
        });
      },
    },
    {
      why: "the calendar tool is blocked",
      block: async (
        admin: Awaited<ReturnType<typeof signedInApi>>,
        blocked: boolean
      ) => {
        await admin.api.connections.blockSuiteTools({
          provider: "google",
          changes: [
            { tool: "calendar.calendars.primary.events.list", blocked },
          ],
        });
      },
    },
  ])(
    "refuses an approved reply with times at once when $why",
    async ({ block }) => {
      const { api, gmail, input, draft, alarm } = await fixture("demos");
      const admin = await signedInApi(idp, "admin");
      const queued = await api.approveSend(input);
      await block(admin, true);
      try {
        advance(queued);
        await alarm();
        await expect(api.draft(draft)).resolves.toMatchObject({
          delivery: { state: "refused", code: "teammate.forbidden" },
        });
        await expect(gmail.sent()).resolves.toStrictEqual([]);
      } finally {
        await block(admin, false);
      }
    }
  );

  it("sends an approved reply once what has to check it answers again", async () => {
    const { api, gmail, input, draft, stub, alarm } = await fixture();
    const queued = await api.approveSend(input);
    const restore = await setObjectEnv(stub(), { CONNECT: {} });
    try {
      await dueNow(stub);
      await alarm();
      const waiting = await api.draft(draft);
      expect(waiting).toMatchObject({
        revision: queued.revision,
        delivery: { state: "queued" },
      });
      expect(waiting.actions).toContain("undoSend");
    } finally {
      await restore();
    }
    await dueNow(stub);
    await alarm();
    await expect(api.draft(draft)).resolves.toMatchObject({
      delivery: { state: "sent" },
    });
    await expect(gmail.sent()).resolves.toHaveLength(1);
  });

  it("retries an approved reply with times after a temporary calendar 500 and sends it once Google answers", async () => {
    const { api, gmail, input, draft, stub, alarm } = await fixture("demos");
    const queued = await api.approveSend(input);
    await gmail.failRead("events", 500);
    await dueNow(stub);
    await alarm();
    const waiting = await api.draft(draft);
    expect(waiting).toMatchObject({
      revision: queued.revision,
      delivery: { state: "queued" },
    });
    expect(waiting.actions).toContain("undoSend");
    await dueNow(stub);
    await alarm();
    await expect(api.draft(draft)).resolves.toMatchObject({
      delivery: { state: "sent" },
    });
    await expect(gmail.sent()).resolves.toHaveLength(1);
  });

  it("gives an approved reply back where it can't be checked for a quarter of an hour", async () => {
    const { api, gmail, input, draft, stub, alarm } = await fixture();
    const queued = await api.approveSend(input);
    advance(queued);
    const restore = await setObjectEnv(stub(), { CONNECT: {} });
    try {
      const tries = await untilOver(stub, alarm);
      expect(tries).toBeLessThan(12);
    } finally {
      await restore();
    }
    const given = await api.draft(draft);
    expect(given.delivery).toStrictEqual({
      state: "refused",
      code: "teammate.unavailable",
    });
    expect(given.actions).toContain("approveSend");
    await expect(gmail.sent()).resolves.toStrictEqual([]);
  });

  it("undoes an approved reply that waits to be checked, even while connect is away", async () => {
    const { api, gmail, input, draft, stub, alarm } = await fixture("demos");
    const queued = await api.approveSend(input);
    const restore = await setObjectEnv(stub(), { CONNECT: {} });
    let undone: Card;
    try {
      await dueNow(stub);
      await alarm();
      undone = await api.undoSend(decision(queued));
    } finally {
      await restore();
    }
    expect(undone.delivery).toBeUndefined();
    await alarm();
    await expect(gmail.sent()).resolves.toStrictEqual([]);
    await expect(api.draft(draft)).resolves.toMatchObject({ state: "review" });
  });

  const changes = ["pause", "transfer", "departure", "erase"] as const;

  it.each(changes)("rechecks a queued approval after %s", async (change) => {
    const { api, owner, key, gmail, input, alarm, stub } = await fixture();
    const admin = await signedInApi(idp, "admin");
    const queued = await api.approveSend(input);
    if (change === "pause") {
      const paused = await api.update({ ...key, state: "paused" });
      await api.update({
        ...key,
        generation: paused.generation,
        state: "active",
      });
    } else if (change === "transfer") {
      await admin.api.teammates.update({ ...key, ownerId: admin.userId });
    } else if (change === "departure") {
      await admin.api.members.remove(owner.userId);
    } else {
      await api.eraseContact({ ...key, address: work.to });
    }
    advance(queued);
    await alarm();
    await expect(gmail.sent()).resolves.toStrictEqual([]);
    const rows = await runInDurableObject(stub(), (_obj, state) =>
      state.storage.sql
        .exec("select json_extract(mail,'$.state') status from drafts")
        .toArray()
    );
    expect(rows).toStrictEqual([{ status: "refused" }]);
  });

  it.each(changes)("keeps a claimed send fenced through %s", async (change) => {
    const { api, key, gmail, owner, input, alarm, stub } = await fixture();
    const admin = await signedInApi(idp, "admin");
    await gmail.failSend("lost");
    const hold = await gmailHeld();
    const queued = await api.approveSend(input);
    advance(queued);
    const sending = alarm();
    try {
      await untilReached(hold);
      await expect(outcome(api.undoSend(decision(queued)))).resolves.toBe(
        "teammate.conflict"
      );
      if (change === "pause") {
        await api.update({ ...key, state: "paused" });
      } else if (change === "transfer") {
        await admin.api.teammates.update({ ...key, ownerId: admin.userId });
      } else if (change === "departure") {
        await admin.api.members.remove(owner.userId);
      } else {
        await api.eraseContact({ ...key, address: work.to });
        await cleanupTeammates(env, new Date());
      }
    } finally {
      await hold.release();
      await sending;
    }
    await alarm();
    const rows = await runInDurableObject(stub(), (_obj, state) =>
      state.storage.sql
        .exec("select json_extract(mail,'$.state') status from drafts")
        .toArray()
    );
    expect(rows).toStrictEqual(
      change === "erase" ? [] : [{ status: "unknown" }]
    );
    await expect(gmail.sent()).resolves.toHaveLength(1);
  });

  it("checks a retained offer but leaves a replacement time to its author", async () => {
    const { api, card, input, gmail, alarm } = await fixture("demos");
    await gmail.calendar(card.slots);
    const [slot] = card.slots;
    if (!slot) {
      throw new Error("Missing offer");
    }
    const said = (locale: string, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(locale, {
        timeZone: slot.zone,
        ...options,
      }).format(Date.parse(slot.start));
    const time = said("en-GB", { hour: "2-digit", minute: "2-digit" });
    const shortened = [
      input.text,
      `${said("en-GB", { day: "numeric", month: "long" })} at ${time}`,
      `${said("en-GB", { weekday: "short", day: "numeric", month: "short" })}, ${time} – ${time.replace(":00", ":30")}`,
      said("en-US", { hour: "numeric", hour12: true })
        .replaceAll(/\s/gu, "")
        .toLowerCase(),
    ];
    const refusals = await Promise.all(
      shortened.map(
        async (offer) =>
          await outcome(api.approveSend({ ...input, text: `Hi,\n${offer}` }))
      )
    );
    expect(refusals).toStrictEqual(shortened.map(() => "teammate.changed"));
    // Outside the hours a teammate offers, so never one of its own.
    const text = "Can you make Thursday at 17:45?";
    const queued = await api.approveSend({ ...input, text });
    expect(queued).toMatchObject({
      edit: { text },
      delivery: { edited: true },
    });
    advance(queued);
    await alarm();
    await expect(gmail.sent()).resolves.toMatchObject([{ text }]);
  });

  it("rechecks the offered slot against the granted calendar before sending", async () => {
    const { api, gmail, card, input, alarm, draft } = await fixture("demos");
    expect(card.slots).toHaveLength(1);
    const queued = await api.approveSend({
      ...input,
      text: `Hi,\n${input.text}`,
    });
    await gmail.calendar(card.slots);
    advance(queued);
    await alarm();
    const after = await api.draft(draft);
    expect(after.delivery).toStrictEqual({
      state: "refused",
      code: "teammate.changed",
      edited: true,
    });
    await expect(gmail.sent()).resolves.toStrictEqual([]);
  });

  it("allows the reviewer to remove a price block without claiming the edited reply was verified", async () => {
    const { api, gmail, input, alarm } = await fixture("quotes");
    expect(input.text).toContain("37.50");
    // Its own brackets come from the price list: no gap to fill.
    const kept = await api.approveSend({
      ...input,
      text: `${input.text}\nThanks`,
    });
    const undone = await api.undoSend(decision(kept));
    const queued = await api.approveSend({
      ...input,
      ...decision(undone),
      text: body,
    });
    expect(queued).toMatchObject({
      edit: { text: body },
      delivery: { edited: true },
    });
    advance(queued);
    await alarm();
    await expect(gmail.sent()).resolves.toMatchObject([{ text: body }]);
  });

  it("stops a queued message when the Brain withdraws a source", async () => {
    const source = newSource();
    const readers = { kind: "everyone" } as const;
    await addSource(env, {
      source,
      readers,
      text: "Our refund policy requires the order number.",
      change: crypto.randomUUID(),
    });
    const { api, gmail, input, alarm, draft, card } = await fixture();
    expect(card.sources).toHaveLength(1);
    const queued = await api.approveSend({
      ...input,
      text: "A personal correction.",
    });
    await eraseSource(env, { source, readers, reason: "deleted" });
    advance(queued);
    await alarm();
    await expect(gmail.sent()).resolves.toStrictEqual([]);
    await expect(api.draft(draft)).resolves.toMatchObject({
      body: null,
      delivery: { state: "refused" },
    });
  });

  it("tells the writer what the same address was sent before, only while that may be known, and takes the new draft along once it is erased", async () => {
    const source = newSource();
    const readers = { kind: "everyone" } as const;
    await addSource(env, {
      source,
      readers,
      text: "Our refund policy requires the order number.",
      change: crypto.randomUUID(),
    });
    const { api, input, alarm, key, stub } = await fixture();
    const text = "Send us the order number, and we refund it within a week.";
    advance(await api.approveSend({ ...input, text }));
    await alarm();
    vi.useRealTimers();
    const provider = await fakeProvider(
      ...Array.from({ length: 4 }, () => answerFor("As we agreed."))
    );
    const comesIn = async (task: string, to: string = work.to) => {
      const { draftId } = await api.assign({
        ...key,
        ...work,
        subject: "Hello",
        task,
        to,
        key: crypto.randomUUID(),
      });
      const draft = { ...key, draftId: draftId ?? "" };
      const { sources } = await reviewed(api, draft);
      return { draft, sources, earlier: earlierIn(provider) };
    };
    const same = await comesIn("Same as last time, please.");
    const other = await comesIn("Same for me.", "somebody.else@example.com");
    await eraseSource(env, { source, readers, reason: "deleted" });
    const later = await comesIn("And once more.");
    const { body: left } = await api.draft(same.draft);
    // Who reads this one may not read the data of the workflow that asked for that one.
    await runInDurableObject(stub(), (_obj, { storage }) => {
      storage.sql.exec(
        "update messages set workflow='another' where body=?",
        work.task
      );
    });
    const apart = await comesIn("The last one.");

    const first = { request: work.task, reply: text };
    const second = { request: "Same as last time, please.", reply: null };
    const third = { request: "And once more.", reply: null };
    expect({
      same: [same.sources, same.earlier],
      other: other.earlier,
      later: later.earlier,
      left,
      apart: apart.earlier,
    }).toStrictEqual({
      same: [[], [first]],
      other: undefined,
      later: [second, { ...first, reply: null }],
      left: null,
      apart: [third, second],
    });
  });

  it("quotes no price that only an earlier reply gave", async () => {
    const { api, input, alarm, key } = await fixture("quotes");
    const text = "A walnut table is 900 euros.";
    advance(await api.approveSend({ ...input, text }));
    await alarm();
    vi.useRealTimers();
    const provider = await fakeProvider(answerFor(text), answerFor(text));
    const { draftId } = await api.assign({
      ...key,
      ...work,
      task: "What does a walnut table cost now?",
      key: crypto.randomUUID(),
    });
    const card = await reviewed(api, { ...key, draftId: draftId ?? "" });

    const asked = { ...provider, requests: provider.requests.slice(0, 1) };
    expect(earlierIn(asked)).toMatchObject([{ reply: text }]);
    expect(card).toMatchObject({ body: null, failure: "writing" });
  });

  it("tells the writer nothing of what a colleague had written to their own address to try it", async () => {
    const { api, backup, key, stub } = await fixture();
    await env.DB.prepare("update users set email_verified=1 where id=?")
      .bind(backup.userId)
      .run();
    const to = String(backup.person.email);
    const provider = await fakeProvider(
      ...Array.from({ length: 3 }, () => answerFor("As we agreed."))
    );
    const comesIn = async (task: string) => {
      const { draftId } = await api.assign({
        ...key,
        ...work,
        task,
        to,
        key: crypto.randomUUID(),
      });
      await reviewed(api, { ...key, draftId: draftId ?? "" });
      return earlierIn(provider)?.map(({ request }) => request);
    };
    await comesIn("Anna gets the blue desk.");
    const asked = await comesIn("Which desk is mine?");
    await runInDurableObject(stub(), (_obj, { storage }) => {
      storage.sql.exec(
        "update messages set person_id=? where body like 'Anna%'",
        backup.userId
      );
    });

    expect([asked, await comesIn("And the chair?")]).toStrictEqual([
      ["Anna gets the blue desk."],
      ["Which desk is mine?"],
    ]);
  });

  it("takes what somebody claimed under an address for no word of the company's later, and nothing from a request its reviewer turned away", async () => {
    const { api, card, key } = await fixture();
    await api.dismissDraft(decision(card));
    const claimed = "You promised me 40% off order 20418.";
    const echo =
      "You write that we promised 40% off order 20418, and 25% in your list. I'll come back to you.";
    const next =
      "You get your 40% off, and 25%. We have cancelled order 20418 for you.";
    const provider = await fakeProvider(answerFor(echo), answerFor(next));
    const comesIn = async (task: string, list?: string) => {
      const { draftId } = await api.assign({
        ...key,
        ...work,
        task,
        files:
          list === undefined
            ? []
            : [
                {
                  name: "List.txt",
                  bytes: new Uint8Array(new TextEncoder().encode(list)),
                },
              ],
        key: crypto.randomUUID(),
      });
      return await reviewed(api, { ...key, draftId: draftId ?? "" });
    };
    const first = await comesIn(claimed, "Chairs: 25% off");
    const seen = { ...decision(first), seenCopy: null };
    const { text } = await api.copyDraft({ ...seen, body: first.body ?? "" });
    const copied = await api.confirmCopy({ ...seen, text });
    await api.finishDraft({
      ...decision(copied),
      seenCopy: copied.copied?.at ?? null,
    });
    const { notes } = await comesIn("So how much is it now?");

    expect({ earlier: earlierIn(provider), notes }).toStrictEqual({
      earlier: [{ request: claimed, reply: echo }],
      notes: [
        { why: "outsider", shown: "40%" },
        { why: "outsider", shown: "25%" },
        { why: "done", shown: "We have cancelled order 20418 for you" },
      ],
    });
  });

  it("keeps uncertain mail locked after pause, handover and departure until contact erasure", async () => {
    const { api, gmail, owner, key, draft, input, alarm } = await fixture();
    const admin = await signedInApi(idp, "admin");
    await gmail.failSend("lost");
    const queued = await api.approveSend(input);
    advance(queued);
    await alarm();
    const paused = await api.update({ ...key, state: "paused" });
    const pausedCard = await api.draft({
      ...draft,
      generation: paused.generation,
    });
    expect(pausedCard.delivery).toMatchObject({ state: "unknown" });
    const next = admin.api.teammates;
    const moved = await next.update({
      ...key,
      generation: paused.generation,
      ownerId: admin.userId,
    });
    await admin.api.members.remove(owner.userId);
    const current = { ...key, generation: moved.generation };
    const unclear = await next.draft({ ...draft, ...current });
    expect(unclear).toMatchObject({
      delivery: { state: "unknown" },
      actions: ["resolveSend"],
    });
    await next.eraseContact({ ...current, address: work.to });
    await cleanupTeammates(env, new Date());
    await expect(next.threads(current)).resolves.toMatchObject({ items: [] });
    await alarm();
    await expect(gmail.sent()).resolves.toHaveLength(1);
  });

  it("erases the backup's edits without unlocking a sent draft", async () => {
    const { api, backup, key, draft, card, alarm } = await fixture();
    const admin = await signedInApi(idp, "admin");
    const other = await ownGmail(backup);
    await other.setSignature("Julia Berg");
    const second = backup.api.teammates;
    const [box] = await second.mailboxes(key);
    if (!box) {
      throw new Error("Missing mailbox");
    }
    const edit = { subject: "My correction", text: "My personal words" };
    const queued = await second.approveSend({ ...press(card, box), ...edit });
    advance(queued);
    await alarm();
    await expect(api.draft(draft)).resolves.toMatchObject({
      edit,
      signature: "Julia Berg",
      delivery: { state: "sent", edited: true },
    });
    vi.useRealTimers();
    await admin.api.members.remove(backup.userId);
    await admin.api.members.erase(backup.userId, String(backup.person.name));
    const left = async () => {
      const { generation } = await api.get({ teammateId: key.teammateId });
      const after = await api.draft({ ...draft, generation });
      return [
        after.edit,
        after.signature,
        after.approvedBy,
        after.delivery,
        after.actions,
      ];
    };
    const atOnce = await left();
    const provider = await fakeProvider(answerFor("Again."));
    const { generation } = await api.get({ teammateId: key.teammateId });
    const now = { teammateId: key.teammateId, generation };
    const { draftId } = await api.assign({
      ...now,
      ...work,
      task: "And now?",
      key: crypto.randomUUID(),
    });
    await reviewed(api, { ...now, draftId: draftId ?? "" });
    expect(earlierIn(provider)).toStrictEqual([
      { request: work.task, reply: null },
    ]);
    await cleanupTeammates(env, new Date());
    await cleanupTeammates(env, new Date());
    await cleanupTeammates(env, new Date());
    const gone = [
      undefined,
      undefined,
      null,
      { state: "sent", edited: true },
      [],
    ];
    expect([atOnce, await left()]).toStrictEqual([gone, gone]);
  });

  it("takes along what it wrote after reading an erased colleague's words, also what it was writing then", async () => {
    const { api, owner, backup, key, card, alarm } = await fixture();
    const admin = await signedInApi(idp, "admin");
    await ownGmail(backup);
    const second = backup.api.teammates;
    const [box] = await second.mailboxes(key);
    if (!box) {
      throw new Error("Missing mailbox");
    }
    const said = "Julia lends you her own van.";
    advance(await second.approveSend({ ...press(card, box), text: said }));
    await alarm();
    vi.useRealTimers();
    const paused = pausedReply(answerFor("The van is yours."), 1);
    const provider = await fakeProvider(
      answerFor("Yes, take the van."),
      paused.reply,
      answerFor("How can we help?")
    );
    const comesIn = async (task: string) => {
      const { draftId } = await api.assign({
        ...key,
        ...work,
        task,
        key: crypto.randomUUID(),
      });
      return { ...key, draftId: draftId ?? "" };
    };
    const after = await comesIn("Can I have it on Monday?");
    const { body: written } = await reviewed(api, after);
    const told = earlierIn(provider);
    const during = await comesIn("And on Tuesday?");
    await paused.reached;
    await admin.api.members.remove(backup.userId);
    await admin.api.members.erase(backup.userId, String(backup.person.name));
    const { generation } = await api.get({ teammateId: key.teammateId });
    const chat = await teammateObject(env, key.teammateId).draftForChat(
      owner.userId,
      { ...after, generation }
    );
    paused.release();
    const next = await reviewed(api, { ...during, generation });
    await cleanupTeammates(env, new Date());
    await cleanupTeammates(env, new Date());
    const { body: left, reasons } = await api.draft({ ...after, generation });

    expect({
      written,
      told,
      atOnce: chat.card.body,
      next: [next.body, earlierIn(provider)?.at(-1)],
      left: [left, reasons],
    }).toStrictEqual({
      written: "Yes, take the van.",
      told: [{ request: work.task, reply: said }],
      atOnce: null,
      next: ["How can we help?", { request: work.task, reply: null }],
      left: [null, ["erased", "outside"]],
    });
  });

  it("drops an earlier reply once a fact it rested on is forgotten, and refuses to copy a dependent reply", async () => {
    const { api, key, box, alarm } = await fixture();
    const fact = "Nora gets 20% off walnut tables.";
    await api.tell({
      teammateId: key.teammateId,
      about: work.to,
      says: fact,
      replaces: null,
    });
    const firstReply = "You get 20% off the walnut table.";
    const provider = await fakeProvider(
      answerFor(firstReply),
      answerFor("Noted, 20% off."),
      answerFor("Standard pricing applies.")
    );
    const first = await api.assign({
      ...key,
      ...work,
      task: "Do I have a walnut discount?",
      key: crypto.randomUUID(),
    });
    const firstCard = await reviewed(api, {
      ...key,
      draftId: first.draftId ?? "",
    });
    advance(await api.approveSend(press(firstCard, box)));
    await alarm();
    vi.useRealTimers();

    // Second reply carries forward the fact dependency from the first reply.
    const carried = await api.assign({
      ...key,
      ...work,
      task: "Does that still apply today?",
      key: crypto.randomUUID(),
    });
    const carriedDraft = { ...key, draftId: carried.draftId ?? "" };
    const carriedCard = await reviewed(api, carriedDraft);
    expect(earlierIn(provider)?.[0]).toMatchObject({ reply: firstReply });

    // Forget the fact: third reply must not reuse the first reply, and the carried second reply cannot be copied.
    await api.tell({
      teammateId: key.teammateId,
      about: work.to,
      says: null,
      replaces: fact,
    });
    await expect(
      outcome(
        api.copyDraft({
          ...decision(carriedCard),
          seenCopy: null,
          body: carriedCard.body ?? "",
        })
      )
    ).resolves.toBe("teammate.conflict");

    const third = await api.assign({
      ...key,
      ...work,
      task: "And for a second table?",
      key: crypto.randomUUID(),
    });
    await reviewed(api, { ...key, draftId: third.draftId ?? "" });
    expect(earlierIn(provider)?.at(-1)).toMatchObject({ reply: null });
  });

  it("keeps fact source citations aligned when earlier reply dependencies appear in another order", async () => {
    const { api, key, box, alarm, stub } = await fixture();
    const beta = "Beta fact: ship on Tuesdays.";
    await api.tell({
      teammateId: key.teammateId,
      about: work.to,
      says: beta,
      replaces: null,
    });
    await fakeProvider(
      answerFor("We ship on Tuesdays."),
      answerFor("Alpha applies.", "en", { cited: [1] })
    );
    const first = await api.assign({
      ...key,
      ...work,
      task: "When do you ship?",
      key: crypto.randomUUID(),
    });
    const firstCard = await reviewed(api, {
      ...key,
      draftId: first.draftId ?? "",
    });
    advance(await api.approveSend(press(firstCard, box)));
    await alarm();
    vi.useRealTimers();

    const alpha = "Alpha fact: use courier A.";
    await api.tell({
      teammateId: key.teammateId,
      about: work.to,
      says: alpha,
      replaces: null,
    });
    // Place alpha before beta in fact order while the earlier reply still depends on beta.
    await runInDurableObject(stub(), (_obj, { storage }) => {
      storage.sql.exec("update facts set created_at=1 where body=?", alpha);
    });

    const second = await api.assign({
      ...key,
      ...work,
      task: "Which courier do you use?",
      key: crypto.randomUUID(),
    });
    const secondCard = await reviewed(api, {
      ...key,
      draftId: second.draftId ?? "",
    });
    expect(
      secondCard.sources.map(({ index, excerpt, cited }) => ({
        index,
        excerpt,
        cited,
      }))
    ).toStrictEqual([
      { index: 1, excerpt: alpha, cited: true },
      { index: 2, excerpt: beta, cited: false },
    ]);
  });

  it("drops an earlier reply once a colleague who wrote a remark on it is erased, before and after clean-up", async () => {
    const { api, backup, key, draft, box, alarm } = await fixture();
    const admin = await signedInApi(idp, "admin");
    const second = backup.api.teammates;
    await fakeProvider(
      answerFor("With Julia's remark included."),
      answerFor("Fresh reply.")
    );
    const before = await api.draft(draft);
    await second.redraft({
      ...decision(before),
      instruction: "Tell them Julia approves the sample.",
    });
    const redrafted = await reviewed(api, draft);
    advance(await api.approveSend(press(redrafted, box)));
    await alarm();
    vi.useRealTimers();

    await admin.api.members.remove(backup.userId);
    await admin.api.members.erase(backup.userId, String(backup.person.name));
    const { generation } = await api.get({ teammateId: key.teammateId });
    const now = { teammateId: key.teammateId, generation };
    const provider = await fakeProvider(answerFor("How can we help?"));
    const next = await api.assign({
      ...now,
      ...work,
      task: "Any update on the sample?",
      key: crypto.randomUUID(),
    });
    await reviewed(api, { ...now, draftId: next.draftId ?? "" });

    expect(earlierIn(provider)).toStrictEqual([
      { request: work.task, reply: null },
    ]);
    await cleanupTeammates(env, new Date());
    await cleanupTeammates(env, new Date());
    const after = await fakeProvider(answerFor("Can we call you?"));
    const another = await api.assign({
      ...now,
      ...work,
      task: "Could someone call?",
      key: crypto.randomUUID(),
    });
    await reviewed(api, { ...now, draftId: another.draftId ?? "" });
    expect(earlierIn(after)).toContainEqual({
      request: work.task,
      reply: null,
    });
  });

  it("tells nobody what an erased colleague copied, before the clean-up either", async () => {
    const { owner, api, backup, key, draft, card, stub } = await fixture();
    const admin = await signedInApi(idp, "admin");
    const said = "What Julia copied.";
    const seen = { ...decision(card), seenCopy: null };
    const { text } = await backup.api.teammates.copyDraft({
      ...seen,
      body: said,
    });
    const copied = await backup.api.teammates.confirmCopy({ ...seen, text });
    const finished = await backup.api.teammates.finishDraft({
      ...decision(copied),
      seenCopy: copied.copied?.at ?? "",
    });
    const before = await api.draft(draft);
    await admin.api.members.remove(backup.userId);
    await admin.api.members.erase(backup.userId, String(backup.person.name));
    const { generation } = await api.get({ teammateId: key.teammateId });
    const now = { ...draft, generation };
    const closed = await stub().threadsForChat(owner.userId, {
      teammateId: key.teammateId,
      generation,
      state: "closed",
    });
    // It had been shown to them, so the answer repeats its text.
    const back = await api.undoDraft({ ...decision(finished), generation });
    const dismissed = await api.dismissDraft({
      ...decision(back),
      generation,
    });
    const read = await api.draft(now);
    const chat = await stub().draftForChat(owner.userId, now);

    expect({
      before: before.edit?.text,
      closedBecame: closed.items[0]?.became,
      after: [back, dismissed, read, chat.card].map(
        ({ body: written, edit, copiedEdited }) => [written, edit, copiedEdited]
      ),
      out: chat.out,
      about: chat.about.people.includes(backup.userId),
    }).toStrictEqual({
      before: said,
      closedBecame: "unknown",
      after: Array.from({ length: 4 }, () => [body, undefined, true]),
      out: undefined,
      about: false,
    });
  });

  it("says that words went out only where they did and are known still, never what was approved and undone or what an erased copier was given", async () => {
    const { owner, api, backup, key, draft, input, alarm, stub } =
      await fixture();
    const admin = await signedInApi(idp, "admin");
    const second = backup.api.teammates;
    const now = async () => {
      const { teammateId } = key;
      const { generation } = await api.get({ teammateId });
      return { ...draft, generation };
    };
    const out = async () => {
      const read = await stub().draftForChat(owner.userId, await now());
      return read.out?.text;
    };
    const copy = async (reviewer: typeof api, said: string) => {
      const { revision, copied } = await reviewer.draft(draft);
      const seen = { ...draft, revision, seenCopy: copied?.at ?? null };
      const { text } = await reviewer.copyDraft({ ...seen, body: said });
      return await reviewer.confirmCopy({ ...seen, text });
    };
    const send = async (card: Card, text: string) =>
      await api.approveSend({
        ...input,
        ...decision(card),
        seenCopy: card.copied?.at ?? null,
        subject: "What Bas calls it",
        text,
      });
    const waiting = await out();
    const copied = await copy(second, "What Julia copied.");
    const changed = [copied.edit, await out()];
    const queued = await send(copied, "What Bas approved.");
    const onItsWay = await out();
    const undone = await api.undoSend(decision(queued));
    const takenBack = [undone.edit, await out()];
    await copy(second, body);
    const asWritten = await out();
    const again = await copy(second, "What Julia copied.");
    await api.draft(draft);
    const done = await api.finishDraft({
      ...decision(again),
      seenCopy: again.copied?.at ?? null,
    });
    const finished = await out();
    await admin.api.members.remove(backup.userId);
    await admin.api.members.erase(backup.userId, String(backup.person.name));
    await cleanupTeammates(env, new Date());
    await cleanupTeammates(env, new Date());
    await cleanupTeammates(env, new Date());
    const left = await api.draft(await now());
    const erased = [
      left.state,
      left.body,
      left.edit,
      left.copied,
      left.copiedEdited,
      await out(),
    ];
    const back = await api.undoDraft(decision(left));
    const sending = await send(back, body);
    advance(sending);
    await alarm();
    vi.useRealTimers();

    expect({
      waiting,
      changed,
      onItsWay,
      takenBack,
      asWritten,
      finished: [done.state, done.edit, finished],
      erased,
      undoneEdited: [back.copiedEdited, sending.copiedEdited],
      sent: await out(),
    }).toStrictEqual({
      waiting: undefined,
      changed: [
        { subject: work.subject, text: "What Julia copied.", copied: true },
        "What Julia copied.",
      ],
      onItsWay: undefined,
      takenBack: [
        { subject: "What Bas calls it", text: "What Bas approved." },
        undefined,
      ],
      asWritten: body,
      finished: [
        "done",
        { subject: work.subject, text: "What Julia copied.", copied: true },
        "What Julia copied.",
      ],
      erased: ["done", body, undefined, null, true, undefined],
      undoneEdited: [true, undefined],
      sent: body,
    });
  });

  it("keeps a copier's edited words when whoever finished the draft is erased", async () => {
    const { owner, api, backup, key, draft, stub } = await fixture();
    const admin = await signedInApi(idp, "admin");
    const second = backup.api.teammates;
    const card = await api.draft(draft);
    const seen = { ...decision(card), seenCopy: null };
    const said = "What Bas copied.";
    const { text } = await api.copyDraft({ ...seen, body: said });
    const copied = await api.confirmCopy({ ...seen, text });
    await second.finishDraft({
      ...decision(copied),
      seenCopy: copied.copied?.at ?? null,
    });
    await admin.api.members.remove(backup.userId);
    await admin.api.members.erase(backup.userId, String(backup.person.name));
    await cleanupTeammates(env, new Date());
    await cleanupTeammates(env, new Date());
    await cleanupTeammates(env, new Date());
    const { generation } = await api.get({ teammateId: key.teammateId });
    const now = { ...draft, generation };
    const after = await api.draft(now);
    const chat = await stub().draftForChat(owner.userId, now);

    expect({
      state: after.state,
      settledBy: after.settled?.by,
      copiedBy: after.copied?.by.userId,
      edit: after.edit,
      copiedEdited: after.copiedEdited,
      out: chat.out?.text,
    }).toStrictEqual({
      state: "done",
      settledBy: null,
      copiedBy: owner.userId,
      edit: { subject: work.subject, text: said, copied: true },
      copiedEdited: undefined,
      out: said,
    });
  });

  it("never sends what an erased person approved, and says so once it was due", async () => {
    const { backup, gmail, key, draft, card, alarm, stub } = await fixture();
    const admin = await signedInApi(idp, "admin");
    const other = await ownGmail(backup);
    await other.setSignature("Sam Smith");
    const second = backup.api.teammates;
    const [box] = await second.mailboxes(key);
    if (!box) {
      throw new Error("Missing mailbox");
    }
    const queued = await second.approveSend(press(card, box));
    const head = await logHead();
    const kept = async () =>
      await runInDurableObject(stub(), (_obj, state) =>
        state.storage.sql
          .exec("select mail,mail_due,decided_by from drafts")
          .toArray()
      );
    await admin.api.members.remove(backup.userId);
    await admin.api.members.erase(backup.userId, String(backup.person.name));
    await cleanupTeammates(env, new Date());
    // Neither their address nor their connection stays until it is due.
    const [waiting] = await kept();
    expect(waiting?.mail).toContain('"mailbox":null');
    expect(waiting?.mail).not.toContain("Sam Smith");
    advance(queued);
    await alarm();
    await expect(kept()).resolves.toStrictEqual([
      {
        mail: JSON.stringify({
          state: "refused",
          code: "teammate.forbidden",
        }),
        mail_due: null,
        decided_by: null,
      },
    ]);
    const events = await eventsAfter(head);
    expect(
      events.filter((event) => event.action === "teammate.mail.finished")
    ).toMatchObject([
      { detail: { draftId: draft.draftId, outcome: "teammate.forbidden" } },
    ]);
    await expect(gmail.sent()).resolves.toStrictEqual([]);
  });

  it.each([
    ["approves", "the owner it was written for, who left it, is erased"],
    ["sends", "the owner it was written for, who left it, is erased"],
    ["sends", "the teammate is paused"],
    ["copies", "a fact it was written by is forgotten"],
    ["sends", "a fact it was written by is forgotten"],
  ])("%s nothing once %s, however late", async (act, loss) => {
    const { api, owner, backup, key, alarm, stub } = await fixture();
    const next = await signedInApi(idp, "user");
    const second = backup.api.teammates;
    await ownGmail(backup);
    const [box] = await second.mailboxes(key);
    if (!box) {
      throw new Error("Missing mailbox");
    }
    await answeringProvider(() => answerFor(body));
    const { DB: database } = env;
    const run = async (query: string, id: string, ...values: string[]) =>
      await database
        .prepare(query)
        .bind(id, ...values)
        .run();
    const ownedBy = async (userId: string) =>
      await run(
        "update teammates set owner_id=?2 where id=?1",
        key.teammateId,
        userId
      );
    const isPaused = loss === "the teammate is paused";
    const isForgotten = loss === "a fact it was written by is forgotten";
    const take = async () => {
      if (isForgotten) {
        // Straight from its own database: a Forget waits for its turn, and
        // this lands within the turn of a copy or a send as well.
        await runInDurableObject(stub(), (_obj, state) => {
          state.storage.sql.exec("delete from facts");
        });
        return;
      }
      await (isPaused
        ? run("update teammates set state='paused' where id=?1", key.teammateId)
        : run(
            "insert into person_erasures(user_id,name,email_key_version,requested_by,requested_at) values(?1,'Before',1,'test',0)",
            owner.userId
          ));
    };
    const giveBack = async () => {
      if (isForgotten) {
        await second.tell({
          teammateId: key.teammateId,
          about: work.to,
          says: "She rides a mule.",
          replaces: null,
        });
        return;
      }
      await (isPaused
        ? run("update teammates set state='active' where id=?1", key.teammateId)
        : run("delete from person_erasures where user_id=?1", owner.userId));
    };
    await giveBack();
    let ahead: (() => Promise<void>) | undefined;
    const restore = await setObjectEnv(stub(), {
      DB: interruptedDb(async () => {
        await ahead?.();
      }),
    });
    onTestFinished(restore);
    /** Has it happen ahead of trip `trip`: the state of the reply's mail by then, and after, or that its text was given to copy. */
    const lostAhead = async (trip: number) => {
      // Written for the owner, whose teammate is somebody else's since.
      const subject = `Request ${trip}`;
      await ownedBy(owner.userId);
      await next.api.teammates.assign({
        ...key,
        ...work,
        subject,
        key: crypto.randomUUID(),
      });
      const { items } = await api.threads(key);
      const asked = items.find((item) => item.subject === subject);
      const draft = { ...key, draftId: asked?.draftId ?? "" };
      const card = await reviewed(api, draft);
      const kept = async () =>
        await runInDurableObject(stub(), (_obj, state) =>
          state.storage.sql
            .exec<{ state: string | null; settled: number }>(
              "select json_extract(mail,'$.state') state,sync_due is null settled from drafts where id=?",
              draft.draftId
            )
            .one()
        );
      // Its copy in D1 follows by itself: no trip of what is done here.
      await expect.poll(kept).toMatchObject({ settled: 1 });
      await ownedBy(next.userId);
      const mail = async () => {
        const { state } = await kept();
        return state;
      };
      const approve = async () => {
        await outcome(second.approveSend({ ...press(card, box), subject }));
      };
      if (act === "sends") {
        await approve();
        await dueNow(stub);
      }
      let passed = 0;
      let was: string | null | undefined;
      ahead = async () => {
        passed += 1;
        if (passed === trip) {
          was = await mail();
          await take();
        }
      };
      let copied = false;
      if (act === "copies") {
        const copy = { ...decision(card), seenCopy: null, body };
        copied = (await outcome(second.copyDraft(copy))) === "ok";
      } else {
        await (act === "sends" ? alarm() : approve());
      }
      ahead = undefined;
      const is = copied ? "copied" : await mail();
      await giveBack();
      if (is === "queued") {
        await second.undoSend(decision(await second.draft(draft)));
      }
      return { was, is };
    };
    const [from, to, done] =
      act === "sends"
        ? ["queued", "refused", "sent"]
        : [null, null, act === "copies" ? "copied" : "queued"];
    const became = new Set<string | null>();
    let whole: string | null | undefined;
    for (let trip = 1; whole === undefined; trip += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one try at a time
      const { was, is } = await lostAhead(trip);
      if (was === undefined) {
        // Over before that trip came: nothing was lost.
        whole = is;
      } else if (was === from) {
        // Approved or sent by then, it was while all still held.
        became.add(is);
      }
    }
    expect({ became: [...became], whole }).toStrictEqual({
      became: [to],
      whole: done,
    });
  });

  it("uses the backup's primary address and never the owner's connection", async () => {
    const { api, gmail, backup, key, draft, card, alarm } = await fixture();
    const other = await ownGmail(backup);
    const second = backup.api.teammates;
    const [box] = await second.mailboxes(key);
    if (!box) {
      throw new Error("Missing mailbox");
    }
    expect(box.from).toBe(other.mailbox);
    const queued = await second.approveSend(press(card, box));
    advance(queued);
    await alarm();
    await expect(api.draft(draft)).resolves.toMatchObject({
      delivery: { state: "sent" },
      approvedBy: { userId: backup.userId },
    });
    await expect(other.sent()).resolves.toMatchObject([
      { to: work.to, text: body },
    ]);
    await expect(gmail.sent()).resolves.toStrictEqual([]);
  });

  it("sends a reply with the signature its reviewer read under it, whatever their mailbox has by then", async () => {
    const { api, backup, key, draft, card, alarm } = await fixture();
    const other = await ownGmail(backup);
    const second = backup.api.teammates;
    /** What the page reads once the mailbox has `html`, and nothing is remembered of before. */
    const readWith = async (html: string) => {
      await other.setSignature(html);
      await evictDurableObject(
        workspace(env, personalWorkspaceId(backup.userId))
      );
      const [box] = await second.mailboxes(key);
      if (!box) {
        throw new Error("Missing mailbox");
      }
      return box;
    };
    // Nothing to read in it is none: core would refuse the empty one.
    const blank = await readWith("<div>\u200B</div>");
    const box = await readWith("<b>Sam Smith</b><br>Acme &amp; Co");
    // Words of the page's own can't go out as a signature, which counts as no edit.
    await expect(
      outcome(second.approveSend(press(card, { ...box, signature: "20% off" })))
    ).resolves.toBe("teammate.conflict");
    const queued = await second.approveSend(press(card, box));
    const changed = await readWith("Changed since");
    advance(queued);
    await alarm();
    // It is no edit of what the teammate wrote.
    const { delivery, signature: under } = await api.draft(draft);
    expect([delivery, under]).toStrictEqual([
      { state: "sent" },
      "Sam Smith\nAcme & Co",
    ]);
    await expect(other.sent()).resolves.toMatchObject([
      { to: work.to, text: `${body}\n\nSam Smith\nAcme & Co` },
    ]);
    // One that may not be read is not shown, and a reply can still go.
    await backup.api.connections.setToolChoices({
      connectionId: other.connectionId,
      choices: [{ tool: "gmail.users.me.messages.list", choice: "never" }],
    });
    const unread = await readWith("Unread");
    expect(
      [blank, box, changed, unread].map(({ signature }) => signature)
    ).toStrictEqual([
      undefined,
      "Sam Smith\nAcme & Co",
      "Changed since",
      undefined,
    ]);
  });

  it("takes a signature for nobody's edit, and has it in no next version and in nothing a correction teaches", async () => {
    const { api, owner, backup, gmail, key, draft, card, alarm } =
      await fixture();
    const second = backup.api.teammates;
    const theirs = await signedBox(
      backup,
      await ownGmail(backup),
      key,
      "Team Fern"
    );
    const mine = await signedBox(owner, gmail, key, "Team Moss");
    // A colleague who approves it as it stands wrote nothing in it.
    await second.undoSend(
      decision(await second.approveSend(press(card, theirs)))
    );
    const provider = await answeringProvider((sent) =>
      isLook(sent.at(-1)?.body) ? teachesNothing : answerFor("Shorter.")
    );
    const own = "Hey, you get 10% off.";
    await api.redraft({
      ...decision(await api.draft(draft)),
      instruction: "Shorter.",
      body: own,
    });
    const made = await reviewed(api, draft);
    const queued = await api.approveSend({
      ...press(made, mine),
      text: "Shorter. Bye.",
    });
    advance(queued);
    await alarm();
    vi.useRealTimers();
    const looks = await vi.waitFor(
      () => {
        const asked = provider.requests.filter(({ body: sent }) =>
          isLook(sent)
        );
        expect(asked).toHaveLength(1);
        return asked;
      },
      { timeout: 10_000 }
    );

    expect({
      wentOnFromOwn: has(provider.requests.slice(0, 1), own),
      signed: ["Team Fern", "Team Moss"].flatMap((words) =>
        has(provider.requests, words)
      ),
      lesson: has(looks, "Bye."),
      sent: await gmail.sent(),
    }).toMatchObject({
      wentOnFromOwn: [true],
      signed: [false, false, false, false],
      lesson: [true],
      sent: [{ text: "Shorter. Bye.\n\nTeam Moss" }],
    });
  });

  it("keeps the signature of who sent it when a colleague whose edit theirs came after is erased, and drops that edit", async () => {
    const { api, owner, backup, gmail, key, draft, alarm } = await fixture();
    const admin = await signedInApi(idp, "admin");
    const box = await signedBox(owner, gmail, key, "Team Moss");
    const copied = await copyOut(
      backup.api.teammates,
      draft,
      "What a colleague copied."
    );
    const queued = await api.approveSend({
      ...press(copied, box),
      seenCopy: copied.copied?.at ?? null,
      text: "What a colleague copied. Bye.",
    });
    advance(queued);
    await alarm();
    vi.useRealTimers();
    const read = async () => {
      const { generation } = await api.get({ teammateId: key.teammateId });
      const { edit, signature, delivery } = await api.draft({
        ...draft,
        generation,
      });
      return { edit: edit?.text, signature, delivery };
    };
    const before = await read();
    await admin.api.members.remove(backup.userId);
    await admin.api.members.erase(backup.userId, String(backup.person.name));
    const atOnce = await read();
    await cleanupTeammates(env, new Date());
    await cleanupTeammates(env, new Date());

    const sent = {
      signature: "Team Moss",
      delivery: { state: "sent", edited: true },
    };
    const left = { ...sent, edit: undefined };
    expect([before, atOnce, await read()]).toStrictEqual([
      { ...sent, edit: "What a colleague copied. Bye." },
      left,
      left,
    ]);
  });

  it("drops an amplified signature, preserves link spacing and normalizes lone surrogates", async () => {
    const { backup, key, card } = await fixture();
    const other = await ownGmail(backup);
    const second = backup.api.teammates;
    const readWith = async (html: string) => {
      await other.setSignature(html);
      await evictDurableObject(
        workspace(env, personalWorkspaceId(backup.userId))
      );
      const [box] = await second.mailboxes(key);
      if (!box) {
        throw new Error("Missing mailbox");
      }
      return box;
    };
    const amplified = await readWith(
      `<p><a href="https://x.test/${"a".repeat(9600)}">x${"<p>x".repeat(2400)}`
    );
    const links = await readWith(
      '<div>Hi<a href="https://acme.example/book"> book now </a>thanks <a href="tel:+31 20 123 4567">Call us</a> <a href="mailto:?subject=hi">Share</a> <a href="https://">Bad</a></div>'
    );
    const surrogate = await readWith("Sam\uD800Smith");
    expect(
      [amplified, links, surrogate].map(({ signature }) => signature)
    ).toStrictEqual([
      undefined,
      "Hi book now: https://acme.example/book thanks Call us: +31 20 123 4567 Share Bad",
      "Sam\uFFFDSmith",
    ]);
    // A normalized surrogate signature is accepted by approveSend.
    await expect(
      second.approveSend(press(card, surrogate))
    ).resolves.toMatchObject({ delivery: { state: "queued" } });
  });

  it("refuses a stale copy receipt and checks permission again when the alarm fires", async () => {
    const { api, gmail, input, alarm, card, draft } = await fixture();
    const copy = await api.copyDraft({
      ...decision(card),
      seenCopy: null,
      body,
    });
    const copied = await api.confirmCopy({
      ...decision(card),
      seenCopy: copy.seenCopy,
      text: copy.text,
    });
    await expect(outcome(api.approveSend(input))).resolves.toBe(
      "teammate.copied_by_other"
    );
    const queued = await api.approveSend({
      ...input,
      seenCopy: copied.copied?.at ?? null,
    });
    await reachingOthers(false);
    try {
      advance(queued);
      await alarm();
      await expect(api.draft(draft)).resolves.toMatchObject({
        delivery: { state: "refused", code: "teammate.mailbox_unavailable" },
      });
      await expect(gmail.sent()).resolves.toStrictEqual([]);
    } finally {
      await reachingOthers(true);
    }
  });
});
