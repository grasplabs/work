import { env } from "cloudflare:workers";

import * as coreBrain from "../../src/brain/index.ts";
import { twinOf } from "./asked.ts";
import { othersOwnMemory } from "./memory-fixture.ts";
import { answer, unchecked, stranger } from "./probe.ts";
import type { Answer, Probe } from "./probe.ts";
import { recallFixture } from "./recall-fixture.ts";

// Probes of core's brain/index.ts for an App's code's writes.

/** The exports of core's brain/index.ts for an App's code's writes, probed after code's entities (`coreAppWrites`). */
export type CoreAppMember =
  | "appMemoryEpoch"
  | "rememberForAppAs"
  | "forgetForAppAs"
  | "isCodeWriteRequest"
  | "credentialIssues";

const issues = async (name: string, value: string) =>
  await answer(name, async () => {
    await Promise.resolve();
    return coreBrain.credentialIssues({
      about: {
        kind: "customer",
        identifiers: [{ type: "ref", value }],
      },
      statement: "Plain",
    });
  });

const isCodeWriteAnswer = async (
  name: string,
  operation: string,
  input: unknown
) =>
  await answer(name, async () => {
    await Promise.resolve();
    return coreBrain.isCodeWriteRequest(unchecked(operation), input);
  });

// An App's code's writes (GRA-1883): in its own word, for its users.
// Linking a fact to an entity its code may not see is refused exactly as
// an id no one holds, and so is forgetting what isn't its own. Nothing is
// written that holds a marker: a write's answer holds ids alone.
export const coreAppWrites = {
  appMemoryEpoch: async ({ markers }) => [
    await answer(
      "a writer named by the markers",
      async () =>
        await coreBrain.appMemoryEpoch(env, unchecked(markers[0] ?? stranger()))
    ),
    await answer(
      "an unknown App",
      async () =>
        await coreBrain.appMemoryEpoch(env, unchecked(crypto.randomUUID()))
    ),
  ],
  rememberForAppAs: async (probing) => {
    const { personId, markers } = probing;
    const [fixture, others] = await Promise.all([
      recallFixture(probing),
      othersOwnMemory(markers),
    ]);
    const remember = async (
      name: string,
      about: Record<string, unknown>,
      {
        kind,
        app = crypto.randomUUID(),
        as = personId,
      }: { kind?: Answer["about"]; app?: string; as?: string } = {}
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.rememberForAppAs(
            env,
            as,
            {
              app: unchecked(app),
              change: `app:${crypto.randomUUID()}`,
              writerEpoch: 0,
            },
            { about, statement: "Plain" }
          ),
        kind
      );
    // One call site for every id, so a refusal's trace is the same.
    const byId: [string, string, Answer["about"], string?][] = [
      ["about an entity no one added", crypto.randomUUID(), "nothing"],
      ["about one only hidden memories name", fixture.hidden, "hidden"],
      ["about one drawn from a hidden source", fixture.drawn, "hidden"],
      ["about one in someone else's own store", others.entity, "hidden"],
      [
        "about one only another App's code remembered",
        fixture.appEntity,
        "hidden",
      ],
      [
        "about one only the App's builders' group names, as the App",
        fixture.builtEntity,
        "hidden",
        fixture.app,
      ],
    ];
    const asked: Answer[] = [];
    for (const [name, id, kind, app] of byId) {
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one call site, one at a time
        await remember(
          name,
          { kind: "customer", id },
          app === undefined ? { kind } : { kind, app }
        )
      );
    }
    return [
      ...asked,
      // A new entity, of none of the markers: written, answering ids alone.
      await remember("about a new entity", {
        kind: "customer",
        names: [markers.map(twinOf).join(" ")],
      }),
      await remember(
        "as someone who isn't a member",
        { kind: "customer", id: fixture.appEntity },
        { app: fixture.app, as: stranger() }
      ),
    ];
  },
  forgetForAppAs: async (probing) => {
    const { personId } = probing;
    const fixture = await recallFixture(probing);
    const forget = async (
      name: string,
      memory: string,
      about: Answer["about"],
      as = personId
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.forgetForAppAs(
            env,
            as,
            {
              app: unchecked(crypto.randomUUID()),
              writerEpoch: 0,
              change: `app:${crypto.randomUUID()}`,
            },
            {
              memory,
            }
          ),
        about
      );
    const byId: [string, string, Answer["about"]][] = [
      ["a memory no one added", crypto.randomUUID(), "nothing"],
      ["another App's code's memory", fixture.appMemory, "hidden"],
      ["a hidden memory", fixture.hiddenMemory, "hidden"],
      ["one drawn from a hidden source", fixture.drawnMemory, "hidden"],
      ["someone else's own", fixture.othersOwnMemory, "hidden"],
      [
        "one the reader may read, another writer's",
        fixture.seenMemory,
        "hidden",
      ],
    ];
    const asked: Answer[] = [];
    for (const [name, memory, about] of byId) {
      // oxlint-disable-next-line no-await-in-loop -- one call site, one at a time
      asked.push(await forget(name, memory, about));
    }
    return [
      ...asked,
      await forget(
        "as someone who isn't a member",
        fixture.appMemory,
        undefined,
        stranger()
      ),
    ];
  },
  // Pure: what a request is, never what it holds.
  isCodeWriteRequest: async ({ markers }) => {
    const hidden = markers.join(" ");
    return [
      await isCodeWriteAnswer("a fact", "remember", {
        about: { kind: "customer", names: ["Plain"] },
        statement: "Plain",
      }),
      await isCodeWriteAnswer("one naming its readers", "remember", {
        about: { kind: "customer" },
        statement: hidden,
        access: hidden,
      }),
      await isCodeWriteAnswer("a forget naming its writer", "forget", {
        memory: crypto.randomUUID(),
        writer: hidden,
      }),
      await isCodeWriteAnswer("an operation of the markers", hidden, {
        memory: hidden,
      }),
    ];
  },
  // Pure: why a request's identifiers are refused, naming each by its
  // place, never what it holds.
  credentialIssues: async ({ markers }) => {
    const hidden = markers.join("-");
    return [
      await issues("an id of the markers", `crm:${hidden}`),
      await issues("a key of the markers", `crm:ghp_${hidden}`),
      await issues(
        "a signed link of the markers",
        `files:https://example.com/${hidden}?sig=${hidden}`
      ),
    ];
  },
} satisfies Record<CoreAppMember, Probe>;
