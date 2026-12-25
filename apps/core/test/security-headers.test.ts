import { appsFrameSource } from "@grasp-os/shared/app-addresses";
import { routerSecretHeader } from "@grasp-os/shared/router";
import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import worker from "../src/index.ts";
import { clientOrigin, testAppsOrigin } from "./sign-in-config.ts";

/** A request as the router sends it: over https, with the secret. */
const routed = async (path: string) =>
  await exports.default.fetch(`https://core${path}`, {
    headers: { [routerSecretHeader]: env.ROUTER_SECRET },
  });

/** The same, to a core with `coreEnv`. */
const routedIn = async (coreEnv: Env, path: string) =>
  await worker.fetch(
    new Request(`https://core${path}`, {
      headers: { [routerSecretHeader]: env.ROUTER_SECRET },
    }),
    coreEnv,
    createExecutionContext()
  );

/**
 * Where the interview page holds its voice conversation on every
 * deployment: ElevenLabs's usual hosts, as Grasp's ElevenLabs workspace
 * has no EU data residency.
 */
const usualVoice = [
  "wss://livekit.rtc.elevenlabs.io",
  "https://livekit.rtc.elevenlabs.io",
  "wss://api.elevenlabs.io",
];

const whitespace = /\s+/u;

/**
 * The directives of a response's Content Security Policy, by name. As in
 * browsers, the first of a repeated directive counts.
 */
const policyOf = (response: Response): Map<string, string[]> => {
  const header = response.headers.get("content-security-policy") ?? "";
  const directives = new Map<string, string[]>();
  for (const directive of header.split(";")) {
    const [name = "", ...sources] = directive.trim().split(whitespace);
    const key = name.toLowerCase();
    if (key !== "" && !directives.has(key)) {
      directives.set(key, sources);
    }
  }
  return directives;
};

/** The frontend's HTML: the start page, a client-side route, the file. */
const pages = ["/", "/apps/some-app", "/index.html"];

const eachPage = async () =>
  await Promise.all(pages.map(async (path) => await routed(path)));

const interviewWith = async (setting: string) =>
  policyOf(
    await routedIn({ ...env, PLATFORM_AI_USUAL_HOSTS: setting }, "/interviews")
  ).get("connect-src");

/** The static files as a build has them: a script under /assets/, and index.html for any other path. */
const builtAssets: Fetcher = {
  fetch: async (input, init) => {
    const { pathname } = new URL(new Request(input, init).url);
    return await Promise.resolve(
      pathname === "/assets/index-DkT3x9aQ.js"
        ? new Response("export {};", {
            headers: { "content-type": "text/javascript" },
          })
        : new Response('<div id="root"></div>', {
            headers: { "content-type": "text/html" },
          })
    );
  },
  connect: () => {
    throw new Error("Core never opens sockets to its assets");
  },
};

describe("security headers on the frontend", () => {
  it("serves the frontend's HTML under a policy", async () => {
    for (const response of await eachPage()) {
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.has("content-security-policy")).toBeTruthy();
    }
  });

  it("can't be framed, by another origin or its own", async () => {
    for (const response of await eachPage()) {
      expect(policyOf(response).get("frame-ancestors")).toStrictEqual([
        "'none'",
      ]);
    }
  });

  it("runs only the frontend's own script files: no inline script, eval, other origin or code of pages", async () => {
    for (const response of await eachPage()) {
      const policy = policyOf(response);
      expect(policy.get("default-src")).toStrictEqual(["'self'"]);
      // The deployment's origin as people reach it, not core's address:
      // only the build's directory, so nothing else this origin serves.
      expect(policy.get("script-src")).toStrictEqual([
        `${clientOrigin}/assets/`,
        // WebAssembly compiles (the Code view's highlighter); eval stays off.
        "'wasm-unsafe-eval'",
      ]);
      // Would otherwise loosen what script-src allows, per kind of script.
      expect(policy.has("script-src-elem")).toBeFalsy();
      expect(policy.has("script-src-attr")).toBeFalsy();
    }
  });

  it("starts no worker and loads only the frontend's own stylesheets, besides inline styles", async () => {
    for (const response of await eachPage()) {
      const policy = policyOf(response);
      expect(policy.get("worker-src")).toStrictEqual(["'none'"]);
      // Inline styles for the Code view's renderer (@pierre/diffs).
      expect(policy.get("style-src")).toStrictEqual([
        `${clientOrigin}/assets/`,
        "'unsafe-inline'",
      ]);
      expect(policy.has("style-src-elem")).toBeFalsy();
    }
  });

  it("connects, loads and submits only to its own origin", async () => {
    for (const response of await eachPage()) {
      const policy = policyOf(response);
      expect(policy.get("connect-src")).toStrictEqual(["'self'"]);
      expect(policy.get("form-action")).toStrictEqual(["'self'"]);
      expect(policy.get("img-src")).toStrictEqual(["'self'", "data:"]);
    }
  });

  it("lets the interview page alone reach its voice conversation, at ElevenLabs's EU residency hosts alone", async () => {
    const interview = await Promise.all(
      [
        "/interviews",
        "/Interviews/",
        "/interviews?lang=nl",
        "/interviews/later",
      ].map(async (path) => await routed(path))
    );
    const elsewhere = await Promise.all(
      ["/interview", "/interviewsother", "/apps/interviews"].map(
        async (path) => await routed(path)
      )
    );
    expect({
      interview: interview.map((response) =>
        policyOf(response).get("connect-src")
      ),
      elsewhere: elsewhere.map((response) =>
        policyOf(response).get("connect-src")
      ),
    }).toStrictEqual({
      interview: interview.map(() => ["'self'", ...usualVoice]),
      elsewhere: elsewhere.map(() => ["'self'"]),
    });
  });

  it("lets the interview page alone reach ElevenLabs's usual hosts, whatever the deployment's setting", async () => {
    // Pages whose policy no setting changes.
    const others = [...pages, "/interview"];
    const othersWith = async (setting: string) =>
      await Promise.all(
        others.map(async (path) => {
          const response = await routedIn(
            { ...env, PLATFORM_AI_USUAL_HOSTS: setting },
            path
          );
          return response.headers.get("content-security-policy");
        })
      );
    const unset = await othersWith("");
    expect({
      interview: await Promise.all([
        interviewWith(""),
        interviewWith("elevenlabs"),
        interviewWith("openai"),
      ]),
      others: await Promise.all([
        othersWith("elevenlabs"),
        othersWith("openai"),
      ]),
    }).toStrictEqual({
      interview: [
        ["'self'", ...usualVoice],
        ["'self'", ...usualVoice],
        ["'self'", ...usualVoice],
      ],
      others: [unset, unset],
    });
  });

  it("allows no plugins and no <base> that re-points relative URLs", async () => {
    for (const response of await eachPage()) {
      const policy = policyOf(response);
      expect(policy.get("object-src")).toStrictEqual(["'none'"]);
      expect(policy.get("base-uri")).toStrictEqual(["'none'"]);
    }
  });

  it("stops content sniffing and cross-origin referrers with paths", async () => {
    for (const response of await eachPage()) {
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe(
        "strict-origin-when-cross-origin"
      );
    }
  });

  it("keeps no handle on a site that opened it, while popups it opens keep theirs", async () => {
    for (const response of await eachPage()) {
      expect(response.headers.get("cross-origin-opener-policy")).toBe(
        "same-origin-allow-popups"
      );
    }
  });

  it("tells browsers to use https only, for at least a year", async () => {
    const response = await routed("/");
    const hsts = response.headers.get("strict-transport-security") ?? "";
    const maxAge = Number(
      /max-age=(?<seconds>\d+)/u.exec(hsts)?.groups?.seconds
    );
    const oneYear = 365 * 24 * 60 * 60;
    expect(maxAge).toBeGreaterThanOrEqual(oneYear);
  });

  it("sends no HSTS over plain http, where browsers ignore it", async () => {
    const local = { ...env, ROUTER_SECRET: "", DEV_SKIP_ROUTER_SECRET: "true" };
    const response = await worker.fetch(
      new Request("http://localhost:8787/"),
      local,
      createExecutionContext()
    );
    expect(response.status).toBe(200);
    expect(response.headers.has("strict-transport-security")).toBeFalsy();
    expect(policyOf(response).get("frame-ancestors")).toStrictEqual(["'none'"]);
  });

  it("has a page of the release before load again where its entry module is gone, and leaves any other file as it is", async () => {
    const coreEnv = { ...env, ASSETS: builtAssets };
    const entry = await routedIn(coreEnv, "/assets/index-BqW7n2Lz.js");
    const chunk = await routedIn(coreEnv, "/assets/page-BqW7n2Lz.js");
    await chunk.body?.cancel();

    expect({
      type: entry.headers.get("content-type"),
      cache: entry.headers.get("cache-control"),
      chunk: chunk.headers.get("content-type"),
    }).toStrictEqual({
      type: "text/javascript",
      cache: "no-store",
      chunk: "text/html",
    });
    await expect(entry.text()).resolves.toContain("location.reload()");
  });

  it("gives the frontend's built files the same headers as its pages", async () => {
    const coreEnv = { ...env, ASSETS: builtAssets };
    const page = await routedIn(coreEnv, "/");
    const file = await routedIn(coreEnv, "/assets/index-DkT3x9aQ.js");
    await page.body?.cancel();
    await file.body?.cancel();
    expect({
      type: file.headers.get("content-type"),
      cache: file.headers.get("cache-control"),
    }).toStrictEqual({
      type: "text/javascript",
      cache: "public, max-age=31536000, immutable",
    });
    const headers = [
      "content-security-policy",
      "x-content-type-options",
      "referrer-policy",
      "cross-origin-opener-policy",
      "strict-transport-security",
    ];
    expect(
      Object.fromEntries(headers.map((name) => [name, file.headers.get(name)]))
    ).toStrictEqual(
      Object.fromEntries(headers.map((name) => [name, page.headers.get(name)]))
    );
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("keeps API responses what they are, and never sniffed", async () => {
    const response = await routed("/api/unknown");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    await expect(response.json()).resolves.toMatchObject({
      code: "request.not_found",
    });
  });
});

// The document App pages run in, at their App's own address: code nobody
// reviewed line by line, which must reach nothing but its own address.
describe("security headers on the page frame", () => {
  it("frames the Apps' own addresses alone, never its own origin", async () => {
    for (const response of await eachPage()) {
      expect(policyOf(response).get("frame-src")).toStrictEqual([
        appsFrameSource(testAppsOrigin),
      ]);
    }
  });

  it("answers anything at an App's address but a frame's own document as a sandbox of an origin of none that runs nothing", async () => {
    // At an App's address no App has: no document of its own origin a
    // frame sent here could script. A frame's own document has its build's
    // policy (page-bridge.test.ts).
    const response = await exports.default.fetch(
      `${testAppsOrigin.replace("*", "nobody")}/anything`,
      { headers: { [routerSecretHeader]: env.ROUTER_SECRET } }
    );
    expect(Object.fromEntries(policyOf(response))).toStrictEqual({
      sandbox: [],
      "default-src": ["'none'"],
      "frame-ancestors": ["'none'"],
    });
    expect(response.headers.get("cross-origin-resource-policy")).toBe(
      "same-origin"
    );
  });

  it("serves nothing of a frame's at Grasp's own address, whose pages keep their own policy there", async () => {
    const others = await Promise.all(
      ["/_grasp/open", "/_app/x.js", "/_kit/x.js"].map(async (path) =>
        policyOf(await routed(path)).get("script-src")
      )
    );
    expect(others).toStrictEqual(
      others.map(() => [`${clientOrigin}/assets/`, "'wasm-unsafe-eval'"])
    );
  });
});
