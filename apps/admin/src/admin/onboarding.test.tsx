// @vitest-environment happy-dom
import { adminSnapshotSchema } from "@grasp-os/shared/admin-snapshot";
import type { AdminSnapshot } from "@grasp-os/shared/admin-snapshot";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  emptyAdminSnapshot,
  readySnapshot,
} from "../../../deployer/test/snapshots.ts";
import { companies } from "../../test/app.tsx";

// An organization's onboarding (its steps, and its teams under
// Interviews), as the browser shows it from the snapshot its core answers,
// which the Worker passes through unchanged (test/client-admins.test.ts).

/**
 * A small bakery, nine days into its interviews: everything agreed and the
 * team told. Sales's lead talked and its links went out; Tom is talking
 * now, and Ann, away, gets none. Operations's lead opened their link and
 * hasn't talked, so the team waits; Logistics takes no part. 62% is known,
 * below the 80% it opens at.
 */
const bakery = (): AdminSnapshot =>
  adminSnapshotSchema.parse({
    ...emptyAdminSnapshot("Bakkerij Noord"),
    now: "2026-10-14T10:05:00Z",
    roster: {
      teams: [
        {
          id: "sales",
          name: "Sales",
          lead: "lisa",
          does: "Sells bread to shops",
          off: false,
        },
        { id: "ops", name: "Operations", lead: "otto", does: "", off: false },
        // An id of digits, as a list may have it.
        { id: "7", name: "Logistics", lead: null, off: true },
      ],
      people: [
        {
          id: "lisa",
          name: "Lisa de Vries",
          email: "lisa@bakkerij.test",
          team: "sales",
          title: "Head of Sales",
        },
        {
          id: "tom",
          name: "Tom Jansen",
          email: "tom@bakkerij.test",
          team: "sales",
          title: "Account manager",
        },
        { id: "ann", name: "Ann Bos", team: "sales", away: true },
        {
          id: "otto",
          name: "Otto Smit",
          email: "otto@bakkerij.test",
          team: "ops",
          title: "Head baker",
        },
        { id: "lars", name: "Lars Kok", team: "7" },
      ],
    },
    plan: { start: "2026-10-05", days: 14, at: "2026-10-05T07:00:00.000Z" },
    agreements: {
      processing: true,
      assessment: true,
      council: "none",
    },
    agreed: true,
    told: true,
    mapped: ["sales"],
    links: [
      {
        person: "lisa",
        sentAt: "2026-10-05T07:00:00.000Z",
        openedAt: "2026-10-05T07:30:00.000Z",
        remindedAt: null,
        deletedAt: null,
        failedMail: null,
        state: "completed",
      },
      {
        person: "tom",
        sentAt: "2026-10-06T07:00:00.000Z",
        openedAt: "2026-10-14T09:40:00.000Z",
        remindedAt: null,
        deletedAt: null,
        failedMail: null,
        state: "progress",
      },
      {
        person: "otto",
        sentAt: "2026-10-05T07:00:00.000Z",
        openedAt: "2026-10-06T08:00:00.000Z",
        remindedAt: null,
        deletedAt: null,
        failedMail: null,
        state: "opened",
      },
    ],
    interviews: [
      {
        person: "lisa",
        kind: "lead",
        startedAt: "2026-10-05T08:00:00.000Z",
        completedAt: "2026-10-05T08:40:00.000Z",
        updatedAt: "2026-10-05T08:40:00.000Z",
        agreed: true,
        phase: "readback",
        stoppedAt: null,
        minutes: 40,
        facts: 12,
        out: 2,
        confirmed: 12,
        shared: 0,
        rating: 5,
        feedback: null,
        typed: false,
        interviewer: "stephen",
      },
      {
        person: "tom",
        kind: "own",
        startedAt: "2026-10-14T09:45:00.000Z",
        completedAt: null,
        updatedAt: "2026-10-14T10:00:00.000Z",
        agreed: false,
        phase: "steps",
        stoppedAt: null,
        minutes: 15,
        facts: 3,
        out: 0,
        confirmed: 0,
        shared: 0,
        rating: null,
        feedback: null,
        typed: true,
        interviewer: "stephen",
      },
    ],
    kickoff: { at: "2026-09-24T10:00:00.000Z", known: 0.6 },
    gate: {
      open: false,
      closedSince: "2026-09-21T08:00:00.000Z",
      threshold: 80,
      known: 62,
      ready: false,
      over: false,
      openedAt: null,
    },
  });

/** The step titled `title` in a page's steps, as the link it opens by: its markup, or none. */
const stepOf = (html: string, title: string): string => {
  const page = new DOMParser().parseFromString(html, "text/html");
  const links = page.querySelectorAll('nav[aria-label="Onboarding steps"] a');
  const step = [...links].find((link) =>
    (link.textContent ?? "").startsWith(`${title}:`)
  );
  return step?.outerHTML ?? "";
};

/** How many steps of a page's steps are marked as the one open. */
const markedOf = (html: string): number =>
  new DOMParser()
    .parseFromString(html, "text/html")
    .querySelectorAll('nav[aria-label="Onboarding steps"] a[aria-current]')
    .length;

/** The row of the team named `name` in the interviews' table of teams: its markup, or none. */
const teamRowOf = (html: string, name: string): string => {
  const rows = new DOMParser()
    .parseFromString(html, "text/html")
    .querySelectorAll('table[aria-label="Teams"] tbody tr');
  const row = [...rows].find(
    (each) => each.querySelector("a")?.textContent === name
  );
  return row?.outerHTML ?? "";
};

describe("an organization's onboarding in the admin", () => {
  let shown = companies();
  beforeEach(() => {
    shown = companies();
  });
  /** A company answering `snapshot`: its page's path. */
  const liveClient = async (snapshot: AdminSnapshot): Promise<string> =>
    await Promise.resolve(shown.add(snapshot));
  /** The page at `path`, its markup as the browser shows it. */
  const page = async (path: string) => {
    const opened = await shown.open(path);
    return { html: opened.html() };
  };

  it("lists the steps, each saying where it stands, opens the one that is next here, and sends those another section shows there", async () => {
    const base = await liveClient(bakery());

    const { html } = await page(`${base}/steps`);

    expect({
      // Operations's lead hasn't talked, which Interviews shows: Grasp opens is next here.
      current: stepOf(html, "Grasp opens").includes('aria-current="page"'),
      // Only the open step is marked.
      marked: markedOf(html),
      statuses: [
        stepOf(html, "Agreed").includes(": Done"),
        stepOf(html, "Interviews").includes(": In progress"),
        stepOf(html, "Grasp opens").includes(": Upcoming"),
      ],
      // What was agreed is the Contract's; the leads and the interviews are Interviews'.
      elsewhere: [
        stepOf(html, "Agreed").includes(`href="${base}/details?tab=contract"`),
        stepOf(html, "Team leads").includes(`href="${base}/interviews/people"`),
        stepOf(html, "Interviews").includes(`href="${base}/interviews"`),
      ],
      // The others open themselves underneath.
      opensResearch: stepOf(html, "Research").includes(
        `href="${base}/steps?stage=research"`
      ),
      complete: html.includes("nothing is missing"),
    }).toStrictEqual({
      current: true,
      marked: 1,
      statuses: [true, true, true],
      elsewhere: [true, true, true],
      opensResearch: true,
      complete: false,
    });
  });

  it("leads with what needs Grasp in its steps, the most pressing first, each going where it is settled, and how many steps are done", async () => {
    const base = await liveClient(readySnapshot("Bakkerij Noord"));

    const { html } = await page(`${base}/steps`);
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const needs = [
      ...parsed.querySelectorAll('ul[aria-labelledby="steps-needs"] > li'),
    ]
      // The rules between rows are list items too.
      .filter((row) => row.querySelector("a") !== null)
      .map((row) => ({
        to: row.querySelector("a")?.getAttribute("href"),
        first: row.textContent?.includes("Top priority"),
        says: row.textContent ?? "",
      }));

    expect({
      needs: needs.map(({ to, first }) => ({ to, first })),
      go: needs[0]?.says.includes(
        "85% known, meeting the 80% opening threshold"
      ),
      done: /\d+ of \d+ steps done/u.exec(parsed.body.textContent ?? "")?.[0],
    }).toStrictEqual({
      // The go first, then the two agreements, settled under the Contract.
      needs: [
        { to: `${base}/steps?stage=open`, first: true },
        { to: `${base}/details?tab=contract`, first: false },
        { to: `${base}/details?tab=contract`, first: false },
      ],
      go: true,
      done: "1 of 7 steps done",
    });
  });

  it("opens the step a link names, with what staff can do there", async () => {
    const base = await liveClient(bakery());

    const opens = await page(`${base}/steps?stage=open`);
    const conversation = await page(`${base}/steps?stage=conversation`);
    const unknown = await page(`${base}/steps?stage=nothing`);

    expect({
      opens: {
        known: [
          "62%",
          "Opens at 80%",
          "Not ready yet: opens once knowledge passes 80%. Grasp staff can open it earlier if needed.",
          // Grasp's switches beside its go: the share, the go, the interviews.
          "Knowledge required to open",
          "Pause interviews",
          "Open Grasp",
        ].map((text) => opens.html.includes(text)),
        go: opens.html.includes("Open Grasp for"),
      },
      conversation: {
        current: stepOf(conversation.html, "First conversation").includes(
          'aria-current="page"'
        ),
        read: conversation.html.includes(
          "Stephen has read the transcript. Its contents stay in the organization’s Grasp."
        ),
      },
      // A step that isn't one opens where the steps open by themselves.
      unknown: stepOf(unknown.html, "Grasp opens").includes(
        'aria-current="page"'
      ),
    }).toStrictEqual({
      opens: { known: [true, true, true, true, true, true], go: false },
      conversation: { current: true, read: true },
      unknown: true,
    });
  });

  it("counts the interviews' days to the length the company's plan has, on its steps and its interviews alike", async () => {
    const snapshot = bakery();
    const plan = snapshot.plan ?? { start: "2026-10-05", days: 14 };
    const base = await liveClient({ ...snapshot, plan: { ...plan, days: 21 } });

    const steps = await page(`${base}/steps`);
    const interviews = await page(`${base}/interviews`);

    // Counted from 1 on the day they start, as core counts it.
    expect([
      steps.html.includes("Day 10 of 21"),
      interviews.html.includes("by day 10 of 21"),
    ]).toStrictEqual([true, true]);
  });

  it("says a team's links are out only once a colleague's link went out, not when its lead talked", async () => {
    const snapshot = bakery();
    // Lisa talked; Tom's link waits, for the team's work to be drawn.
    const base = await liveClient({
      ...snapshot,
      links: snapshot.links.map((link) =>
        link.person === "tom"
          ? { ...link, sentAt: null, openedAt: null, state: "waiting" }
          : link
      ),
      interviews: snapshot.interviews.filter(
        (interview) => interview.person !== "tom"
      ),
    });

    const sales = await page(`${base}/interviews?team=sales`);

    expect(
      ["No links out yet", "Links out since"].map((text) =>
        sales.html.includes(text)
      )
    ).toStrictEqual([true, false]);
  });

  it("says the interviews are paused while the company has paused them", async () => {
    const base = await liveClient({ ...bakery(), paused: true });

    const opens = await page(`${base}/steps?stage=open`);

    expect(opens.html).toContain(
      "Interviews are paused by the organization. Nobody can open or continue an interview until they resume."
    );
  });

  it("opens a company that has nothing yet on its first conversation, still to come", async () => {
    const base = await liveClient(emptyAdminSnapshot("Bakkerij Noord"));

    const { html } = await page(`${base}/steps`);
    const research = await page(`${base}/steps?stage=research`);

    expect({
      // Grasp brings the first conversation in: the first step here in its hands.
      current: stepOf(html, "First conversation").includes(
        'aria-current="page"'
      ),
      conversation: html.includes(
        "Once the transcript is added, Stephen will read it"
      ),
      research: [
        "Starts once Stephen has read the first conversation",
        "Company register",
        "Not checked yet",
      ].map((text) => research.html.includes(text)),
    }).toStrictEqual({
      current: true,
      conversation: true,
      research: [true, true, true],
    });
  });

  it("lists the company's teams where its interviews are, each with where it stands, opening the team, and short enough to need no search", async () => {
    const base = await liveClient(bakery());

    const { html } = await page(`${base}/interviews`);
    const sales = teamRowOf(html, "Sales");
    const operations = teamRowOf(html, "Operations");
    const logistics = teamRowOf(html, "Logistics");

    expect({
      standing: html.includes("Interview overview"),
      // Three teams are read whole: nothing to search or narrow them with.
      search: html.includes("Find a team or a person"),
      sales: [
        "Lisa de Vries",
        "1 of 2 talked",
        `href="${base}/interviews?team=sales"`,
      ].map((text) => sales.includes(text)),
      operations: ["Waits for Otto to talk first"].map((text) =>
        operations.includes(text)
      ),
      logistics: [
        "Does not take part",
        // Asked in from its row, while the interviews run.
        "Ask Logistics in",
      ].map((text) => logistics.includes(text)),
    }).toStrictEqual({
      standing: true,
      search: false,
      sales: [true, true, true],
      operations: [true],
      logistics: [true, true],
    });
  });

  it("opens one team whole: its lead, everyone in it with their titles and links, and its work still to be named", async () => {
    const base = await liveClient(bakery());

    const sales = await page(`${base}/interviews?team=sales`);
    const logistics = await page(`${base}/interviews?team=7`);
    const unknown = await page(`${base}/interviews?team=bakery`);

    expect({
      sales: [
        "Sales</h2>",
        "Takes part in the interviews",
        // Tom's link went out the day after Lisa talked.
        "Links out since 6 Oct 2026",
        "Head of Sales",
        "Account manager",
        "Talking now",
        "Ann Bos",
        "Away",
        "By name, for Grasp only.",
        "Its lead names the team’s work in their interview",
        `href="${base}/interviews"`,
      ].map((text) => sales.html.includes(text)),
      logistics: [
        "Does not take part in the interviews",
        "This team does not take part: nobody in it gets a link",
      ].map((text) => logistics.html.includes(text)),
      // A team the company doesn't have: all of them.
      unknown: teamRowOf(unknown.html, "Sales") !== "",
    }).toStrictEqual({
      sales: Array.from({ length: 11 }, () => true),
      logistics: [true, true],
      unknown: true,
    });
  });

  it("says nothing is on the list yet before the company shares it", async () => {
    const base = await liveClient(emptyAdminSnapshot("Bakkerij Noord"));

    const { html } = await page(`${base}/interviews`);

    expect({
      empty: html.includes(
        "Nobody is on the list yet. The company’s admin shares its staff list in their onboarding."
      ),
      teams: html.includes('aria-label="Teams"'),
    }).toStrictEqual({ empty: true, teams: false });
  });
});
