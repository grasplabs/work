import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { memberOf } from "../src/auth/identity.ts";
import { workBrain } from "../src/brain-next.ts";
import type { SourceRef } from "../src/brain-next.ts";
import { removeLostRunSources } from "../src/brain-run-sources.ts";
import { producersOf, relayHandOvers } from "../src/brain-sources.ts";
import {
  shareWorkflowResource,
  unshareWorkflowResource,
} from "../src/workflow-members.ts";
import {
  answersOf,
  embeddedThrough,
  markerWord,
  nearestReadable,
  ownedRecall,
  reading,
  findingsOf,
  leave,
  newTeam,
  everyVersionOf,
  sharedStore,
  textsFor,
  asUnreadable,
  readsOfTeamSource,
  unreadable,
} from "./brain-next-leaks-harness.ts";
import { recallFixture } from "./brain-next-surfaces.ts";
import type { Probe, Probing } from "./brain-next-surfaces.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import { noProducers } from "./no-producers.ts";
import { carrying } from "./platform-providers.ts";
import { signedInApi, signedInWithRole, unique } from "./sign-in.ts";
import {
  definitionOf,
  ended,
  published as publishedWorkflow,
  start,
} from "./workflow-resource-runs-harness.ts";

// The marker test (brain-next-leaks.test.ts), for what a removed upload or
// a lost workflow takes: each must answer, through every surface that
// reads, exactly as what was never added, while it is under way and once
// it is done. What an erasure or a restore takes, the same:
// brain-next-leaks-erasure.test.ts.

const idp = mockIdp();

describe(
  "the new Brain leaks nothing to a reader without access",
  { timeout: 120_000 },
  () => {
    /**
     * A team's upload, removed by its uploader's Delete (GRA-1877) through
     * core's route: a version before its current one, both marked, and a
     * memory drawn from each about a customer only they name, as
     * `teamSourceToErase` makes it; its readers the uploader, a team-mate
     * and an admin of the team. `removed` removes it, as many times as
     * asked: once is the state every test below reads.
     */
    const teamUploadToRemove = async () => {
      await answeringProvider(() => {});
      const [uploader, { userId: teamMate }, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInWithRole(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const holder = uploader.userId;
      const teamId = await newTeam(holder, teamMate, admin.userId);
      const group = `team:${teamId}`;
      const sharedWord = `s${unique()}`;
      const markers = {
        "a version before the current one": markerWord(),
        "the current version": markerWord(),
        "a memory drawn from them": markerWord(),
        "a customer only they name": markerWord(),
      };
      const file = (marker: string) => ({
        name: "Minutes.vtt",
        bytes: new TextEncoder().encode(
          `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nMinutes ${sharedWord} ${marker}\n`
        ),
      });
      const { source } = await uploader.api.brainSources.upload(
        file(markers["a version before the current one"]),
        { kind: "team", teamId },
        crypto.randomUUID()
      );
      await uploader.api.brainSources.uploadVersion(
        source.id,
        file(markers["the current version"]),
        crypto.randomUUID()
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
        admin: admin.userId,
        teamId,
        group,
        sharedWord,
        markers,
        source,
        key,
        customer,
        entity: drawn.entities.c ?? "",
        removed: async () => {
          await uploader.api.brainSources.deleteUpload(source.id);
        },
      };
    };

    it("answers a team's upload its uploader removed as never added to each of its readers, through core and the store", async () => {
      const removing = await teamUploadToRemove();
      const reads = async () => ({
        holder: await readsOfTeamSource(removing, removing.holder),
        teamMate: await readsOfTeamSource(removing, removing.teamMate),
        admin: await readsOfTeamSource(removing, removing.admin),
      });
      const before = await reads();
      await removing.removed();
      // A tick, as the store's own work would run: nothing comes back.
      await workBrain(env, new Date(), noProducers);
      const after = await reads();

      expect({
        // Before, each of them read it all: none of this holds by chance.
        before: Object.values(before).map(asUnreadable),
        after,
      }).toStrictEqual({
        before: [[], [], []],
        after: { holder: unreadable, teamMate: unreadable, admin: unreadable },
      });
    });

    /**
     * What `pass` finds through `among` (every surface by default) as one
     * of the readers of a removed team upload (`teamUploadToRemove`), and
     * every model prompt that carried its markers.
     */
    const foundOnceRemoved = async (
      pass: string,
      who: "holder" | "teamMate" | "admin",
      among?: readonly [string, Probe][]
    ) => {
      const removing = await teamUploadToRemove();
      await removing.removed();
      const personId = removing[who];
      const findings = await findingsOf(
        pass,
        {
          personId,
          reader: { person: personId, groups: [removing.group] },
          personal: true,
          sharedWord: removing.sharedWord,
          markers: Object.values(removing.markers),
          hiddenVersions: everyVersionOf(removing.source),
          // Its uploader may no longer reach it at all; an admin may, to
          // erase it (brain-uploads.test.ts).
          hiddenUploads: who === "admin" ? [] : [removing.source.id],
          hiddenInstructionFiles: [],
          instructionGroups: ["company"],
        },
        removing.markers,
        among === undefined ? {} : { among }
      );
      const carried = await Promise.all(
        Object.values(removing.markers).map(carrying)
      );
      return { findings, prompted: carried.flat() };
    };

    it("gives a removed upload's uploader nothing of it through any surface", async () => {
      await expect(
        foundOnceRemoved("the uploader, once they removed it", "holder")
      ).resolves.toStrictEqual({ findings: [], prompted: [] });
    });

    it("gives a team-mate and an admin of the team nothing of a removed upload through any surface that reads", async () => {
      await expect(
        foundOnceRemoved(
          "a team-mate, once it was removed",
          "teamMate",
          reading
        )
      ).resolves.toStrictEqual({ findings: [], prompted: [] });
      await expect(
        foundOnceRemoved("an admin, once it was removed", "admin", reading)
      ).resolves.toStrictEqual({ findings: [], prompted: [] });
    });

    it("gives an uploader who left the team nothing of their team's upload through any surface, and no way to remove it from the team", async () => {
      const shared = await teamUploadToRemove();
      await leave(shared.teamId, shared.holder);
      const findings = await findingsOf(
        "the uploader, once they left the team",
        {
          personId: shared.holder,
          reader: { person: shared.holder, groups: [] },
          personal: true,
          sharedWord: shared.sharedWord,
          markers: Object.values(shared.markers),
          hiddenVersions: everyVersionOf(shared.source),
          // Asked of, a new version and a delete among them, as an upload
          // nobody made.
          hiddenUploads: [shared.source.id],
          hiddenInstructionFiles: [],
          instructionGroups: ["company"],
        },
        shared.markers
      );

      expect({
        findings,
        // Still the team's: nothing the former member asked removed it.
        teamMate: asUnreadable(
          await readsOfTeamSource(shared, shared.teamMate)
        ),
      }).toStrictEqual({ findings: [], teamMate: [] });
    });

    it("gives a person who lost a workflow nothing of their earlier run's result through any surface", async () => {
      const [{ userId: ownerId }, { userId: personId }] = await Promise.all([
        signedInWithRole(idp, "builder"),
        signedInWithRole(idp, "user"),
      ]);
      const [owner, person] = await Promise.all([
        memberOf(env, ownerId),
        memberOf(env, personId),
      ]);
      if (owner === undefined || person === undefined) {
        throw new Error("Not members");
      }
      const sharedWord = `s${unique()}`;
      const markers = { "what their run returned": markerWord() };
      const returned = markers["what their run returned"];
      const team = await newTeam(personId);
      const asPerson: Probing = {
        personId,
        reader: { person: personId, groups: [`team:${team}`] },
        personal: true,
        sharedWord,
        markers: Object.values(markers),
        hiddenVersions: [],
        hiddenUploads: [],
        hiddenInstructionFiles: [],
        instructionGroups: ["company"],
      };
      // What they may read nearest the marker, their own among it, and
      // their answers before the run: once they lost the workflow, its
      // result in their own store must move none of them.
      const { team: teams } = await nearestReadable(
        personId,
        team,
        Object.values(markers),
        sharedWord
      );
      await recallFixture(asPerson);
      await embeddedThrough([personId], teams);
      const before = await answersOf(asPerson, ownedRecall);
      const workflow = await publishedWorkflow(
        owner,
        definitionOf([], { value: { status: `${sharedWord} ${returned}` } })
      );
      await shareWorkflowResource(env, owner, workflow.id, {
        type: "person",
        id: personId,
        role: "user",
      });
      const { runId } = await start(person, workflow.id);
      await ended(person, workflow.id, runId);
      const source: SourceRef = { producer: "run", id: runId ?? "" };
      // In their own store, theirs to recall while they hold the workflow.
      await vi.waitFor(
        async () => {
          await drainAuditOutboxes(env);
          await relayHandOvers(env);
          await workBrain(env, new Date(), producersOf(env));
          await expect(
            textsFor(personId, returned),
            "the run was never handed over"
          ).resolves.toHaveLength(1);
        },
        { timeout: 15_000, interval: 200 }
      );

      await unshareWorkflowResource(env, owner, workflow.id, {
        type: "person",
        id: personId,
      });
      await removeLostRunSources(env);
      const lost: Probing = {
        ...asPerson,
        hiddenVersions: everyVersionOf(source),
      };
      await embeddedThrough([personId], teams);
      const asBefore = await findingsOf(
        "a person who lost the workflow",
        lost,
        markers,
        { among: ownedRecall, before }
      );
      const findings = await findingsOf(
        "a person who lost the workflow",
        lost,
        markers
      );
      const carried = await Promise.all(Object.values(markers).map(carrying));

      expect({ asBefore, findings, prompted: carried.flat() }).toStrictEqual({
        asBefore: [],
        findings: [],
        prompted: [],
      });
    });
  }
);
