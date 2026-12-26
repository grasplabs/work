import { env } from "cloudflare:workers";

import * as coreBrain from "../../src/brain/index.ts";
import { markedText, twinOf, first } from "./asked.ts";
import { othersOwnMemory } from "./memory-fixture.ts";
import { answer, unchecked, stranger } from "./probe.ts";
import type { Answer, Probe } from "./probe.ts";
import { recallFixture } from "./recall-fixture.ts";

// Probes of core's brain/index.ts for code's entities.

/** The exports of core's brain/index.ts for code's entities, probed after them (`coreCodeEntities`). */
export type CoreCodeMember =
  | "codeCardAs"
  | "codeEntitiesAs"
  | "isCodeEntitiesRequest";

// Code's entities (GRA-1837, GRA-1894): as the company alone, everything
// a team or a person may read is hidden, the reader's own team's among it
// (the fixture's `seen`); as the person's teams (a chat's code in their
// own chat), their teams too, never anyone's own store nor a team's they
// aren't in. Each reach compared on its own (`like`).
const codeReaches: readonly coreBrain.CodeReach[] = ["company", "teams"];

const isCodeEntitiesAnswer = async (
  name: string,
  operation: string,
  input: unknown
) =>
  await answer(name, async () => {
    await Promise.resolve();
    return coreBrain.isCodeEntitiesRequest(unchecked(operation), input);
  });

export const coreCodeEntities = {
  codeCardAs: async (probing) => {
    const { personId, markers } = probing;
    const [fixture, others] = await Promise.all([
      recallFixture(probing),
      othersOwnMemory(markers),
    ]);
    const read = async (
      name: string,
      reach: coreBrain.CodeReach,
      request: Record<string, unknown>,
      about?: Answer["about"],
      as = personId
    ) =>
      await answer(
        name,
        async () => await coreBrain.codeCardAs(env, as, reach, request),
        about,
        reach
      );
    const perReach = await Promise.all(
      codeReaches.map(async (reach) => [
        await read(
          `an entity no one added, as the ${reach}`,
          reach,
          { entity: crypto.randomUUID() },
          "nothing"
        ),
        await read(
          `one only hidden memories name, as the ${reach}`,
          reach,
          { entity: fixture.hidden },
          "hidden"
        ),
        await read(
          `one drawn from a hidden source, as the ${reach}`,
          reach,
          { entity: fixture.drawn },
          "hidden"
        ),
        await read(
          `one in someone else's own store, as the ${reach}`,
          reach,
          { entity: others.entity },
          "hidden"
        ),
        await read(`as of the markers, as the ${reach}`, reach, {
          entity: fixture.seen,
          asOf: markers.join(""),
        }),
        await read(`after a cursor of the markers, as the ${reach}`, reach, {
          entity: fixture.seen,
          after: btoa(JSON.stringify({ at: markers.join("") })),
        }),
        await read(
          `as someone who isn't a member, as the ${reach}`,
          reach,
          { entity: fixture.seen },
          undefined,
          stranger()
        ),
      ])
    );
    // As an App's code, for someone who uses it: another App's memories
    // and its own builders' group's are hidden, as are its own to anyone
    // else's code.
    const asApp = async (
      name: string,
      app: string | undefined,
      entity: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.codeCardAs(
            env,
            personId,
            "company",
            { entity },
            unchecked(app)
          ),
        about,
        "app"
      );
    return [
      ...perReach.flat(),
      await asApp(
        "an entity no one added, as an App's code",
        crypto.randomUUID(),
        crypto.randomUUID(),
        "nothing"
      ),
      await asApp(
        "one only another App's code remembered, as an App's code",
        crypto.randomUUID(),
        fixture.appEntity,
        "hidden"
      ),
      await asApp(
        "one only an App's code remembered, as code that is no App's",
        undefined,
        fixture.appEntity,
        "hidden"
      ),
      await asApp(
        "one only a deleted App's code remembered, as its code",
        fixture.erasedApp,
        fixture.erasedEntity,
        "hidden"
      ),
      await asApp(
        "one only the App's builders' group names, as the App's code",
        fixture.app,
        fixture.builtEntity,
        "hidden"
      ),
      await asApp(
        "one only hidden memories name, as an App's code",
        fixture.app,
        fixture.hidden,
        "hidden"
      ),
      await read(
        "one the reader's team alone reads, as the company",
        "company",
        { entity: fixture.seen },
        "hidden"
      ),
      await read("one the reader's team reads, as their teams", "teams", {
        entity: fixture.seen,
      }),
    ];
  },
  codeEntitiesAs: async (probing) => {
    const { personId, markers } = probing;
    const fixture = await recallFixture(probing);
    const text = markedText(markers);
    const find = async (
      name: string,
      reach: coreBrain.CodeReach,
      request: Record<string, unknown>,
      about?: Answer["about"],
      like?: string
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.codeEntitiesAs(env, personId, reach, request),
        about,
        like === undefined ? undefined : `${like} as the ${reach}`
      );
    const perReach = await Promise.all(
      codeReaches.map(async (reach) => [
        await find(
          `a name only hidden memories give, as the ${reach}`,
          reach,
          { name: text },
          "hidden",
          "name"
        ),
        await find(
          `a name no one gave, as the ${reach}`,
          reach,
          { name: markers.map(twinOf).join(" ") },
          "nothing",
          "name"
        ),
        await find(
          `an identifier only hidden memories give, as the ${reach}`,
          reach,
          { identifier: { type: "ref", value: fixture.hiddenRef } },
          "hidden",
          "identifier"
        ),
        await find(
          `an identifier no one gave, as the ${reach}`,
          reach,
          {
            identifier: { type: "ref", value: `ref:${crypto.randomUUID()}` },
          },
          "nothing",
          "identifier"
        ),
        await find(`a kind, as the ${reach}`, reach, { kind: "customer" }),
        await find(
          `an identifier only an App's code remembered, as the ${reach}`,
          reach,
          {
            identifier: {
              type: "ref",
              value: `ref:app-${first(markers)}`,
            },
          },
          "hidden",
          "identifier"
        ),
        await find(`nothing to find by, as the ${reach}`, reach, {
          after: markers.join(""),
        }),
        await find(`a cursor of the markers, as the ${reach}`, reach, {
          kind: "customer",
          after: btoa(JSON.stringify({ at: markers.join("") })),
        }),
      ])
    );
    // As another App's code, and as the App's own reading its builders'
    // group: each compared to a name and an identifier no one gave.
    const asApp = async (
      name: string,
      app: string,
      request: Record<string, unknown>,
      about: Answer["about"],
      like: string
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.codeEntitiesAs(
            env,
            personId,
            "company",
            request,
            unchecked(app)
          ),
        about,
        `${like} as an App's code`
      );
    const appRef = {
      identifier: { type: "ref", value: `ref:app-${first(markers)}` },
    };
    return [
      ...perReach.flat(),
      await asApp(
        "a name no one gave, as an App's code",
        fixture.app,
        { name: markers.map(twinOf).join(" ") },
        "nothing",
        "name"
      ),
      await asApp(
        "a name only another App's code remembered",
        crypto.randomUUID(),
        { name: text },
        "hidden",
        "name"
      ),
      await asApp(
        "an identifier no one gave, as an App's code",
        fixture.app,
        { identifier: { type: "ref", value: `ref:${crypto.randomUUID()}` } },
        "nothing",
        "identifier"
      ),
      await asApp(
        "an identifier only another App's code remembered",
        crypto.randomUUID(),
        appRef,
        "hidden",
        "identifier"
      ),
      await asApp(
        "an identifier only the App's builders' group gave",
        // The builders' memory gives the same identifier as the App's own:
        // read as another App, so neither is the reader's.
        crypto.randomUUID(),
        appRef,
        "hidden",
        "identifier"
      ),
    ];
  },
  // Pure: what a request is, never what it holds.
  isCodeEntitiesRequest: async ({ markers }) => {
    const hidden = markers.join(" ");
    return [
      await isCodeEntitiesAnswer("a card", "entities.get", {
        entity: crypto.randomUUID(),
      }),
      await isCodeEntitiesAnswer("one naming its readers", "entities.find", {
        name: hidden,
        readers: hidden,
      }),
      await isCodeEntitiesAnswer("an operation of the markers", hidden, {
        entity: hidden,
      }),
    ];
  },
} satisfies Record<CoreCodeMember, Probe>;
