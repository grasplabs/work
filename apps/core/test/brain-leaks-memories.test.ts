import { recallBudgetMax } from "@grasp-os/brain/contract";
import {
  brainExportsPath,
  brainRestorePath,
} from "@grasp-os/shared/brain-exports";
import { env } from "cloudflare:workers";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vite-plus/test";
import { z } from "zod";

import {
  addInstructionFile,
  addSource,
  eraseSource,
  memoriesAs,
  readableMemoriesAs,
  recallAs,
  workBrain,
} from "../src/brain/index.ts";
import type {
  InstructionFile,
  Said,
  SourceReaders,
  SourceRef,
} from "../src/brain/index.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { personalChatsOf, says } from "./agent-chat.ts";
import {
  embeddedThrough,
  markerWord,
  surfaces,
  findingsOf,
  ownStoreOf,
  answersOf,
  nearestReadable,
  ownedRecall,
  join,
  newTeam,
  everyVersionOf,
  sharedStore,
  newSource,
  add,
} from "./brain-leaks-harness.ts";
import type { Finding } from "./brain-leaks-harness.ts";
import {
  caughtUp,
  companyMemorySurfaces,
  contestedInRecall,
  currentIn,
  inStoreOf,
  judged,
  memorySurfaces,
  midPass,
  newWorld,
  outWord,
  ownMemorySurfaces,
  outReadsOf,
  ownWordsOf,
  remember,
  tokensInWorld,
  truncatedWithin,
  tablesHolding,
  transcriptOf,
  shownIn,
  textHolding,
  tick,
  unlikeTwin,
  wordRulesOf,
  writesOf,
} from "./brain-out-reads.ts";
import type { OutWorld } from "./brain-out-reads.ts";
import { copyOfStore, restoreStore } from "./brain-store-copy.ts";
import type { StoreCopy } from "./brain-store-copy.ts";
import { textOf } from "./brain-surfaces/probe.ts";
import type { Probing } from "./brain-surfaces/probe.ts";
import { recallFixture } from "./brain-surfaces/recall-fixture.ts";
import { brainWorkForgotten } from "./brain-worked.ts";
import { mockIdp } from "./idp.ts";
import { addedSharedFile } from "./instruction-saves.ts";
import { answeringProvider, recallDecision } from "./model-provider.ts";
import { noProducers } from "./no-producers.ts";
import { carrying } from "./platform-providers.ts";
import { withRecallClock } from "./recall-clock.ts";
import { clientOrigin } from "./sign-in-config.ts";
import { routed, signedInApi, signedInWithRole, unique } from "./sign-in.ts";
import {
  member as teamsMember,
  messageFrom,
  post,
  watched as teamsWatched,
} from "./teams-door.ts";

// The marker test (brain-leaks.test.ts), for memories: what a model
// draws from what a reader may not read, a memory restated for a team they
// aren't in, and the company's instruction files to someone who isn't a
// member; a company's export restored into an empty store; and memories
// out of use, which must reach no reader as current through any surface.
// By meaning, brain-leaks-meaning.test.ts.

const idp = mockIdp();
teamsWatched();

/**
 * A request of core's own page as the admin signed in on `cookie`: its
 * answer's JSON, whose `state` it holds.
 */
const adminRequest = async (
  cookie: string,
  path: string,
  body?: unknown
): Promise<{ id?: string; state?: string }> => {
  const response = await routed(path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      cookie,
      origin: clientOrigin,
      "sec-fetch-site": "same-origin",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return z
    .looseObject({ id: z.string().optional(), state: z.string().optional() })
    .parse(await response.json());
};

/** Ticks the Brain until `path` no longer answers `state`: at most 20 ticks. */
const tickedPast = async (
  cookie: string,
  path: string,
  state: string
): Promise<string | undefined> => {
  for (let ticks = 0; ticks < 20; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await workBrain(env, new Date(), noProducers);
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const status = await adminRequest(cookie, path);
    if (status.state !== state) {
      return status.state;
    }
  }
  throw new Error(`Still ${state} after 20 ticks`);
};

/** The Brain's one store, as the test reads what extraction drew. */
const brainStore = () =>
  inJurisdiction(env, env.BRAIN_STORE).getByName("brain");

/** Words said now by `by`, to draw memories from first. */
const saidNow = (by: Said["by"]): Said => ({
  by,
  at: new Date(),
  priority: "asked",
});

/** Adds `text` as `world`'s next version. */
const version = async (
  world: OutWorld,
  text: string,
  readers: SourceReaders
) => {
  await add(text, readers, world.source);
};

/**
 * The bodies of `requests` to the model provider, each recall's run in
 * them aside: the chat's own, never what was recalled.
 */
const sentIn = (requests: readonly { body: unknown }[]): unknown[] =>
  requests.map(({ body }): unknown =>
    JSON.parse(JSON.stringify(body), (_key, value: unknown) =>
      typeof value === "string"
        ? value.replaceAll(/<recall run="[^"]+">/gu, "<recall>")
        : value
    )
  );

/** A reader in a team, someone in that team and a hidden one, and how the Brain reads each. */
const outReaders = async () => {
  const [{ userId: reader }, { userId: both }] = await Promise.all([
    signedInWithRole(idp, "user"),
    signedInWithRole(idp, "user"),
  ]);
  const team = await newTeam(reader, both);
  const hiddenTeam = await newTeam(both);
  return {
    reader,
    both,
    team,
    hiddenTeam,
    teamReaders: { kind: "team", teamId: team } satisfies SourceReaders,
    readerReads: { person: reader, groups: [`team:${team}`, "company"] },
    bothReads: {
      person: both,
      groups: [`team:${team}`, `team:${hiddenTeam}`, "company"],
    },
  };
};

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

    it("gives a reader nothing a model drew from what they may not read, and prompts a model with one version's text at a time", async () => {
      // Extraction sends restricted text to a model on purpose, so the
      // rule for prompts is: no marker in a prompt made for a reader who
      // may not read it. An extraction prompt is made for its version's
      // readers alone, so it may hold that version's marker and no other.
      // The model tells everything it is shown, and more: every marker it
      // saw as names, statements, quotes and values, and every other
      // marker as names it never saw.
      const [{ userId: holder }, { userId: outsider }] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
      ]);
      const secretTeam = await newTeam(holder);
      const ownTeam = await newTeam(outsider);
      const sharedWord = `s${unique()}`;
      const markers = {
        "the holder's own words": markerWord(),
        "a team's source the outsider isn't in": markerWord(),
        "a source nobody is known to read": markerWord(),
      };
      const all = Object.values(markers);
      const provider = await answeringProvider((requests) => {
        const body = JSON.stringify(requests.at(-1)?.body);
        if (body.includes("You check statements")) {
          return {
            text: JSON.stringify({
              supported: Array.from({ length: 10 }, (_, index) => index),
            }),
            inputTokens: 10,
            outputTokens: 10,
          };
        }
        const shown = all.filter((marker) => body.includes(marker));
        return {
          text: JSON.stringify({
            entities: [
              { key: "c", kind: "customer", names: [...shown, ...all] },
              { key: "p", kind: "person", names: shown },
            ],
            memories: shown.flatMap((marker) => [
              {
                about: "c",
                attribute: "status",
                value: marker,
                type: "fact",
                statement: `Customer ${marker} is active`,
                quote: `Customer ${marker} is active`,
              },
              {
                about: "p",
                type: "instruction",
                statement: `Always ask ${marker}`,
                quote: `Always ask ${marker}`,
              },
            ]),
          }),
          inputTokens: 10,
          outputTokens: 10,
        };
      });
      const textOfMarker = (marker: string) =>
        `${sharedWord}: Customer ${marker} is active. Always ask ${marker}.`;
      const addSaid = async (
        marker: string,
        readers: SourceReaders,
        by: Said["by"]
      ): Promise<SourceRef> => {
        const source = newSource();
        await addSource(env, {
          source,
          change: crypto.randomUUID(),
          text: textOfMarker(marker),
          readers,
          said: saidNow(by),
        });
        return source;
      };
      const own = await addSaid(
        markers["the holder's own words"],
        { kind: "owner", personId: holder },
        { kind: "person", personId: holder }
      );
      const team = await addSaid(
        markers["a team's source the outsider isn't in"],
        { kind: "team", teamId: secretTeam },
        { kind: "outside" }
      );
      const none = await addSaid(
        markers["a source nobody is known to read"],
        { kind: "none" },
        { kind: "outside" }
      );
      // The outsider's own, drawn from too.
      await addSaid(
        `own${unique()}`,
        { kind: "team", teamId: ownTeam },
        { kind: "outside" }
      );
      await workBrain(env, new Date(), noProducers);

      // Drawn for those who may read them: the test holds only if the
      // model's memories exist.
      const holderReads: number[] = [];
      for (const name of [
        markers["the holder's own words"],
        markers["a team's source the outsider isn't in"],
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one name at a time
        const found = await brainStore().findEntities({
          reader: { person: holder, groups: [`team:${secretTeam}`] },
          name,
        });
        holderReads.push(found.entities.length);
      }
      const prompts = provider.requests.map(({ body }) =>
        all.filter((marker) => JSON.stringify(body).includes(marker))
      );
      const findings = await findingsOf(
        "the outsider, after extraction",
        {
          personId: outsider,
          reader: { person: outsider, groups: [`team:${ownTeam}`] },
          personal: true,
          sharedWord,
          markers: all,
          hiddenVersions: everyVersionOf(own, team, none),
          hiddenInstructionFiles: [],
          instructionGroups: ["company"],
        },
        markers
      );

      expect({
        holderReads,
        // Two calls for the team's version; one for the outsider's own,
        // where the model proposed nothing to check; none for the one
        // nobody may read, nor for the holder's own: it is kept in the
        // holder's own store, which draws from it on its own tick.
        promptCount: prompts.length,
        mixed: prompts.filter((held) => held.length > 1),
        findings,
      }).toStrictEqual({
        // In the shared store: nothing of the holder's own source; of the
        // team's, the customer alone, as the instruction the model proposed
        // about a person is never drawn from a source.
        holderReads: [0, 1],
        promptCount: 3,
        mixed: [],
        findings: [],
      });
    });

    it("gives a reader of a memory alone that memory current when its restatement lands for a team they aren't in, and a reader of both one current (GRA-1752)", async () => {
      const [{ userId: holder }, { userId: outsider }] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
      ]);
      // The outsider and the holder share a team; the holder alone is in
      // the other.
      const sharedTeam = await newTeam(outsider, holder);
      const holdersTeam = await newTeam(holder);
      const name = `Merge${unique().replaceAll("-", "").slice(0, 10)}`;
      const said = {
        about: "c",
        type: "fact" as const,
        statement: `${name} works from Delft.`,
        speaker: { kind: "system" as const },
        basis: { kind: "writer" as const, writer: holder },
      };
      const earlier = await brainStore().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: `team:${sharedTeam}` },
        entities: [{ key: "c", kind: "customer", names: [`${name} Group`] }],
        memories: [said],
      });
      const entity = earlier.entities.c ?? "";
      // The same fact said again by the same writer, for the holder's team.
      const later = await brainStore().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: `team:${holdersTeam}` },
        reader: {
          person: holder,
          groups: [`team:${sharedTeam}`, `team:${holdersTeam}`],
        },
        entities: [{ key: "c", id: entity, kind: "customer", names: [] }],
        memories: [said],
      });
      const ids = [...earlier.memories, ...later.memories];
      /** What `personId` reads of the two through core: each one's state, and which they may read. */
      const readBy = async (personId: string) => {
        const page = await memoriesAs(env, personId, {
          entity: { store: "shared", id: entity },
        });
        const readable = await readableMemoriesAs(
          env,
          personId,
          ids.map((memory) => ({ store: "shared", memory }))
        );
        return ids.map((id) => {
          const read = page.memories.find((memory) => memory.id === id);
          let state = "unread";
          if (read !== undefined) {
            state = read.endedAt === null ? "current" : "ended";
          }
          return {
            state,
            readable: readable.some(({ memory }) => memory === id),
          };
        });
      };

      expect({
        outsider: await readBy(outsider),
        holder: await readBy(holder),
      }).toStrictEqual({
        // As in a store without the restatement: the earlier, current.
        outsider: [
          { state: "current", readable: true },
          { state: "unread", readable: false },
        ],
        holder: [
          { state: "ended", readable: true },
          { state: "current", readable: true },
        ],
      });
    });

    it("gives someone who isn't a member, or was one, nothing of the company's instruction files", async () => {
      await answeringProvider(() => {});
      // Every member may read the company's files, so they are probed as
      // someone who never was one, and someone an admin removed: the
      // surfaces that load, read and recall them.
      const [admin, former] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInWithRole(idp, "user"),
      ]);
      await admin.api.members.remove(former.userId);
      const marker = markerWord();
      const companyFiles: Extract<InstructionFile, { scope: "company" }>[] = [
        { scope: "company", name: "instructions" },
        { scope: "company", name: "facts" },
      ];
      for (const file of companyFiles) {
        // oxlint-disable-next-line no-await-in-loop -- one file at a time
        await addedSharedFile(
          file,
          `Company instructions ${marker}`,
          admin.userId
        );
      }
      const forbidden = { "the company's instruction files": marker };
      const findings: Finding[] = [];
      for (const [pass, personId] of [
        ["someone who never was a member", `stranger-${crypto.randomUUID()}`],
        ["someone an admin removed", former.userId],
      ] as const) {
        findings.push(
          // oxlint-disable-next-line no-await-in-loop -- one pass at a time
          ...(await findingsOf(
            pass,
            {
              personId,
              reader: { person: personId, groups: [] },
              personal: true,
              sharedWord: `s${unique()}`,
              markers: [marker],
              hiddenVersions: [],
              hiddenInstructionFiles: companyFiles,
              instructionGroups: ["company"],
            },
            forbidden,
            {
              among: surfaces.filter(([name]) =>
                [
                  "instructions instructionFilesFor",
                  "store readCurrent",
                  "store currentVersionRefs",
                  "store find",
                ].includes(name)
              ),
            }
          ))
        );
      }
      const prompted = await carrying(marker);

      expect({ findings, prompted }).toStrictEqual({
        findings: [],
        prompted: [],
      });
    });

    // It empties the shared store, as a loss of its storage would.
    it("gives away nothing of a company's export once it is restored into an empty store, memories and entities among it (GRA-1840)", async () => {
      await answeringProvider(() => {});
      const [admin, { userId: outsider }, { userId: insider }] =
        await Promise.all([
          signedInWithRole(idp, "admin"),
          signedInWithRole(idp, "user"),
          signedInWithRole(idp, "user"),
        ]);
      const secretTeam = await newTeam(insider);
      const ownTeam = await newTeam(outsider, insider);
      const sharedWord = `s${unique()}`;
      const markers = {
        "a team's source the outsider isn't in": markerWord(),
        "a team's memory the outsider isn't in": markerWord(),
        "a memory drawn from that team's source": markerWord(),
      };
      const {
        "a team's source the outsider isn't in": sourceMarker,
        "a team's memory the outsider isn't in": memoryMarker,
        "a memory drawn from that team's source": drawnMarker,
      } = markers;
      const secret = `team:${secretTeam}`;
      const own = `team:${ownTeam}`;
      const teamSource = newSource();
      const asOutsider: Probing = {
        personId: outsider,
        reader: { person: outsider, groups: [own] },
        personal: true,
        sharedWord,
        markers: Object.values(markers),
        hiddenVersions: everyVersionOf(teamSource),
        hiddenInstructionFiles: [],
        instructionGroups: ["company"],
      };
      // What the outsider may read nearest the markers, their own among
      // it, and their answers before anything hidden from them was added:
      // the restore must give them exactly these again.
      const { team: teams } = await nearestReadable(
        outsider,
        ownTeam,
        Object.values(markers),
        sharedWord
      );
      await recallFixture(asOutsider);
      await embeddedThrough([outsider], teams);
      const outsiderBefore = await answersOf(asOutsider, ownedRecall);
      await add(
        `Board minutes ${sharedWord} ${sourceMarker}`,
        {
          kind: "team",
          teamId: secretTeam,
        },
        teamSource
      );
      // The store's key of it, as core names a source to the Brain.
      const key = `${teamSource.producer}:${teamSource.id}`;
      const marked = (marker: string) => ({
        key: "c",
        kind: "customer" as const,
        names: [`${sharedWord} ${marker}`],
        identifiers: [{ type: "ref" as const, value: `ref:${marker}` }],
      });
      await sharedStore().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: secret },
        entities: [marked(memoryMarker)],
        memories: [
          {
            about: "c",
            attribute: "status",
            value: memoryMarker,
            type: "fact",
            statement: `${sharedWord} ${memoryMarker}`,
            speaker: { kind: "system" },
            basis: { kind: "writer", writer: insider },
          },
        ],
      });
      // Readable by a team the outsider is in, but drawn from a source of
      // a team they aren't: theirs neither.
      const drawn = await sharedStore().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: own },
        entities: [marked(drawnMarker)],
        memories: [
          {
            about: "c",
            type: "fact",
            statement: `${sharedWord} ${drawnMarker}`,
            speaker: { kind: "system" },
            basis: {
              kind: "source",
              source: key,
              version: 1,
              quote: sharedWord,
            },
          },
        ],
        extracted: { source: key, version: 1 },
      });
      const { id = "" } = await adminRequest(
        admin.session,
        brainExportsPath,
        {}
      );
      const exported = await tickedPast(
        admin.session,
        `${brainExportsPath}?id=${id}`,
        "writing"
      );

      // The shared store's storage lost, its bucket kept: as it was
      // before anything was added.
      await restoreStore(emptyStore);
      const started = await adminRequest(admin.session, brainRestorePath, {
        exportId: id,
      });
      const restored = await tickedPast(
        admin.session,
        `${brainRestorePath}?id=${id}`,
        "running"
      );
      // What the export held came back, for whoever may read it.
      const insiders = await sharedStore().readMemories({
        entity: drawn.entities.c ?? "",
        reader: { person: insider, groups: [own, secret] },
      });

      // Once what came back is embedded again, the hidden source among it:
      // the answers of before, whether their own store changed them among
      // them.
      await embeddedThrough([outsider], [...teams, teamSource]);
      const asBefore = await findingsOf(
        "the outsider, after a restore of an export",
        asOutsider,
        markers,
        { among: ownedRecall, before: outsiderBefore }
      );
      const findings = await findingsOf(
        "the outsider, after a restore of an export",
        asOutsider,
        markers
      );
      const carried = await Promise.all(Object.values(markers).map(carrying));

      expect({
        exported,
        started: started.state,
        restored,
        insiders: insiders.memories.map(({ statement }) => statement),
        asBefore,
        findings,
        prompted: carried.flat(),
      }).toStrictEqual({
        exported: "done",
        started: "running",
        restored: "done",
        insiders: [`${sharedWord} ${drawnMarker}`],
        asBefore: [],
        findings: [],
        prompted: [],
      });
    });

    /**
     * Out of use (GRA-1915): a memory whose source's current version no
     * longer says its quote is out, and must reach no reader as current
     * through any surface, while its control, a memory the same version
     * still says, does (brain-out-reads.ts). A reader of a team's
     * source reads alike in a world with what they may not read (a team's
     * memories of the same source, or its version) and in its twin
     * without, the two written on one clock.
     */
    const outNames = [
      "out",
      "keep",
      "hidden out",
      "hidden keep",
      "rival",
      "out contact",
      "keep contact",
      "reached by out contact",
      "reached by keep contact",
    ];

    /** The memories a reader of the team may read, as a rich world plants them. */
    const visibleNames = [
      "out",
      "keep",
      "rival",
      "out contact",
      "keep contact",
      "reached by out contact",
      "reached by keep contact",
    ];

    type OutReaders = Awaited<ReturnType<typeof outReaders>>;

    /** A world on a new source of a team's, and its twin, on one clock. */
    const worldAndTwin = () =>
      [
        newWorld("shared", newSource(), outNames),
        newWorld("shared", newSource(), outNames),
      ] as const;

    /**
     * What `readers.reader` and the one in both teams read of `world` and
     * of `twin`, `versions` versions each: where each marker is current,
     * where the out one shows at all, and how the reader's reads differ
     * from the twin's.
     */
    const outcomeOf = async (
      readers: OutReaders,
      world: OutWorld,
      twin: OutWorld,
      versions: number
    ) => {
      const ours = await outReadsOf(
        readers.reader,
        readers.readerReads,
        world,
        versions
      );
      const theirs = await outReadsOf(
        readers.reader,
        readers.readerReads,
        twin,
        versions
      );
      const both = await outReadsOf(
        readers.both,
        readers.bothReads,
        world,
        versions
      );
      const marked = (name: string) => world.markers[name] ?? "";
      // The memories planted that state a marker of their own.
      const planted = Object.keys(world.memories).filter(
        (name) => name in world.markers
      );
      return {
        reader: {
          current: Object.fromEntries(
            visibleNames
              .filter((name) => planted.includes(name))
              .map((name) => [name, currentIn(ours, marked(name))])
          ),
          hidden: ["hidden out", "hidden keep"].flatMap((name) =>
            shownIn(ours, marked(name))
          ),
          unlikeTwin: await unlikeTwin(world, ours, twin, theirs),
        },
        both: Object.fromEntries(
          planted.map((name) => [name, currentIn(both, marked(name))])
        ),
        history: shownIn(ours, marked("out")),
        // What recall itself groups as contested, beside the page's.
        contestedInRecall: contestedInRecall(ours),
      };
    };

    /** Where a memory that is out shows to a reader of it: as history alone. */
    const historySurfaces = ["memories", "the Brain page's memories"];

    /**
     * The first version of each world for the team, saying both quotes,
     * and its memories, each in an add of its own, so a page or a card
     * orders them by when each was learned alone: the out one and its
     * control, and in a world with `hidden` a hidden team's two, with
     * `rich` a rival of the out one's one-value status in a writer's word
     * (which stays current), two contact relations, one out for good
     * (its quote no later version says) and one kept,
     * and a fact of each contact, which a reader reaches only along its
     * relation. Step by step, each step for every world before the next, so
     * the worlds' events come in the same order.
     */
    const plantFirst = async (
      readers: OutReaders,
      worlds: readonly { world: OutWorld; hidden: boolean }[],
      { rich = false }: { rich?: boolean } = {}
    ) => {
      const group = `team:${readers.team}`;
      const hiddenGroup = `team:${readers.hiddenTeam}`;
      const steps: ((world: OutWorld, hidden: boolean) => Promise<void>)[] = [
        async (world) => {
          await version(
            world,
            textHolding(world.depot, "out", "keep", "gone"),
            readers.teamReaders
          );
        },
        async (world) => {
          await remember(world, group, 1, {
            out: rich ? { quote: "out", attribute: "status" } : "out",
          });
        },
        async (world) => {
          await remember(world, group, 1, { keep: "keep" });
        },
        async (world, hidden) => {
          if (hidden) {
            await remember(world, hiddenGroup, 1, { "hidden out": "out" });
          }
        },
        async (world, hidden) => {
          if (hidden) {
            await remember(world, hiddenGroup, 1, { "hidden keep": "keep" });
          }
        },
        async (world) => {
          if (rich) {
            await remember(world, group, 1, {
              rival: { attribute: "status" },
            });
          }
        },
        async (world) => {
          if (rich) {
            await remember(world, group, 1, {
              "out contact": { quote: "gone", contact: "p1" },
            });
          }
        },
        async (world) => {
          if (rich) {
            await remember(world, group, 1, {
              "keep contact": { quote: "keep", contact: "p2" },
            });
          }
        },
        async (world) => {
          if (rich) {
            await remember(world, group, 1, {
              "reached by out contact": { quote: "keep", about: "p1" },
            });
            await remember(world, group, 1, {
              "reached by keep contact": { quote: "keep", about: "p2" },
            });
          }
        },
      ];
      for (const write of steps) {
        for (const { world, hidden } of worlds) {
          // oxlint-disable-next-line no-await-in-loop -- a step at a time, every world in it
          await write(world, hidden);
        }
      }
    };

    /** Each world's second version, at step 10: the out quote dropped. */
    const dropOut = async (readers: OutReaders, ...worlds: OutWorld[]) => {
      for (const world of worlds) {
        // oxlint-disable-next-line no-await-in-loop -- one world at a time
        await version(
          world,
          textHolding(world.depot, "keep"),
          readers.teamReaders
        );
      }
    };

    /** Each world's first two versions and its memories (`plantFirst`, `dropOut`). */
    const outWorldOf = async (
      readers: OutReaders,
      worlds: readonly { world: OutWorld; hidden: boolean }[],
      options: { rich?: boolean } = {}
    ) => {
      await plantFirst(readers, worlds, options);
      await dropOut(readers, ...worlds.map(({ world }) => world));
    };

    /**
     * Two worlds whose memories are drawn from their first version once
     * the second is current, step by step: the out one and its control,
     * and the first world's hidden two.
     */
    const lateWorlds = async (
      readers: OutReaders,
      world: OutWorld,
      twin: OutWorld
    ) => {
      const group = `team:${readers.team}`;
      const hiddenGroup = `team:${readers.hiddenTeam}`;
      for (const each of [world, twin]) {
        // oxlint-disable-next-line no-await-in-loop -- a step at a time
        await version(
          each,
          textHolding(each.depot, "out", "keep"),
          readers.teamReaders
        );
      }
      await dropOut(readers, world, twin);
      for (const each of [world, twin]) {
        // oxlint-disable-next-line no-await-in-loop -- a step at a time
        await remember(each, group, 1, { out: "out" });
      }
      for (const each of [world, twin]) {
        // oxlint-disable-next-line no-await-in-loop -- a step at a time
        await remember(each, group, 1, { keep: "keep" });
      }
      await remember(world, hiddenGroup, 1, { "hidden out": "out" });
      await remember(world, hiddenGroup, 1, { "hidden keep": "keep" });
    };

    /** What every case expects once its memory is out: nothing current of it, its control current everywhere. */
    const outcomeOnceOut = {
      reader: {
        current: { out: [], keep: memorySurfaces },
        hidden: [],
        unlikeTwin: [],
      },
      both: {
        out: [],
        keep: memorySurfaces,
        "hidden out": [],
        "hidden keep": memorySurfaces,
      },
      history: historySurfaces,
      contestedInRecall: [],
    };

    it("gives no reader a memory current once its source's current version drops its quote, not as a contested value or a relation either, and every reader it again once a later one says it, whatever they may not read", async () => {
      const readers = await outReaders();
      const [world, twin] = worldAndTwin();
      await plantFirst(
        readers,
        [
          { world, hidden: true },
          { world: twin, hidden: false },
        ],
        { rich: true }
      );
      // Before: the out one's status contests its rival's.
      const before = await outReadsOf(
        readers.reader,
        readers.readerReads,
        world,
        1
      );
      await dropOut(readers, world, twin);
      const once = await outcomeOf(readers, world, twin, 2);
      for (const each of [world, twin]) {
        // oxlint-disable-next-line no-await-in-loop -- one world at a time
        await version(
          each,
          textHolding(each.depot, "out", "keep"),
          readers.teamReaders
        );
      }
      const again = await outcomeOf(readers, world, twin, 3);
      // What the whole company may read, through an App's read too.
      const company = newWorld("shared", newSource(), outNames);
      const everyone: SourceReaders = { kind: "everyone" };
      await version(
        company,
        textHolding(company.depot, "out", "keep"),
        everyone
      );
      await remember(company, "company", 1, { out: "out" });
      await remember(company, "company", 1, { keep: "keep" });
      await version(company, textHolding(company.depot, "keep"), everyone);
      const companyReads = await outReadsOf(
        readers.reader,
        readers.readerReads,
        company,
        2
      );
      const marked = (name: string) => world.markers[name] ?? "";
      // Where a fact of a person reached along a current relation shows:
      // what recall finds by walking from the customer it names.
      const walkSurfaces = memorySurfaces.filter(
        (name) =>
          name.startsWith("recall") || name === "the Brain page's search"
      );
      // Where a current memory shows when it contests another, besides.
      const contestedToo = [...memorySurfaces, "contested"];

      expect({
        contestedBefore: ["out", "rival"].map((name) =>
          currentIn({ contested: before.contested }, marked(name))
        ),
        company: ["out", "keep"].map((name) =>
          currentIn(companyReads, company.markers[name] ?? "")
        ),
        once,
        again,
      }).toStrictEqual({
        contestedBefore: [["contested"], ["contested"]],
        company: [[], companyMemorySurfaces],
        once: {
          ...outcomeOnceOut,
          reader: {
            ...outcomeOnceOut.reader,
            current: {
              out: [],
              keep: memorySurfaces,
              rival: memorySurfaces,
              "out contact": [],
              "keep contact": memorySurfaces,
              "reached by out contact": [],
              "reached by keep contact": walkSurfaces,
            },
          },
          both: {
            ...outcomeOnceOut.both,
            rival: memorySurfaces,
            "out contact": [],
            "keep contact": memorySurfaces,
            "reached by out contact": [],
            "reached by keep contact": walkSurfaces,
          },
        },
        again: {
          reader: {
            current: {
              out: contestedToo,
              keep: memorySurfaces,
              rival: contestedToo,
              "out contact": [],
              "keep contact": memorySurfaces,
              "reached by out contact": [],
              "reached by keep contact": walkSurfaces,
            },
            hidden: [],
            unlikeTwin: [],
          },
          both: {
            out: contestedToo,
            keep: memorySurfaces,
            "hidden out": memorySurfaces,
            "hidden keep": memorySurfaces,
            rival: contestedToo,
            "out contact": [],
            "keep contact": memorySurfaces,
            "reached by out contact": [],
            "reached by keep contact": walkSurfaces,
          },
          // Current again, and so where every current memory shows.
          history: contestedToo,
          // Said again, the out memory contests its rival once more.
          contestedInRecall: [
            { attribute: "status", memories: ["out", "rival"] },
          ],
        },
      });
    });

    it("gives a reader nothing of a source whose current version they may not read, alike whether that version drops a quote, and its readers the memory out", async () => {
      const readers = await outReaders();
      const [world, twin] = worldAndTwin();
      const hiddenReaders: SourceReaders = {
        kind: "team",
        teamId: readers.hiddenTeam,
      };
      await plantFirst(readers, [
        { world, hidden: false },
        { world: twin, hidden: false },
      ]);
      // The current version, for a team the reader isn't in: the world's
      // drops the out quote, the twin's says it still.
      await version(world, textHolding(world.depot, "keep"), hiddenReaders);
      await version(
        twin,
        textHolding(twin.depot, "out", "keep"),
        hiddenReaders
      );
      const readerReads = async (each: OutWorld) =>
        await outReadsOf(readers.reader, readers.readerReads, each, 2);
      const bothReads = async (each: OutWorld) =>
        await outReadsOf(readers.both, readers.bothReads, each, 2);
      const [ours, theirs] = [
        await readerReads(world),
        await readerReads(twin),
      ];
      const [bothOurs, bothTheirs] = [
        await bothReads(world),
        await bothReads(twin),
      ];
      // Said again for the reader's team: theirs again, and current.
      await version(
        world,
        textHolding(world.depot, "out", "keep"),
        readers.teamReaders
      );
      const said = await readerReads(world);

      expect({
        nothing: ["out", "keep"].flatMap((name) =>
          shownIn(ours, world.markers[name] ?? "")
        ),
        unlikeTwin: await unlikeTwin(world, ours, twin, theirs),
        both: {
          world: currentIn(bothOurs, world.markers.out ?? ""),
          twin: currentIn(bothTheirs, twin.markers.out ?? ""),
          keep: currentIn(bothOurs, world.markers.keep ?? ""),
        },
        said: currentIn(said, world.markers.out ?? ""),
      }).toStrictEqual({
        nothing: [],
        unlikeTwin: [],
        both: { world: [], twin: memorySurfaces, keep: memorySurfaces },
        said: memorySurfaces,
      });
    });

    it("gives a person no memory of their own store current once their source's current version drops its quote, and nobody else any of it", async () => {
      const [{ userId: holder }, { userId: other }] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
      ]);
      const world = newWorld("own", newSource(), outNames, holder);
      const theirs: SourceReaders = { kind: "owner", personId: holder };
      await version(world, textHolding(world.depot, "out", "keep"), theirs);
      await remember(world, "", 1, { out: "out" });
      await remember(world, "", 1, { keep: "keep" });
      await version(world, textHolding(world.depot, "keep"), theirs);
      const marked = (name: string) => world.markers[name] ?? "";
      const own = await outReadsOf(
        holder,
        { person: holder, groups: [] },
        world,
        2
      );
      const others = await outReadsOf(
        other,
        { person: other, groups: [] },
        world,
        2
      );

      expect({
        out: currentIn(own, marked("out")),
        keep: currentIn(own, marked("keep")),
        history: shownIn(own, marked("out")),
        others: ["out", "keep"].flatMap((name) =>
          shownIn(others, marked(name))
        ),
      }).toStrictEqual({
        out: [],
        keep: ownMemorySurfaces,
        history: historySurfaces,
        others: [],
      });
    });

    it("sends the model no memory out of use in what a person's chat recalls before a question, and the memory its version still says", async () => {
      // What the turn sends the model, through a Teams direct message:
      // not the chat's stored copy of it, which keeps what a turn handed
      // over while it was current, as it keeps what was narrowed since.
      const ann = await teamsMember(idp, says("Noted."));
      const team = await newTeam(ann.userId);
      const world = newWorld("shared", newSource(), outNames);
      const teamReaders: SourceReaders = { kind: "team", teamId: team };
      await version(
        world,
        textHolding(world.depot, "out", "keep"),
        teamReaders
      );
      await remember(world, `team:${team}`, 1, { out: "out" });
      await remember(world, `team:${team}`, 1, { keep: "keep" });
      await version(world, textHolding(world.depot, "keep"), teamReaders);
      const before = ann.provider.requests.length;
      await withRecallClock(async () => {
        await post(
          messageFrom(ann.teams, { text: `What about depot ${world.depot}?` })
        );
      });
      const sent = JSON.stringify(
        ann.provider.requests.slice(before).map(({ body }) => body)
      );

      expect({
        answered: ann.provider.requests.length > before,
        out: sent.includes(world.markers.out ?? ""),
        keep: sent.includes(world.markers.keep ?? ""),
      }).toStrictEqual({ answered: true, out: false, keep: true });
    });

    it("keeps a hidden team’s rival status out of recall, its budget and both chat searches before and after the rival expires", async () => {
      const readers = await outReaders();
      const names = ["status", "hidden status"];
      const [world, twin] = [
        newWorld("shared", newSource(), names),
        newWorld("shared", newSource(), names),
      ];
      // The reader's side, in a writer's word, stays current; the hidden
      // team's, in the world alone, rests on a quote the second version
      // drops. Of two lineages, so neither replaces the other.
      for (const each of [world, twin]) {
        // oxlint-disable-next-line no-await-in-loop -- one world at a time
        await version(
          each,
          textHolding(each.depot, "out", "keep"),
          readers.teamReaders
        );
      }
      for (const each of [world, twin]) {
        // oxlint-disable-next-line no-await-in-loop -- one world at a time
        await remember(each, `team:${readers.team}`, 1, {
          status: { attribute: "status" },
        });
      }
      await remember(world, `team:${readers.hiddenTeam}`, 1, {
        "hidden status": { quote: "out", attribute: "status" },
      });
      const chats = await personalChatsOf(
        readers.reader,
        ...Array.from({ length: 12 }, () => says("Noted."))
      );
      // Ask directly and then in a fresh chat. The greeting recalls
      // nothing, so replay cannot supply the follow-up's status.
      const chatOf = async (each: OutWorld) => {
        const direct = await chats.newChat();
        const followUp = await chats.newChat();
        const [requests, analyses] = [
          chats.provider.requests.length,
          chats.provider.analyses.length,
        ];
        await withRecallClock(async () => await direct.ask(each.depot));
        const greeting = chats.provider.requests.length;
        chats.provider.analysisReplies.push(recallDecision("skip"));
        await withRecallClock(async () => await followUp.ask("Hello!"));
        const question = chats.provider.requests.length;
        chats.provider.analysisReplies.push(
          recallDecision("search", each.depot)
        );
        await withRecallClock(
          async () => await followUp.ask("And what is it at now?")
        );
        return {
          "the chat's model": sentIn(
            chats.provider.requests.slice(requests, greeting)
          ),
          greeting: sentIn(chats.provider.requests.slice(greeting, question)),
          "the follow-up's model": sentIn(
            chats.provider.requests.slice(question)
          ),
          "the chat's analysis": sentIn(
            chats.provider.analyses.slice(analyses)
          ),
        };
      };
      const marked = (name: string) => world.markers[name] ?? "";
      const outcome = async (versions: number) => {
        // As many tokens as the reader's whole recall of the twin takes in
        // each world's names: what the reader may read of either fits it
        // whole, and a hidden side would overrun it.
        const twinRecall = await recallAs(env, readers.reader, {
          personal: true,
          question: ownWordsOf(twin),
          budget: { tokens: recallBudgetMax },
        });
        const smallIn = (each: OutWorld) =>
          tokensInWorld(twinRecall, twin, each);
        const readsOf = async (each: OutWorld) => ({
          ...(await outReadsOf(
            readers.reader,
            readers.readerReads,
            each,
            versions,
            { small: smallIn(each) }
          )),
          ...(await chatOf(each)),
        });
        const ours = await readsOf(world);
        const theirs = await readsOf(twin);
        const both = await outReadsOf(
          readers.both,
          readers.bothReads,
          world,
          versions,
          { small: smallIn(world) }
        );
        return {
          unlikeTwin: await unlikeTwin(world, ours, twin, theirs),
          status: currentIn(ours, marked("status")),
          hidden: shownIn(ours, marked("hidden status")),
          // Controls: the follow-up was searched again for the analysis's
          // words, the reader's recall within the small budget cut
          // nothing, and the other side contests the reader's for the one
          // in both teams, in recall and on the contested facts' page,
          // overrunning that budget, while it is current.
          analysed: z.array(z.unknown()).parse(ours["the chat's analysis"])
            .length,
          truncated: truncatedWithin(ours),
          both: {
            contested: contestedInRecall(both),
            page: currentIn({ contested: both.contested }, marked("status")),
            truncated: truncatedWithin(both),
          },
        };
      };
      const before = await outcome(1);
      await version(
        world,
        textHolding(world.depot, "keep"),
        readers.teamReaders
      );
      await version(twin, textHolding(twin.depot, "keep"), readers.teamReaders);
      const after = await outcome(2);

      // Where the reader's own side shows: every surface of a current
      // memory, within the small budget, and to their chat's model.
      const statusSurfaces = [
        "recall in their own chat within a small budget",
        ...memorySurfaces,
        "the chat's model",
        "the follow-up's model",
      ];

      expect({ before, after }).toStrictEqual({
        before: {
          unlikeTwin: [],
          status: statusSurfaces,
          hidden: [],
          analysed: 3,
          truncated: false,
          both: {
            contested: [
              { attribute: "status", memories: ["hidden status", "status"] },
            ],
            page: ["contested"],
            truncated: true,
          },
        },
        after: {
          unlikeTwin: [],
          status: statusSurfaces,
          hidden: [],
          analysed: 3,
          truncated: false,
          both: { contested: [], page: [], truncated: false },
        },
      });
    });

    it("judges a late memory on an earlier version as it is added, for every reader alike, and confirms it as a memory nobody holds", async () => {
      const readers = await outReaders();
      const [world, twin] = worldAndTwin();
      await lateWorlds(readers, world, twin);
      const outcome = await outcomeOf(readers, world, twin, 2);
      // Last: a correction adds a memory of the reader's own.
      const writes = await writesOf(readers.reader, world, ["out", "keep"]);

      expect({
        outcome,
        out: writes.out,
        keep: writes.keep,
      }).toStrictEqual({
        outcome: outcomeOnceOut,
        // Confirmed as nobody's memory. A correction takes any memory the
        // reader may read, an ended one included (`correctAs`), so it
        // answers for the out one as for a current one: it tells them
        // nothing a read doesn't.
        out: {
          confirm: writes["nobody's"]?.confirm,
          correct: "corrected",
        },
        // Nothing contests it: a saved memory is taken as correct, so
        // there is nothing to confirm.
        keep: { confirm: "nothing", correct: "corrected" },
      });
    });

    it("orders memories learned together alike, whatever a hidden memory of their source adds", async () => {
      const readers = await outReaders();
      const world = newWorld("shared", newSource(), outNames);
      await version(
        world,
        textHolding(world.depot, "out", "keep"),
        readers.teamReaders
      );
      // Learned in one add, as an extraction's are: one learning time, so
      // what orders them after it decides, and ties break by their own ids,
      // which a twin can't match. So the same world, before and after.
      await remember(world, `team:${readers.team}`, 1, {
        out: "out",
        keep: "keep",
      });
      const readAll = async () =>
        await outReadsOf(readers.reader, readers.readerReads, world, 1);
      const before = await readAll();
      await remember(world, `team:${readers.hiddenTeam}`, 1, {
        "hidden out": "out",
      });
      const after = await readAll();

      expect(
        Object.keys(before).filter(
          (surface) => textOf(before[surface]) !== textOf(after[surface])
        )
      ).toStrictEqual([]);
    });

    it("judges again after new word rules, a judged source and one part-way through a pass both, and after `memories` is made anew, for every reader alike", async () => {
      const readers = await outReaders();
      const [world, twin] = worldAndTwin();
      const [passWorld, passTwin] = worldAndTwin();
      for (const [one, other] of [
        [world, twin],
        [passWorld, passTwin],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one pair at a time
        await outWorldOf(readers, [
          { world: one, hidden: true },
          { world: other, hidden: false },
        ]);
      }
      for (const each of [passWorld, passTwin]) {
        // oxlint-disable-next-line no-await-in-loop -- one world at a time
        await midPass(each, "keep", 1);
      }
      // The judged pair's judging held, so what the new rules leave of it
      // shows before the catch-up judges it again.
      const hold = "leaks_test_holds_the_judged";
      await inStoreOf("brain", (sql) => {
        sql.exec(
          `CREATE TRIGGER ${hold} BEFORE UPDATE OF judged_row ON current_versions
          WHEN NEW.source IN ('${world.key}', '${twin.key}') AND NEW.judged_row IS NOT NULL
          BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
        );
      });
      onTestFinished(async () => {
        await inStoreOf("brain", (sql) => {
          sql.exec(`DROP TRIGGER IF EXISTS ${hold}`);
        });
      });
      // A release with new word rules: the rebuild starts on the next tick.
      // The pass pair's outcome doesn't depend on its place being cleared
      // (its pass ends the same from where it was); brain's own test
      // holds that new rules start an unfinished pass over.
      await inStoreOf("brain", (sql) => {
        sql.exec(
          "UPDATE word_index SET version = 0, target = 0, cursor = 0, memory_cursor = 0 WHERE id = 1"
        );
      });
      let words = "rebuilding";
      for (let ticks = 0; ticks < 30 && words !== "current"; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick();
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        ({ words } = await sharedStore().workOverview());
      }
      // The rules are set again only once a rebuild is done (words.ts).
      const rebuilt = (await wordRulesOf()) > 0;
      // Judged by the rules before: no judgment counts, for anyone alike.
      const between = await outcomeOf(readers, world, twin, 2);
      await inStoreOf("brain", (sql) => {
        sql.exec(`DROP TRIGGER ${hold}`);
      });
      await caughtUp(world, twin, passWorld, passTwin);
      const rules = {
        judged: await outcomeOf(readers, world, twin, 2),
        pass: await outcomeOf(readers, passWorld, passTwin, 2),
      };
      // A migration that makes `memories` anew: the cascade takes every in
      // and out row, and the migration clears every `judged_row`.
      await inStoreOf("brain", (sql) => {
        sql.exec("DELETE FROM memory_ins");
        sql.exec("DELETE FROM memory_outs");
        sql.exec("DELETE FROM memory_judging_places");
        sql.exec("UPDATE current_versions SET judged_row = NULL");
      });
      await caughtUp(world, twin);
      const anew = await outcomeOf(readers, world, twin, 2);

      expect({
        words,
        rebuilt,
        between: {
          out: between.reader.current.out,
          unlikeTwin: between.reader.unlikeTwin,
        },
        rules,
        anew,
      }).toStrictEqual({
        words: "current",
        rebuilt: true,
        between: { out: memorySurfaces, unlikeTwin: [] },
        rules: { judged: outcomeOnceOut, pass: outcomeOnceOut },
        anew: outcomeOnceOut,
      });
    });

    it("forgets the source the catch-up's turn and a pass hold once it is erased, or its upload removed, and judges the rest", async () => {
      const readers = await outReaders();
      const uploader = await signedInApi(idp, "user");
      await join(readers.team, uploader.userId);
      const [turnHeld, passHeld] = [
        newWorld("shared", newSource(), outNames),
        newWorld("shared", newSource(), outNames),
      ];
      const [rest, restTwin] = worldAndTwin();
      for (const each of [turnHeld, passHeld]) {
        // oxlint-disable-next-line no-await-in-loop -- one world at a time
        await outWorldOf(readers, [{ world: each, hidden: false }]);
      }
      await outWorldOf(readers, [
        { world: rest, hidden: true },
        { world: restTwin, hidden: false },
      ]);
      // An upload of the team's, with memories on its first version.
      const uploadDepot = outWord("d");
      const { source: uploaded } = await uploader.api.brainSources.upload(
        transcriptOf(textHolding(uploadDepot, "out", "keep")),
        readers.teamReaders,
        crypto.randomUUID()
      );
      const upload = {
        ...newWorld("shared", uploaded, outNames),
        depot: uploadDepot,
      };
      await remember(upload, `team:${readers.team}`, 1, { out: "out" });
      await remember(upload, `team:${readers.team}`, 1, { keep: "keep" });
      await uploader.api.brainSources.uploadVersion(
        uploaded.id,
        transcriptOf(textHolding(uploadDepot, "keep")),
        crypto.randomUUID()
      );
      for (const each of [turnHeld, passHeld, upload, rest, restTwin]) {
        // oxlint-disable-next-line no-await-in-loop -- one world at a time
        await midPass(each, "out", 1);
      }
      await inStoreOf("brain", (sql) => {
        sql.exec(
          `INSERT INTO memory_judging (id, through, turn) VALUES (1, 0, ?1)
          ON CONFLICT (id) DO UPDATE SET turn = ?1`,
          turnHeld.key
        );
      });
      await eraseSource(env, {
        source: turnHeld.source,
        readers: readers.teamReaders,
        reason: "deleted",
      });
      await eraseSource(env, {
        source: passHeld.source,
        readers: readers.teamReaders,
        reason: "deleted",
      });
      await uploader.api.brainSources.deleteUpload(uploaded.id);
      const turn = await inStoreOf(
        "brain",
        (sql) =>
          sql
            .exec<{ turn: string | null }>(
              "SELECT turn FROM memory_judging WHERE id = 1"
            )
            .one().turn
      );
      const held = {
        turn: await tablesHolding(turnHeld.key),
        pass: await tablesHolding(passHeld.key),
      };
      await caughtUp(rest, restTwin);
      const gone = async (world: OutWorld) => {
        const reads = await outReadsOf(
          readers.reader,
          readers.readerReads,
          world,
          2
        );
        return ["out", "keep"].flatMap((name) =>
          shownIn(reads, world.markers[name] ?? "")
        );
      };

      expect({
        turn,
        held,
        gone: {
          turn: await gone(turnHeld),
          pass: await gone(passHeld),
          upload: await gone(upload),
        },
        rest: await outcomeOf(readers, rest, restTwin, 2),
      }).toStrictEqual({
        turn: null,
        held: { turn: [], pass: [] },
        gone: { turn: [], pass: [], upload: [] },
        rest: outcomeOnceOut,
      });
    });

    it("never puts out a memory of a thread or of a source kept whole, whatever its later versions say", async () => {
      const readers = await outReaders();
      const group = `team:${readers.team}`;
      const thread = newWorld("shared", newSource(), outNames);
      for (const [step, held] of [
        [1, ["out", "keep"]],
        [10, ["keep"]],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one message at a time
        await sharedStore().addSource({
          source: thread.key,
          change: crypto.randomUUID(),
          text: textHolding(thread.depot, ...held),
          access: { kind: "audience", group },
          thread: true,
        });
        if (step === 1) {
          // oxlint-disable-next-line no-await-in-loop -- once, on the first
          await remember(thread, group, 1, { out: "out" });
          // oxlint-disable-next-line no-await-in-loop -- once, on the first
          await remember(thread, group, 1, { keep: "keep" });
        }
      }
      const threadReads = await outReadsOf(
        readers.reader,
        readers.readerReads,
        thread,
        2
      );
      // A person's instruction file: kept whole, in their own store.
      const whole = newWorld(
        "own",
        { producer: "upload", id: crypto.randomUUID() },
        outNames,
        readers.reader
      );
      whole.key = `instructions:person:${readers.reader}`;
      const file: InstructionFile = {
        scope: "person",
        personId: readers.reader,
      };
      await addInstructionFile(env, {
        file,
        change: crypto.randomUUID(),
        text: textHolding(whole.depot, "out", "keep"),
        after: 0,
      });
      await remember(whole, "", 1, { out: "out" });
      await remember(whole, "", 1, { keep: "keep" });
      await addInstructionFile(env, {
        file,
        change: crypto.randomUUID(),
        text: textHolding(whole.depot, "keep"),
        after: 1,
      });
      // Core names no source of a memory that rests on an instruction
      // file (core never draws one), so it is read where it is kept.
      const wholeReader = { person: readers.reader, groups: [] };
      const wholeReads = {
        "the store's card": await ownStoreOf(readers.reader).readCard({
          entity: whole.entity,
          reader: wholeReader,
        }),
        "the store's memories": await ownStoreOf(readers.reader).readMemories({
          entity: whole.entity,
          reader: wholeReader,
        }),
      };
      expect({
        thread: currentIn(threadReads, thread.markers.out ?? ""),
        whole: currentIn(wholeReads, whole.markers.out ?? ""),
        wholeKeep: currentIn(wholeReads, whole.markers.keep ?? ""),
      }).toStrictEqual({
        thread: memorySurfaces,
        whole: ["the store's card", "the store's memories"],
        wholeKeep: ["the store's card", "the store's memories"],
      });
    });

    it("gives every reader alike a restored memory out before and during the catch-up, tick by tick, and none of them it current once it is done", async () => {
      await answeringProvider(() => {});
      const admin = await signedInWithRole(idp, "admin");
      const readers = await outReaders();
      // Five sources in the catch-up's key order: two world and twin pairs
      // around a gate, whose judging the test holds, so the catch-up stops
      // at it on each tick until the hold is lifted.
      const [first, firstTwin, gate, last, lastTwin] = Array.from(
        { length: 5 },
        () => crypto.randomUUID()
      )
        .toSorted()
        .map((id) => newWorld("shared", { producer: "upload", id }, outNames));
      if (
        first === undefined ||
        firstTwin === undefined ||
        gate === undefined ||
        last === undefined ||
        lastTwin === undefined
      ) {
        throw new Error("Five worlds");
      }
      for (const worlds of [
        [
          { world: first, hidden: true },
          { world: firstTwin, hidden: false },
        ],
        [{ world: gate, hidden: false }],
        [
          { world: last, hidden: true },
          { world: lastTwin, hidden: false },
        ],
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one clock at a time
        await outWorldOf(readers, worlds);
      }
      const { id = "" } = await adminRequest(
        admin.session,
        brainExportsPath,
        {}
      );
      const exported = await tickedPast(
        admin.session,
        `${brainExportsPath}?id=${id}`,
        "writing"
      );
      // The shared store's storage lost, its bucket kept, and the export
      // restored: no source judged, no in or out row.
      await restoreStore(emptyStore);
      await adminRequest(admin.session, brainRestorePath, { exportId: id });
      const restored = await tickedPast(
        admin.session,
        `${brainRestorePath}?id=${id}`,
        "running"
      );
      const hold = "leaks_test_holds_the_gate";
      await inStoreOf("brain", (sql) => {
        sql.exec(
          `CREATE TRIGGER ${hold} BEFORE UPDATE OF judged_row ON current_versions
          WHEN NEW.source = '${gate.key}' AND NEW.judged_row IS NOT NULL
          BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
        );
      });
      // Gone whatever ends the test: a hold left would stop the shared
      // store's catch-up for every test after.
      onTestFinished(async () => {
        await inStoreOf("brain", (sql) => {
          sql.exec(`DROP TRIGGER IF EXISTS ${hold}`);
        });
      });
      const pairs = {
        first: [first, firstTwin],
        last: [last, lastTwin],
      } as const;
      /** Each pair's twin differences and whether each of its worlds is judged, as the reader reads now. */
      const state = async () => {
        const read: Record<string, unknown> = {};
        for (const [name, [world, twin]] of Object.entries(pairs)) {
          // oxlint-disable-next-line no-await-in-loop -- one pair at a time
          const outcome = await outcomeOf(readers, world, twin, 2);
          read[name] = {
            // oxlint-disable-next-line no-await-in-loop -- one pair at a time
            judged: await judged(world, twin),
            unlikeTwin: outcome.reader.unlikeTwin,
            out: outcome.reader.current.out,
          };
        }
        return read;
      };
      const before = await state();
      await tick();
      const firstTick = await state();
      await tick();
      const secondTick = await state();
      await inStoreOf("brain", (sql) => {
        sql.exec(`DROP TRIGGER ${hold}`);
      });
      await tick();
      const after = {
        first: await outcomeOf(readers, first, firstTwin, 2),
        last: await outcomeOf(readers, last, lastTwin, 2),
        gate: await judged(gate),
      };
      const pending = {
        judged: [false, false],
        unlikeTwin: [],
        out: memorySurfaces,
      };
      const done = { judged: [true, true], unlikeTwin: [], out: [] };

      expect({
        exported,
        restored,
        before,
        firstTick,
        secondTick,
        after,
      }).toStrictEqual({
        exported: "done",
        restored: "done",
        // Restored, nothing judged: every reader reads the out memories
        // current alike (the stated time, GRA-1915).
        before: { first: pending, last: pending },
        // The keys before the gate judged; the gate held.
        firstTick: { first: done, last: pending },
        // The keys after it, then the gate again.
        secondTick: { first: done, last: done },
        after: {
          first: outcomeOnceOut,
          last: outcomeOnceOut,
          gate: [true],
        },
      });
    });
  }
);
