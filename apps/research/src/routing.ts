import {
  interviewDirectives,
  policy,
} from "@grasp-os/shared/content-security-policy";
import { z } from "zod";

import { inviteOf, routeOf } from "../client/routes.ts";
import { labLocation, originOf } from "./settings.ts";
import type { Settings } from "./settings.ts";

const address = z.union([z.ipv4(), z.ipv6()]);
const turnstile = "https://challenges.cloudflare.com";

/**
 * What a request to the lab's site is, or null for another origin.
 * `missing` is a path of the site with no page, served the page with a
 * 404.
 */
export const researchRoute = (request: Request, env: Settings) => {
  const url = new URL(request.url);
  const { pathname } = url;
  if (url.origin !== originOf(env)) {
    return null;
  }
  const privateLink = inviteOf(pathname) !== null;
  const api = pathname.startsWith("/api/");
  const asset = pathname.startsWith("/assets/");
  const robots = pathname === "/robots.txt";
  const page = privateLink || routeOf(pathname).page !== "missing";
  const missing = !page && !api && !asset && !robots && pathname !== "/";
  const directives = interviewDirectives(url.origin, labLocation);
  // The 404 page links on to sign-up within the page, so it loads
  // Turnstile under its own policy as every other public page does.
  if (!privateLink && (page || missing)) {
    directives["script-src"] += ` ${turnstile}`;
    directives["frame-src"] = turnstile;
  }
  return {
    url,
    page: page || missing,
    missing,
    privateLink,
    ip: address.safeParse(request.headers.get("cf-connecting-ip")).data,
    csp: policy(directives),
  };
};
