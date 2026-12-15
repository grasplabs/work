import {
  interviewLabHost,
  legacyInterviewHost,
  stages,
} from "@grasp-os/shared/names";
import { z } from "zod";

// The site's addresses, as plain paths the Worker serves the page on: the
// sign-up at /interviews, an invitation's private page at /interviews/<id>
// (its token in the fragment, never sent to the server), and the pages
// about the research. The Worker serves the page where `routeOf` finds
// one or `inviteOf` finds an invitation, and elsewhere on the site with a
// 404, so it shows that nothing is there.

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
// at the root or the old experiment page, on the old host
// (@grasp-os/shared/names' `legacyInterviewHost`), which serves those
// alone, as long as their interviews are kept.
const issuedPaths: ReadonlySet<string> = new Set([
  "/",
  "/experiments/interview",
]);

/** Whether `origin` is a stage's old host. */
export const isLegacyOrigin = (origin: string): boolean =>
  stages.some((stage) => origin === `https://${legacyInterviewHost(stage)}`);

/** Whether a visit is a link mailed before /interviews/<id>. */
export const isIssuedLink = (pathname: string, search: string): boolean => {
  const id = new URLSearchParams(search).get("i");
  return issuedPaths.has(pathname) && id !== null && isInvitation(id);
};

/**
 * The invitation a visit opens: on the site, the id in its path; on the
 * old host, an issued link's `?i=`. Null for anything else.
 */
export const inviteOf = (
  pathname: string,
  search: string,
  legacy: boolean
): string | null => {
  if (legacy) {
    return isIssuedLink(pathname, search)
      ? new URLSearchParams(search).get("i")
      : null;
  }
  const route = routeOf(pathname);
  return route.page === "interview" ? route.id : null;
};

/**
 * Where to sign up for another interview. The old host takes no sign-ups:
 * a link there leads to its stage's own site, without the private link's
 * query or fragment.
 */
export const anotherInterview = (origin: string): string => {
  const stage = stages.find(
    (each) => origin === `https://${legacyInterviewHost(each)}`
  );
  return stage === undefined
    ? interviewPath
    : `https://${interviewLabHost(stage)}${interviewPath}`;
};
