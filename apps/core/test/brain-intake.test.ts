import type { Workspace } from "@grasp-os/shared/brain";
import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import { rosterSchema } from "@grasp-os/shared/onboarding";
import type { SessionApi } from "@grasp-os/shared/rpc";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { onboardingStore } from "../src/onboarding/store.ts";
import { namedIn } from "./brain-intakes.ts";
import { mockIdp } from "./idp.ts";
import {
  aloneInTheStore,
  answering,
  answeringWith,
  noRegionsOwed,
  onLink,
  runAlarmNow,
  noAlarmLeft,
} from "./interview-link.ts";
import {
  agree,
  eightTeam,
  fact,
  fiveToldReply,
  intake,
  kept,
  mapped,
  openLink,
  sevenTeam,
  sevenTold,
  ticketsReply,
  told,
} from "./onboarding-team.ts";
import {
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  staffPerson,
  unique,
} from "./sign-in.ts";

// What the onboarding learned, in the brain (GRA-367,
// src/onboarding/brain-intake.ts): once a piece of work is drawn, its
// team, one source for its interviews, the facts its people agreed to and
// the drawing reach the brain's records, which every member reads.
// The model provider is the outside system, faked behind connect. The
// ways it can fail, tried here:
//
// - A record pointing at a person: their id, their name, their own words
//   or quote, a source of their own, or the lead's facts, whose role alone
//   says who they are.
// - A small team in the brain before five of its people agreed (GRA-329:
//   as many as the interview's notice promises), its lead counted among
//   them though none of their facts reach it.
// - A drawing written over when the work is drawn again.
// - What a record rests on lost, so deleting an interview can't find it.
// - Someone else adding, or squatting on, the onboarding's own records.
// - A provider that is down or limiting calls: a team's intake tried again
//   every minute for as long as it lasts, or dropped after half an hour.
// - The store's alarm running again and again, half a second apart, while
//   a slow step (mail, the voice's cache) leaves it no time for model work
//   and the work it leaves stays due.
// - What someone said, approved or not, on their team's interviews'
//   source: it has no transcript, for members, admins and Grasp's staff
//   alike.

const idp = mockIdp();

/** Records only the onboarding adds. */
const theOnboardings: { what: string; record: BrainRecordInput }[] = [
  {
    what: "a workflow",
    record: {
      type: "workflow",
      id: "wf-1",
      name: "Tickets",
      teamId: "x",
      sourceId: "src-roster",
      status: "drawn",
    },
  },
  {
    what: "an onb- id",
    record: { type: "candidate", id: "onb-st-1", name: "Tickets" },
  },
];

/** What a member's brain shows of a team: its record, its source, its statements and its workflows. */
const shownOf = (brain: Workspace, teamId: string) => {
  const workflow = brain.workflows.find(({ teamId: of }) => of === teamId);
  const [drawing] = workflow?.drawings ?? [];
  const sources = brain.sources.filter(
    ({ teamIds }) => teamIds?.includes(teamId) === true
  );
  const [source] = sources;
  return {
    team: brain.teams.find(({ id }) => id === teamId)?.name,
    source:
      source === undefined
        ? null
        : {
            title: source.title,
            how: source.how,
            kind: source.kind,
            who: source.who ?? null,
          },
    // One source a team, never one a person.
    sources: sources.length,
    statements: brain.statements
      .filter(({ teamIds }) => teamIds.includes(teamId))
      .map(({ kind, text, sourceId }) => ({
        kind,
        text,
        source: sourceId === source?.id,
      })),
    workflow: {
      name: workflow?.name,
      local: workflow?.local,
      status: workflow?.status,
      steps: workflow?.baseline.steps.map(({ text }) => text),
      minutes: workflow?.baseline.steps[0]?.minutes,
      // No count of people, in it or in any of its numbers (GRA-1987).
      counted: JSON.stringify(drawing ?? {}).includes('"people"'),
      volumes: drawing?.volumes,
      takes: drawing?.takes,
      open: drawing?.open,
    },
    // The rota, drawn from the lead alone, stays out.
    rota: brain.workflows.some(({ name }) => name === "planning the rota"),
  };
};

/** The types of `records`, each once, in order. */
const typesOf = (records: readonly { type: string }[]): string[] =>
  [...new Set(records.map(({ type }) => type))].toSorted();

describe(
  "what the onboarding learned, in the brain",
  { timeout: 120_000 },
  () => {
    // The test draws and gives the brain each team itself, with a model
    // faked: the store's own alarm, which has none, would try first.
    beforeEach(aloneInTheStore);
    afterEach(noAlarmLeft);

    it("is the team, one source, its statements and the drawn workflow, read by every member, and no record names a person", async () => {
      const store = onboardingStore(env);
      // Seven tell their own work, as a team needs to have claims.
      const ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      await answering([fiveToldReply(ids)], async () => await store.drawNext());
      const { gave } = await intake(ids);
      const member = await signedInApi(idp, "user");
      const brain = await member.api.brain.read();
      const records = await kept(ids);
      const teamId = ids.team;
      expect({
        gave,
        ...shownOf(brain, teamId),
        named: namedIn(records, ids),
      }).toStrictEqual({
        gave: `brain:${ids.team}`,
        team: "Ops",
        source: {
          title: "Interviews with Ops",
          // Never how many were interviewed (GRA-1987).
          how: undefined,
          kind: "interview",
          who: null,
        },
        sources: 1,
        // What they said of Zendesk, put together.
        statements: [
          {
            kind: "tool",
            text: "Tickets come in through Zendesk.",
            source: true,
          },
        ],
        workflow: {
          name: "handling new tickets",
          local: "nieuwe tickets afhandelen",
          status: "drawn",
          // What they told, the step only Max told too, its name out.
          steps: [
            "Open the ticket.",
            "Ask someone when the customer number is missing.",
            "Send the answer.",
          ],
          // The median of the five's own normal minutes, never one of theirs
          // as a lowest or highest.
          minutes: { quickest: 4, normal: 4, longest: 4, basis: "estimated" },
          counted: false,
          // Each gave a count of their own: never shown.
          // Five gave their own counts: the middle of them, never one person's (no one's own).
          volumes: [
            { of: "me", per: "week", low: 32, high: 52, basis: "estimated" },
          ],
          takes: {
            unit: "minutes",
            quickest: 3,
            longest: 45,
            basis: "estimated",
          },
          // Written for the next interviews from what few said: never the brain's.
          open: [],
        },
        rota: false,
        named: { ids: [], names: [], words: false, lead: false },
      });
      // The interviews it learned from, counted by week, five or more a
      // week, on the week's Monday: never who gave them, or on which day.
      expect({
        mondays: brain.interviewWeeks.every(
          ({ week }) => new Date(`${week}T00:00:00Z`).getUTCDay() === 1
        ),
        fiveOrMore: brain.interviewWeeks.every(
          ({ interviews }) => interviews >= 5
        ),
        counted: brain.interviewWeeks.reduce(
          (sum, { interviews }) => sum + interviews,
          0
        ),
      }).toStrictEqual({ mondays: true, fiveOrMore: true, counted: 8 });
    });

    it("keeps only a drawing's newest checked version once it is drawn again, and knows whose interview each record rests on", async () => {
      const store = onboardingStore(env);
      // Seven tell their own work, as a team's drawings need.
      const ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      await answering([fiveToldReply(ids)], async () => await store.drawNext());
      await intake(ids);
      const before = await kept(ids);
      // Mia adds something and agrees again: tickets are drawn once more.
      await agree(
        ids.mia,
        [
          fact("i1", "system", "Tickets arrive in Zendesk."),
          fact(
            "i2",
            "wish",
            "Would like the customer number filled in for them."
          ),
          fact("i3", "step", "Closes the ticket once answered."),
        ],
        1
      );
      await answering(
        [fiveToldReply(ids, "Close the ticket.")],
        async () => await store.drawNext()
      );
      // Given again with nothing new, nothing is kept twice.
      const first = await intake(ids);
      const second = await intake(ids);
      const again = [first.gave, second.gave];
      const after = await kept(ids);
      const member = await signedInApi(idp, "user");
      const brain = await member.api.brain.read();
      const workflow = brain.workflows.find(
        ({ teamId }) => teamId === ids.team
      );
      const restsOn = async (person: string) => {
        const sent = await store.sentFor(person);
        return sent.map(({ type }) => type);
      };
      expect({
        again,
        // Nothing held before changed, or went, but the earlier drawing:
        // only the one checked now is the brain's (GRA-1084).
        unchanged: before
          .filter(({ type }) => type !== "workflowVersion")
          .every(({ id, body }) =>
            after.some((each) => each.id === id && each.body === body)
          ),
        earlier: before
          .filter(({ type }) => type === "workflowVersion")
          .some(({ id }) => after.some((each) => each.id === id)),
        added: after
          .filter(({ id }) => !before.some((each) => each.id === id))
          .map(({ type }) => type),
        drawings: workflow?.drawings?.map(({ steps }) => steps.at(-1)?.text),
        baseline: workflow?.baseline.steps.at(-1)?.text,
        rests: {
          max: await restsOn(ids.max),
          mia: await restsOn(ids.mia),
          // The lead named the work, and was the drawing's context; the
          // work rests on whom it was drawn from too.
          lea: await restsOn(ids.lea),
          noor: await restsOn(ids.noor),
        },
      }).toStrictEqual({
        again: [`brain:${ids.team}`, null],
        unchanged: true,
        earlier: false,
        added: ["workflowVersion"],
        drawings: ["Close the ticket."],
        baseline: "Close the ticket.",
        rests: {
          // The claim rests on the five who made it, the drawing on whom it
          // was drawn from.
          max: ["statement", "workflowVersion"],
          mia: ["statement", "workflowVersion"],
          // The lead was the drawing's context.
          lea: ["workflowVersion"],
          noor: ["statement", "workflowVersion"],
        },
      });
    });

    it("takes out a drawing the brain holds from before, with no note of whom it rests on, once the work is drawn and checked anew", async () => {
      const store = onboardingStore(env);
      // Seven tell their own work, as a team's drawings need.
      const ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      await answering([fiveToldReply(ids)], async () => await store.drawNext());
      await intake(ids);
      const first = await kept(ids);
      const earlier = first.filter(({ type }) => type === "workflowVersion");
      // As a drawing from before the checks: in the brain, its notes gone.
      await runInDurableObject(store, (_instance, state) => {
        for (const { id } of earlier) {
          state.storage.sql.exec("DELETE FROM brain_sent WHERE record = ?", id);
        }
      });
      await agree(
        ids.mia,
        [
          fact("i1", "system", "Tickets arrive in Zendesk."),
          fact("i3", "step", "Closes the ticket once answered."),
        ],
        1
      );
      await answering(
        [fiveToldReply(ids, "Close the ticket.")],
        async () => await store.drawNext()
      );
      await intake(ids);
      const member = await signedInApi(idp, "user");
      const brain = await member.api.brain.read();
      const workflow = brain.workflows.find(
        ({ teamId }) => teamId === ids.team
      );
      const after = await kept(ids);
      const now = after.filter(({ type }) => type === "workflowVersion");
      expect({
        earlier: earlier.length,
        still: now.some(({ id }) => earlier.some((each) => each.id === id)),
        drawings: workflow?.drawings?.map(({ steps }) => steps.at(-1)?.text),
      }).toStrictEqual({
        earlier: 1,
        still: false,
        drawings: ["Close the ticket."],
      });
    });

    it("counts a week's interviews only of people still taking part, and never moves a week a withdrawal took below five into another", async () => {
      const store = onboardingStore(env);
      // Eight tell their own work, and Lea leads: one of them and Lea
      // going still leaves others who tell, so the team's interviews show.
      const ids = await eightTeam();
      await mapped(ids);
      await sevenTold(ids);
      await agree(ids.ada, [fact("a1", "step", "Answers the chat.")]);
      // Six finished in the week of 5 October, the other three the week
      // after.
      const dated = async () => {
        await runInDurableObject(store, (_instance, state) => {
          state.storage.sql.exec(
            "UPDATE interview_states SET completed_at = CASE WHEN person IN (?, ?, ?) THEN '2026-10-13T09:00:00.000Z' ELSE '2026-10-06T09:00:00.000Z' END WHERE completed_at IS NOT NULL",
            ids.rik,
            ids.sam,
            ids.ada
          );
        });
      };
      await dated();
      const member = await signedInApi(idp, "user");
      const weeks = async () => {
        const brain = await member.api.brain.read();
        return brain.interviewWeeks;
      };
      const before = await weeks();
      // Withdrawn within the 7 days a link still takes it (DELETE_DAYS):
      // finished just now as they go, then back in their week.
      const withdrawn = async (person: string) => {
        await runInDurableObject(store, (_instance, state) => {
          state.storage.sql.exec(
            "UPDATE interview_states SET completed_at = ? WHERE person = ?",
            new Date().toISOString(),
            person
          );
        });
        await onLink({ action: "withdraw", ...(await openLink(person)) });
        await dated();
      };
      await withdrawn(ids.pim);
      const oneWithdrew = await weeks();
      await withdrawn(ids.lea);
      const twoWithdrew = await weeks();
      expect({ before, oneWithdrew, twoWithdrew }).toStrictEqual({
        before: [{ week: "2026-10-05", interviews: 6 }],
        oneWithdrew: [{ week: "2026-10-05", interviews: 5 }],
        // The four left of that week stay out, and never join the three of
        // the week after, where the seven they would make would tell how
        // many were left.
        twoWithdrew: [],
      });
    });

    it("tries a team's intake again while the provider is down as a map is: soon at first, then every six hours for two days, then not until the team agrees to something new", async () => {
      const store = onboardingStore(env);
      const ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      await answering([fiveToldReply(ids)], async () => await store.drawNext());
      const minuteMs = 60_000;
      const hourMs = 60 * minuteMs;
      /** Longer than a try takes here, whose failure the next wait counts from. */
      const triedWithinMs = minuteMs;
      // The waits between tries: a drawing's, then a map's longer tail.
      const waits = [
        minuteMs,
        5 * minuteMs,
        30 * minuteMs,
        ...Array.from({ length: 8 }, () => 6 * hourMs),
      ];
      const due = `brain:${ids.team}`;
      /**
       * Whether this team's intake is taken at `at`, every call refused as
       * a provider that is down refuses it. Teams earlier tests left come
       * due too as the clock moves on by days: each is taken in its turn,
       * as the alarm takes them, before this one's.
       */
      const intakeAt = async (at: number): Promise<boolean> => {
        const { result } = await answeringWith(
          () => ({ status: 503 }),
          async () => {
            for (let round = 0; round < 5; round += 1) {
              // oxlint-disable-next-line no-await-in-loop -- one team at a time, as the alarm takes them
              const took = await store.intakeNext(at);
              if (took === null || took === due) {
                return took;
              }
            }
            return null;
          }
        );
        return result === due;
      };
      let at = Date.now();
      const tried = [await intakeAt(at)];
      const early: boolean[] = [];
      for (const wait of waits) {
        // oxlint-disable-next-line no-await-in-loop -- one try after another
        early.push(await intakeAt(at + wait - 1));
        // The wait counts from when the try failed, a moment after it began.
        at += wait + triedWithinMs;
        // oxlint-disable-next-line no-await-in-loop -- one try after another
        tried.push(await intakeAt(at));
      }
      const givenUp = await intakeAt(at + 7 * 24 * hourMs);
      expect({ tried, early, givenUp }).toStrictEqual({
        tried: Array.from({ length: waits.length + 1 }, () => true),
        early: waits.map(() => false),
        givenUp: false,
      });
    });

    it("gives a team's intake up once every try was cut off with the alarm before it could fail, asking no model again", async () => {
      const store = onboardingStore(env);
      const ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      await answering([fiveToldReply(ids)], async () => await store.drawNext());
      const due = `brain:${ids.team}`;
      // What twelve tries cut off with the alarm (15 minutes) left: each
      // its claim, counted, and nothing more, as none got to fail.
      await runInDurableObject(store, (_instance, state) => {
        state.storage.sql.exec(
          "INSERT INTO draw_failures (item, tries, after) VALUES (?, 12, ?) ON CONFLICT (item) DO UPDATE SET tries = 12, after = excluded.after",
          due,
          new Date(Date.now() - 1).toISOString()
        );
      });
      const cutOff = await intake(ids);
      // Given up: not due again, though the model would answer now.
      const later = await intake(ids);
      expect({
        gave: cutOff.gave,
        asked: cutOff.requests.length,
        later: later.gave,
      }).toStrictEqual({ gave: due, asked: 0, later: null });
    });

    it("gives a team's intake afresh when its people agree to something new, though its last try was cut off with every try used", async () => {
      const store = onboardingStore(env);
      const ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      await answering([fiveToldReply(ids)], async () => await store.drawNext());
      // The twelfth try, cut off with the alarm a moment ago: its claim
      // stands for twenty minutes, every try counted.
      await runInDurableObject(store, (_instance, state) => {
        state.storage.sql.exec(
          "INSERT INTO draw_failures (item, tries, after) VALUES (?, 12, ?) ON CONFLICT (item) DO UPDATE SET tries = 12, after = excluded.after",
          `brain:${ids.team}`,
          new Date(Date.now() + 20 * 60_000).toISOString()
        );
      });
      // Mia adds something and agrees again: the work is drawn anew.
      await agree(
        ids.mia,
        [
          fact("i1", "system", "Tickets arrive in Zendesk."),
          fact("i3", "step", "Closes the ticket once answered."),
        ],
        1
      );
      await answering(
        [fiveToldReply(ids, "Close the ticket.")],
        async () => await store.drawNext()
      );
      const afresh = await intake(ids);
      expect({
        gave: afresh.gave,
        asked: afresh.requests.length > 0,
      }).toStrictEqual({ gave: `brain:${ids.team}`, asked: true });
    });

    it("sets its next alarm a minute on, never at once, when slow mail after a draw with nothing to draw left the rest of its model work", async () => {
      const ids = await sevenTeam();
      await mapped(ids);
      // The team's regions are owed, and nothing is drawn.
      const { armedIn, threw } = await runAlarmNow({ slow: "mail" });
      expect({
        threw,
        armedIn,
      }).toStrictEqual({ threw: false, armedIn: 60_000 });
    });

    it("sets its next alarm a minute on, never at once, when a slow step before its model work left all of it, though an intake and regions are owed", async () => {
      const store = onboardingStore(env);
      const ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      await answering([fiveToldReply(ids)], async () => await store.drawNext());
      const { armedIn, threw } = await runAlarmNow({ slow: "forget_lines" });
      expect({
        threw,
        armedIn,
      }).toStrictEqual({ threw: false, armedIn: 60_000 });
    });

    it("keeps its next alarm a minute on when an erasure asks whether voice lines wait meanwhile", async () => {
      const store = onboardingStore(env);
      const ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      await answering([fiveToldReply(ids)], async () => await store.drawNext());
      // Its next alarm a minute on: a slow step left its model work.
      await runAlarmNow({ slow: "forget_lines" });
      const key = `spoken-lines/0-${unique()}`;
      await runInDurableObject(store, (_instance, state) => {
        state.storage.sql.exec(
          "INSERT INTO forget_lines (key, queued) VALUES (?, NULL)",
          key
        );
      });
      // A person's formal erasure asks, as it does every minute while it
      // waits; on a clock that stands still, so how soon reads exactly.
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      let waiting: boolean;
      let after: number | null;
      try {
        waiting = await store.linesWaiting();
        after = await runInDurableObject(
          store,
          async (_instance, state) => await state.storage.getAlarm()
        );
      } finally {
        clock.mockRestore();
        await runInDurableObject(store, (_instance, state) => {
          state.storage.sql.exec("DELETE FROM forget_lines WHERE key = ?", key);
        });
      }
      expect({
        waiting,
        armedIn: after === null ? null : after - now,
      }).toStrictEqual({ waiting: true, armedIn: 60_000 });
    });

    it("has a successor set before it does any work, past the longest it may run, so one cut off is followed", async () => {
      const { meanwhileIn } = await runAlarmNow({ slow: "forget_lines" });
      // Sixteen minutes: past the fifteen Cloudflare lets an alarm run.
      expect(meanwhileIn).toBe(16 * 60_000);
    });

    it("goes on at once with the model work it left for time, once a draw did some", async () => {
      const ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      // A drawing is due: the alarm draws it, then its mail takes the time.
      const { result } = await answering(
        [fiveToldReply(ids)],
        async () => await runAlarmNow({ slow: "mail" })
      );
      // Its alarm, half a second on, doesn't outlive the test.
      await runInDurableObject(
        onboardingStore(env),
        async (_instance, state) => {
          await state.storage.deleteAlarm();
        }
      );
      expect({
        threw: result.threw,
        atOnce: result.armedIn !== null && result.armedIn <= 500,
      }).toStrictEqual({ threw: false, atOnce: true });
    });

    it("keeps a failing step's back-off: the voice's cache that can't be reached is tried a minute on", async () => {
      await noRegionsOwed();
      const store = onboardingStore(env);
      const key = `spoken-lines/0-${unique()}`;
      await runInDurableObject(store, (_instance, state) => {
        state.storage.sql.exec(
          "INSERT INTO forget_lines (key, queued) VALUES (?, NULL)",
          key
        );
      });
      const down = vi
        .spyOn(env.FILES, "delete")
        .mockRejectedValue(new Error("The cache can't be reached."));
      let ran: Awaited<ReturnType<typeof runAlarmNow>>;
      try {
        ran = await runAlarmNow();
      } finally {
        down.mockRestore();
        await store.forgetLinesNow();
      }
      expect(ran.armedIn).toBe(60_000);
    });

    it("asks no model for a team that can't show its results: nobody but its lead told it, switched off, or switched on again but waiting for the admin", async () => {
      const store = onboardingStore(env);
      const ids = await sevenTeam();
      await mapped(ids);
      /** The team's next intake, the model putting the five's claim together: what it asked of it, and what it noted. */
      const intakeNow = async () => {
        const { gave, requests } = await intake(ids);
        return {
          gave,
          asked: requests.length,
          noted: typesOf(await kept(ids)),
        };
      };
      /** Sam agrees to `facts`, and the work is drawn again: the team is due. */
      const samTold = async (facts: string[], version?: number) => {
        await agree(
          ids.sam,
          facts.map((text, at) => fact(`s${at}`, "step", text)),
          version
        );
        await answering(
          [ticketsReply(ids)],
          async () => await store.drawNext()
        );
      };
      // Only Lea told (she leads: not counted).
      const none = await intakeNow();
      // Six tell their work: the team's results may show, and its intake asks.
      await told(ids);
      await answering([ticketsReply(ids)], async () => await store.drawNext());
      const telling = await intakeNow();
      // Switched off, confirmed; then on again in a save not confirmed.
      const view = await store.view();
      const roster = view.roster ?? { teams: [], people: [] };
      const by = { type: "system" } as const;
      await store.saveRoster(
        {
          ...roster,
          teams: roster.teams.map((each) => ({ ...each, off: true })),
        },
        by
      );
      await samTold(["Answers the phone.", "Logs the call."]);
      const off = await intakeNow();
      await store.saveRoster(roster, by, { confirmed: false });
      await samTold(
        ["Answers the phone.", "Logs the call.", "Closes the call."],
        1
      );
      const waiting = await intakeNow();
      const due = `brain:${ids.team}`;
      expect({
        none,
        telling: { ...telling, asked: telling.asked > 0 },
        off,
        waiting,
      }).toStrictEqual({
        none: { gave: due, asked: 0, noted: [] },
        telling: {
          gave: due,
          asked: true,
          noted: ["statement", "workflow", "workflowVersion"],
        },
        off: { gave: due, asked: 0, noted: [] },
        waiting: { gave: due, asked: 0, noted: [] },
      });
    });

    it("shows a member a team's name, its interviews and their weeks only while its results may show: not while nobody but its lead told it, nor once it is switched off or waiting for the admin", async () => {
      const store = onboardingStore(env);
      const ids = await sevenTeam();
      await mapped(ids);
      const member = await signedInApi(idp, "user");
      const teamId = ids.team;
      const shown = async () => {
        const brain = await member.api.brain.read();
        return {
          team: brain.teams.some(({ id }) => id === teamId),
          interviews: brain.sources.some(
            ({ teamIds }) => teamIds?.includes(teamId) === true
          ),
          weeks: brain.interviewWeeks.reduce(
            (sum, { interviews }) => sum + interviews,
            0
          ),
        };
      };
      // Only Lea told, and the team's intake runs.
      await intake(ids);
      const none = await shown();
      // Six tell their own work.
      await told(ids);
      await answering([ticketsReply(ids)], async () => await store.drawNext());
      await intake(ids);
      const six = await shown();
      // The admin switches the team off, then on again in a save not
      // confirmed, then confirms it.
      const view = await store.view();
      const roster = view.roster ?? { teams: [], people: [] };
      const by = { type: "system" } as const;
      await store.saveRoster(
        {
          ...roster,
          teams: roster.teams.map((each) => ({ ...each, off: true })),
        },
        by
      );
      const off = await shown();
      await store.saveRoster(roster, by, { confirmed: false });
      const waiting = await shown();
      await store.saveRoster(roster, by);
      const confirmed = await shown();
      await intake(ids);
      const again = await shown();
      expect({ none, six, off, waiting, confirmed, again }).toStrictEqual({
        // The roster's team, as the admin confirmed it, without its
        // interviews.
        none: { team: true, interviews: false, weeks: 0 },
        // Lea and the six, in a week of seven.
        six: { team: true, interviews: true, weeks: 7 },
        off: { team: false, interviews: false, weeks: 0 },
        waiting: { team: false, interviews: false, weeks: 0 },
        // A member reads the interviews as what its claims cite: back
        // once its next intake notes them again.
        confirmed: { team: true, interviews: false, weeks: 7 },
        again: { team: true, interviews: true, weeks: 7 },
      });
    });

    it("gives its interviews' source no transcript and no statement, for members, admins and Grasp's staff alike, and nothing to anyone outside", async () => {
      const store = onboardingStore(env);
      // Seven tell their own work, as a team needs to have claims.
      const ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      // Rik also says something he doesn’t approve.
      await agree(
        ids.rik,
        [
          fact("r1", "step", "Checks the queue at noon."),
          {
            id: "r2",
            tag: "rule",
            text: "You said: Rik skips the queue for his friends.",
            record: "Rik skips the queue for his friends.",
          },
        ],
        1,
        [{ from: "person", text: "Honestly Lea never answers her mail." }]
      );
      await answering([ticketsReply(ids)], async () => await store.drawNext());
      await intake(ids);
      // Nick (GRA-529): members and admins see only what five or more
      // people said, put together. Nothing core holds is that yet, so the
      // source has no turns for anyone: only how many people it rests on.
      const member = await signedInApi(idp, "user");
      const admin = await signedInApi(idp, "admin");
      const { core: staffCore } = await openRpc(
        await signedIn(idp, "grasp-staff", staffPerson())
      );
      const staff = staffCore.authenticate();
      await staff.whoami();
      const { core: nobodyCore } = await openRpc();
      const teamId = ids.team;
      const records = await kept(ids);
      const said = [
        ...records.flatMap(({ type, body }) =>
          type === "statement"
            ? [z.object({ text: z.string() }).parse(JSON.parse(body)).text]
            : []
        ),
        "Lea never answers",
        "skips the queue",
      ];
      const shownTo = async (api: SessionApi) => {
        const brain = await api.brain.read();
        const source = brain.sources.find(
          ({ teamIds }) => teamIds?.includes(teamId) === true
        );
        const shown = JSON.stringify(source);
        return {
          listed: source === undefined ? null : { how: source.how },
          turns: source?.transcriptTurns,
          inListing: source?.transcript,
          statements: said.filter((words) => shown.includes(words)),
        };
      };
      const safe = {
        listed: { how: undefined },
        turns: undefined,
        inListing: undefined,
        statements: [],
      };
      expect({
        said: said.length > 2,
        // Grasp's staff read what an admin reads.
        staff: await shownTo(staff),
        admin: await shownTo(admin.api),
        member: await shownTo(member.api),
        nobody: await outcome(nobodyCore.authenticate().brain.read()),
      }).toStrictEqual({
        said: true,
        staff: safe,
        admin: safe,
        member: safe,
        nobody: "auth.unauthenticated",
      });
    });

    it.each(theOnboardings)(
      "is the onboarding's alone: an admin can't add $what",
      async ({ record }) => {
        const admin = await signedInApi(idp, "admin");
        const result = await outcome(admin.api.brain.addRecords([record]));
        expect(result).toBe("brain.record_invalid");
      }
    );

    it("is the onboarding's alone: an admin can't add a team record under a staff-list team's id", async () => {
      const admin = await signedInApi(idp, "admin");
      // The staff list names its team by its members' team's id (GRA-2055).
      await onboardingStore(env).saveRoster(
        rosterSchema.parse({
          teams: [{ id: "x", name: "Ops", lead: null }],
          people: [{ id: "p", name: "Pat", team: "x" }],
        }),
        { type: "system" }
      );
      const result = await outcome(
        admin.api.brain.addRecords([
          { type: "team", id: "x", name: "Ops", sourceId: "src-roster" },
        ])
      );
      expect(result).toBe("brain.record_invalid");
    });
  }
);
