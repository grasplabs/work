import { interviewPagePath } from "@grasp-os/shared/page-paths";
import { expect } from "@playwright/test";

import { adminCommand, adminSnapshot } from "./admin-steering.ts";
import { test } from "./csp.ts";
import { playAgent, shortInterview } from "./interview-agent.ts";
import type { ShortInterview } from "./interview-agent.ts";
import {
  addressOf,
  personIn,
  signedInFor,
  throughTheGuide,
  today,
  voiceless,
} from "./interview-turns.ts";
import { apiOf, signInStaff } from "./people.ts";
import type { Person } from "./people.ts";
import { installReadingClock } from "./speech.ts";

// A team lead's interview, end to end (GRA-339): their link, the screens
// before it, the interview with Grasp's agent about the work of their
// whole team, its summary agreed to. The agent is played in the browser
// on the conversation's own socket (e2e/interview-agent.ts). A spoken
// conversation is joined over WebRTC, which no route can stand in for, so
// the lead types here: what the agent is told, what it writes down and
// agreeing to its summary are the same either way.
//
// Then the team's links open once its map is drawn from what the lead
// agreed to. The map is drawn by the careful model in core's alarm, which
// no browser route reaches and the local stack can't call. So here the
// team waits for it (Sam's link stays shut); that the drawing opens it is
// asserted in workerd, with the model provider stood in for (apps/core/test/
// team-map.test.ts, "is drawn once the lead agrees").

/** What the lead answers. */
const said = "I plan the rota for the team, every Friday.";

/** Lea leading Sales, with Sam in it, their lead's link out. */
const salesLedBy = async (staff: Person, run: string) => {
  const ids = { team: `sales-${run}`, lea: `lea-${run}`, sam: `sam-${run}` };
  const { core, api } = apiOf(staff);
  try {
    await api.onboarding.confirmRoster({
      teams: [{ id: ids.team, name: "Sales", lead: ids.lea }],
      people: [
        { id: ids.lea, name: "Lea", team: ids.team, email: addressOf(ids.lea) },
        { id: ids.sam, name: "Sam", team: ids.team, email: addressOf(ids.sam) },
      ],
    });
    await api.onboarding.savePlan({ start: today() });
    await adminCommand({
      type: "onboarding.agreements",
      payload: {
        agreements: { processing: true, assessment: true, council: "none" },
      },
    });
  } finally {
    core[Symbol.dispose]();
  }
  return ids;
};

/** Whose links are out, of `people`. */
const outOf = async (people: string[]): Promise<string[]> => {
  const { links } = await adminSnapshot();
  return people.filter((person) =>
    links.some((link) => link.person === person && link.sentAt !== null)
  );
};

test("a lead has their interview about their team, agrees to its summary, and their team waits for its map", async ({
  page,
  cspViolations,
}) => {
  const staff = await signInStaff();
  const run = crypto.randomUUID().slice(0, 8);
  const ids = await salesLedBy(staff, run);
  await voiceless(page);
  const told: { interview?: ShortInterview } = {};
  const played = await playAgent(page, async (agent) => {
    told.interview = await shortInterview(agent, {
      first: "Hi Lea, I'm Stephen. What does your team do every week?",
      facts: [
        {
          tag: "step",
          text: "You plan the rota every Friday.",
          record: "Plan the rota every Friday.",
          quote: "plan the rota for the team, every Friday",
        },
      ],
      summary:
        "Let me sum it up. Every Friday you plan the rota for the whole team, so everyone in Sales knows where they are the week after. That is the part of the team's work we talked about today. Is that right?",
    });
  });

  // The screens before it, signed in as Lea, the guide read through.
  await signedInFor(page, addressOf(ids.lea));
  await installReadingClock(page);
  await page.goto(interviewPagePath);
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Let’s begin" }).click();
  await page.getByRole("button", { name: "Type instead" }).click();
  // He asks about the team; the lead answers, and agrees to his summary.
  await throughTheGuide(page, {
    ready: page.getByRole("button", { name: "I’m ready" }),
    first: page
      .getByRole("complementary", { name: "Transcript" })
      .getByText("Hi Lea, I'm Stephen. What does your team do every week?"),
  });
  const answer = page.getByLabel("Your answer");
  await answer.fill(said);
  await answer.press("Enter");
  const summary = page.getByRole("region", {
    name: "Here’s what I wrote down",
  });
  await expect(summary).toContainText("you plan the rota");
  await page.getByRole("button", { name: "Looks good" }).click();
  await summary.getByRole("button", { name: "Skip" }).click();
  await expect(
    page.getByRole("heading", { name: "Thank you, Lea." })
  ).toBeVisible();

  // The team's map can't be drawn on the stack (above): Lea's interview
  // is kept as agreed, and Sam waits for the map.
  await expect.poll(async () => await personIn(ids.lea)).toBe("completed");
  expect({
    failed: played.failed,
    lead: told.interview?.context.includes(
      'This is an interview with a team lead about the work of their whole team.\nTheir name: "Lea"\nThe team they lead: "Sales"'
    ),
    answer: told.interview?.answer,
    noted: told.interview?.noted,
    yes: told.interview?.yes,
    out: await outOf([ids.lea, ids.sam]),
    csp: cspViolations,
  }).toStrictEqual({
    failed: [],
    lead: true,
    answer: said,
    noted: "Written down: [f1] step: You plan the rota every Friday.",
    yes: "Yes, that’s correct.",
    out: [ids.lea],
    csp: [],
  });
});
