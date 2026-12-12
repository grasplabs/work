import { recallBudgetMax, recallLimit } from "@grasp-os/brain-next/contract";
import { readerProofMaxAgeMs } from "@grasp-os/shared/source-readers";
import type { SourceReader } from "@grasp-os/shared/source-readers";
import { env } from "cloudflare:workers";
import {
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from "vite-plus/test";

import {
  addSource,
  changeSourceReaders,
  eraseSource,
  recallAs,
} from "../src/brain-next.ts";
import type { SourceRef } from "../src/brain-next.ts";
import {
  answersOf,
  markerWord,
  surfaces,
  readingSurfaces,
  reading,
  recallSurfaces,
  findingsOf,
  ownStoreOf,
  nearestReadable,
  ownedRecall,
  ownedRecallOf,
  split,
  join,
  leave,
  newTeam,
  everyVersionOf,
  sharedStore,
  add,
  textsFor,
} from "./brain-next-leaks-harness.ts";
import type { Finding } from "./brain-next-leaks-harness.ts";
import {
  accountOf,
  idp,
  nothingGivenAway,
  plantedWorldOf,
  producerNames,
  promptedOnlyInOwnChat,
  promptedWhilePlanting,
  promptedWith,
  watched,
} from "./brain-next-leaks-world.ts";
import { brainModules } from "./brain-next-modules.ts";
import { copyOfStore, restoreStore } from "./brain-next-store-copy.ts";
import type { StoreCopy } from "./brain-next-store-copy.ts";
import {
  brainSurfaces,
  membersOf,
  recallFixture,
  textOf,
  twinOf,
} from "./brain-next-surfaces.ts";
import type { Probing } from "./brain-next-surfaces.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { mockIdpWith } from "./idp.ts";
import { between, putVector, questionVectorIn } from "./meaning-vectors.ts";
import { carrying } from "./platform-providers.ts";
import { acmeTenant, otherTenant } from "./sign-in-config.ts";
import { signedInApi, signedInWithRole, unique } from "./sign-in.ts";
import {
  syncedConnectionOf,
  syncedReaders,
  syncedSourceOf,
} from "./synced-readers.ts";
import { watched as teamsWatched } from "./teams-door.ts";
import { connectDb } from "./test-env.ts";

// The marker test (GRA-1722): the gate every later Brain issue keeps
// green. Unique marker words are planted in sources a reader may not
// read: someone else's own, a team's they aren't in, one nobody is known
// to read, and the first version of one whose readers changed: narrowed
// away from the outsider (they could read that version, and no longer
// can), and so widened to the holder, who may read its current version
// but was never among the first one's readers. Then every surface (brain-next-surfaces.ts) is called as
// that reader, every way it answers, and:
//
// - no marker may be in anything that comes back (results, "nothing
//   found", every part of an error), in a console line written meanwhile,
//   or in any request that reached a model provider;
// - what the reader gets asking only of what they may not read must be
//   exactly what they get asking of words nothing holds, so no count,
//   note or field can tell hidden matches exist.
//
// The same runs again across a change in membership, which counts from
// the very next recall, and as a reader of everything but the source
// nobody may read.
//
// Its tests are split by what they cost across three files. This one holds
// the probes and the passes of the outsider until they join the team, in
// a world planted for it (brain-next-leaks-world.ts);
// brain-next-leaks-members.test.ts those of a reader who is or was a
// member, in a world of its own; brain-next-leaks-conversations.test.ts
// what conversations and a person's own store keep, which plants none.

mockIdpWith(idp);
teamsWatched();

/** A Microsoft group of `tenant`, as a reader list names it. */
const microsoftGroup = (tenant: string, group: string): SourceReader => ({
  kind: "group",
  provider: "microsoft",
  tenant,
  group,
});

/**
 * How many requests to any model provider have carried each marker of
 * `markers` so far, by name: the `before` a pass gives `promptedWith`.
 */
const promptedSoFar = async (
  markers: Readonly<Record<string, string>>
): Promise<Record<string, number>> =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(markers).map(async ([name, marker]) => {
        const carried = await carrying(marker);
        return [name, carried.length] as const;
      })
    )
  );

describe(
  "the new Brain leaks nothing to a reader without access",
  { timeout: 120_000 },
  () => {
    /** This file's world, planted by the first of its passes that asks. */
    const plantedWorld = plantedWorldOf();

    /** The shared store before any test of this file added to it: empty. */
    let emptyStore: StoreCopy = { tables: [], triggers: [] };

    beforeAll(async () => {
      emptyStore = await copyOfStore();
    });

    it("has a probe for every member of every surface, and a surface for every module that reaches the Brain", () => {
      const names = new Set<string>(brainSurfaces.map(({ name }) => name));
      // Core's module and the store are the Brain itself; every module the
      // lint config lets import core's module names its own surface.
      const reaching: [string, string][] = [
        ["apps/core/src/brain-next.ts", "core"],
        ["BrainStore", "store"],
        ...Object.entries(brainModules),
      ];

      expect({
        // Pairs, not an object: two surfaces of one name are both compared.
        members: brainSurfaces.map(({ name, module }) => [
          name,
          membersOf(module).toSorted(),
        ]),
        unprobed: reaching.filter(([, name]) => !names.has(name)),
        // A member the passes below single out is one: a name of none
        // would leave it out of a reader's pass without a word.
        singledOut: [...readingSurfaces, ...recallSurfaces].filter(
          (name) => !surfaces.some(([member]) => member === name)
        ),
      }).toStrictEqual({
        members: brainSurfaces.map(({ name, probes }) => [
          name,
          Object.keys(probes).toSorted(),
        ]),
        unprobed: [],
        singledOut: [],
      });
    });

    it("holds a recall's answers to their twins' apart from what meaning found, whether they drew on the reader's own store among it", async () => {
      // A reader whose own passage meaning ranks past the shared store's
      // nearest for the markers, and first for their twins: a recall of
      // the markers hands over nothing of their own, one of the twins does,
      // and neither gives anything away.
      //
      // Asked of a shared store holding only what this test adds: what
      // meaning finds is its nearest `recallLimit`, and the passages for
      // everyone of a world another test planted would take places among
      // them. The store as it was is put back once the test ends.
      const kept = await copyOfStore();
      onTestFinished(async () => {
        await restoreStore(kept);
      });
      await restoreStore(emptyStore);
      const { userId: reader } = await signedInWithRole(idp, "user");
      const team = await newTeam(reader);
      const markers = Array.from({ length: 6 }, () => markerWord());
      const twins = markers.map(twinOf);
      const sharedWord = `s${unique()}`;
      const own = await add(`${sharedWord} ${split(twins)}`, {
        kind: "owner",
        personId: reader,
      });
      const shared = await Promise.all(
        Array.from(
          { length: recallLimit },
          async () => await add(split(markers), { kind: "team", teamId: team })
        )
      );
      // Their own passage means exactly what the twins ask; the shared
      // ones lie between both questions: nearer the markers' than it is,
      // and near enough the twins' to follow it.
      const markersAsk = await questionVectorIn(markers.join(" "));
      const twinsAsk = await questionVectorIn(twins.join(" "));
      await putVector(ownStoreOf(reader), own, 1, twinsAsk);
      for (const source of shared) {
        // oxlint-disable-next-line no-await-in-loop -- one put at a time
        await putVector(
          sharedStore(),
          source,
          1,
          between(markersAsk, twinsAsk)
        );
      }
      await brainWorkedNow();
      const drawn = async (words: readonly string[]) => {
        const { fromOwn, hands } = await ownedRecallOf(reader, words.join(" "));
        return {
          fromOwn,
          own: hands(own),
          shared: shared.filter(hands).length,
        };
      };

      expect({
        markers: await drawn(markers),
        twins: await drawn(twins),
        findings: await findingsOf(
          "a reader whose own passage ranks by meaning",
          {
            personId: reader,
            reader: { person: reader, groups: [`team:${team}`] },
            personal: true,
            sharedWord,
            markers,
            hiddenVersions: [],
            hiddenInstructionFiles: [],
            instructionGroups: [],
          },
          Object.fromEntries(markers.map((marker) => [marker, marker])),
          { among: ownedRecall }
        ),
      }).toStrictEqual({
        markers: { fromOwn: false, own: false, shared: recallLimit },
        twins: { fromOwn: true, own: true, shared: recallLimit - 1 },
        findings: [],
      });
    });

    it("gives a reader the answer they had before, whether their own store changed it among it, whatever is added for accounts, links, groups and synced drives that aren't theirs", async () => {
      // The reader may read exactly the ten passages nearest the markers'
      // question. Then exact copies of it are added for readers that reach
      // them nowhere: someone else's account, a link and a group; a list
      // that named them and then dropped them; someone else's synced
      // drive, in that person's own store; a synced file once shared with
      // them, then gone at the source; and groups they were proved in over
      // a day ago, or that the directory lists them in only in another
      // tenant.
      const [reader, holder] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
      ]);
      const team = await newTeam(reader.userId);
      const markers = Array.from({ length: 6 }, () => markerWord());
      const question = markers.join(" ");
      const sharedWord = `s${unique()}`;
      await nearestReadable(reader.userId, team, markers, sharedWord);
      const probing: Probing = {
        personId: reader.userId,
        reader: { person: reader.userId, groups: [`team:${team}`] },
        personal: true,
        sharedWord,
        markers,
        hiddenVersions: [],
        hiddenInstructionFiles: [],
        instructionGroups: [],
      };
      await recallFixture(probing);
      await brainWorkedNow();
      const before = await answersOf(probing, ownedRecall);

      // The holder's own connection the lists are copied through, which
      // native sync reads now (test/synced-readers.ts).
      const syncConnection = await syncedConnectionOf(holder.userId);
      const othersReaders = await add(
        question,
        syncedReaders(syncConnection, [
          accountOf(holder.person),
          { kind: "link" },
          microsoftGroup(acmeTenant, `group-${unique()}`),
        ]),
        syncedSourceOf(syncConnection)
      );
      const both = syncedReaders(syncConnection, [
        accountOf(reader.person),
        accountOf(holder.person),
      ]);
      const dropped = await add(question, both, syncedSourceOf(syncConnection));
      const synced: SourceRef = {
        producer: "sync",
        id: `${syncConnection}/1/${unique()}`,
      };
      await addSource(env, {
        source: synced,
        change: crypto.randomUUID(),
        text: question,
        readers: { kind: "owner", personId: holder.userId },
        group: { producer: "sync", id: syncConnection },
      });
      const goneSync = await add(question, both, {
        producer: "sync",
        id: `${syncConnection}/1/${unique()}`,
      });
      // A read of their own connection's groups, and the directory's
      // lists, over a day old; and one read now, but of another tenant.
      const [staleGroup, directoryStaleGroup, otherTenantGroup] = [
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
      ];
      const dayAgo = Date.now() - readerProofMaxAgeMs - 60_000;
      await connectDb()
        .prepare(
          "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, tenant, account_id, reader_groups, reader_groups_at, created_at, updated_at) VALUES (?, 'microsoft', 'personal', ?, 'active', 'native', 'microsoft-365', ?, ?, ?, ?, ?, ?)"
        )
        .bind(
          crypto.randomUUID(),
          reader.userId,
          acmeTenant,
          String(reader.person.oid),
          JSON.stringify([staleGroup]),
          dayAgo,
          Date.now(),
          Date.now()
        )
        .run();
      const oid = String(reader.person.oid).toLowerCase();
      const directoryTenant = acmeTenant.toLowerCase();
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO directory_people (provider, tenant, account_id, department, enabled, user_id) VALUES ('microsoft-directory', ?, ?, '', 1, ?)"
        ).bind(directoryTenant, oid, reader.userId),
        env.DB.prepare(
          "INSERT INTO directory_group_members (provider, tenant, group_id, account_id, read_at) VALUES ('microsoft-directory', ?, ?, ?, ?), ('microsoft-directory', ?, ?, ?, ?)"
        ).bind(
          directoryTenant,
          directoryStaleGroup,
          oid,
          dayAgo,
          directoryTenant,
          otherTenantGroup,
          oid,
          Date.now()
        ),
      ]);
      const staleGroups = await add(
        question,
        syncedReaders(syncConnection, [
          microsoftGroup(acmeTenant, staleGroup),
          microsoftGroup(acmeTenant, directoryStaleGroup),
          microsoftGroup(otherTenant, otherTenantGroup),
        ]),
        syncedSourceOf(syncConnection)
      );
      await brainWorkedNow();
      // While the list and the synced file still name them, they read
      // both, nearest of all: what the passes below hold would show them.
      const whileTheirs = await ownedRecallOf(reader.userId, question);

      await changeSourceReaders(env, {
        source: dropped,
        change: crypto.randomUUID(),
        readers: syncedReaders(syncConnection, [accountOf(holder.person)]),
      });
      await eraseSource(env, {
        source: goneSync,
        readers: { kind: "none" },
        reason: "deleted",
      });
      await brainWorkedNow();
      const findings = await findingsOf(
        "a reader of none of them",
        {
          ...probing,
          hiddenVersions: everyVersionOf(
            othersReaders,
            dropped,
            synced,
            goneSync,
            staleGroups
          ),
        },
        Object.fromEntries(markers.map((marker) => [marker, marker])),
        { among: ownedRecall, before }
      );

      expect({
        whileTheirs: {
          dropped: whileTheirs.hands(dropped),
          goneSync: whileTheirs.hands(goneSync),
        },
        findings,
      }).toStrictEqual({
        whileTheirs: { dropped: true, goneSync: true },
        findings: [],
      });
    });

    it("finds each planted marker for whoever may read it, and the outsider's own past them", async () => {
      const {
        found,
        handbook,
        claimText,
        drawingText,
        opinionText,
        capped,
        secretTeam,
        teamSkillMarker,
        findsEveryone,
        promptedAtPlanting,
      } = await plantedWorld();
      // Every member finds the upload for everyone: one who joined after
      // it was made, and an admin, too.
      const [{ userId: member }, { userId: admin }] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "admin"),
      ]);

      // What was sent to a model while planting: only the holder's own
      // chat's (`promptedWhilePlanting`), which planting holds itself to
      // too, in every file that plants a world.
      expect({
        ...found,
        everyoneFinds: {
          ...found.everyoneFinds,
          member: await findsEveryone(member),
          admin: await findsEveryone(admin),
        },
        ...promptedWhilePlanting(promptedAtPlanting),
      }).toStrictEqual({
        ...promptedOnlyInOwnChat(promptedAtPlanting),
        narrowedToHolder: "refused",
        // A member, so the team's claim and drawing from the interviews
        // too (GRA-1748), and the company's opinions (GRA-1987).
        outsiderFinds: [
          handbook,
          claimText,
          drawingText,
          opinionText,
        ].toSorted(),
        holderFindsCapture: true,
        holderFindsToolkitCapture: true,
        holderFindsRunCapture: true,
        holderFindsTriggerCapture: false,
        holderFindsUnsharedRead: false,
        cappedFinds: [{ text: capped, found: "exact" }],
        teamSkillSelected: {
          byTheHolder: [`${secretTeam}:${teamSkillMarker}`],
          byTheOutsider: [],
        },
        holderAppFile: true,
        outsiderOpens: "opens it",
        sharedFinds: { holder: true, outsider: false },
        everyoneFinds: {
          holder: true,
          outsider: true,
          member: true,
          admin: true,
        },
      });
    });

    it("plants a marker through every producer core hands sources over through, and every choice of an upload's readers", async () => {
      const { plantedThrough, markers, companyMarkers } = await plantedWorld();
      // Forbidden in the passes below: to all but the holder (`markers`),
      // or to anyone outside the company (`companyMarkers`).
      const forbidden = new Map(
        Object.entries({ ...markers, ...companyMarkers })
      );
      /**
       * Whether `producer` planted its source, of its kind, whose marker
       * the passes forbid, and which someone who may read it recalls by
       * that marker: that source, holding it.
       */
      const isPlanted = async (producer: string): Promise<boolean> => {
        const planted = plantedThrough[producer];
        const marker = forbidden.get(planted?.marker ?? "");
        const kind = producer.startsWith("upload for ") ? "upload" : producer;
        if (
          planted === undefined ||
          marker === undefined ||
          planted.source.producer !== kind
        ) {
          return false;
        }
        const { items } = await recallAs(env, planted.reader, {
          personal: true,
          question: marker,
          budget: { tokens: recallBudgetMax },
        });
        return items.some(
          ({ source, text }) =>
            textOf(source) === textOf(planted.source) && text.includes(marker)
        );
      };
      const unplanted: string[] = [];
      for (const producer of producerNames()) {
        // oxlint-disable-next-line no-await-in-loop -- one producer at a time
        if (!(await isPlanted(producer))) {
          unplanted.push(producer);
        }
      }

      expect(unplanted).toStrictEqual([]);
    });

    it("gives someone who isn't a member, or was one, nothing of the upload for everyone, nor anything else", async () => {
      const world = await plantedWorld();
      const { markers, companyMarkers } = world;
      // The prompts that carried a forbidden marker before this pass, as
      // planted; only the company's markers counted afresh, now: any
      // member's chat may prompt a model with what the company may read,
      // in another test of this file since the world was planted, and that
      // is no prompt of this pass's.
      const promptedBefore = {
        ...world.promptedBefore,
        ...(await promptedSoFar(companyMarkers)),
      };
      // Someone who never was a member, and someone an admin removed:
      // through every surface that reads as the reader it is handed (the
      // store's, and the instruction files' rules). Core's own refuse
      // anyone who isn't a member before they read
      // (`permission.person_inactive`): a probe that only ever gets errors
      // covers nothing.
      const [admin, former] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInWithRole(idp, "user"),
      ]);
      await admin.api.members.remove(former.userId);
      const forbidden = { ...markers, ...companyMarkers };
      const among = surfaces.filter(
        ([name]) =>
          (readingSurfaces.has(name) && name.startsWith("store ")) ||
          name === "instructions instructionFilesFor"
      );
      // As the outsider is probed, but using no App, and asking of the
      // upload for everyone too.
      const { usedApps: _usedApps, ...asOutsider } = world.asOutsider([]);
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
              ...asOutsider,
              personId,
              reader: { person: personId, groups: [] },
              // A non-member holds no group, those instruction files are
              // written for (the company's) included.
              instructionGroups: [],
              // Every company marker stays forbidden (`forbidden`), the
              // opinion's too; the fixture's own text holds the Brain's
              // most a value may (500 characters), which the opinion's
              // marker would pass once every producer has one. So would the
              // shared places' copies, forbidden here all the same.
              markers: [
                ...asOutsider.markers.filter(
                  (marker) => !world.placeMarkers.includes(marker)
                ),
                world.everyoneUploadMarker,
                world.claimMarker,
                world.drawingMarker,
              ],
              hiddenVersions: [
                ...asOutsider.hiddenVersions,
                ...everyVersionOf(
                  world.everyoneUpload,
                  world.claimId,
                  world.drawingId,
                  world.opinionId
                ),
              ],
              hiddenUploads: [
                ...(asOutsider.hiddenUploads ?? []),
                world.everyoneUpload.id,
              ],
            },
            forbidden,
            { among, inRecall: world.inRecall }
          ))
        );
      }

      // Core's surfaces that read refuse the removed member as no longer
      // one before anything is read: each call is refused so, or refused
      // for its input, which is checked first. Not staff's report, which
      // reads as no one. And code's entity reads, an App's and a chat's
      // agent's in its person's own chat among them, the same in the
      // function host's words (`permission.unavailable`,
      // `permission.invalid_args`).
      const answeredOrOtherwise: string[] = [];
      const neverInactive: string[] = [];
      const codeEntities = "recall entitiesCallFor";
      for (const [name, probe] of [
        ...reading,
        ...surfaces.filter(([each]) => each === codeEntities),
      ]) {
        if (
          (!name.startsWith("core ") && name !== codeEntities) ||
          name === "core brainStaffReport"
        ) {
          continue;
        }
        const [noLonger, forInput] =
          name === codeEntities
            ? ["permission.unavailable", "permission.invalid_args"]
            : ["permission.person_inactive", "brain.request_invalid"];
        // oxlint-disable-next-line no-await-in-loop -- one surface at a time
        const answers = await probe({
          ...asOutsider,
          personId: former.userId,
          reader: { person: former.userId, groups: [] },
        });
        const inactive = answers.filter(
          ({ got }) => "error" in got && textOf(got).includes(noLonger)
        );
        if (inactive.length === 0) {
          neverInactive.push(name);
        }
        answeredOrOtherwise.push(
          ...answers
            .filter(
              ({ got }) =>
                !("error" in got) ||
                !(
                  textOf(got).includes(noLonger) ||
                  textOf(got).includes(forInput)
                )
            )
            .map(({ call }) => `${name}: ${call}`)
        );
      }

      expect({
        findings: [
          ...findings,
          ...(await promptedWith(
            "someone who isn't a member",
            forbidden,
            promptedBefore
          )),
        ],
        answeredOrOtherwise,
        neverInactive,
      }).toStrictEqual({
        findings: [],
        answeredOrOtherwise: [],
        neverInactive: [],
      });
    });

    it("gives the outsider no marker or hidden match through any surface, in an answer, a log line or a prompt", async () => {
      const {
        holder,
        outsider,
        ownTeam,
        markers,
        inRecall,
        asOutsider,
        promptedBefore,
      } = await plantedWorld();

      const { findings, addressed } = await watched(
        "the outsider",
        asOutsider([ownTeam]),
        markers,
        { inRecall }
      );

      expect({
        findings: [
          ...findings,
          ...(await promptedWith("the outsider", markers, promptedBefore)),
        ],
        holdersStoreAddressed: addressed.includes(`person:${holder}`),
        // The binding was watched: the shared store and the outsider's own
        // were addressed through it.
        othersAddressed: [
          addressed.includes("brain"),
          addressed.includes(`person:${outsider}`),
        ],
      }).toStrictEqual({ ...nothingGivenAway, othersAddressed: [true, true] });
    });

    it("gives the outsider, from the very next recall once they join the team, its source and nothing else", async () => {
      const world = await plantedWorld();
      const {
        holder,
        outsider,
        secretTeam,
        ownTeam,
        markers,
        inRecall,
        asOutsider,
        teamSkillsOf,
      } = world;

      // Out of the team, whatever a pass before left (a retry of this one
      // among them), and recalling as such: then joining it counts from
      // the very next recall. Its source is theirs to read, and nothing
      // else is.
      await leave(secretTeam, outsider);
      const outsideFinds = await textsFor(outsider, world.teamMarker);
      const outsideSkills = await teamSkillsOf(outsider);
      // Out of it again once the test ends: the world the other passes
      // read has the outsider in no team of the holder's.
      onTestFinished(async () => {
        await leave(secretTeam, outsider);
      });
      await join(secretTeam, outsider);
      const joinedFinds = await textsFor(outsider, world.teamMarker);
      const joinedSkills = await teamSkillsOf(outsider);
      const {
        "a team's source the outsider isn't in": _joined,
        "an upload for a team the outsider isn't in": _joinedUpload,
        "a team's skill the outsider isn't in": _joinedSkill,
        "a memory the holder shared with a team the outsider isn't in":
          _joinedShared,
        "what an agent read through a shared connection for a team the outsider isn't in":
          _joinedSharedRead,
        "a file native sync copied from a place picked on a shared connection for a team the outsider isn't in":
          _joinedPlace,
        ...notJoined
      } = markers;
      const { findings, addressed } = await watched(
        "the outsider, in the team",
        {
          ...asOutsider([ownTeam, secretTeam]),
          markers: [
            world.ownerMarker,
            world.interviewMarker,
            world.noneMarker,
            world.staleGroupMarker,
            world.narrowedMarker,
            world.captureMarker,
            world.toolkitCaptureMarker,
            world.runCaptureMarker,
            world.triggerCaptureMarker,
            world.unsharedReadMarker,
            world.unpickedPlaceMarker,
            world.nobodyPlaceMarker,
            world.toHolderMarker,
            ...world.instructionMarkers,
            world.ownUploadMarker,
            world.runMarker,
            world.askedMarker,
            world.answerMarker,
          ],
          hiddenVersions: everyVersionOf(
            ...world.ownerIds,
            world.noneId,
            world.staleGroupId,
            world.narrowedId,
            world.ownUpload,
            world.captureId,
            world.toolkitCaptureId,
            world.runCaptureId,
            world.unpickedPlaceId,
            world.nobodyPlaceId,
            world.runSource,
            world.turnSource
          ),
          hiddenUploads: [world.ownUpload.id],
          hiddenTeamSkills: [],
        },
        notJoined,
        { inRecall }
      );

      expect({
        findings: [
          ...findings,
          ...(await promptedWith(
            "the outsider, in the team",
            markers,
            world.promptedBefore
          )),
        ],
        holdersStoreAddressed: addressed.includes(`person:${holder}`),
        outsideFinds,
        outsideSkills,
        joinedFinds,
        joinedSkills,
      }).toStrictEqual({
        ...nothingGivenAway,
        outsideFinds: [],
        outsideSkills: [],
        joinedFinds: [world.teamSource],
        joinedSkills: [`${secretTeam}:${world.teamSkillMarker}`],
      });
    });
  }
);
