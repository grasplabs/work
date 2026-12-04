/**
 * Someone's interview on the e2e stack (e2e/interview.e2e.ts and the
 * journeys): their link sent, signed in as the address it went to, where
 * it stands as Grasp's admin reads it, and Stephen's voice outside the
 * conversation refused, as a stack without one does. The conversation
 * itself is with Grasp's agent, which a journey plays in the browser
 * (e2e/interview-agent.ts).
 */
import type { Page, Route } from "@playwright/test";

import { adminCommand, adminSnapshot } from "./admin-steering.ts";
import { interviewLinkOf } from "./interview-link.ts";
import { apiOf, signInAs, signInTo } from "./people.ts";
import type { Person } from "./people.ts";

/** Today, as core's plan reads it (UTC). */
export const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * Where `person` stands, as Grasp's admin reads it: their link's standing
 * once core keeps an interview of theirs; undefined while it keeps none.
 */
export const personIn = async (person: string): Promise<string | undefined> => {
  const { interviews, links } = await adminSnapshot();
  if (!interviews.some((interview) => interview.person === person)) {
    return undefined;
  }
  return links.find((link) => link.person === person)?.state;
};

/** The address `person`'s link goes to on the list: the one they sign in with. */
export const addressOf = (person: string): string => `${person}@acme.test`;

/**
 * Gives `page` the session of `email` signed in with the company's sign-in,
 * as someone opening their link after signing in once (GRA-1790); the one
 * journey that signs in on the interview's own page does it there.
 */
export const signedInFor = async (page: Page, email: string): Promise<void> => {
  const cookie = await signInAs(email);
  await signInTo(page.context(), { userId: "", email, role: "user", cookie });
};

/** Someone in a team of their own, with their interview link out; their link's path. */
export const invited = async (
  staff: Person,
  person: string,
  name: string
): Promise<string> => {
  const { core, api } = apiOf(staff);
  try {
    await api.onboarding.confirmRoster({
      teams: [{ id: `team-${person}`, name: "Finance", lead: null }],
      people: [
        { id: person, name, team: `team-${person}`, email: addressOf(person) },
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
  return await interviewLinkOf(person);
};

/**
 * Refuses every line the page asks Stephen's voice to say outside the
 * conversation (the guide, his line as it starts), as a stack without a
 * voice does: each lights up without sound. Answers how many it refused.
 */
export const voiceless = async (page: Page): Promise<{ lines: number }> => {
  const refused = { lines: 0 };
  await page.route("**/api/speech", async (route: Route) => {
    refused.lines += 1;
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        code: "speech.unavailable",
        message: "Spoken answers aren't set up for your company yet.",
      }),
    });
  });
  return refused;
};
