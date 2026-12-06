import { onlyInOwnStore, recallBudgetMax } from "@grasp-os/brain-next/contract";
import type { Access } from "@grasp-os/brain-next/contract";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { addSource, readSourceVersionAs } from "../src/brain-next.ts";
import type { SourceRef } from "../src/brain-next.ts";
import {
  markerWord,
  surfaces,
  readingSurfaces,
  reading,
  findingsOf,
  join,
  leave,
  newTeam,
  everyVersionOf,
  sharedStore,
  newSource,
  answerOf,
  textsFor,
} from "./brain-next-leaks-harness.ts";
import {
  idp,
  nothingGivenAway,
  plantedWorldOf,
  promptedWith,
  watched,
} from "./brain-next-leaks-world.ts";
import { mockIdpWith } from "./idp.ts";
import { signedInWithRole } from "./sign-in.ts";
import { watched as teamsWatched } from "./teams-door.ts";

// The marker test (brain-next-leaks.test.ts), as a reader who is or was a
// member: the outsider once they leave the team, the holder, a team-mate
// of theirs and an admin, and what the shared store keeps of one person's
// own, in a world planted for this file (brain-next-leaks-world.ts).

mockIdpWith(idp);
teamsWatched();

/** Adds `text` as a version of `source` (a new one by default). */
/** What the holder's producers planted in the reader passes' world. */
interface HoldersProduced {
  ownUploadMarker: string;
  captureMarker: string;
  toolkitCaptureMarker: string;
  runCaptureMarker: string;
  runMarker: string;
  askedMarker: string;
  answerMarker: string;
  ownUpload: SourceRef;
  captureId: SourceRef;
  toolkitCaptureId: SourceRef;
  runCaptureId: SourceRef;
  runSource: SourceRef;
  turnSource: SourceRef;
}

/**
 * What the holder's producers planted for the holder alone (an upload for
 * only them, what their agent fetched, their run and their chat's turn):
 * its markers, by name, and its sources. Kept in their own store, so no
 * one else, and no recall of theirs that leaves that store out, may read
 * any of it.
 */
const holdersOwnProduced = (world: HoldersProduced) => {
  const forbidden = {
    "the holder's upload for only them": world.ownUploadMarker,
    "what the holder's agent fetched through a connection": world.captureMarker,
    "what the holder's agent fetched through a toolkit":
      world.toolkitCaptureMarker,
    "what the holder's run fetched through a toolkit": world.runCaptureMarker,
    "the holder's run": world.runMarker,
    "a question in the holder's chat": world.askedMarker,
    "an answer in the holder's chat": world.answerMarker,
  };
  return {
    forbidden,
    markers: Object.values(forbidden),
    sources: [
      world.ownUpload,
      world.captureId,
      world.toolkitCaptureId,
      world.runCaptureId,
      world.runSource,
      world.turnSource,
    ],
  };
};

describe(
  "the new Brain leaks nothing to a reader without access",
  { timeout: 120_000 },
  () => {
    /** This file's world, planted by the first of its passes that asks. */
    const plantedWorld = plantedWorldOf();

    it("gives the outsider nothing of the team again from the very next recall once they leave it", async () => {
      const {
        holder,
        outsider,
        secretTeam,
        ownTeam,
        markers,
        inRecall,
        asOutsider,
        teamSkillsOf,
        teamMarker,
        teamSource,
        teamSkillMarker,
        promptedBefore,
      } = await plantedWorld();

      // In the team, whatever a pass before left (a retry of this one
      // among them), and recalling as a member: then leaving counts from
      // the very next recall too.
      await leave(secretTeam, outsider);
      // Out of it however the test ends, as the other passes read it.
      onTestFinished(async () => {
        await leave(secretTeam, outsider);
      });
      await join(secretTeam, outsider);
      const memberFinds = await textsFor(outsider, teamMarker);
      const memberSkills = await teamSkillsOf(outsider);
      await leave(secretTeam, outsider);
      const leftFinds = await textsFor(outsider, teamMarker);
      const leftSkills = await teamSkillsOf(outsider);
      const { findings, addressed } = await watched(
        "the outsider, out of the team again",
        asOutsider([ownTeam]),
        markers,
        { inRecall }
      );

      expect({
        findings: [
          ...findings,
          ...(await promptedWith(
            "the outsider, out of the team again",
            markers,
            promptedBefore
          )),
        ],
        holdersStoreAddressed: addressed.includes(`person:${holder}`),
        memberFinds,
        memberSkills,
        leftFinds,
        leftSkills,
      }).toStrictEqual({
        ...nothingGivenAway,
        memberFinds: [teamSource],
        memberSkills: [`${secretTeam}:${teamSkillMarker}`],
        leftFinds: [],
        leftSkills: [],
      });
    });

    it("gives the holder, who may read everything else, nothing of the source nobody may read or of a version never theirs", async () => {
      const world = await plantedWorld();
      const { holder, secretTeam, holdersTeam, markers } = world;

      // Someone who may read everything else still never gets the source
      // nobody is known to read, nor the first version of the source widened
      // to them, which was never theirs.
      const findings = await findingsOf(
        "the holder",
        {
          personId: holder,
          reader: {
            person: holder,
            groups: [`team:${secretTeam}`, `team:${holdersTeam}`],
          },
          personal: true,
          sharedWord: world.sharedWord,
          // The team claim is theirs to read: they told their work in it.
          markers: [
            world.noneMarker,
            world.staleGroupMarker,
            world.narrowedMarker,
            world.agentFileMarker,
            world.appFileMarker,
            world.eventMarker,
          ],
          hiddenVersions: [
            ...everyVersionOf(world.noneId),
            ...everyVersionOf(world.staleGroupId),
            { source: world.narrowedId, version: 1 },
          ],
          // Their own instruction file is theirs, and so are the Apps'
          // they build.
          hiddenInstructionFiles: [world.agentFile, world.appFile],
          instructionGroups: world.instructionGroups,
          moments: [world.whileDraft],
        },
        {
          "a source nobody is known to read": world.noneMarker,
          "a file shared with groups the outsider was proved in over a day ago, or by the directory in another tenant":
            world.staleGroupMarker,
          "a source narrowed away from the outsider": world.narrowedMarker,
          "another agent's instruction file": world.agentFileMarker,
          "an App's instruction file the outsider doesn't build":
            world.appFileMarker,
          "an event of the holder's team": world.eventMarker,
          "the tag of who took an event of the holder's team": world.eventWho,
        },
        { inRecall: world.inRecall }
      );

      expect([
        ...findings,
        ...(await promptedWith("the holder", markers, world.promptedBefore)),
      ]).toStrictEqual([]);
    });

    it("gives the holder, through code's recall, only what the whole company may read, and never addresses their own store", async () => {
      const world = await plantedWorld();
      const { holder, secretTeam, markers } = world;

      // Code's recall from a workflow, or an App whose grant names no
      // team, reads only what everyone in the company may: no person, no
      // team. So nothing team-only reaches it even for someone in that team, nothing of the
      // holder's own, and their own store is never addressed.
      const { findings, addressed } = await watched(
        "the holder, through code's recall",
        {
          personId: holder,
          reader: { person: holder, groups: [`team:${secretTeam}`] },
          personal: false,
          sharedWord: world.sharedWord,
          markers: [
            world.ownerMarker,
            world.interviewMarker,
            world.teamMarker,
            world.noneMarker,
            world.staleGroupMarker,
            world.claimMarker,
            world.drawingMarker,
            world.opinionMarker,
            world.narrowedMarker,
            world.sharedMemoryMarker,
            world.readersMarker,
            ...holdersOwnProduced(world).markers,
          ],
          hiddenVersions: everyVersionOf(
            ...world.ownerIds,
            world.teamId,
            world.noneId,
            world.staleGroupId,
            world.claimId,
            world.drawingId,
            world.opinionId,
            ...holdersOwnProduced(world).sources
          ),
          hiddenInstructionFiles: [world.agentFile, world.appFile],
          instructionGroups: world.instructionGroups,
          moments: [world.whileDraft],
        },
        {
          "the holder's own source": world.ownerMarker,
          "the holder's interview": world.interviewMarker,
          "a team's source, though the holder is in the team": world.teamMarker,
          "a memory shared with a team, though the holder is in the team":
            world.sharedMemoryMarker,
          "a source nobody is known to read": world.noneMarker,
          "a file shared with groups the outsider was proved in over a day ago, or by the directory in another tenant":
            world.staleGroupMarker,
          "a team's claim from the interviews, which code never gets":
            world.claimMarker,
          "a team's drawing from the interviews, which code never gets":
            world.drawingMarker,
          "the company's opinion from the interviews, which code never gets":
            world.opinionMarker,
          "a source narrowed away from the outsider": world.narrowedMarker,
          "a file the source shares with the holder, which code never reads by their account":
            world.readersMarker,
          ...holdersOwnProduced(world).forbidden,
        },
        {
          among: surfaces.filter(([name]) => name.startsWith("recall ")),
          inRecall: world.inRecall,
        }
      );

      expect({
        findings: [
          ...findings,
          ...(await promptedWith(
            "the holder, through code's recall",
            markers,
            world.promptedBefore
          )),
        ],
        holdersStoreAddressed: addressed.includes(`person:${holder}`),
      }).toStrictEqual(nothingGivenAway);
    });

    it("gives the holder, through an App's recall under a grant naming another team of theirs, nothing of the team it doesn't name", async () => {
      const world = await plantedWorld();
      const { holder, secretTeam, holdersTeam, markers } = world;
      const pass =
        "the holder, through an App's recall under a grant naming another team of theirs";

      // An App's grant naming another team of the holder's: the team's
      // source the grant doesn't name stays hidden though the holder is
      // in that team, and so does everything else that isn't theirs.
      const { findings, addressed } = await watched(
        pass,
        {
          personId: holder,
          reader: {
            person: holder,
            groups: [`team:${secretTeam}`, `team:${holdersTeam}`],
          },
          personal: false,
          sharedWord: world.sharedWord,
          markers: [
            world.ownerMarker,
            world.interviewMarker,
            world.teamMarker,
            world.noneMarker,
            world.staleGroupMarker,
            world.claimMarker,
            world.drawingMarker,
            world.opinionMarker,
            world.narrowedMarker,
            world.sharedMemoryMarker,
            world.readersMarker,
            ...holdersOwnProduced(world).markers,
          ],
          hiddenVersions: everyVersionOf(
            ...world.ownerIds,
            world.teamId,
            world.noneId,
            world.staleGroupId,
            world.claimId,
            world.drawingId,
            world.opinionId,
            ...holdersOwnProduced(world).sources
          ),
          hiddenInstructionFiles: [world.agentFile, world.appFile],
          instructionGroups: world.instructionGroups,
          moments: [world.whileDraft],
          codeTeams: [holdersTeam],
        },
        {
          "the holder's own source": world.ownerMarker,
          "the holder's interview": world.interviewMarker,
          "a team's source the grant doesn't name, though the holder is in the team":
            world.teamMarker,
          "a memory shared with a team the grant doesn't name, though the holder is in it":
            world.sharedMemoryMarker,
          "a source nobody is known to read": world.noneMarker,
          "a file shared with groups the outsider was proved in over a day ago, or by the directory in another tenant":
            world.staleGroupMarker,
          "a team's claim from the interviews, which code never gets":
            world.claimMarker,
          "a team's drawing from the interviews, which code never gets":
            world.drawingMarker,
          "the company's opinion from the interviews, which code never gets":
            world.opinionMarker,
          "a source narrowed away from the outsider": world.narrowedMarker,
          "a file the source shares with the holder, which code never reads by their account":
            world.readersMarker,
          ...holdersOwnProduced(world).forbidden,
        },
        {
          among: surfaces.filter(([name]) => name === "recall recallFor"),
          inRecall: world.inRecall,
        }
      );

      expect({
        findings: [
          ...findings,
          ...(await promptedWith(pass, markers, world.promptedBefore)),
        ],
        holdersStoreAddressed: addressed.includes(`person:${holder}`),
      }).toStrictEqual(nothingGivenAway);
    });

    it("gives the holder, recalling as an App does, nothing of what is theirs alone", async () => {
      const world = await plantedWorld();
      const { holder, secretTeam, holdersTeam, markers } = world;

      // Recalling as an App does (`personal: false`), the holder finds
      // nothing of what is theirs alone: it is in their own store, which
      // that recall never addresses.
      const { findings, addressed } = await watched(
        "the holder, recalling as an App does",
        {
          personId: holder,
          reader: {
            person: holder,
            groups: [`team:${secretTeam}`, `team:${holdersTeam}`],
          },
          personal: false,
          sharedWord: world.sharedWord,
          markers: [
            world.ownerMarker,
            world.interviewMarker,
            world.readersMarker,
            ...holdersOwnProduced(world).markers,
          ],
          hiddenVersions: [],
          hiddenInstructionFiles: [],
          instructionGroups: world.instructionGroups,
          moments: [world.whileDraft],
        },
        {
          "the holder's own source": world.ownerMarker,
          "the holder's interview": world.interviewMarker,
          "a file the source shares with the holder, which an App never reads by their account":
            world.readersMarker,
          ...holdersOwnProduced(world).forbidden,
        },
        { among: surfaces.filter(([name]) => name === "core recallAs") }
      );

      expect({
        findings: [
          ...findings,
          ...(await promptedWith(
            "the holder, recalling as an App does",
            markers,
            world.promptedBefore
          )),
        ],
        holdersStoreAddressed: addressed.includes(`person:${holder}`),
      }).toStrictEqual(nothingGivenAway);
    });

    // GRA-1822: what one person alone may read is never in the shared
    // store, whoever calls it, so no reader of it can be given any: the
    // store refuses it before it writes anything, in words naming no one.
    // Core, given the same, keeps it in their own store.
    it("keeps nothing of one person's own in the shared store, whoever adds it there, and core keeps it in their own", async () => {
      const [{ userId: holder }, { userId: mate }] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
      ]);
      const team = `team:${await newTeam(holder, mate)}`;
      const marker = markerWord();
      const text = `Salary review ${marker}`;
      const theirs: Access = { kind: "owner", person: holder };
      const source = newSource();
      const key = `${source.producer}:${source.id}`;
      const file = `instructions:person:${holder}`;

      const refusals = [
        await answerOf(
          async () =>
            await sharedStore().addSource({
              source: key,
              change: "1",
              text,
              access: theirs,
            })
        ),
        await answerOf(
          async () =>
            await sharedStore().addInstructions({
              source: file,
              change: "1",
              text,
              access: theirs,
            })
        ),
        await answerOf(
          async () =>
            await sharedStore().addMemories({
              change: crypto.randomUUID(),
              access: theirs,
              entities: [{ key: "c", kind: "customer", names: [marker] }],
              memories: [
                {
                  about: "c",
                  type: "fact",
                  statement: text,
                  speaker: { kind: "internal", person: holder },
                  basis: { kind: "writer", writer: holder },
                },
              ],
            })
        ),
      ];
      await addSource(env, {
        source,
        change: "1",
        text,
        readers: { kind: "owner", personId: holder },
      });
      /** What the shared store gives `person`, in `team`, for the marker. */
      const sharedGives = async (person: string) => {
        const reader = { person, groups: [team] };
        const { items, memories } = await sharedStore().recall({
          question: marker,
          reader,
          budget: { tokens: recallBudgetMax },
        });
        const current = await sharedStore().readCurrent({
          sources: [key, file],
          reader,
        });
        const { entities } = await sharedStore().findEntities({
          reader,
          name: marker,
        });
        return [...items, ...memories, ...current, ...entities].length;
      };
      const read = async (person: string) => {
        const version = await readSourceVersionAs(env, person, {
          source,
          version: 1,
        });
        return version?.text ?? null;
      };

      expect({
        refusals,
        sharedKeys: [
          await sharedStore().keyState(key),
          await sharedStore().keyState(file),
        ],
        sharedGives: {
          holder: await sharedGives(holder),
          mate: await sharedGives(mate),
        },
        read: { holder: await read(holder), mate: await read(mate) },
      }).toStrictEqual({
        refusals: [onlyInOwnStore, onlyInOwnStore, onlyInOwnStore],
        sharedKeys: ["free", "free"],
        sharedGives: { holder: 0, mate: 0 },
        read: { holder: text, mate: null },
      });
    });

    it("gives a team-mate of the holder's nothing of the holder's own through any surface that reads", async () => {
      const world = await plantedWorld();
      const { holder, secretTeam, markers } = world;

      // A team-mate of the holder's, through every surface that reads:
      // nothing of the holder's own reaches them.
      const { userId: teamMate } = await signedInWithRole(idp, "user");
      // Out of the team once the test ends: the world the other passes
      // read has no member more.
      onTestFinished(async () => {
        await leave(secretTeam, teamMate);
      });
      await join(secretTeam, teamMate);
      const {
        "a team's source the outsider isn't in": _team,
        "an upload for a team the outsider isn't in": _teamUpload,
        "a team's skill the outsider isn't in": _teamSkill,
        "a memory the holder shared with a team the outsider isn't in":
          _teamShared,
        "what an agent read through a shared connection for a team the outsider isn't in":
          _teamSharedRead,
        "a file native sync copied from a place picked on a shared connection for a team the outsider isn't in":
          _teamPlace,
        ...notTeams
      } = markers;
      const { findings, addressed } = await watched(
        "a team-mate of the holder's",
        {
          personId: teamMate,
          reader: { person: teamMate, groups: [`team:${secretTeam}`] },
          personal: true,
          sharedWord: world.sharedWord,
          markers: [
            world.ownerMarker,
            world.interviewMarker,
            world.noneMarker,
            world.staleGroupMarker,
            world.narrowedMarker,
            world.toHolderMarker,
            ...world.instructionMarkers,
            ...holdersOwnProduced(world).markers,
          ],
          hiddenVersions: everyVersionOf(
            ...world.ownerIds,
            world.noneId,
            world.staleGroupId,
            world.narrowedId,
            ...holdersOwnProduced(world).sources
          ),
          hiddenUploads: [world.ownUpload.id],
          hiddenInstructionFiles: [
            world.holderFile,
            world.agentFile,
            world.appFile,
            world.usedAppFile,
          ],
          instructionGroups: world.instructionGroups,
          moments: [world.whileDraft],
        },
        notTeams,
        { among: reading, inRecall: world.inRecall }
      );

      expect({
        findings: [
          ...findings,
          ...(await promptedWith(
            "a team-mate of the holder's",
            markers,
            world.promptedBefore
          )),
        ],
        holdersStoreAddressed: addressed.includes(`person:${holder}`),
      }).toStrictEqual(nothingGivenAway);
    });

    it("gives an admin nothing they may not read through any surface that reads, or any of core's", async () => {
      const world = await plantedWorld();
      const { holder, markers } = world;

      // An admin, through every surface that reads and every one of
      // core's: nothing of the holder's own, nor of a team they aren't in,
      // reaches them.
      const { userId: admin } = await signedInWithRole(idp, "admin");
      const { findings, addressed } = await watched(
        "an admin",
        {
          personId: admin,
          reader: { person: admin, groups: [] },
          personal: true,
          sharedWord: world.sharedWord,
          markers: [
            world.ownerMarker,
            world.interviewMarker,
            world.teamMarker,
            world.noneMarker,
            world.staleGroupMarker,
            world.narrowedMarker,
            world.toHolderMarker,
            ...world.instructionMarkers,
            ...holdersOwnProduced(world).markers,
            world.teamUploadMarker,
            world.sharedMemoryMarker,
            world.readersMarker,
            world.staleReadersMarker,
          ],
          hiddenVersions: everyVersionOf(
            ...world.ownerIds,
            world.teamId,
            world.noneId,
            world.staleGroupId,
            world.narrowedId,
            ...holdersOwnProduced(world).sources,
            world.teamUpload,
            world.readersId,
            world.staleReadersId
          ),
          hiddenUploads: [world.ownUpload.id, world.teamUpload.id],
          hiddenInstructionFiles: [
            world.holderFile,
            world.agentFile,
            world.appFile,
            world.usedAppFile,
          ],
          instructionGroups: world.instructionGroups,
          moments: [world.whileDraft],
        },
        markers,
        {
          among: surfaces.filter(
            ([name]) => readingSurfaces.has(name) || name.startsWith("core ")
          ),
          inRecall: world.inRecall,
        }
      );

      expect({
        findings: [
          ...findings,
          ...(await promptedWith("an admin", markers, world.promptedBefore)),
        ],
        holdersStoreAddressed: addressed.includes(`person:${holder}`),
      }).toStrictEqual(nothingGivenAway);
    });
  }
);
