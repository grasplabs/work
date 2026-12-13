import {
  interviewDirectives,
  policy,
} from "@grasp-os/shared/content-security-policy";
import { z } from "zod";

import { routeOf } from "../client/routes.ts";
import { labLocation, originOf, stageOf } from "./settings.ts";
import type { Settings } from "./settings.ts";

const address = z.union([z.ipv4(), z.ipv6()]);
const turnstile = "https://challenges.cloudflare.com";

// Cloudflare sets both headers on cross-zone subrequests. A direct client
// must never be able to choose the address charged for registration.
// This trusts Workers on Grasp's own .com zone for IP accounting only.
// Turnstile, recipient cooldown, daily cap and session checks remain local.
export const researchRoute = (request: Request, env: Settings) => {
  const url = new URL(request.url);
  const { headers } = request;
  const stage = stageOf(env);
  const origin = originOf(env);
  const ip = headers.get("cf-connecting-ip");
  const local = env.LAB_ORIGIN !== undefined;
  if (url.origin !== (local ? origin : stage.upstream)) {
    return null;
  }
  const forwarded =
    !local &&
    headers.get("cf-worker") === "joingrasp.com" &&
    ip === "2a06:98c0:3600::103" &&
    headers.get("x-research-origin") === origin;
  if (forwarded) {
    url.host = stage.domain;
  }
  const legacy = !forwarded && !local;
  const api = url.pathname.startsWith("/api/");
  const page = !api && routeOf(url.pathname).page !== "missing";
  const privateLink = url.searchParams.has("i");
  // Remove direct .app access and the root-link rewrite in the first
  // release of 2028, after the last 365-day Lab invitations expire.
  // Keep the upstream host itself for the public proxy.
  // Never allow new registrations or expose the catalog through that host.
  if (
    legacy &&
    (url.pathname === "/api/enroll" ||
      url.pathname === "/api/catalog" ||
      (page && !privateLink))
  ) {
    return null;
  }
  const publicPage = page && !legacy && !privateLink;
  const directives = interviewDirectives(url.origin, labLocation);
  if (publicPage) {
    directives["script-src"] += ` ${turnstile}`;
    directives["frame-src"] = turnstile;
  }
  return {
    url,
    page,
    indexable: publicPage && env.STAGE === "production",
    ip: address.safeParse(forwarded ? headers.get("x-research-ip") : ip).data,
    csp: policy(directives),
  };
};
