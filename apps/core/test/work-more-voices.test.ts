import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { intakeIds } from "../src/onboarding/brain-intake.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { eachAloneInTheStore } from "./interview-link.ts";
import { drawingHeld } from "./onboarding-drawings.ts";
import { mapped, rosterOf, team } from "./onboarding-team.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// Asking for more voices about a piece of work (brain/work-rpc.ts,
// `brain.askMorePeople`): whoever is asked about one of its team's work
// next is asked about it first, the request names the piece of work and
// never who asked (that is in the logs), and asking twice is one ask.
// Asking leaves what it rests on as old as it was.

const idp = mockIdp();

describe(
  "asking more people about a piece of work",
  { timeout: 120_000 },
  () => {
    eachAloneInTheStore();

    it("asks the next newcomer about the piece of work asked for, ahead of a larger one", async () => {
      const store = onboardingStore(env);
      // Rik isn't on the list yet.
      const ids = await team(["lea", "max", "mia", "mo", "noor", "pim"]);
      await mapped(ids);
      const works = await store.teamWorks(ids.team);
      // The smaller piece of work: without the ask, a newcomer gets the larger.
      const [smaller] = works.toSorted((one, other) => one.share - other.share);
      if (smaller === undefined) {
        throw new Error("The team's map names no work");
      }
      const brainId = await intakeIds.workflow(ids.team, smaller.id);
      // The Brain page shows the piece of work, as the onboarding holds a
      // drawing of it (GRA-1748).
      await drawingHeld({
        workflow: brainId,
        team: ids.team,
        name: smaller.name,
        drawing: {
          type: "workflowVersion",
          id: `onb-wfv-${unique().replaceAll("-", "")}`,
          workflowId: brainId,
          sourceId: "onb-src-0123456789abcdef0123456789abcdef",
          // Held as drawn, with nobody it rests on noted: how old what it
          // rests on is isn't known, whenever the test runs.
          date: "2025-10-20",
          state: "mapping",
          starts: "",
          steps: [],
          waits: [],
          differently: [],
          decides: "",
          own: "",
          ai: "",
          right: "",
          ask: "",
          next: "",
          term: null,
          differs: null,
          volumes: [],
          takes: null,
          wrong: null,
          open: [],
        },
      });
      const [admin, member] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
      ]);
      await expect(
        outcome(member.api.brain.askMorePeople(brainId))
      ).resolves.toBe("role.forbidden");
      const before = await admin.api.brain.work(brainId);
      const asked = await admin.api.brain.askMorePeople(brainId);
      await admin.api.brain.askMorePeople(brainId);
      const voices = await store.moreVoices();
      expect({
        before: [before.freshness, before.confidence, before.canAskMore],
        asked: [asked.freshness, asked.confidence, asked.moreAsked],
        wanted: voices.asked,
      }).toStrictEqual({
        // The onboarding holds it: its admins may ask.
        before: ["unknown", "heard", true],
        asked: ["unknown", "heard", true],
        wanted: [brainId],
      });

      // A newcomer whose title nobody else has, so no work is theirs alike.
      const newcomer = `new-${unique()}`;
      const roster = rosterOf(ids, ["lea", "max", "mia", "mo", "noor", "pim"]);
      await store.saveRoster(
        {
          ...roster,
          people: [
            ...roster.people,
            {
              id: newcomer,
              name: "Nina New",
              team: ids.team,
              email: "",
              title: "Planner",
              away: false,
            },
          ],
        },
        { type: "system" }
      );
      const after = await store.teamWorks(ids.team);
      const logged = await allEvents();
      const events = logged.filter(
        ({ action }) => action === "brain.work.more_voices_asked"
      );
      expect({
        askedAbout: after.find(({ asked: who }) => who.includes(newcomer))?.id,
        events: events.map(({ target, detail }) => ({ target, detail })),
      }).toStrictEqual({
        askedAbout: smaller.id,
        // The admin's ask is on record once, naming the piece of work alone:
        // asking again changed nothing, and the member's was refused.
        events: [{ target: { type: "brain", id: brainId }, detail: {} }],
      });
    });

    it("keeps and records nothing about a piece of work let go of while it was asked", async () => {
      const store = onboardingStore(env);
      const ids = await team(["lea", "max", "mia", "mo", "noor", "pim"]);
      await mapped(ids);
      const [work] = await store.teamWorks(ids.team);
      if (work === undefined) {
        throw new Error("The team's map names no work");
      }
      const brainId = await intakeIds.workflow(ids.team, work.id);

      const kept = await runInDurableObject(
        store,
        async (instance, { storage }) => {
          const logged = () =>
            storage.sql
              .exec(
                "SELECT count(*) AS count FROM events WHERE what = 'brain.work.more_voices_asked'"
              )
              .one().count;
          const before = logged();
          const asking = instance.askMoreVoices(brainId, { type: "system" });
          storage.sql.exec("DELETE FROM works WHERE id = ?", work.id);
          return {
            held: await asking,
            asked: storage.sql.exec("SELECT work FROM more_voices").toArray(),
            newlyLogged: logged() !== before,
          };
        }
      );

      expect(kept).toStrictEqual({
        held: false,
        asked: [],
        newlyLogged: false,
      });
    });
  }
);
