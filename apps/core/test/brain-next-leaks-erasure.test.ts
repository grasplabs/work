import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  addInstructionFile,
  brainExportFile,
  brainExportStatus,
  eraseSource,
  erasePerson,
  startBrainExport,
  workBrain,
} from "../src/brain-next.ts";
import type {
  InstructionFile,
  SourceReaders,
  SourceRef,
} from "../src/brain-next.ts";
import {
  answersOf,
  erasureUnfinished,
  markerWord,
  markersIn,
  nearestReadable,
  ownedRecall,
  surfaces,
  reading,
  findingsOf,
  whileErasureHeld,
  newTeam,
  everyVersionOf,
  sharedStore,
  newSource,
  add,
  asUnreadable,
  readsOfTeamSource,
  unreadable,
} from "./brain-next-leaks-harness.ts";
import type { Finding } from "./brain-next-leaks-harness.ts";
import { ageOwnErasure } from "./brain-next-own-store.ts";
import { copyOfStore, restoreStore } from "./brain-next-store-copy.ts";
import { recallFixture } from "./brain-next-surfaces.ts";
import type { Probe, Probing } from "./brain-next-surfaces.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import { noProducers } from "./no-producers.ts";
import { carrying } from "./platform-providers.ts";
import { signedInWithRole, unique } from "./sign-in.ts";

// The marker test (brain-next-leaks.test.ts), for what an erasure or a
// restore from an older copy takes: each must answer, through every
// surface that reads, exactly as what was never added, while it is under
// way and once it is done. What a removed upload or a lost workflow takes,
// the same: brain-next-leaks-removal.test.ts.

const idp = mockIdp();

/**
 * Ticks the Brain until what `read` reads is `done`, and gives it, as
 * core's clock would: a tick erases one batch of up to
 * `eraseChunksPerBatch` chunks (at least one version), so a large erasure
 * takes several. `what` names what is still under way if 20 ticks don't
 * do it.
 */
const tickedUntil = async <T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  what: string
): Promise<T> => {
  for (let ticks = 0; ; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const value = await read();
    if (done(value)) {
      return value;
    }
    if (ticks === 20) {
      throw new Error(`${what} after 20 ticks`);
    }
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await workBrain(env, new Date(), noProducers);
  }
};

describe(
  "the new Brain leaks nothing to a reader without access",
  { timeout: 120_000 },
  () => {
    it("gives no surface anything erased, once the store is restored from a copy taken before the erasure", async () => {
      await answeringProvider(() => {});
      // The holder's own sources, under each producer's kind (an upload, a
      // chat, a run), their instruction file, and a team's source: each
      // erased, then a copy of
      // the store from before the erasures comes back. Every surface is
      // then probed as those who could read them before.
      const [{ userId: holder }, { userId: teamMate }] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
      ]);
      const team = await newTeam(holder, teamMate);
      const markers = {
        "the holder's own source": markerWord(),
        "a team's source": markerWord(),
        "the holder's upload": markerWord(),
        "the holder's chat turn": markerWord(),
        "the holder's run": markerWord(),
        "the holder's instruction file": markerWord(),
      };
      const {
        "the holder's own source": ownMarker,
        "a team's source": teamMarker,
        "the holder's upload": uploadMarker,
        "the holder's chat turn": chatMarker,
        "the holder's run": runMarker,
        "the holder's instruction file": fileMarker,
      } = markers;
      const sharedWord = `s${unique()}`;
      const holderFile: InstructionFile = { scope: "person", personId: holder };
      const upload: SourceRef = { producer: "upload", id: crypto.randomUUID() };
      const chat: SourceRef = { producer: "chat", id: crypto.randomUUID() };
      const run: SourceRef = { producer: "run", id: crypto.randomUUID() };
      const own = newSource();
      const teamSource = newSource();
      const erased = [own, teamSource, upload, chat, run].flatMap((source) =>
        [1, 2].map((version) => ({ source, version }))
      );
      const asReader = (
        personId: string,
        hiddenInstructionFiles: InstructionFile[]
      ): Probing => ({
        personId,
        reader: { person: personId, groups: [`team:${team}`] },
        personal: true,
        sharedWord,
        markers: Object.values(markers),
        hiddenVersions: erased,
        hiddenInstructionFiles,
        instructionGroups: ["company"],
      });
      const asHolder = asReader(holder, []);
      const asTeamMate = asReader(teamMate, [holderFile]);
      // What each may still read once it is all erased, nearest the
      // markers, the team-mate's own among it, and their answers then,
      // before anything of the holder's was added: a restore must give
      // them exactly these again.
      await nearestReadable(teamMate, team, Object.values(markers), sharedWord);
      await recallFixture(asHolder);
      await recallFixture(asTeamMate);
      await brainWorkedNow();
      const holderBefore = await answersOf(asHolder, ownedRecall);
      const teamMateBefore = await answersOf(asTeamMate, ownedRecall);
      await add(
        `Salary ${sharedWord} ${ownMarker}`,
        { kind: "owner", personId: holder },
        own
      );
      await add(
        `Minutes ${sharedWord} ${teamMarker}`,
        { kind: "team", teamId: team },
        teamSource
      );
      const holders: SourceReaders = { kind: "owner", personId: holder };
      await add(`Contract ${sharedWord} ${uploadMarker}`, holders, upload);
      await add(`Asked ${sharedWord} ${chatMarker}`, holders, chat);
      await add(`Run note ${sharedWord} ${runMarker}`, holders, run);
      await addInstructionFile(env, {
        file: holderFile,
        change: crypto.randomUUID(),
        text: `Instructions ${sharedWord} ${fileMarker}`,
        after: 0,
      });
      // Embedded before the copy is taken: what comes back holds their
      // vectors too.
      await brainWorkedNow();
      const backup = await copyOfStore();

      // A chat and an upload deleted for good, a run past its retention,
      // the team's source deleted, and then the holder erased.
      const teamReaders: SourceReaders = { kind: "team", teamId: team };
      await eraseSource(env, {
        source: chat,
        readers: holders,
        reason: "deleted",
      });
      await eraseSource(env, {
        source: upload,
        readers: holders,
        reason: "deleted",
      });
      await eraseSource(env, {
        source: run,
        readers: holders,
        reason: "retention",
      });
      await eraseSource(env, {
        source: teamSource,
        readers: teamReaders,
        reason: "deleted",
      });
      // Their own store answers that it is still deleting until an add
      // under way could have written its file: as if that time had passed.
      await Promise.allSettled([
        erasePerson(env, { personId: holder, reason: "person_erased" }),
      ]);
      await ageOwnErasure(holder);
      await erasePerson(env, { personId: holder, reason: "person_erased" });
      await workBrain(env, new Date(), noProducers);
      await restoreStore(backup);
      // Once what came back is embedded again: the answers of before,
      // whether their own store changed them among them.
      await brainWorkedNow();
      const restored = [
        ...(await findingsOf("the holder, after a restore", asHolder, markers, {
          among: ownedRecall,
          before: holderBefore,
        })),
        ...(await findingsOf(
          "a team-mate, after a restore",
          asTeamMate,
          markers,
          { among: ownedRecall, before: teamMateBefore }
        )),
      ];

      // Their own store was erased whole, and takes nothing from then on:
      // the surfaces that write a skill of theirs, or ask a draft of one
      // (and decide a share of one) can only be refused for them, and are
      // probed as the team-mate.
      const holderWritesOwn = new Set([
        "instructions saveInstructionFile",
        "core addOwnSkill",
        "core proposeOwnSkill",
        "store proposeSkill",
        "shares readSkill",
        "shares saveOwnSkill",
        "shares shareOwnSkill",
        "shares approveShare",
        "shares declineShare",
        "shares retireSkill",
      ]);
      const findings = [
        // Their own file is theirs to write again, and what they write
        // after an erasure is new: saving it is probed as the team-mate
        // only, so the holder's pass finds their erased file if it came
        // back, and nothing they wrote since.
        ...(await findingsOf("the holder, after a restore", asHolder, markers, {
          among: surfaces.filter(([name]) => !holderWritesOwn.has(name)),
        })),
        ...(await findingsOf(
          "a team-mate, after a restore",
          asTeamMate,
          markers
        )),
      ];
      const carried = await Promise.all(Object.values(markers).map(carrying));
      const prompted = carried.flat();

      expect({ restored, findings, prompted }).toStrictEqual({
        restored: [],
        findings: [],
        prompted: [],
      });
    });

    /**
     * A team's source with a version before its current one, both marked,
     * and a memory drawn from each, about a customer only they name: what
     * the two tests below erase through core, its markers by name, and the
     * readers it had: the holder and a team-mate.
     */
    const teamSourceToErase = async () => {
      await answeringProvider(() => {});
      const [{ userId: holder }, { userId: teamMate }] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
      ]);
      const teamId = await newTeam(holder, teamMate);
      const group = `team:${teamId}`;
      const sharedWord = `s${unique()}`;
      const markers = {
        "a version before the current one": markerWord(),
        "the current version": markerWord(),
        "a memory drawn from them": markerWord(),
        "a customer only they name": markerWord(),
      };
      const readers: SourceReaders = { kind: "team", teamId };
      const source = await add(
        `Minutes ${sharedWord} ${markers["a version before the current one"]}`,
        readers
      );
      await add(
        `Minutes ${sharedWord} ${markers["the current version"]}`,
        readers,
        source
      );
      const key = `${source.producer}:${source.id}`;
      const customer = markers["a customer only they name"];
      const drawn = await sharedStore().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group },
        entities: [
          {
            key: "c",
            kind: "customer",
            names: [`${sharedWord} ${customer}`],
            identifiers: [{ type: "ref", value: `ref:${customer}` }],
          },
        ],
        memories: [1, 2].map((version) => ({
          about: "c",
          type: "fact" as const,
          statement: `${sharedWord} ${markers["a memory drawn from them"]} ${version}`,
          speaker: { kind: "system" as const },
          basis: {
            kind: "source" as const,
            source: key,
            version,
            quote: sharedWord,
          },
        })),
      });
      return {
        holder,
        teamMate,
        group,
        readers,
        sharedWord,
        markers,
        source,
        key,
        customer,
        entity: drawn.entities.c ?? "",
      };
    };

    it("answers a team's source as erased to each of its readers, and leaves it out of an export, while its erasure is still under way, as once it is done", async () => {
      const erasing = await teamSourceToErase();
      const { markers, source } = erasing;
      const readsOf = async (personId: string) =>
        await readsOfTeamSource(erasing, personId);
      /** What each of its readers gets. */
      const reads = async () => ({
        holder: await readsOf(erasing.holder),
        teamMate: await readsOf(erasing.teamMate),
      });
      /**
       * The company's export, written: whether it holds no marker. Any
       * export still being written (a probe's, which a test before started)
       * is written first, so this one is started now.
       */
      const exportHoldsNone = async (): Promise<string[]> => {
        const exported = async (): Promise<string[]> => {
          const { id } = await startBrainExport(env);
          const status = await tickedUntil(
            async () => await brainExportStatus(env, { id }),
            (written) => written?.state !== "writing",
            "An export was still being written"
          );
          const files = await Promise.all(
            (status?.files ?? []).map(
              async (file) => await brainExportFile(env, { id, file })
            )
          );
          return [
            `${status?.state} with ${files.length > 0 ? "files" : "none"}`,
            ...markersIn(files, markers),
          ];
        };
        await exported();
        return await exported();
      };
      const before = await reads();
      let held = false;
      let during;
      let exportedDuring: string[] = [];
      await whileErasureHeld(async () => {
        await eraseSource(env, {
          source,
          readers: erasing.readers,
          reason: "deleted",
        });
        held = await erasureUnfinished();
        during = await reads();
        exportedDuring = await exportHoldsNone();
      });
      await workBrain(env, new Date(), noProducers);
      const after = await reads();
      const erased = unreadable;

      expect({
        // Before, each of them read it all: none of this holds by chance.
        before: Object.values(before).map(asUnreadable),
        held,
        during,
        exportedDuring,
        after,
        unfinished: await erasureUnfinished(),
      }).toStrictEqual({
        before: [[], []],
        held: true,
        during: { holder: erased, teamMate: erased },
        exportedDuring: ["done with files"],
        after: { holder: erased, teamMate: erased },
        unfinished: false,
      });
    });

    /**
     * What `pass` finds through `among` (every surface by default) as one
     * of the readers of a team's source (`teamSourceToErase`), the holder
     * or the team-mate, while its erasure through core is under way, and
     * every model prompt that carried its markers.
     */
    const foundWhileErasing = async (
      pass: string,
      who: "holder" | "teamMate",
      among?: readonly [string, Probe][]
    ) => {
      const erasing = await teamSourceToErase();
      const personId = erasing[who];
      const findings: Finding[] = [];
      let held = false;
      await whileErasureHeld(async () => {
        await eraseSource(env, {
          source: erasing.source,
          readers: erasing.readers,
          reason: "deleted",
        });
        held = await erasureUnfinished();
        findings.push(
          ...(await findingsOf(
            pass,
            {
              personId,
              reader: { person: personId, groups: [erasing.group] },
              personal: true,
              sharedWord: erasing.sharedWord,
              markers: Object.values(erasing.markers),
              hiddenVersions: everyVersionOf(erasing.source),
              hiddenInstructionFiles: [],
              instructionGroups: ["company"],
            },
            erasing.markers,
            among === undefined ? {} : { among }
          ))
        );
      });
      // The pass's own probes queued large erasures of their fillers while
      // the erasure was held (the vector search's and the repack's: some
      // 2,000 chunks): it finishes what it queued before the next test.
      await tickedUntil(
        erasureUnfinished,
        (unfinished) => !unfinished,
        "An erasure was still unfinished"
      );
      const carried = await Promise.all(
        Object.values(erasing.markers).map(carrying)
      );
      return { held, findings, prompted: carried.flat() };
    };

    // One of its readers through every surface, and the other through
    // every surface that reads: a test each, for its time.
    it("gives a team's source's holder nothing of it through any surface while its erasure is still under way", async () => {
      await expect(
        foundWhileErasing(
          "the holder, while its erasure is under way",
          "holder"
        )
      ).resolves.toStrictEqual({ held: true, findings: [], prompted: [] });
    });

    it("gives a team-mate nothing of the team's source through any surface that reads while its erasure is still under way", async () => {
      await expect(
        foundWhileErasing(
          "a team-mate, while its erasure is under way",
          "teamMate",
          reading
        )
      ).resolves.toStrictEqual({ held: true, findings: [], prompted: [] });
    });
  }
);
