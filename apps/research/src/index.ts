import { staffOfToken } from "@grasp-os/shared/access-token";
import { randomToken, sha256Hex } from "@grasp-os/shared/encoding";
import { strictTransportSecurity } from "@grasp-os/shared/http";
import {
  labCommandSchema,
  labInviteDays,
  publicEnrollmentSchema,
} from "@grasp-os/shared/interview-lab";
import type { LabService, LabResult } from "@grasp-os/shared/interview-lab";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import { boundedText } from "@grasp-os/shared/request-body";
import { speechPath, speechRequestMaxBytes } from "@grasp-os/shared/voice";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";

import { interviewPath } from "../client/routes.ts";
import { readUpload } from "./audio.ts";
import { researchRoute } from "./routing.ts";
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
      return {
        type: "error",
        message: "Sign in again to open Grasp Research.",
      };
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
// A claimed link's cookie lasts as long as its interview, renewed on every
// visit. Browsers cap a cookie's lifetime at 400 days (RFC 6265bis).
const sessionCookie = (value: string, seconds: number) =>
  `__Host-lab=${value}; Path=/; Max-Age=${Math.max(0, Math.min(400 * 86_400, Math.ceil(seconds)))}; HttpOnly; Secure; SameSite=Lax`;
const sessionSchema = z.strictObject({
  token: z
    .string()
    .regex(/^[\w-]{43}$/u)
    .optional(),
});
const refusal = (status: number, code = "interview.closed") =>
  Response.json({ code }, { status });

const participantApi = async (
  request: Request,
  lab: ReturnType<typeof study>,
  url: URL
) => {
  const cookie = cookieOf(request);
  const id = z.uuid().safeParse(request.headers.get("x-interview-id"));
  if (cookie === undefined || !id.success) {
    return refusal(403);
  }
  const who = { id: id.data, session: await sha256Hex(cookie) };
  if (url.pathname === "/api/audio") {
    const upload = await readUpload(request);
    const status =
      typeof upload === "number" ? upload : await lab.upload(who, upload);
    return status === 204
      ? new Response(null, { status })
      : refusal(status, "interview.invalid");
  }
  const speech = url.pathname === speechPath;
  const body = await boundedText(
    request,
    speech ? speechRequestMaxBytes : 1_048_576
  );
  if (body === undefined) {
    return refusal(413, "interview.invalid");
  }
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
    const claimed = await lab.claim(
      who,
      token === undefined ? null : await sha256Hex(token)
    );
    return Response.json(claimed, {
      headers: {
        "set-cookie": sessionCookie(
          cookie,
          (claimed.expiresAt - Date.now()) / 1000
        ),
      },
    });
  }
  if (url.pathname === "/api/results") {
    if (!z.strictObject({}).safeParse(data).success) {
      return refusal(400, "interview.invalid");
    }
    const assessment = await lab.results(who);
    return assessment ? Response.json(assessment) : refusal(409);
  }
  if (url.pathname !== "/api/interview") {
    return refusal(404);
  }
  return Response.json(await lab.act(who, data));
};

const api = async (
  request: Request,
  env: LabEnv,
  url: URL,
  ip: string | undefined
): Promise<Response> => {
  const lab = study(env);
  if (url.pathname === "/api/catalog" && request.method === "GET") {
    return Response.json(await lab.catalog());
  }
  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== url.origin ||
    request.headers.get("content-type")?.split(";")[0]?.trim() !==
      (url.pathname === "/api/audio" ? "audio/wav" : "application/json")
  ) {
    return refusal(403);
  }
  if (url.pathname === "/api/enroll") {
    if (ip === undefined) {
      return refusal(403);
    }
    const body = await boundedText(request, 16_384);
    let input: unknown;
    try {
      input = JSON.parse(body ?? "");
    } catch {
      return refusal(400, "interview.invalid");
    }
    const enrollment = publicEnrollmentSchema.safeParse(input);
    if (!enrollment.success) {
      return refusal(400, "interview.invalid");
    }
    const status = await lab.enroll(enrollment.data, ip);
    return status === 202
      ? Response.json({ ok: true }, { status })
      : refusal(status);
  }
  return await participantApi(request, lab, url);
};

const serve = async (
  request: Request,
  env: LabEnv,
  route: ReturnType<typeof researchRoute>
) => {
  if (!route) {
    return refusal(404);
  }
  const { url, page, ip } = route;
  if (url.pathname.startsWith("/api/")) {
    return await api(request, env, url, ip);
  }
  if (!["GET", "HEAD"].includes(request.method)) {
    return refusal(405);
  }
  if (url.pathname === "/robots.txt") {
    return new Response("User-agent: *\nDisallow: /\n", {
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  if (url.pathname === "/" && !route.privateLink) {
    return Response.redirect(new URL(interviewPath, url).href, 302);
  }
  const asset = await env.ASSETS.fetch(
    page
      ? new Request(new URL("/", request.url), { method: request.method })
      : request
  );
  const response = new Response(asset.body, asset);
  if (route.privateLink && cookieOf(request) === undefined) {
    response.headers.set(
      "set-cookie",
      sessionCookie(randomToken(), labInviteDays * 86_400)
    );
  }
  return response;
};

export default {
  async fetch(request, env) {
    const route = researchRoute(request, env);
    const reply = await serve(request, env, route).catch((error: unknown) => {
      const code = interviewErrors.codeOf(error);
      return code ? refusal(403, code) : refusal(503, "internal.unexpected");
    });
    const answer = new Response(reply.body, reply);
    const { headers } = answer;
    headers.set("cache-control", "private, no-store");
    headers.set(
      "content-security-policy",
      route?.csp ?? "default-src 'none'; frame-ancestors 'none'"
    );
    headers.set("cross-origin-opener-policy", "same-origin");
    if (request.url.startsWith("https:")) {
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
