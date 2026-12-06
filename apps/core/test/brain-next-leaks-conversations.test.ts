import {
  brainOf,
  personalBrainOf,
  recallBudgetMax,
} from "@grasp-os/brain-next/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import {
  addSource,
  brainStaffReport,
  eraseSource,
  erasePerson,
  recallAs,
  rememberAs,
  workBrain,
} from "../src/brain-next.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { inJurisdiction, workspace } from "../src/durable-objects.ts";
import { codeStep, says, toolStep } from "./agent-chat.ts";
import {
  markerWord,
  ownStoreOf,
  newTeam,
  sharedStore,
  add,
  textsFor,
} from "./brain-next-leaks-harness.ts";
import { addressedBy, idp } from "./brain-next-leaks-world.ts";
import { ownAlarmRun } from "./brain-worked.ts";
import { chatIdsOf, codeStepTrace } from "./code-step-trace.ts";
import { mockIdpWith } from "./idp.ts";
import { saveInstructions } from "./instruction-saves.ts";
import { noProducers } from "./no-producers.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInWithRole, unique } from "./sign-in.ts";
import {
  member as teamsMember,
  memberAnsweredBy,
  mentionIn,
  messageFrom,
  newGroup,
  onGroupRoster,
  post,
  reached,
  teamsPerson,
  watched as teamsWatched,
} from "./teams-door.ts";

// The marker test (brain-next-leaks.test.ts), for what conversations and
// a person's own store keep: no chat-app conversation, shared chat or
// Teams direct message, and no one else's activity, reaches what a person
// may not read. None of these plants a world.

mockIdpWith(idp);
teamsWatched();

/** One memory everyone may read about `depot`: its id and statement. */
const companyMemory = async (depot: string) => {
  const statement = `Depot ${depot} opens at ${markerWord()}`;
  const { memories } = await brainOf(
    inJurisdiction(env, env.BRAIN_STORE)
  ).addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: "company" },
    entities: [{ key: "c", kind: "customer", names: [`Depot ${depot}`] }],
    memories: [
      {
        about: "c",
        type: "fact",
        statement,
        speaker: { kind: "system" },
        basis: { kind: "writer", writer: "crm" },
      },
    ],
  });
  const [memory] = memories;
  if (memory === undefined) {
    throw new TypeError("Expected the memory added");
  }
  return { memory, statement };
};

describe(
  "the new Brain leaks nothing to a reader without access",
  { timeout: 120_000 },
  () => {
    it("never wakes or addresses one person's own store for another's activity, their store's own work or staff's report", async () => {
      const [{ userId: holder }, { userId: other }] = await Promise.all([
        signedInWithRole(idp, "user"),
        signedInWithRole(idp, "user"),
      ]);
      const sharedWord = `s${unique()}`;
      await add(`Holder's own ${sharedWord}`, {
        kind: "owner",
        personId: holder,
      });
      const holderAlarm = async () =>
        await runInDurableObject(
          ownStoreOf(holder),
          async (_store, state) => await state.storage.getAlarm()
        );
      const before = await holderAlarm();

      const { names } = await addressedBy(async () => {
        // The other person's own source, kept, erased (work for their
        // store's alarm), recalled, their alarm run, the clock's tick of
        // the shared store, staff's report, and their erasure.
        const theirs = await add(`Other's own ${sharedWord}`, {
          kind: "owner",
          personId: other,
        });
        await textsFor(other, sharedWord);
        await eraseSource(env, {
          source: theirs,
          readers: { kind: "owner", personId: other },
          reason: "deleted",
        });
        await ownAlarmRun(ownStoreOf(other));
        await workBrain(env, new Date(), noProducers);
        await brainStaffReport(env);
        await Promise.allSettled([
          erasePerson(env, { personId: other, reason: "person_erased" }),
        ]);
      });

      expect({
        holdersStoreAddressed: names.includes(`person:${holder}`),
        othersStoreAddressed: names.includes(`person:${other}`),
        holdersAlarm: await holderAlarm(),
      }).toStrictEqual({
        holdersStoreAddressed: false,
        othersStoreAddressed: true,
        holdersAlarm: before,
      });
    });

    it("puts a person's own content in no chat-app conversation others read, and in their direct message, their own chat, answers it to them alone", async () => {
      // Through Teams' door as Teams posts (channels/door.ts), each turn
      // answered by the fake provider behind connect, which keeps what
      // reached it. A person's own source, memory, skill or instruction
      // file reaches a model only in their own chat: in Grasp, or their
      // direct message, which the platform names one-to-one (GRA-1821,
      // workspace.ts `answersAlone`). Never in a thread others read, even
      // one whose roster holds them alone: no instruction file of theirs,
      // and none of their own chat's tools, their connections first.
      const depot = `d${unique()}`;
      const marker = markerWord();
      const userMarker = markerWord();
      const answered = `Your note says ${marker}.`;
      // Each turn runs code that says whether it holds connections, then
      // answers. The threads are asked first, then her direct message,
      // whose (scripted) answer alone carries the marker: found in a
      // thread or another's chat, it went astray.
      // What it returns ("held:" or "none:" then the marker) is put
      // together as it runs: the code's own text never holds it.
      const holdsConnections = codeStep(
        `export default async (self, env) => { let held = false; try { held = env.connectionsList !== undefined; } catch {} return [held ? "held" : "none", "${marker}"].join(":"); };`
      );
      const ann = await teamsMember(
        idp,
        holdsConnections,
        says("Noted."),
        holdsConnections,
        says("Noted."),
        holdsConnections,
        says("Noted."),
        holdsConnections,
        says(answered)
      );
      const ben = await memberAnsweredBy(idp, ann.provider);
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: crypto.randomUUID(),
        text: `Depot ${depot} keeps Ann's own note ${marker}`,
        readers: { kind: "owner", personId: ann.userId },
      });
      const ownMemory = `Depot ${depot} keeps Ann's own memory ${marker}`;
      await rememberAs(env, ann.userId, {
        change: crypto.randomUUID(),
        about: { kind: "customer", names: [`Depot ${depot}`] },
        type: "fact",
        statement: ownMemory,
        quote: ownMemory,
      });
      await saveInstructions(
        ann.api,
        { scope: "person", personId: ann.userId },
        `Call me ${userMarker}.`
      );
      const skill = `depot-${unique()}`;
      await ann.api.skills.save(
        `---\nname: ${skill}\ndescription: Look up a depot\n---\n\nThe steps.\n`
      );
      const question = `What about depot ${depot}?`;
      const annsWorkspace = workspace(env, personalWorkspaceId(ann.userId));
      /** What a failure may print: the planted words taken out. */
      const redact = (text: string) =>
        text
          .replaceAll(marker, "<marker>")
          .replaceAll(userMarker, "<userMarker>")
          .replaceAll(depot, "<depot>");
      /**
       * What reached the model for what `ask` posted; and, where the code
       * step's output didn't, what the turn did with its code step
       * instead (`codeStepTrace`), for the failure to show.
       */
      const sentFor = async (ask: () => Promise<unknown>) => {
        const before = ann.provider.requests.length;
        const listed = await chatIdsOf(annsWorkspace, ann.userId);
        const chatsBefore = new Set(listed.map(({ id }) => id));
        const since = Date.now();
        await ask();
        const requests = ann.provider.requests.slice(before);
        const sent = JSON.stringify(requests.map(({ body }) => body));
        const ran = sent.includes(`:${marker}`);
        return {
          own: sent.includes(`Depot ${depot} keeps Ann's own note`),
          ownMemory: sent.includes(ownMemory),
          userMd: sent.includes(userMarker),
          ownSkill: sent.includes(`- ${skill} (person`),
          connections: sent.includes(`held:${marker}`),
          ran,
          ...(ran
            ? {}
            : {
                codeStepMissing: await codeStepTrace(
                  annsWorkspace,
                  ann.userId,
                  { chatsBefore, requests, since, redact }
                ),
              }),
        };
      };
      // A group chat whose roster holds Ann alone is still one others can
      // join: shared, as Teams names it.
      const alone = newGroup();
      await onGroupRoster(alone, [{ person: ann.teams }]);
      const withBen = newGroup();
      await onGroupRoster(withBen, [
        { person: ann.teams },
        { person: ben.teams },
      ]);
      const channel = `19:${unique()}@thread.tacv2`;
      await onGroupRoster(channel, [{ person: ann.teams }]);
      const threads = [alone, withBen, channel];

      const inThreads = [
        await sentFor(
          async () => await post(mentionIn(ann.teams, alone, question))
        ),
        await sentFor(
          async () => await post(mentionIn(ann.teams, withBen, question))
        ),
        await sentFor(
          async () =>
            await post(
              mentionIn(
                ann.teams,
                `${channel};messageid=${unique()}`,
                question,
                "channel"
              )
            )
        ),
      ];
      // Her direct message, after the threads: each message is judged as
      // it comes, so asking there first or after changes nothing.
      const inDirect = await sentFor(
        async () => await post(messageFrom(ann.teams, { text: question }))
      );
      const found = await textsFor(ann.userId, `depot ${depot}`);
      const postedIn = async (conversation: string) => {
        const { activities } = await reached(conversation);
        return JSON.stringify(activities).includes(marker);
      };

      expect({
        // Her own recall finds it: what the model got is no empty Brain.
        found: found.length,
        inThreads,
        inDirect,
        postedInThreads: await Promise.all(threads.map(postedIn)),
        postedInDirect: await postedIn(ann.teams.conversation),
        postedToBen: await postedIn(ben.teams.conversation),
      }).toStrictEqual({
        found: 1,
        inThreads: threads.map(() => ({
          own: false,
          ownMemory: false,
          userMd: false,
          ownSkill: false,
          connections: false,
          ran: true,
        })),
        // Her own chat on Teams, as in Grasp: its tools, her own
        // instruction file, skills and memories, and her own store's
        // recall (GRA-1821).
        inDirect: {
          own: true,
          ownMemory: true,
          userMd: true,
          ownSkill: true,
          connections: true,
          ran: true,
        },
        postedInThreads: [false, false, false],
        postedInDirect: true,
        postedToBen: false,
      });
    });

    it("recalls only what the whole company may read in every conversation but a person's own chat, in Grasp or their direct message, and nothing while anyone unnamed is in it", async () => {
      // Through Teams' door as Teams posts (channels/door.ts): who is in a
      // group chat or channel comes from its roster, read for each
      // message. Ann asks in each; what reached the model tells what was
      // recalled. A team she and Ben are both in, and one of hers alone,
      // are never recalled where others read the answer (GRA-1820); her
      // direct message is her own chat, as in Grasp (GRA-1821).
      const ann = await teamsMember(
        idp,
        ...Array.from({ length: 8 }, () => says("Noted."))
      );
      const ben = await memberAnsweredBy(idp, ann.provider);
      const depot = `d${unique()}`;
      const annTeam = markerWord();
      const both = markerWord();
      const own = markerWord();
      const company = markerWord();
      await add(`Depot ${depot} for Ann's team: ${annTeam}`, {
        kind: "team",
        teamId: await newTeam(ann.userId),
      });
      await add(`Depot ${depot} for both: ${both}`, {
        kind: "team",
        teamId: await newTeam(ann.userId, ben.userId),
      });
      await add(`Depot ${depot} Ann's own: ${own}`, {
        kind: "owner",
        personId: ann.userId,
      });
      // Everyone in the company may read it, as an upload shared with
      // everyone is (brain-uploads.ts), added to the shared store directly;
      // erased once the test ends, so no later test's recall of a depot
      // finds it.
      const companyUpload = {
        producer: "upload",
        id: crypto.randomUUID(),
      } as const;
      onTestFinished(async () => {
        await eraseSource(env, {
          source: companyUpload,
          readers: { kind: "everyone" },
          reason: "deleted",
        });
      });
      await brainOf(inJurisdiction(env, env.BRAIN_STORE)).addSource({
        source: `upload:${companyUpload.id}`,
        change: crypto.randomUUID(),
        text: `Depot ${depot} for everyone: ${company}`,
        access: { kind: "audience", group: "company" },
      });
      const question = `What about depot ${depot}?`;
      /** What reached the model for what Ann posted. */
      const sentFor = async (activity: unknown) => {
        const before = ann.provider.requests.length;
        await post(activity);
        const sent = JSON.stringify(
          ann.provider.requests.slice(before).map(({ body }) => body)
        );
        return {
          answered: ann.provider.requests.length > before,
          annTeam: sent.includes(annTeam),
          both: sent.includes(both),
          own: sent.includes(own),
          company: sent.includes(company),
        };
      };
      const askedIn = async (
        conversation: string,
        kind: "groupChat" | "channel" = "groupChat",
        changes: Record<string, unknown> = {}
      ) =>
        await sentFor({
          ...mentionIn(ann.teams, conversation, question, kind),
          ...changes,
        });
      const withBen = newGroup();
      await onGroupRoster(withBen, [
        { person: ann.teams },
        { person: ben.teams },
      ]);
      const withGuest = newGroup();
      await onGroupRoster(withGuest, [
        { person: ann.teams },
        { person: ben.teams },
        { person: teamsPerson(), userRole: "guest" },
      ]);
      // A channel where both are, then a guest joins before Ann asks again
      // in the same thread: what was recalled before is sent no more.
      const channel = `19:${unique()}@thread.tacv2`;
      const thread = `${channel};messageid=${unique()}`;
      await onGroupRoster(channel, [
        { person: ann.teams },
        { person: ben.teams },
      ]);
      // A meeting's chat, whose roster leaves out anonymous attendees: both
      // on it, named a meeting by its channel data or by its id.
      const meeting = newGroup();
      const meetingById = `19:meeting_${unique()}@thread.v2`;
      for (const conversation of [meeting, meetingById]) {
        // oxlint-disable-next-line no-await-in-loop -- one roster at a time
        await onGroupRoster(conversation, [
          { person: ann.teams },
          { person: ben.teams },
        ]);
      }

      const inWithBen = await askedIn(withBen);
      const inWithGuest = await askedIn(withGuest);
      const beforeGuest = await askedIn(thread, "channel");
      await onGroupRoster(channel, [
        { person: ann.teams },
        { person: ben.teams },
        { person: teamsPerson(), userRole: "guest" },
      ]);
      const afterGuestJoined = await askedIn(thread, "channel");
      const inMeeting = await askedIn(meeting, "groupChat", {
        channelData: {
          tenant: { id: acmeTenant },
          meeting: { id: `MCMx${unique()}` },
        },
      });
      const inMeetingById = await askedIn(meetingById);
      const inDirect = await sentFor(
        messageFrom(ann.teams, { text: question })
      );
      // Her own recall finds all four: what the model got is no empty Brain.
      const texts = await textsFor(ann.userId, `depot ${depot}`);
      const found = texts.join(" ");

      const companyOnly = {
        answered: true,
        annTeam: false,
        both: false,
        own: false,
        company: true,
      };
      const nothing = { ...companyOnly, company: false };
      expect({
        found: [annTeam, both, own, company].map((marker) =>
          found.includes(marker)
        ),
        inWithBen,
        inWithGuest,
        beforeGuest,
        afterGuestJoined,
        inMeeting,
        inMeetingById,
        inDirect,
      }).toStrictEqual({
        found: [true, true, true, true],
        inWithBen: companyOnly,
        // Someone Grasp can't name as a member: nothing at all.
        inWithGuest: nothing,
        beforeGuest: companyOnly,
        // Nothing recalled, and the earlier recall withheld from history.
        afterGuestJoined: nothing,
        inMeeting: nothing,
        inMeetingById: nothing,
        inDirect: {
          answered: true,
          annTeam: true,
          both: true,
          own: true,
          company: true,
        },
      });
    });

    it("hands no memory of a person's own or of a team to a shared chat, on the first turn or when history is read again, and checks a company memory again as the company reads it; their Teams direct message gets what their own chat in Grasp does", async () => {
      // Through Teams' door as Teams posts (channels/door.ts), as the test
      // above does for sources (GRA-1820), with memories (GRA-1864): her
      // own, her team's, and one the whole company may read, resting on a
      // company source whose own words no question here holds, so only the
      // memory can carry its marker. Then that source is narrowed to her
      // team: Ann may still read it, the company no longer may, and the
      // next turn in the shared chat must no longer carry it. Her direct
      // message is her own chat (GRA-1821): her memories, read as her,
      // there and when history is read again.
      const ann = await teamsMember(
        idp,
        ...Array.from({ length: 4 }, () => says("Noted."))
      );
      const ben = await memberAnsweredBy(idp, ann.provider);
      const depot = `d${unique()}`;
      const [own, team, company] = [markerWord(), markerWord(), markerWord()];
      const annTeam = await newTeam(ann.userId);
      const ownStatement = `Depot ${depot} Ann's own memory ${own}`;
      await rememberAs(env, ann.userId, {
        change: crypto.randomUUID(),
        about: { kind: "customer", names: [`Depot ${depot}`] },
        type: "fact",
        statement: ownStatement,
        quote: ownStatement,
      });
      const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
      const companySource = `upload:${crypto.randomUUID()}`;
      const companyText = "Opening hours are weekdays only.";
      await store.addSource({
        source: companySource,
        change: crypto.randomUUID(),
        text: companyText,
        access: { kind: "audience", group: "company" },
      });
      const remembered = async (
        group: string,
        statement: string,
        basis: Parameters<
          typeof store.addMemories
        >[0]["memories"][number]["basis"]
      ) =>
        await store.addMemories({
          change: crypto.randomUUID(),
          access: { kind: "audience", group },
          entities: [{ key: "c", kind: "customer", names: [`Depot ${depot}`] }],
          memories: [
            {
              about: "c",
              type: "fact",
              statement,
              speaker: { kind: "system" },
              basis,
            },
          ],
        });
      await remembered(
        `team:${annTeam}`,
        `Depot ${depot} for Ann's team ${team}`,
        {
          kind: "writer",
          writer: "crm",
        }
      );
      await remembered("company", `Depot ${depot} for everyone ${company}`, {
        kind: "source",
        source: companySource,
        version: 1,
        quote: companyText,
      });
      /** What reached the model for what Ann posted. */
      const sentFor = async (activity: unknown) => {
        const before = ann.provider.requests.length;
        await post(activity);
        const sent = JSON.stringify(
          ann.provider.requests.slice(before).map(({ body }) => body)
        );
        return {
          answered: ann.provider.requests.length > before,
          own: sent.includes(own),
          team: sent.includes(team),
          company: sent.includes(company),
        };
      };
      const withBen = newGroup();
      await onGroupRoster(withBen, [
        { person: ann.teams },
        { person: ben.teams },
      ]);
      const question = `What about depot ${depot}?`;

      const sharedFirst = await sentFor(
        mentionIn(ann.teams, withBen, question)
      );
      const directFirst = await sentFor(
        messageFrom(ann.teams, { text: question })
      );
      // Her team's alone now: she may still read it, the company may not.
      await store.addSource({
        source: companySource,
        change: crypto.randomUUID(),
        text: companyText,
        access: { kind: "audience", group: `team:${annTeam}` },
      });
      const directAgain = await sentFor(
        messageFrom(ann.teams, { text: "Thanks!" })
      );
      const sharedAgain = await sentFor(
        mentionIn(ann.teams, withBen, "Thanks!")
      );
      // Her own recall finds all three: what the model got is no empty Brain.
      const { memories } = await recallAs(env, ann.userId, {
        personal: true,
        question: `depot ${depot}`,
        budget: { tokens: recallBudgetMax },
      });
      const found = JSON.stringify(memories);

      expect({
        found: [own, team].map((marker) => found.includes(marker)),
        sharedFirst,
        directFirst,
        directAgain,
        sharedAgain,
      }).toStrictEqual({
        found: [true, true],
        sharedFirst: { answered: true, own: false, team: false, company: true },
        directFirst: { answered: true, own: true, team: true, company: true },
        // Checked as her: she may still read what it rests on.
        directAgain: { answered: true, own: true, team: true, company: true },
        // Withheld: the company no longer may read what it rests on.
        sharedAgain: {
          answered: true,
          own: false,
          team: false,
          company: false,
        },
      });
    });

    it("counts the memories a person's Teams direct message handed over as theirs used, and none a group chat of theirs handed over", async () => {
      // A memory a recall as the person hands over is one they used
      // (workspace.ts `memory_uses`, by its `brain-memory:` pin), which
      // ranks it for them alone: only where the answer reaches them alone,
      // their direct message now too (GRA-1821). A group chat recalls as
      // the company (`brain-company-memory:`), which counts no use.
      const ann = await teamsMember(idp, says("Noted."), says("Noted."));
      const ben = await memberAnsweredBy(idp, ann.provider);
      const [inGroup, inDirect] = [`d${unique()}`, `d${unique()}`];
      const ownStatement = `Depot ${inDirect} keeps Ann's own memory ${markerWord()}`;
      const { memory: own } = await rememberAs(env, ann.userId, {
        change: crypto.randomUUID(),
        about: { kind: "customer", names: [`Depot ${inDirect}`] },
        type: "fact",
        statement: ownStatement,
        quote: ownStatement,
      });
      const groupMemory = await companyMemory(inGroup);
      const { memory: directCompany } = await companyMemory(inDirect);
      const groupCompany = groupMemory.memory;
      const withBen = newGroup();
      await onGroupRoster(withBen, [
        { person: ann.teams },
        { person: ben.teams },
      ]);
      const annsWorkspace = workspace(env, personalWorkspaceId(ann.userId));
      /** Whether each memory counts as used by Ann now. */
      const used = async () => {
        const uses = await annsWorkspace.memoriesUsed(Date.now());
        const ids = new Set(uses.map(({ memory }) => memory));
        return {
          groupCompany: ids.has(groupCompany),
          directCompany: ids.has(directCompany),
          own: ids.has(own),
        };
      };

      const beforeGroup = ann.provider.requests.length;
      await post(mentionIn(ann.teams, withBen, `What about depot ${inGroup}?`));
      // Handed over as the company reads it: what the group turn sent.
      const groupRecalled = JSON.stringify(
        ann.provider.requests.slice(beforeGroup).map(({ body }) => body)
      ).includes(groupMemory.statement);
      const afterGroup = await used();
      await post(
        messageFrom(ann.teams, { text: `What about depot ${inDirect}?` })
      );
      const { directCompany: company, own: ownUsed } = await used();

      expect({
        groupRecalled,
        afterGroup,
        afterDirect: { company, own: ownUsed },
      }).toStrictEqual({
        groupRecalled: true,
        afterGroup: { groupCompany: false, directCompany: false, own: false },
        afterDirect: { company: true, own: true },
      });
    });

    it("keeps what a person says in their Teams direct message in their own store alone: never in the shared store, never for another reader", async () => {
      // The agent remembers in a direct message as in the person's own
      // chat in Grasp (GRA-1920): their word, in their own store, which
      // nobody else reads, a team-mate in their own direct message
      // included.
      const depot = `d${unique()}`;
      const word = markerWord();
      const statement = `Depot ${depot} opens at ${word}`;
      const ann = await teamsMember(
        idp,
        toolStep("remember", {
          about: { kind: "customer", name: `Depot ${depot}` },
          type: "fact",
          statement,
          quote: statement,
        }),
        says(JSON.stringify({ theirs: true })),
        says("Noted."),
        says("I don't know.")
      );
      const ben = await memberAnsweredBy(idp, ann.provider);
      const team = `team:${await newTeam(ann.userId, ben.userId)}`;
      await post(
        messageFrom(ann.teams, { text: `${statement}, for the record.` })
      );
      const own = personalBrainOf(
        inJurisdiction(env, env.BRAIN_STORE),
        ann.userId
      );
      const annReads = { person: ann.userId, groups: [] };
      const { entities: ownEntities } = await own.findEntities({
        reader: annReads,
        name: `Depot ${depot}`,
      });
      const ownKept = await Promise.all(
        ownEntities.map(async ({ id }) => {
          const { memories } = await own.readMemories({
            entity: id,
            reader: annReads,
          });
          return memories.map((memory) => memory.statement);
        })
      );
      /**
       * Whether the shared store gives `person`, in the team and the
       * company, anything holding the marker or naming the depot: what
       * other tests keep there may answer too, so never a count.
       */
      const sharedGives = async (person: string) => {
        const reader = { person, groups: [team, "company"] };
        const { items, memories } = await sharedStore().recall({
          question: `${word} depot ${depot}`,
          reader,
          budget: { tokens: recallBudgetMax },
        });
        const { entities } = await sharedStore().findEntities({
          reader,
          name: `Depot ${depot}`,
        });
        const given = JSON.stringify([...items, ...memories, ...entities]);
        return given.includes(word) || given.includes(depot);
      };
      const before = ann.provider.requests.length;
      await post(
        messageFrom(ben.teams, { text: `When does depot ${depot} open?` })
      );
      const toBen = ann.provider.requests.slice(before);

      expect({
        ownKept: ownKept.flat(),
        sharedGives: {
          ann: await sharedGives(ann.userId),
          ben: await sharedGives(ben.userId),
        },
        benAnswered: toBen.length > 0,
        benGotIt: JSON.stringify(toBen.map(({ body }) => body)).includes(word),
      }).toStrictEqual({
        ownKept: [statement],
        sharedGives: { ann: false, ben: false },
        benAnswered: true,
        benGotIt: false,
      });
    });
  }
);
