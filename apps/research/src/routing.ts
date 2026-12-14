import {
  interviewDirectives,
  policy,
} from "@grasp-os/shared/content-security-policy";
import { clientDomain } from "@grasp-os/shared/names";
import { speechPath } from "@grasp-os/shared/voice";
import { z } from "zod";

import { inviteOf, routeOf } from "../client/routes.ts";
import { labLocation, originOf, stageOf } from "./settings.ts";
import type { Settings } from "./settings.ts";

const address = z.union([z.ipv4(), z.ipv6()]);
const turnstile = "https://challenges.cloudflare.com";

const participantPaths = new Set([
  "/api/session",
  "/api/interview",
  "/api/results",
  "/api/audio",
  speechPath,
]);

export const researchRoute = (request: Request, env: Settings) => {
  const url = new URL(request.url);
  const { pathname, search } = url;
  const legacy =
    env.LAB_ORIGIN === undefined &&
    url.origin === `https://interviews.${clientDomain(stageOf(env))}`;
  if (!legacy && url.origin !== originOf(env)) {
    return null;
  }

  const privateLink = inviteOf(pathname, search) !== null;
  const api = pathname.startsWith("/api/");
  const asset = pathname.startsWith("/assets/");
  const robots = pathname === "/robots.txt";
  const page = privateLink || routeOf(pathname).page !== "missing";
  // Issued links must keep their host-only session on the original host.
  if (legacy) {
    const issuedLink =
      privateLink &&
      (pathname === "/" || pathname === "/experiments/interview");
    if (!issuedLink && !robots && !participantPaths.has(pathname) && !asset) {
      return null;
    }
  } else if (!page && !api && !asset && !robots && pathname !== "/") {
    return null;
  }
  const publicPage = page && !privateLink && pathname !== "/";
  const directives = interviewDirectives(url.origin, labLocation);
  if (publicPage) {
    directives["script-src"] += ` ${turnstile}`;
    directives["frame-src"] = turnstile;
  }
  return {
    url,
    page,
    privateLink,
    ip: address.safeParse(request.headers.get("cf-connecting-ip")).data,
    csp: policy(directives),
  };
};
