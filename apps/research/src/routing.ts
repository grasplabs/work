import {
  interviewDirectives,
  policy,
} from "@grasp-os/shared/content-security-policy";
import { legacyInterviewHost } from "@grasp-os/shared/names";
import { speechPath } from "@grasp-os/shared/voice";
import { z } from "zod";

import { inviteOf, routeOf } from "../client/routes.ts";
import { labLocation, originOf, stageOf } from "./settings.ts";
import type { Settings } from "./settings.ts";

const address = z.union([z.ipv4(), z.ipv6()]);
const turnstile = "https://challenges.cloudflare.com";

/** What a claimed link's browser calls, the old host's links' too. */
export const participantPaths: ReadonlySet<string> = new Set([
  "/api/session",
  "/api/interview",
  "/api/results",
  "/api/audio",
  speechPath,
]);

/**
 * What a request to the lab is: on its site, or on its old host, which
 * serves only links mailed before the site and what their pages call
 * (issued links keep their host-only session there). Null for anything
 * either doesn't serve. `missing` is a path of the site with no page,
 * served the page with a 404.
 */
export const researchRoute = (request: Request, env: Settings) => {
  const url = new URL(request.url);
  const { pathname, search } = url;
  const legacy =
    env.LAB_ORIGIN === undefined &&
    url.origin === `https://${legacyInterviewHost(stageOf(env))}`;
  if (!legacy && url.origin !== originOf(env)) {
    return null;
  }
  const privateLink = inviteOf(pathname, search, legacy) !== null;
  const api = pathname.startsWith("/api/");
  const asset = pathname.startsWith("/assets/");
  const robots = pathname === "/robots.txt";
  if (
    legacy &&
    !privateLink &&
    !robots &&
    !asset &&
    !participantPaths.has(pathname)
  ) {
    return null;
  }
  const page = privateLink || routeOf(pathname).page !== "missing";
  const missing = !page && !api && !asset && !robots && pathname !== "/";
  const directives = interviewDirectives(url.origin, labLocation);
  // The 404 page links on to sign-up within the page, so it loads
  // Turnstile under its own policy as every other public page does.
  if (!legacy && !privateLink && (page || missing)) {
    directives["script-src"] += ` ${turnstile}`;
    directives["frame-src"] = turnstile;
  }
  return {
    url,
    legacy,
    page: page || missing,
    missing,
    privateLink,
    ip: address.safeParse(request.headers.get("cf-connecting-ip")).data,
    csp: policy(directives),
  };
};
