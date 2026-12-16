import type { CatalogGroup } from "@grasp-os/shared/connect";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { Integration } from "./integrations.ts";

// What a person might ask Grasp of a connector, three questions each, as its page's hero offers them
// (connector-hero.tsx): each stands after the connector's name, which says where it is asked, and a
// press starts it in Grasp's chat. Grasp's own connectors have questions of their own, written for
// what they reach; every other connector, such as one made from a URL, has its kind's. Each is one plain request, the kind someone asks on a working day, never a feature list.

/** A connector's three questions. */
type Prompts = readonly [
  MessageDescriptor,
  MessageDescriptor,
  MessageDescriptor,
];

/** The questions of Grasp's own connectors, by their id. */
const own: Readonly<Record<string, Prompts>> = {
  microsoft: [
    msg`Go through my Outlook inbox and calendar for today: what needs a reply first, and which meetings I should prepare for`,
    msg`Find the latest documents on our main project in SharePoint and OneDrive, and sum up what changed and what is still open`,
    msg`Brief me on my next meeting: who is coming, what we last emailed about, and three questions to raise`,
  ],
  google: [
    msg`Look at my calendar for tomorrow and plan a realistic day, with focus blocks and the meetings to prepare first`,
    msg`Sort my unread Gmail by what needs me, and draft short replies to the three most urgent`,
    msg`Find the documents on our biggest project in Google Drive and write a one-page brief of where it stands`,
  ],
  linear: [
    msg`List the issues blocking this sprint, who owns each, and what would unblock them`,
    msg`Sum up what the team shipped this week, grouped by project, in a few lines each`,
    msg`Turn this customer feedback into clear issues, each with a title, a description and a priority`,
  ],
  notion: [
    msg`Sum up what changed in our workspace this week, and what deserves my attention`,
    msg`Find the decisions and open questions on our main project, with a link to each page`,
    msg`Draft a clear spec from my latest meeting notes: the goal, the scope and the open questions`,
  ],
  mdn: [
    msg`Which browsers support CSS container queries, and since which version?`,
    msg`Explain how to cancel a fetch request, with a short example`,
    msg`Compare the ways to store data in the browser, and say when to use each`,
  ],
  "microsoft-learn": [
    msg`How do I turn on multi-factor authentication for everyone in Microsoft 365? List the steps`,
    msg`Find the official code sample for reading a file from SharePoint`,
    msg`Compare the ways to host a web app on Azure, and say when to use each`,
  ],
  sentry: [
    msg`Show the top errors in production from the last 24 hours, grouped by how many people they reach`,
    msg`Find what caused the latest spike of errors, and which release brought it in`,
    msg`Write a short health report on our latest release: new errors, regressions and what to fix first`,
  ],
  canva: [
    msg`Find on-brand presentation templates for a client pitch, and say which suits us best`,
    msg`Go through our recent campaign designs and point out what doesn't follow our brand`,
    msg`Prepare three variations of our pitch's title slide, each in a different tone`,
  ],
  hubspot: [
    msg`Which deals have stalled, and which need a follow-up this week?`,
    msg`Brief me before my next customer call: their deals, recent emails and open tickets`,
    msg`Sum up how the pipeline moved this month: what was won, lost and moved forward`,
  ],
};

/** The questions of each kind of connector, for one with none of its own. */
const ofKind: Readonly<Record<CatalogGroup, Prompts>> = {
  "Email and calendar": [
    msg`Go through my messages and calendar for today: what needs a reply first, and which meetings I should prepare for`,
    msg`Find a free hour for a meeting with my team this week, avoiding my focus time`,
    msg`Sum up the important threads from the past week that I haven't answered yet`,
  ],
  "Files and documents": [
    msg`Find the latest documents on our main project and sum up what changed`,
    msg`Write a one-page brief on our biggest customer from the documents we keep on them`,
    msg`List the documents nobody touched in a year that might be out of date`,
  ],
  Chat: [
    msg`Sum up what I missed today, with the questions waiting for me`,
    msg`Find what the team decided about our launch date, and who decided it`,
    msg`Draft a short update for my team on this week's progress`,
  ],
  CRM: [
    msg`Which deals have stalled, and which need a follow-up this week?`,
    msg`Brief me before my next customer call: their deals, recent contact and anything open`,
    msg`Sum up how the pipeline moved this month: what was won, lost and moved forward`,
  ],
  "Finance and accounting": [
    msg`Which invoices are overdue, and by how much in all?`,
    msg`Sum up this month's spending by category, against last month`,
    msg`Draft a short cash update for the leadership team`,
  ],
  HR: [
    msg`Who joins or leaves the company in the next month?`,
    msg`Sum up the time off planned for my team over the next weeks`,
    msg`Draft an onboarding checklist for our next new hire`,
  ],
  Signing: [
    msg`Which documents are still waiting for a signature, and from whom?`,
    msg`List the contracts signed this month, with their parties and dates`,
    msg`Draft a friendly reminder for everyone who hasn't signed yet`,
  ],
  Marketing: [
    msg`Sum up how our campaigns did this month, the best and the worst`,
    msg`Find the audience that responds best, and suggest what to send them next`,
    msg`Draft three subject lines for our next campaign, each in a different tone`,
  ],
  Support: [
    msg`Which tickets have waited longest for an answer, and why?`,
    msg`Sum up what customers asked about most this week`,
    msg`Draft a clear help center answer to the question customers ask most`,
  ],
  "Projects and tasks": [
    msg`What is overdue or blocked, and who owns each?`,
    msg`Sum up what the team finished this week, grouped by project`,
    msg`Turn my meeting notes into tasks, each with an owner and a date`,
  ],
  "Forms and surveys": [
    msg`Sum up the answers to our latest survey, with the three strongest themes`,
    msg`Find the answers that point to a problem we should fix soon`,
    msg`Draft a short feedback form for customers after their first month`,
  ],
  "Data and analytics": [
    msg`What changed most in our numbers this week, and why might that be?`,
    msg`Build a short weekly summary of our key metrics`,
    msg`Find where people drop off most, and suggest one thing to try`,
  ],
  AI: [
    msg`Draft a first version of this week's customer newsletter`,
    msg`Give me three different takes on our product's one-line pitch`,
    msg`Sum up the latest documents on our main project`,
  ],
  Commerce: [
    msg`Sum up this week's orders: the best sellers and what is running low`,
    msg`Which customers haven't ordered in three months?`,
    msg`Find the orders that are late or were returned, and why`,
  ],
  "Design and media": [
    msg`Find our latest designs and sum up what is ready for review`,
    msg`Go through our recent designs and point out what doesn't follow our brand`,
    msg`Prepare three variations of our next social post, each in a different tone`,
  ],
  "Developer tools": [
    msg`What changed this week, and what is waiting for a review?`,
    msg`Find the open issues that block our next release`,
    msg`Write short release notes from this week's work`,
  ],
  Other: [
    msg`Sum up what is new this week, and what needs my attention`,
    msg`Find what it holds on our biggest customer, and brief me on it`,
    msg`Draft a short update for my team from what changed this week`,
  ],
};

/**
 * The three questions a connector's page offers: its own, by its id, else its kind's.
 */
export const promptsOf = (
  integration: Pick<Integration, "id" | "group">
): Prompts =>
  Object.hasOwn(own, integration.id)
    ? (own[integration.id] ?? ofKind[integration.group])
    : ofKind[integration.group];
