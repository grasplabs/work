import type { AuditEvent } from "@grasp-os/shared/audit";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { addSource } from "../src/brain/index.ts";
import type { SourceReaders } from "../src/brain/index.ts";
import {
  withheldResponse,
  withheldResult,
} from "../src/chat/assistant/agent.ts";
import { analysisPurpose } from "../src/chat/assistant/turn-recall.ts";
import { chatTurnPurpose } from "../src/models/spend.ts";
import { newTeam } from "./admin-teams.ts";
import {
  chatObjectOf,
  chatOf,
  codeResults,
  codeStep,
  says,
  returnedText,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi, signedInWithRole, unique } from "./sign-in.ts";

// What a chat's code read, kept with the chat: what every later model
// request of the chat is judged by, and withheld from once it can't be
// read. These tests start from the ways it can fail: a run of a code run
// that ended is still recorded; a chat recalls from the Brain without the
// permission, or past what its person may read; and a run whose history
// pins what core no longer checks (today's Knowledge, which the Brain
// replaced) is still sent to the model.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** A member of the organization, whom no other test uses: the chat's person. */
const newPerson = async () => await signedInWithRole(idp, "user");

/** A source in the Brain that `readers` may read. */
const inBrain = async (text: string, readers: SourceReaders) => {
  const source = { producer: "upload" as const, id: crypto.randomUUID() };
  await addSource(env, {
    source,
    change: crypto.randomUUID(),
    text,
    readers,
  });
  return source;
};

/** The audit events of the chat's agent, once `done` holds for them. */
const eventsOf = async (
  agentId: string,
  done: (events: AuditEvent[]) => boolean
): Promise<AuditEvent[]> => {
  const mine = async () => {
    const events = await allEvents();
    return events.filter(
      ({ actor }) => actor.type === "agent" && actor.agentId === agentId
    );
  };
  await vi.waitFor(
    async () => {
      expect(done(await mine())).toBeTruthy();
    },
    { timeout: 10_000, interval: 50 }
  );
  return await mine();
};

describe("a chat's history", setUpTime, () => {
  it("records nothing for a code run that isn't open", async () => {
    const person = await newPerson();
    const { stub, chat, ask, agent } = await chatOf(person.userId, says("Hi."));

    await expect(
      chatObjectOf(stub, chat.id).recordSources(
        person.userId,
        crypto.randomUUID(),
        ["connection-1"]
      )
    ).resolves.toBe("ended");
    await ask("Anything new?");

    const modelCalls = (all: AuditEvent[]) =>
      all.filter(
        ({ action, detail }) =>
          action === "model.call" && detail.chat === chat.id
      );
    const events = await eventsOf(
      agent.agentId,
      (all) => modelCalls(all).length >= 2
    );
    const calls = modelCalls(events);
    expect(new Set(calls.map(({ detail }) => detail.purpose))).toStrictEqual(
      new Set([analysisPurpose, chatTurnPurpose])
    );
    expect(calls.map(({ provenance }) => provenance)).toStrictEqual([[], []]);
  });

  // A run whose history pins a source no check names (a bare name, a
  // document key of no current form): nothing can show it readable, so it
  // is withheld, as any pin no check confirms
  // (chat/assistant/history-access.ts), never sent.
  it("withholds a run whose history pins a source no check names from every later request, and audits it once", async () => {
    const person = await newPerson();
    const suffix = unique();
    const secret = `CANARY-${suffix}`;
    const { id, stub, chat, provider, ask, agent } = await chatOf(
      person.userId,
      // Its result holds the secret; its code doesn't spell it.
      codeStep(`return ["CANARY", ${JSON.stringify(suffix)}].join("-");`),
      says(`It departs ${secret}.`),
      says("I can't read that any more."),
      says("Still not.")
    );
    await ask("When does the route plan depart?");
    const sentBefore = JSON.stringify(provider.requests.at(-1)?.body);
    await runInDurableObject(
      chatObjectOf(stub, chat.id),
      (_instance, state) => {
        const { run } = state.storage.sql
          .exec<{ run: string }>(
            // The code step's run, never the recall before the question.
            "SELECT id AS run FROM code_runs WHERE tool_call_id NOT LIKE 'recall\\_%' ESCAPE '\\'"
          )
          .one();
        for (const source of [
          "handbook",
          `brain-document:${JSON.stringify(["handbook", "doc-1", 1, "Departs"])}`,
        ]) {
          state.storage.sql.exec(
            "INSERT INTO run_sources (run_id, source_id, withheld_at) VALUES (?, ?, NULL)",
            run,
            source
          );
        }
      }
    );
    const afterPins = provider.requests.length;

    await ask("And now?");
    await ask("And now?");
    const results = await codeResults(stub, chat.id);
    const sent = provider.requests
      .slice(afterPins)
      .map(({ body }) => JSON.stringify(body));
    expect({
      before: sentBefore.includes(secret),
      later: sent.map((body) => ({
        secret: body.includes(secret),
        result: body.includes(withheldResult),
        response: body.includes(withheldResponse),
      })),
      // The transcript keeps it: the person still sees what was said.
      transcript: results.some(({ text }) => text.includes(secret)),
    }).toStrictEqual({
      before: true,
      later: [
        { secret: false, result: true, response: true },
        { secret: false, result: true, response: true },
      ],
      transcript: true,
    });

    // Audited once, by the agent for its person: the run and each pin,
    // counted by kind (one no check names is `unknown`), never which.
    const events = await eventsOf(agent.agentId, (all) =>
      all.some(({ action }) => action === "chat.history_withheld")
    );
    expect(
      events
        .filter(({ action }) => action === "chat.history_withheld")
        .map((event) => ({
          target: event.target,
          detail: event.detail,
          holdsSecret: JSON.stringify(event).includes(secret),
        }))
    ).toStrictEqual([
      {
        target: { type: "chat", id: chat.id },
        detail: { workspace: id, runs: 1, sources: 2, unknown: 2 },
        holdsSecret: false,
      },
    ]);
  });

  it("recalls for a chat's code, with no grant, only what its person may read", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await newPerson();
    const word = `zq${crypto.randomUUID().replaceAll(/[^a-f]/gu, "")}`;
    // A team's, holding the word, and the person isn't in it.
    const team = await newTeam(admin, [admin]);
    await inBrain(`The plan: ${word}.`, { kind: "team", teamId: team });
    // One of a team of the person's, holding it too: the agent's code
    // reads as their teams, never what only they may read (GRA-1762).
    await inBrain(`Our plan: ${word}.`, {
      kind: "team",
      teamId: await newTeam(admin, [person]),
    });
    const recallStep = codeStep(
      `try { const pack = await tools.brainRecall(${JSON.stringify({ question: word, budget: { tokens: 800 } })}); return pack.items.map(({ text }) => text); } catch (error) { return error.code ?? String(error); }`
    );
    const { stub, chat, ask } = await chatOf(
      person.userId,
      recallStep,
      says("Found it.")
    );
    await ask("What is the plan?");
    const results = await codeResults(stub, chat.id);
    expect(results.map(({ text }) => text)).toStrictEqual([
      // Their team's plan, never the team's they aren't in.
      returnedText([`Our plan: ${word}.`]),
    ]);
  });
});
