import { clientDomain, interviewLabHost, stages } from "@grasp-os/shared/names";
import { z } from "zod";

// The site's addresses, as plain paths the Worker serves the page on: the
// sign-up at /interviews, an invitation's private page at /interviews/<id>
// (its token in the fragment, never sent to the server), and the pages
// about the research. The Worker serves a page only where `routeOf` finds
// one or `inviteOf` finds an invitation.

export const interviewPath = "/interviews";

export const infoPages = ["methodology", "privacy"] as const;
export type InfoPage = (typeof infoPages)[number];

export type Route =
  | { page: "interviews" }
  | { page: "interview"; id: string }
  | { page: "info"; name: InfoPage }
  | { page: "missing" };

const invitation = z.uuid();
const isInvitation = (id: string) => invitation.safeParse(id).success;

const isInfo = (name: string): name is InfoPage =>
  infoPages.some((page) => page === name);

export const routeOf = (pathname: string): Route => {
  const parts = pathname.split("/").filter((part) => part !== "");
  const [first = "", id = ""] = parts;
  if (parts.length === 1 && isInfo(first)) {
    return { page: "info", name: first };
  }
  if (first !== interviewPath.slice(1)) {
    return { page: "missing" };
  }
  if (parts.length === 1) {
    return { page: "interviews" };
  }
  if (parts.length === 2 && isInvitation(id)) {
    return { page: "interview", id };
  }
  return { page: "missing" };
};

// Links mailed before /interviews/<id> carried the invitation as `?i=<id>`
// at the root or the old experiment page, on the old host. Remove with the
// old host in the first release of 2028, after the last 365-day
// invitations expire (@grasp-os/shared/names' platformRoutes).
const issuedPaths: ReadonlySet<string> = new Set([
  "/",
  "/experiments/interview",
]);

/** The invitation a visit opens: the id in its path, or in an issued link's `?i=`. Null for anything else. */
export const inviteOf = (pathname: string, search: string): string | null => {
  const route = routeOf(pathname);
  if (route.page === "interview") {
    return route.id;
  }
  const id = new URLSearchParams(search).get("i");
  return issuedPaths.has(pathname) && id !== null && isInvitation(id)
    ? id
    : null;
};

/**
 * Where to sign up for another interview. An issued link stays on the old
 * host, which takes no sign-ups: that one leads to its stage's own site,
 * without the private link's query or fragment.
 */
export const anotherInterview = (origin: string): string => {
  const stage = stages.find(
    (each) => origin === `https://interviews.${clientDomain(each)}`
  );
  return stage === undefined
    ? interviewPath
    : `https://${interviewLabHost(stage)}${interviewPath}`;
};
