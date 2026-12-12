import { staffOfToken } from "@grasp-os/shared/access-token";
import {
  policy,
  interviewDirectives,
} from "@grasp-os/shared/content-security-policy";
import { randomToken, sha256Hex } from "@grasp-os/shared/encoding";
import { strictTransportSecurity } from "@grasp-os/shared/http";
import {
  labCommandSchema,
  labInviteDays,
  labRetentionDays,
} from "@grasp-os/shared/interview-lab";
import type { LabService, LabResult } from "@grasp-os/shared/interview-lab";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import { boundedText } from "@grasp-os/shared/request-body";
import { speechPath, speechRequestMaxBytes } from "@grasp-os/shared/voice";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";

import { originOf, labLocation } from "./settings.ts";
import type { Settings } from "./settings.ts";
import type { InterviewLab } from "./store.ts";

export { InterviewLab } from "./store.ts";

interface LabEnv extends Settings {
  LAB: DurableObjectNamespace<InterviewLab>;
  ASSETS: Fetcher;
}

const study = (env: LabEnv) => {
  const lab =
    env.DURABLE_OBJECT_JURISDICTION === "none"
      ? env.LAB
      : env.LAB.jurisdiction("eu");
  return lab.getByName("research");
};

// Only the admin's service binding reaches this entrypoint. A forwarded
// token still needs the stage's own signature and pages audience, just as
// in the deployer. Never accept an email or a staff flag from the browser.
export class LabAdmin extends WorkerEntrypoint<LabEnv> implements LabService {
  async manage(accessToken: string, input: unknown): Promise<LabResult> {
    const staff = await staffOfToken(accessToken, this.env, ["pages"]);
    if (!staff) {
      return { type: "error", message: "Sign in again to open Interview Lab." };
    }
    const command = labCommandSchema.safeParse(input);
    if (!command.success) {
      return { type: "error", message: "Check the fields and try again." };
    }
    return await study(this.env).manage(staff.email, command.data);
  }
}

// The only browser credential after claiming a link is a host-only cookie.
// The URL's public id also accompanies each write so another tab can never
// direct a save to a different interview. Neither GET nor a link preview
// claims an invitation. No credentials in paths, referrers or API replies.
const cookieOf = (request: Request) =>
  /(?:^|;\s*)__Host-lab=(?<token>[\w-]{43})(?:;|$)/u.exec(
    request.headers.get("cookie") ?? ""
  )?.groups?.token;
const sessionCookie = (value: string, days: number) =>
  `__Host-lab=${value}; Path=/; Max-Age=${days * 86_400}; HttpOnly; Secure; SameSite=Lax`;
const sessionSchema = z.strictObject({
  token: z
    .string()
    .regex(/^[\w-]{43}$/u)
    .optional(),
});
const refusal = (status: number, code = "interview.closed") =>
  Response.json({ code }, { status });

const api = async (
  request: Request,
  env: LabEnv,
  url: URL
): Promise<Response> => {
  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== url.origin ||
    request.headers.get("content-type")?.split(";")[0]?.trim() !==
      "application/json"
  ) {
    return refusal(403);
  }
  const cookie = cookieOf(request);
  const id = z.uuid().safeParse(request.headers.get("x-interview-id"));
  if (cookie === undefined || !id.success) {
    return refusal(403);
  }
  const speech = url.pathname === speechPath;
  const body = await boundedText(
    request,
    speech ? speechRequestMaxBytes : 1_048_576
  );
  if (body === undefined) {
    return refusal(413, "interview.invalid");
  }
  const who = { id: id.data, session: await sha256Hex(cookie) };
  const lab = study(env);
  if (speech) {
    return await lab.speech(who, body);
  }
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return refusal(400, "interview.invalid");
  }
  if (url.pathname === "/api/session") {
    const input = sessionSchema.safeParse(data);
    if (!input.success) {
      return refusal(400, "interview.invalid");
    }
    const { token } = input.data;
    return Response.json(
      await lab.claim(who, token === undefined ? null : await sha256Hex(token)),
      { headers: { "set-cookie": sessionCookie(cookie, labRetentionDays) } }
    );
  }
  if (url.pathname !== "/api/interview") {
    return refusal(404);
  }
  return await lab.act(who, data);
};

const serve = async (request: Request, env: LabEnv, url: URL) => {
  if (url.origin !== originOf(env)) {
    return refusal(404);
  }
  if (url.pathname.startsWith("/api/")) {
    return await api(request, env, url);
  }
  if (!["GET", "HEAD"].includes(request.method)) {
    return refusal(405);
  }
  const asset = await env.ASSETS.fetch(request);
  const response = new Response(asset.body, asset);
  if (url.pathname === "/" && cookieOf(request) === undefined) {
    response.headers.set(
      "set-cookie",
      sessionCookie(randomToken(), labInviteDays)
    );
  }
  return response;
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const reply = await serve(request, env, url).catch((error: unknown) => {
      const code = interviewErrors.codeOf(error);
      return code ? refusal(403, code) : refusal(503, "internal.unexpected");
    });
    const answer = new Response(reply.body, reply);
    const { headers } = answer;
    headers.set("cache-control", "private, no-store");
    headers.set(
      "content-security-policy",
      policy(interviewDirectives(originOf(env), labLocation))
    );
    headers.set("cross-origin-opener-policy", "same-origin");
    if (url.protocol === "https:") {
      headers.set("strict-transport-security", strictTransportSecurity);
    }
    headers.set("referrer-policy", "no-referrer");
    headers.set("x-content-type-options", "nosniff");
    headers.set("x-robots-tag", "noindex, nofollow");
    headers.set(
      "permissions-policy",
      "camera=(), microphone=(self), geolocation=()"
    );
    return answer;
  },
} satisfies ExportedHandler<LabEnv>;
