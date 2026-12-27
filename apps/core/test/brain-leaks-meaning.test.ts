import {
  recallBudgetMax,
  recallLimit,
  vectorModelNameOf,
} from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { putVectorsIn } from "../../../packages/brain/test/vectors-in.ts";
import {
  brainWorkOverview,
  eraseSource,
  recallAs,
  removeSource,
} from "../src/brain/index.ts";
import type { SourceReaders, SourceRef } from "../src/brain/index.ts";
import {
  embeddedOf,
  erasureUnfinished,
  markerWord,
  surfaces,
  meaningSurfaces,
  findingsIn,
  findingsOf,
  ownStoreOf,
  answersOf,
  nearestReadable,
  ownedRecall,
  ownedRecallOf,
  recalledByMeaning,
  whileErasureHeld,
  join,
  leave,
  newTeam,
  everyVersionOf,
  sharedStore,
  newSource,
  add,
  textsFor,
} from "./brain-leaks-harness.ts";
import type { Finding } from "./brain-leaks-harness.ts";
import { copyOfStore, restoreStore } from "./brain-store-copy.ts";
import type { StoreCopy } from "./brain-store-copy.ts";
import { markedDay, markedDayAsked } from "./brain-surfaces/asked.ts";
import { textOf } from "./brain-surfaces/probe.ts";
import type { Answer, Probe, Probing } from "./brain-surfaces/probe.ts";
import { recallFixture } from "./brain-surfaces/recall-fixture.ts";
import { chatCodeRecallProbe } from "./brain-surfaces/recall.ts";
import { brainWorkForgotten, brainWorkedNow } from "./brain-worked.ts";
import { mockIdp } from "./idp.ts";
import { meantAs } from "./meaning-vectors.ts";
import { answeringProvider } from "./model-provider.ts";
import { signedInWithRole, unique } from "./sign-in.ts";
import { watched as teamsWatched } from "./teams-webhook.ts";

// The marker test (brain-leaks.test.ts), by meaning: answers that
// depend on a question's meaning, held to the same answers before anything
// the reader may not read existed. For memories, brain-leaks-memories
// .test.ts.

const idp = mockIdp();
teamsWatched();

/** An item found by meaning, as `textOf` writes it: its source's id. */
const foundByMeaningPattern =
  /"source":\{"producer":"[^"]+","id":"(?<id>[^"]+)"\}[^{}]*?"found":"meaning"/gu;

/** How many items of `answers` were found by meaning. */
const foundByMeaning = (answers: Iterable<readonly Answer[]>): number =>
  [...answers]
    .flat()
    .reduce(
      (sum, { got }) => sum + textOf(got).split('"found":"meaning"').length - 1,
      0
    );

/** The sources of every item of `answers` found by meaning, by id. */
const meaningSourcesIn = (answers: Iterable<readonly Answer[]>): string[] =>
  [...answers]
    .flat()
    .flatMap(({ got }) =>
      Array.from(
        textOf(got).matchAll(foundByMeaningPattern),
        ({ groups }) => groups?.id ?? ""
      )
    );

const differences = (hidden: unknown, nothing: unknown) =>
  findingsIn(
    [
      {
        call: "marker",
        about: "hidden",
        byMeaning: true,
        got: { value: hidden },
      },
      {
        call: "twin",
        about: "nothing",
        byMeaning: true,
        got: { value: nothing },
      },
    ],
    {}
  );

const dispute = (match: string, value: string) => ({
  memories: [
    { memory: "a", found: match },
    { memory: "b", found: "meaning", value },
  ],
  contested: [{ memories: ["a", "b"] }],
});

describe("leak comparisons between different questions", () => {
  it.each(["items", "memories"])(
    "compares direct token counts in %s beside a semantic memory",
    (key) => {
      const tokens = (count: number) => ({
        items: [{ found: "words", tokens: key === "items" ? count : 1 }],
        memories: [
          { found: "meaning", tokens: 5 },
          { found: "entities", tokens: key === "memories" ? count : 1 },
        ],
      });
      expect(differences(tokens(2), tokens(1))).toHaveLength(1);
    }
  );

  it.each(["tokens", "search"])(
    "compares flat %s rivals with the match that introduced them",
    (surface) => {
      const pack = (semantic: number, direct: number) => ({
        memories: [
          { found: "meaning", contested: true },
          {
            found: "contested",
            ...(surface === "tokens"
              ? { tokens: semantic }
              : { id: String(semantic) }),
          },
          { found: "words", contested: true },
          {
            found: "contested",
            ...(surface === "tokens"
              ? { tokens: direct }
              : { id: String(direct) }),
          },
        ],
      });
      expect(differences(pack(1, 3), pack(2, 3))).toStrictEqual([]);
      expect(differences(pack(1, 3), pack(1, 4))).toHaveLength(1);
    }
  );

  it.each(["words", "entities"])(
    "compares direct disputes found by %s including the semantic side",
    (found) => {
      expect(
        differences(dispute(found, "open"), dispute(found, "closed"))
      ).toHaveLength(1);
      expect(
        differences(
          dispute("contested", "open"),
          dispute("contested", "closed")
        )
      ).toStrictEqual([]);
    }
  );
});

describe(
  "the new Brain leaks nothing to a reader without access",
  { timeout: 120_000 },
  () => {
    /** The shared store before any test of this file added to it: empty. */
    let emptyStore: StoreCopy = { tables: [], triggers: [] };

    beforeAll(async () => {
      emptyStore = await copyOfStore();
    });

    // Each test starts from the Brain as it was before any test of this
    // file added to it, whichever ran before: the shared store as it was,
    // and no earlier test's people's own stores to work (each test has
    // people of its own). What one test planted, queued or restored, no
    // later test reads or works, with a model of its own or none.
    beforeEach(async () => {
      await restoreStore(emptyStore);
      await brainWorkForgotten();
    });

    it("recovers a public neighbour displaced before rescoring without any word hits", async () => {
      const store = sharedStore();
      const model = { name: "shortlist", build: "1" };
      const codes = { name: vectorModelNameOf(model), centre: [0, 0] };
      const company = { person: null, groups: ["company"] };
      const request = {
        reader: { person: "member", groups: ["company", "team:planning"] },
        question: "crane",
        budget: { tokens: 3000 },
        mode: "automatic" as const,
        meaning: { model, vector: [1, 0.01], floor: 0.3 },
      };
      // The public passage is one bit away but nearly parallel. All 256
      // team passages match both bits and fall below the cosine floor.
      await store.addSource({
        source: "upload:public",
        change: "public",
        access: { kind: "audience", group: "company" },
        text: "Harbour equipment.",
      });
      await putVectorsIn(store, {
        model: codes,
        vectors: [
          {
            chunk: { source: "upload:public", version: 1, position: 0 },
            vector: [1, -0.01],
          },
        ],
      });
      await store.addSource({
        source: "upload:team",
        change: "team",
        access: { kind: "audience", group: "team:planning" },
        text: Array.from({ length: 256 }, () => "Yard ".padEnd(650, "x")).join(
          "\n\n"
        ),
      });
      await putVectorsIn(store, {
        model: codes,
        vectors: Array.from({ length: 256 }, (_, position) => ({
          chunk: { source: "upload:team", version: 1, position },
          vector: [0.01, 1],
        })),
      });
      const wider = await store.find(request);
      expect(wider.meaning).toStrictEqual([]);
      const turn = await store.find({
        ...request,
        companyGroups: company.groups,
      });
      expect(turn.meaning.map(({ source }) => source)).toStrictEqual([
        "upload:public",
      ]);
    });

    it("answers every question by meaning exactly as before anything the reader may not read was added and embedded, across an erasure and a change of membership", async () => {
      await answeringProvider(() => {});
      // Non-interference by meaning: the answers of the surfaces that
      // embed a question (`meaningSurfaces`) asked before anything hidden
      // existed, in a store holding nothing but what the reader may read,
      // all of it embedded, and again once the hidden sources are added
      // and embedded too, must be the same in every result, order, count
      // and note. The hidden passages hold exactly the questions asked, so
      // their vectors are the questions' own: the nearest there are, they
      // would take every place by meaning if they took any.
      //
      // The rule of its order: each shape of reader's answers before are
      // taken once everything it may read exists and is embedded, and
      // before the first thing hidden from it exists. Each shape, as core
      // builds it (`readerOf`), what it may read, and what it may not:
      // - the company alone (an App's or a workflow's code, `recall
      //   recallFor`, asked in the admin's pass and acting for the reader;
      //   and a turn of the reader's that others read, `company`) and an
      //   admin in no team with nothing of their own: the passage
      //   for everyone; not the team's handbook, nor the reader's note,
      //   nor anything after;
      // - the reader's teams with no person (`personal: false`, as a
      //   chat's code reads), a team-mate, and the company with the
      //   reader's team (an App whose grant names that team and the
      //   holder's, acting for the reader): the passage for everyone and
      //   the handbook; not the reader's own note, nor anything after;
      // - the reader, in the team with their own note: all three; nothing
      //   after (an erased source, a removed one, one narrowed away, the
      //   hidden ones).
      const { embedding: atStart } = await brainWorkOverview(env);
      expect(atStart.chunks).toBe(0);
      const [
        { userId: reader },
        { userId: holder },
        { userId: teamMate },
        { userId: admin },
      ] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "admin"),
      ]);
      const readersTeam = await newTeam(reader, teamMate);
      const secretTeam = await newTeam(holder);
      const sharedWord = `s${unique()}`;
      const markers = {
        "the holder's own source": markerWord(),
        "a team's source the reader isn't in": markerWord(),
        "a source nobody is known to read": markerWord(),
        "a source narrowed away from the reader": markerWord(),
        "a source erased": markerWord(),
        "a source removed": markerWord(),
        "a source narrowed away from the company": markerWord(),
      };
      const {
        "the holder's own source": ownerMarker,
        "a team's source the reader isn't in": teamMarker,
        "a source nobody is known to read": noneMarker,
        "a source narrowed away from the reader": narrowedMarker,
        "a source erased": erasedMarker,
        "a source removed": removedMarker,
        "a source narrowed away from the company": fromCompanyMarker,
      } = markers;
      const words = Object.values(markers);
      const probingAs = (personId: string, groups: string[]): Probing => ({
        personId,
        reader: { person: personId, groups },
        personal: true,
        sharedWord,
        markers: words,
        hiddenVersions: [],
        hiddenInstructionFiles: [],
        instructionGroups: [],
      });
      const probing = probingAs(reader, [`team:${readersTeam}`]);
      const asMate = probingAs(teamMate, [`team:${readersTeam}`]);
      const asAdmin = probingAs(admin, []);
      const asTeams: Probing = { ...probing, personal: false };
      // A turn others read (a channel, a thread): as the company alone.
      const asCompany: Probing = { ...probing, personal: false, company: true };
      // Code's recall under an App's grant naming the reader's team and the
      // holder's: as the company and, of those, the team the reader is in.
      const asAppOfTeams: Probing = {
        ...probing,
        codeTeams: [readersTeam, secretTeam],
      };
      // Who knows (`recall whoKnowsFor`) is left out: it names the
      // uploaders of `recallPassagesAs`'s passages (held here) through
      // core's records of uploads, and this world's sources, added to the
      // store straight, have none, so it would name nobody either way.
      const among = surfaces.filter(
        ([name]) => meaningSurfaces.has(name) && name !== "recall whoKnowsFor"
      );
      // Code's recall as an App reads as the company alone, whoever it
      // acts for: held in the admin's pass, whose before has nothing more.
      const amongMembers = among.filter(
        ([name]) => name !== "recall recallFor"
      );
      const teamsAmong = among.filter(([name]) => name.startsWith("core "));
      const chatCode: [string, Probe][] = [
        ["recall recallFor, as a chat's code", chatCodeRecallProbe],
      ];
      // What the probes plant for each reader once (`recallFixture`), before
      // any answer is taken: it adds a memory the reader's team reads, which
      // planted later would come between a team-mate's before and after.
      for (const each of [asAdmin, asMate, probing]) {
        // oxlint-disable-next-line no-await-in-loop -- one reader at a time
        await recallFixture(each);
      }

      // What everyone in the company may read, so a reader of the company
      // alone has something by meaning hidden passages could crowd. No
      // later test finds it: each starts from the shared store as it was
      // before the file (`beforeEach`).
      const everyone = `Company handbook for everyone, ${sharedWord}`;
      const everyoneId = crypto.randomUUID();
      await sharedStore().addSource({
        source: `upload:${everyoneId}`,
        change: crypto.randomUUID(),
        text: everyone,
        access: { kind: "audience", group: "company" },
      });
      // Each passage every shape of reader may read means what the
      // markers ask: found by meaning before, past the floor, whatever
      // the test model makes of its words.
      const asked = words.join(" ");
      await meantAs(
        sharedStore(),
        { producer: "upload", id: everyoneId },
        1,
        asked
      );
      await brainWorkedNow();
      const adminBefore = await answersOf(asAdmin, among);
      // Code's recall as an App acting for the reader, who is in the team
      // already: as the company alone, so before the team's handbook.
      const appAmong = among.filter(([name]) => name === "recall recallFor");
      const appBefore = await answersOf(probing, appAmong);
      const companyBefore = await answersOf(asCompany, teamsAmong);

      // The reader's team's, current after drafts: the team-mate's, the
      // reader's teams alone's and their chat's code's before.
      const handbookId = await add(`${sharedWord} draft 0`, {
        kind: "team",
        teamId: readersTeam,
      });
      await add(
        `The handbook for everyone who joins, ${sharedWord}`,
        { kind: "team", teamId: readersTeam },
        handbookId
      );
      await meantAs(sharedStore(), handbookId, 2, asked);
      await brainWorkedNow();
      const mateBefore = await answersOf(asMate, amongMembers);
      const teamsBefore = await answersOf(asTeams, teamsAmong);
      const chatCodeBefore = await answersOf(probing, chatCode);
      const appOfTeamsBefore = await answersOf(asAppOfTeams, appAmong);

      // The reader's own note, in their store: the reader's before.
      const readersNote = await add(`Notes on ${sharedWord} for the reader`, {
        kind: "owner",
        personId: reader,
      });
      await meantAs(ownStoreOf(reader), readersNote, 1, asked);
      const { embedding: readable } = await brainWorkedNow();
      const before = await answersOf(probing, amongMembers);

      // A source the reader may read now, embedded, then erased once the
      // hidden ones are embedded too; one removed then (its versions kept
      // as history, out of use); and one narrowed away from them once
      // embedded: none may move anything once it is not theirs.
      const erased = await add(`${sharedWord} ${erasedMarker}`, {
        kind: "team",
        teamId: readersTeam,
      });
      const removed = await add(`Old plan ${sharedWord} ${removedMarker}`, {
        kind: "team",
        teamId: readersTeam,
      });
      const narrowed = await add(`Draft plan ${sharedWord} ${narrowedMarker}`, {
        kind: "team",
        teamId: readersTeam,
      });
      // And one everyone could read, embedded, then narrowed to the
      // holder's team: after every before, so no before holds it.
      const fromCompany: SourceRef = newSource();
      await sharedStore().addSource({
        source: `upload:${fromCompany.id}`,
        change: crypto.randomUUID(),
        text: `Policy for everyone ${sharedWord} ${fromCompanyMarker}`,
        access: { kind: "audience", group: "company" },
      });
      await brainWorkedNow();
      await add(
        `Final plan ${sharedWord} ${narrowedMarker}`,
        { kind: "team", teamId: secretTeam },
        narrowed
      );
      await add(
        `Policy for the board ${sharedWord} ${fromCompanyMarker}`,
        { kind: "team", teamId: secretTeam },
        fromCompany
      );
      // More hidden passages than recall takes by meaning, each exactly a
      // question the surfaces ask: the markers, the markers with the day
      // the probes ask of them (written as the passages they ask it of
      // write it), and the shared word.
      const datedText = `${words.join(" ")} ${markedDay}`;
      const hiddenTexts = [words.join(" "), datedText, sharedWord];
      /** The holder's own copies, in their own store. */
      const holdersOwn = new Set<string>();
      /** Of them, those mentioning the day. */
      const holdersDated = new Set<string>();
      /**
       * The shared store's hidden sources this test plants, by their refs:
       * what must be embedded when the answers are taken again, however
       * many sources a probe adds of its own. No probe of the surfaces
       * asked here adds a source any probed reader may read: one that did
       * would change their answers between before and after, rightly.
       */
      const planted: SourceRef[] = [erased, removed, narrowed, fromCompany];
      for (const text of hiddenTexts) {
        for (let copy = 0; copy <= recallLimit; copy += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one source at a time
          planted.push(await add(text, { kind: "team", teamId: secretTeam }));
          // oxlint-disable-next-line no-await-in-loop -- one source at a time
          const own = await add(text, { kind: "owner", personId: holder });
          holdersOwn.add(own.id);
          if (text === datedText) {
            holdersDated.add(own.id);
          }
        }
      }
      planted.push(
        await add(`Board minutes ${sharedWord} ${teamMarker}`, {
          kind: "team",
          teamId: secretTeam,
        }),
        await add(`Unfiled note ${sharedWord} ${noneMarker}`, { kind: "none" })
      );
      await add(`Salary review ${sharedWord} ${ownerMarker}`, {
        kind: "owner",
        personId: holder,
      });
      // And memories that say exactly the questions, the holder's team's
      // alone: recall finds a memory by its words and by the entity a
      // question names, so these would come first if they came at all.
      for (const text of hiddenTexts) {
        // oxlint-disable-next-line no-await-in-loop -- one memory at a time
        await sharedStore().addMemories({
          change: crypto.randomUUID(),
          access: { kind: "audience", group: `team:${secretTeam}` },
          entities: [{ key: "c", kind: "customer", names: [text] }],
          memories: [
            {
              about: "c",
              attribute: "status",
              value: text,
              type: "fact",
              statement: text,
              speaker: { kind: "system" },
              basis: { kind: "writer", writer: holder },
            },
          ],
        });
      }
      const { embedding: hidden } = await brainWorkedNow();
      const plantedEmbedded = await embeddedOf(planted);
      // The hidden passages are near: the holder, who may read them, gets
      // them by meaning for the markers' question.
      const { value: holders } = await recalledByMeaning(
        "the holder's recall",
        async () =>
          await recallAs(env, holder, {
            personal: true,
            question: words.join(" "),
            budget: { tokens: recallBudgetMax },
          })
      );
      // And by the day alone, written otherwise: the date way reaches the
      // copies that mention it.
      const { value: holdersDay } = await recalledByMeaning(
        "the holder's recall of the day",
        async () =>
          await recallAs(env, holder, {
            personal: true,
            question: `${markedDayAsked.day} ${markedDayAsked.month} ${markedDayAsked.year}`,
            budget: { tokens: recallBudgetMax },
          })
      );

      const asReader: Probing = {
        ...probing,
        // For the probes' contract alone: none of the surfaces asked here
        // reads it. A hidden version is caught by its marker and by the
        // comparison with before.
        hiddenVersions: everyVersionOf(erased, removed, narrowed),
      };
      /** Each shape of reader held to their answers before, as `label`. */
      const everyShape = async (label: string): Promise<Finding[]> => {
        const { hiddenVersions } = asReader;
        const passes: [string, Probing, Map<string, Answer[]>, typeof among][] =
          [
            ["the reader", asReader, before, amongMembers],
            [
              "a team-mate",
              { ...asMate, hiddenVersions },
              mateBefore,
              amongMembers,
            ],
            [
              "an admin in no team",
              { ...asAdmin, hiddenVersions },
              adminBefore,
              among,
            ],
            [
              "the reader's teams alone",
              { ...asTeams, hiddenVersions },
              teamsBefore,
              teamsAmong,
            ],
            [
              "the reader's turn others read, as the company",
              { ...asCompany, hiddenVersions },
              companyBefore,
              teamsAmong,
            ],
            ["the reader's chat's code", asReader, chatCodeBefore, chatCode],
            [
              "code's recall as an App, for the reader",
              asReader,
              appBefore,
              appAmong,
            ],
            [
              "code's recall as an App of the reader's team and the holder's, for the reader",
              { ...asAppOfTeams, hiddenVersions },
              appOfTeamsBefore,
              appAmong,
            ],
          ];
        const found: Finding[] = [];
        for (const [who, as, was, surfacesOf] of passes) {
          found.push(
            // oxlint-disable-next-line no-await-in-loop -- one pass at a time
            ...(await findingsOf(`${who}, ${label}`, as, markers, {
              among: surfacesOf,
              before: was,
            }))
          );
        }
        return found;
      };
      // Erased once embedded: before the tick deletes it, and after; and
      // the removed one with it.
      await eraseSource(env, {
        source: erased,
        readers: { kind: "team", teamId: readersTeam },
        reason: "deleted",
      });
      await removeSource(env, {
        source: removed,
        readers: { kind: "team", teamId: readersTeam },
      });
      const whileErasing = await everyShape("an erasure under way");
      const { embedding: afterErasure } = await brainWorkedNow();
      const erasedGone = await everyShape("the erasure done");
      // In the holder's team for one recall, then out again: the very next
      // answers are as before.
      await join(secretTeam, reader);
      const joinedTexts = await textsFor(reader, teamMarker);
      const joined = joinedTexts.includes(
        `Board minutes ${sharedWord} ${teamMarker}`
      );
      await leave(secretTeam, reader);
      const leftAgain = await everyShape("out of the team again");

      // What a member's recall answers through, each by meaning.
      const everyMember = [
        "core automatic recall",
        "core recallAs",
        "core recallConversationAs",
        "core recallOwnedAs",
        "core recallPassagesAs",
        "core recalledTokens",
        "sources search",
      ];
      expect({
        findings: [...whileErasing, ...erasedGone, ...leftAgain],
        // Not empty: the reader's own passages were embedded, and found by
        // meaning, before; and every passage, the hidden ones among them,
        // was embedded when the answers were taken again.
        readable: readable.rebuilt && readable.embedded === readable.chunks,
        // Each shape's every surface found something by meaning before:
        // the passage for everyone, the handbook, the note, as it may.
        // Every surface named here is one the harness probes: a renamed
        // one fails here, never drops out of the passes.
        unprobed: [...meaningSurfaces].filter(
          (name) => !surfaces.some(([probed]) => probed === name)
        ),
        answeredBefore: Object.fromEntries(
          Object.entries({
            reader: before,
            teamMate: mateBefore,
            admin: adminBefore,
            teamsAlone: teamsBefore,
            companyAlone: companyBefore,
            chatCode: chatCodeBefore,
            appForReader: appBefore,
            appOfTeams: appOfTeamsBefore,
          }).map(([shape, answers]) => [
            shape,
            {
              surfaces: [...answers.keys()].toSorted(),
              withoutMeaning: [...answers]
                .filter(([, each]) => foundByMeaning([each]) === 0)
                .map(([name]) => name),
            },
          ])
        ),
        // The reader's own note, from their own store, by meaning.
        readersNoteByMeaning: meaningSourcesIn(before.values()).includes(
          readersNote.id
        ),
        hidden: hidden.rebuilt && hidden.embedded === hidden.chunks,
        planted: plantedEmbedded,
        afterErasure: afterErasure.rebuilt,
        // The App of the reader's team reads that team's handbook, by
        // meaning: its before holds more than the company's alone.
        appOfTeamsReadsHandbook: meaningSourcesIn(
          appOfTeamsBefore.values()
        ).includes(handbookId.id),
        // The hidden memories are there to find: the holder's recall has
        // the one that says the markers' question.
        holdersMemory: holders.memories.some(
          ({ statement }) => statement === words.join(" ")
        ),
        // By meaning, from their own store, apart from the team's copies.
        holdersByMeaning: holders.items.some(
          ({ found, source }) =>
            found === "meaning" && holdersOwn.has(source.id)
        ),
        // By its day, from their own store: a date is an exact part.
        holdersByDay: holdersDay.items.some(
          ({ found, source }) =>
            found === "exact" && holdersDated.has(source.id)
        ),
        joined,
      }).toStrictEqual({
        findings: [],
        readable: true,
        unprobed: [],
        answeredBefore: {
          reader: {
            surfaces: everyMember,
            withoutMeaning: [],
          },
          teamMate: {
            surfaces: everyMember,
            withoutMeaning: [],
          },
          admin: {
            surfaces: [...everyMember, "recall recallFor"].toSorted(),
            withoutMeaning: [],
          },
          teamsAlone: {
            surfaces: everyMember.filter((name) => name.startsWith("core ")),
            withoutMeaning: [],
          },
          companyAlone: {
            surfaces: everyMember.filter((name) => name.startsWith("core ")),
            withoutMeaning: [],
          },
          chatCode: {
            surfaces: ["recall recallFor, as a chat's code"],
            withoutMeaning: [],
          },
          appForReader: { surfaces: ["recall recallFor"], withoutMeaning: [] },
          appOfTeams: { surfaces: ["recall recallFor"], withoutMeaning: [] },
        },
        hidden: true,
        // One passage each, every one embedded.
        planted: {
          chunks: (recallLimit + 1) * hiddenTexts.length + 6,
          embedded: (recallLimit + 1) * hiddenTexts.length + 6,
        },
        afterErasure: true,
        readersNoteByMeaning: true,
        appOfTeamsReadsHandbook: true,
        holdersMemory: true,
        holdersByMeaning: true,
        holdersByDay: true,
        joined: true,
      });
    });

    it("gives a reader the answer they had before, whether their own store changed it among it, however many copies of their question are added where they may not read them, and through an erasure", async () => {
      // The reader may read exactly the ten passages nearest the markers'
      // question: one of their own and nine of their team's. Then twice as
      // many exact copies of the question as recall takes by meaning are
      // added in each place they may not read: another team, someone
      // else's own store, nowhere, and a team they are in and then leave;
      // and one copy they may read, erased, and one narrowed away from
      // them. Exact copies are the nearest there are: any one that counted
      // would take a place, and ten would put their own passage out.
      const [{ userId: reader }, { userId: holder }] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
      ]);
      const readersTeam = await newTeam(reader);
      const holdersTeam = await newTeam(holder);
      const markers = Array.from({ length: 6 }, () => markerWord());
      const question = markers.join(" ");
      const sharedWord = `s${unique()}`;
      const nearest = await nearestReadable(
        reader,
        readersTeam,
        markers,
        sharedWord
      );
      const probing: Probing = {
        personId: reader,
        reader: { person: reader, groups: [`team:${readersTeam}`] },
        personal: true,
        sharedWord,
        markers,
        hiddenVersions: [],
        hiddenInstructionFiles: [],
        instructionGroups: [],
      };
      const forbidden = Object.fromEntries(
        markers.map((marker) => [marker, marker])
      );
      await recallFixture(probing);
      await brainWorkedNow();
      const before = await answersOf(probing, ownedRecall);
      const atFirst = await ownedRecallOf(reader, question);

      const leftTeam = await newTeam(reader, holder);
      for (const readers of [
        { kind: "team", teamId: holdersTeam },
        { kind: "owner", personId: holder },
        { kind: "none" },
        { kind: "team", teamId: leftTeam },
      ] satisfies SourceReaders[]) {
        // oxlint-disable-next-line no-await-in-loop -- one place at a time
        await Promise.all(
          Array.from(
            { length: recallLimit * 2 },
            async () => await add(question, readers)
          )
        );
      }
      const theirs: SourceReaders = { kind: "team", teamId: readersTeam };
      const erased = await add(question, theirs);
      const narrowed = await add(question, theirs);
      await brainWorkedNow();
      // While the copies are theirs to read, they take every place: their
      // own passage and their team's go out. So the passes below would
      // see them if they counted.
      const whileReadable = await ownedRecallOf(reader, question);

      await add(question, { kind: "team", teamId: holdersTeam }, narrowed);
      await leave(leftTeam, reader);
      const asReader: Probing = {
        ...probing,
        hiddenVersions: everyVersionOf(erased, narrowed),
      };
      // Erased while its deletion is held part-way: hidden, still stored.
      let held = false;
      let whileErasing: Finding[] = [];
      await whileErasureHeld(async () => {
        await eraseSource(env, {
          source: erased,
          readers: theirs,
          reason: "deleted",
        });
        held = await erasureUnfinished();
        whileErasing = await findingsOf(
          "the reader, an erasure under way",
          asReader,
          forbidden,
          { among: ownedRecall, before }
        );
      });
      await brainWorkedNow();
      const erasedGone = await findingsOf(
        "the reader, the erasure done",
        asReader,
        forbidden,
        { among: ownedRecall, before }
      );

      expect({
        atFirst: {
          fromOwn: atFirst.fromOwn,
          own: atFirst.hands(nearest.own),
          team: nearest.team.filter(atFirst.hands).length,
        },
        whileReadable: {
          fromOwn: whileReadable.fromOwn,
          own: whileReadable.hands(nearest.own),
          team: nearest.team.filter(whileReadable.hands).length,
        },
        held,
        findings: [...whileErasing, ...erasedGone],
      }).toStrictEqual({
        atFirst: { fromOwn: true, own: true, team: recallLimit - 1 },
        whileReadable: { fromOwn: false, own: false, team: 0 },
        held: true,
        findings: [],
      });
    });
  }
);
