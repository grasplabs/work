import { staffOfToken } from "@grasp-os/shared/access-token";
import { randomToken, sha256Hex } from "@grasp-os/shared/encoding";
import { requestErrors } from "@grasp-os/shared/errors";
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
import { readSecret } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { labSpeech, speechLineOf } from "./speech.ts";
import type { InterviewLab, Participant } from "./store.ts";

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

interface Call {
  request: Request;
  env: LabEnv;
  lab: ReturnType<typeof study>;
  ip: string | undefined;
}

/** A JSON body no larger than `limit`: 413 past it, 400 if not JSON. */
const jsonOf = async (request: Request, limit: number) => {
  const body = await boundedText(request.body, limit);
  if (body === undefined) {
    return refusal(413, "interview.invalid");
  }
  try {
    const data: unknown = JSON.parse(body);
    return { data };
  } catch {
    return refusal(400, "interview.invalid");
  }
};

/**
 * A call only a claimed link's browser may make: its session cookie and
 * the interview's id it names, as the lab checks them.
 */
const forParticipant =
  (handler: (call: Call, who: Participant) => Promise<Response>) =>
  async (call: Call) => {
    const cookie = cookieOf(call.request);
    const id = z.uuid().safeParse(call.request.headers.get("x-interview-id"));
    return cookie === undefined || !id.success
      ? refusal(403)
      : await handler(call, {
          id: id.data,
          session: await sha256Hex(cookie),
        });
  };

const session = async ({ request, lab }: Call, who: Participant) => {
  const json = await jsonOf(request, 1_048_576);
  if (json instanceof Response) {
    return json;
  }
  const input = sessionSchema.safeParse(json.data);
  if (!input.success) {
    return refusal(400, "interview.invalid");
  }
  const { token } = input.data;
  const { session: claimed, cookieUntil } = await lab.claim(
    who,
    token === undefined ? null : await sha256Hex(token)
  );
  const cookie = cookieOf(request) ?? "";
  return Response.json(claimed, {
    headers: {
      "set-cookie": sessionCookie(cookie, (cookieUntil - Date.now()) / 1000),
    },
  });
};

const results = async ({ request, lab }: Call, who: Participant) => {
  const json = await jsonOf(request, 1_048_576);
  if (json instanceof Response) {
    return json;
  }
  if (!z.strictObject({}).safeParse(json.data).success) {
    return refusal(400, "interview.invalid");
  }
  const assessment = await lab.results(who);
  return assessment ? Response.json(assessment) : refusal(409);
};

const interview = async ({ request, lab }: Call, who: Participant) => {
  const json = await jsonOf(request, 1_048_576);
  return json instanceof Response
    ? json
    : Response.json(await lab.act(who, json.data));
};

const audio = async ({ request, lab }: Call, who: Participant) => {
  const upload = await readUpload(request);
  const status =
    typeof upload === "number" ? upload : await lab.upload(who, upload);
  return status === 204
    ? new Response(null, { status })
    : refusal(status, "interview.invalid");
};

// The interview's guide: the lab charges the participant's budget, then
// the voice provider says the line, cancelled with the request.
const speech = async ({ request, env, lab }: Call, who: Participant) => {
  const body = await boundedText(request.body, speechRequestMaxBytes);
  if (body === undefined) {
    return refusal(413, "interview.invalid");
  }
  // Refuse a malformed line before it costs the participant's budget.
  const line = speechLineOf(body);
  if (!line) {
    return refusal(400, "interview.invalid");
  }
  const charged = await lab.chargeSpeech(who, line.text.length);
  return charged === 204
    ? await labSpeech(
        line,
        await readSecret(env.LAB_ELEVENLABS_KEY),
        request.signal
      )
    : new Response(null, { status: charged });
};

const enroll = async ({ request, lab, ip }: Call) => {
  if (ip === undefined) {
    return refusal(403);
  }
  const json = await jsonOf(request, 16_384);
  if (json instanceof Response) {
    return json;
  }
  const enrollment = publicEnrollmentSchema.safeParse(json.data);
  if (!enrollment.success) {
    return refusal(400, "interview.invalid");
  }
  const status = await lab.enroll(enrollment.data, ip);
  return status === 202
    ? Response.json({ ok: true }, { status })
    : refusal(status);
};

interface ApiRoute {
  method: "GET" | "POST";
  /** The body's media type: a POST is refused without it. */
  type?: string;
  run: (call: Call) => Promise<Response>;
}

/**
 * Every API route, by path. Anything else is a 404, before its body is
 * read. A POST must come from the site's own pages with its media type.
 */
const apiRoutes: ReadonlyMap<string, ApiRoute> = new Map<string, ApiRoute>([
  [
    "/api/catalog",
    {
      method: "GET",
      run: async ({ lab }) => Response.json(await lab.catalog()),
    },
  ],
  [
    "/api/enroll",
    {
      method: "POST",
      type: "application/json",
      run: enroll,
    },
  ],
  [
    "/api/session",
    {
      method: "POST",
      type: "application/json",
      run: forParticipant(session),
    },
  ],
  [
    "/api/interview",
    {
      method: "POST",
      type: "application/json",
      run: forParticipant(interview),
    },
  ],
  [
    "/api/results",
    {
      method: "POST",
      type: "application/json",
      run: forParticipant(results),
    },
  ],
  [
    "/api/audio",
    { method: "POST", type: "audio/wav", run: forParticipant(audio) },
  ],
  [
    speechPath,
    {
      method: "POST",
      type: "application/json",
      run: forParticipant(speech),
    },
  ],
]);

const api = async (
  request: Request,
  env: LabEnv,
  url: URL,
  ip: string | undefined
): Promise<Response> => {
  const route = apiRoutes.get(url.pathname);
  if (!route) {
    return refusal(404);
  }
  if (request.method !== route.method) {
    return refusal(405);
  }
  if (
    route.method === "POST" &&
    (request.headers.get("origin") !== url.origin ||
      request.headers.get("content-type")?.split(";")[0]?.trim() !== route.type)
  ) {
    return refusal(403);
  }
  return await route.run({ request, env, lab: study(env), ip });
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
  if (url.pathname === "/") {
    return Response.redirect(new URL(interviewPath, url).href, 302);
  }
  const asset = await env.ASSETS.fetch(
    page
      ? new Request(new URL("/", request.url), { method: request.method })
      : request
  );
  // A path with no page gets the page all the same, which shows that
  // nothing is there, with a 404 to say so.
  const response = new Response(
    asset.body,
    route.missing && asset.ok ? { status: 404, headers: asset.headers } : asset
  );
  if (route.privateLink && cookieOf(request) === undefined) {
    response.headers.set(
      "set-cookie",
      sessionCookie(randomToken(), labInviteDays * 86_400)
    );
  }
  return response;
};

// Assets are named by their content's hash: one never changes.
const immutable = "public, max-age=31536000, immutable";

export default {
  async fetch(request, env) {
    const route = researchRoute(request, env);
    const reply = await serve(request, env, route).catch((error: unknown) => {
      const code = interviewErrors.codeOf(error);
      if (code) {
        return refusal(403, code);
      }
      // A body that took too long to arrive (`boundedText`).
      const late = requestErrors.codeOf(error);
      if (late === "request.timeout") {
        return refusal(408, late);
      }
      // What failed and where, never its message, which may hold what a
      // participant wrote and may run over several lines: only the
      // stack's frames.
      console.error("research.unexpected", {
        name: error instanceof Error ? error.name : typeof error,
        stack:
          error instanceof Error
            ? error.stack
                ?.split("\n")
                .filter((line) => /^\s+at\s/u.test(line))
                .join("\n")
            : undefined,
      });
      return refusal(500, "internal.unexpected");
    });
    const answer = new Response(reply.body, reply);
    const { headers } = answer;
    headers.set(
      "cache-control",
      route?.url.pathname.startsWith("/assets/") === true &&
        answer.status === 200
        ? immutable
        : "private, no-store"
    );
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
