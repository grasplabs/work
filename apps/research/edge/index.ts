import { stages } from "./stages.ts";

const participantPaths = new Set([
  "/api/enroll",
  "/api/session",
  "/api/interview",
  "/api/speech",
  "/api/audio",
  "/api/results",
]);

const isPublic = (method: string, path: string) => {
  if (method === "POST") {
    return participantPaths.has(path);
  }
  if (path === "/api" || path.startsWith("/api/")) {
    return method === "GET" && path === "/api/catalog";
  }
  return method === "GET" || method === "HEAD";
};

const participantHeaders = (request: Request, origin: string) => {
  const headers = new Headers({ "x-research-origin": origin });
  const ip = request.headers.get("cf-connecting-ip");
  if (ip !== null) {
    headers.set("x-research-ip", ip);
  }
  const cookie = request.headers
    .get("cookie")
    ?.split(";")
    .map((pair) => pair.trim())
    .find((pair) => /^__Host-lab=[\w-]{43}$/u.test(pair));
  if (cookie !== undefined) {
    headers.set("cookie", cookie);
  }
  const names = ["origin", "content-type", "x-interview-id"];
  if (new URL(request.url).pathname === "/api/audio") {
    names.push("x-voice-pass", "x-clip-id", "x-clip-time");
  }
  for (const name of names) {
    const value = request.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  return headers;
};

const noStore = "private, no-store";
const refuse = (status: number) =>
  new Response(null, { status, headers: { "cache-control": noStore } });

export default {
  async fetch(
    request: Request,
    env: { STAGE: keyof typeof stages }
  ): Promise<Response> {
    const url = new URL(request.url);
    const stage = stages[env.STAGE];
    if (
      url.origin !== `https://${stage.domain}` ||
      !isPublic(request.method, url.pathname)
    ) {
      return refuse(404);
    }
    if (
      request.method === "POST" &&
      request.headers.get("origin") !== url.origin
    ) {
      return refuse(403);
    }
    // A path beginning with // must never select the upstream host.
    const target = new URL(stage.upstream);
    target.pathname = url.pathname;
    target.search = url.search;
    const upstream = await fetch(target, {
      method: request.method,
      headers: participantHeaders(request, url.origin),
      body: request.body,
      redirect: "manual",
      cache: "no-store",
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      return refuse(502);
    }
    const response = new Response(upstream.body, upstream);
    response.headers.set("cache-control", noStore);
    return response;
  },
};
