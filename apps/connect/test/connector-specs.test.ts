import { connectorSpecMaxBytes } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { specFetchTimeoutMs } from "../src/connector-specs.ts";
import { auditEvents, connectWith, someone } from "./connect.ts";
import { dns, mcpInternet, sent, servers } from "./mcp-connectors-harness.ts";

// A spec fetched by its address for core (src/connector-specs.ts), through
// connect's RPC method, from the threat model there: someone who doesn't
// build making connect fetch; reaching inside a network by an address, an
// internal name or a redirect; a credential sent or sent in the clear; a
// slow, endless or huge body; content that isn't a spec; and a fetch an
// auditor can't see, or one whose record holds a URL's secrets.

mcpInternet();
const { events } = auditEvents();

/** The spec's server's origin, at a public address. */
const specOrigin = "https://specs.acme-billing.test";

/** In this test's own context, where its fake timers and fetch spy run. */
const connect = connectWith({});

/** `person` fetches the spec at `url`. */
const fetchSpec = async (url: string, person = someone("builder")) =>
  await connect.fetchConnectorSpec({ person, url });

const codedError = z.object({
  code: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

/** What `run` threw, as its code and details; `kept` if it threw nothing. */
const errorOf = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return codedError.parse(error);
  }
  return { code: "kept" };
};

/** Each event's action, actor and detail, in order. */
const recorded = async () => {
  const all = await events();
  return all.map(({ action, actor, detail }) => ({ action, actor, detail }));
};

/** The event of `person`'s fetch from `host`, with `detail`. */
const fetched = (
  person: ConnectionPerson,
  host: string,
  detail: Record<string, unknown>
) => ({
  action: "connector.spec.fetched",
  actor: { type: "person", userId: person.userId },
  detail: { host, ...detail },
});

/** A body of `chunk` bytes at a time, never closed, and how much it gave. */
const endless = (chunk: number) => {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      pulled += chunk;
      controller.enqueue(new Uint8Array(chunk).fill(0x61));
    },
  });
  return { body, pulled: () => pulled };
};

/** A body of `chunks`, each arriving on its own, then ended. */
const streamOf = (chunks: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const each of chunks) {
        controller.enqueue(each);
      }
      controller.close();
    },
  });

describe("a spec fetched by its address", () => {
  it("gives a builder the spec at a public https address, sending nothing of connect's, recorded once with its host alone", async () => {
    dns.set("specs.acme-billing.test", ["34.120.10.9"]);
    const spec = JSON.stringify({ openapi: "3.1.0", info: { title: "Bills" } });
    servers.set(specOrigin, () =>
      Response.json(JSON.parse(spec), {
        headers: { "content-type": "application/json; charset=utf-8" },
      })
    );
    const builder = someone("builder");
    const admin = someone("admin");

    const answers = [
      await fetchSpec(
        `${specOrigin}/openapi.json?token=secret-in-query`,
        builder
      ),
      await fetchSpec(`${specOrigin}/openapi.json`, admin),
    ];

    expect({
      answers,
      sent: sent.map(({ url, headers }) => ({ url, headers })),
      recorded: await recorded(),
    }).toStrictEqual({
      answers: [1, 2].map(() => ({
        text: spec,
        contentType: "application/json; charset=utf-8",
      })),
      sent: [
        `${specOrigin}/openapi.json?token=secret-in-query`,
        `${specOrigin}/openapi.json`,
      ].map((url) => ({
        url,
        headers: {
          accept:
            "application/json, application/yaml, text/yaml, text/plain;q=0.5",
        },
      })),
      recorded: [builder, admin].map((person) =>
        fetched(person, "specs.acme-billing.test", {
          outcome: "ok",
          bytes: spec.length,
        })
      ),
    });
  });

  it("takes a spec served as YAML, plain text or no type at all", async () => {
    dns.set("specs.acme-billing.test", ["34.120.10.9"]);
    const yaml = "openapi: 3.1.0\ninfo:\n  title: Bills\n";
    const types = [
      "application/yaml",
      "text/plain",
      "application/vnd.oai.openapi+json",
    ];
    servers.set(specOrigin, (request) => {
      const type = new URL(request.url).searchParams.get("type");
      return new Response(new TextEncoder().encode(yaml), {
        headers: type === null ? {} : { "content-type": type },
      });
    });

    const answers = [];
    for (const type of types) {
      answers.push(
        // oxlint-disable-next-line no-await-in-loop -- one fetch at a time
        await fetchSpec(`${specOrigin}/spec?type=${encodeURIComponent(type)}`)
      );
    }
    answers.push(await fetchSpec(`${specOrigin}/spec`));

    expect(answers).toStrictEqual([
      ...types.map((contentType) => ({ text: yaml, contentType })),
      { text: yaml, contentType: null },
    ]);
  });

  it("refuses an address that isn't public https, an IP address in any spelling, a name leading inside or unknown, or one carrying a sign-in, sending nothing there and recording each with its host", async () => {
    dns.set("internal.acme.test", ["10.0.0.5"]);
    dns.set("split.acme.test", { A: ["34.120.10.9"], AAAA: ["fd00::1"] });
    dns.set("metadata.acme.test", ["169.254.169.254"]);
    dns.set("specs.acme-billing.test", ["34.120.10.9"]);
    servers.set(specOrigin, () => Response.json({ openapi: "3.1.0" }));
    const builder = someone("builder");
    const addresses = [
      "http://specs.acme-billing.test/openapi.json",
      "https://10.0.0.5/openapi.json",
      "https://2130706433/openapi.json",
      "https://0x7f.1/openapi.json",
      "https://[::1]/openapi.json",
      "https://internal.acme.test/openapi.json",
      "https://split.acme.test/openapi.json",
      "https://metadata.acme.test/openapi.json",
      "https://nowhere.acme.test/openapi.json",
      "https://user:password@specs.acme-billing.test/openapi.json",
    ];

    const refusals = [];
    for (const address of addresses) {
      refusals.push(
        // oxlint-disable-next-line no-await-in-loop -- one fetch at a time
        await errorOf(async () => await fetchSpec(address, builder))
      );
    }

    expect({ refusals, sent, recorded: await recorded() }).toStrictEqual({
      refusals: addresses.map(() => ({
        code: "connection.spec_address_refused",
      })),
      sent: [],
      recorded: addresses.map((address) =>
        fetched(builder, new URL(address).host, {
          outcome: "refused",
          reason: "connection.spec_address_refused",
        })
      ),
    });
  });

  it("follows no redirect, to its own host or another, and refuses what isn't a spec: an error, an HTML page, bytes that aren't UTF-8", async () => {
    dns.set("specs.acme-billing.test", ["34.120.10.9"]);
    const answers: Record<string, () => Response> = {
      "/same": () => Response.redirect(`${specOrigin}/openapi.json`, 302),
      "/elsewhere": () => Response.redirect("http://169.254.169.254/", 301),
      "/missing": () => new Response("Not Found", { status: 404 }),
      "/page": () =>
        new Response("<html>Sign in</html>", {
          headers: { "content-type": "text/html" },
        }),
      "/binary": () =>
        new Response(new Uint8Array([0xff, 0xfe, 0x00, 0xd8]), {
          headers: { "content-type": "application/octet-stream" },
        }),
    };
    servers.set(
      specOrigin,
      (request) =>
        answers[new URL(request.url).pathname]?.() ??
        Response.json({ openapi: "3.1.0" })
    );
    const builder = someone("builder");
    const reasons = {
      "/same": "redirect",
      "/elsewhere": "redirect",
      "/missing": "status",
      "/page": "content_type",
      "/binary": "unreadable",
    };

    const refusals = [];
    for (const path of Object.keys(reasons)) {
      refusals.push(
        // oxlint-disable-next-line no-await-in-loop -- one fetch at a time
        await errorOf(
          async () => await fetchSpec(`${specOrigin}${path}`, builder)
        )
      );
    }

    expect({
      refusals,
      sent: sent.map(({ url, redirect }) => ({
        path: new URL(url).pathname,
        redirect,
      })),
      recorded: await recorded(),
    }).toStrictEqual({
      refusals: Object.values(reasons).map((reason) => ({
        code: "connection.spec_unavailable",
        details: { reason },
      })),
      // Nothing a redirect leads to: none is followed.
      sent: Object.keys(reasons).map((path) => ({ path, redirect: "manual" })),
      recorded: Object.values(reasons).map((reason) =>
        fetched(builder, "specs.acme-billing.test", {
          unavailable: reason,
          outcome: "refused",
          reason: "connection.spec_unavailable",
        })
      ),
    });
  });

  it("refuses a body over what an RPC answer carries, said or not, or said to be smaller, reading no further than that", async () => {
    dns.set("specs.acme-billing.test", ["34.120.10.9"]);
    const chunk = 1024 * 1024;
    const endlessBody = endless(chunk);
    const understatedBody = endless(chunk);
    const json = { "content-type": "application/json" };
    // "/said" is said to be larger, and is empty: refused for what it says.
    // "/understated" says it is small, and never ends.
    const bodies: Record<string, () => Response> = {
      "/said": () =>
        new Response("", {
          headers: {
            ...json,
            "content-length": String(connectorSpecMaxBytes + 1),
          },
        }),
      "/understated": () =>
        new Response(understatedBody.body, {
          headers: { ...json, "content-length": "10" },
        }),
      "/endless": () => new Response(endlessBody.body, { headers: json }),
    };
    servers.set(
      specOrigin,
      (request) =>
        bodies[new URL(request.url).pathname]?.() ??
        new Response("Not Found", { status: 404 })
    );

    const refusals = [];
    for (const path of Object.keys(bodies)) {
      refusals.push(
        // oxlint-disable-next-line no-await-in-loop -- one fetch at a time
        await errorOf(async () => await fetchSpec(`${specOrigin}${path}`))
      );
    }

    // Past the limit by no more than the chunks a stream reads ahead.
    const withinLimit = (pulled: number) =>
      pulled <= connectorSpecMaxBytes + 4 * chunk;
    expect({
      refusals,
      stoppedAtLimit: [endlessBody.pulled(), understatedBody.pulled()].map(
        withinLimit
      ),
    }).toStrictEqual({
      refusals: Object.keys(bodies).map(() => ({
        code: "connection.spec_unavailable",
        details: { reason: "too_large" },
      })),
      stoppedAtLimit: [true, true],
    });
  });

  it("reads a character whose bytes arrive apart, and refuses a body that ends inside one", async () => {
    dns.set("specs.acme-billing.test", ["34.120.10.9"]);
    const encoded = new TextEncoder().encode('{"title":"Café"}');
    // "é" is two bytes: the first chunk ends between them.
    const cutAt = encoded.indexOf(0xc3) + 1;
    const bodies: Record<string, () => Response> = {
      "/apart": () =>
        new Response(
          streamOf([encoded.slice(0, cutAt), encoded.slice(cutAt)]),
          { headers: { "content-type": "application/json" } }
        ),
      "/cut": () =>
        new Response(streamOf([encoded.slice(0, cutAt)]), {
          headers: { "content-type": "application/json" },
        }),
    };
    servers.set(
      specOrigin,
      (request) =>
        bodies[new URL(request.url).pathname]?.() ??
        new Response("Not Found", { status: 404 })
    );

    expect({
      apart: await fetchSpec(`${specOrigin}/apart`),
      cut: await errorOf(async () => await fetchSpec(`${specOrigin}/cut`)),
    }).toStrictEqual({
      apart: { text: '{"title":"Café"}', contentType: "application/json" },
      cut: {
        code: "connection.spec_unavailable",
        details: { reason: "unreadable" },
      },
    });
  });

  it("fetches from any port, recording the port with the host", async () => {
    dns.set("specs.acme-billing.test", ["34.120.10.9"]);
    const spec = '{"openapi":"3.1.0"}';
    servers.set(
      "https://specs.acme-billing.test:8443",
      () => new Response(spec, { headers: { "content-type": "text/plain" } })
    );
    const builder = someone("builder");

    const answer = await fetchSpec(
      "https://specs.acme-billing.test:8443/openapi.json",
      builder
    );

    expect({ answer, recorded: await recorded() }).toStrictEqual({
      answer: { text: spec, contentType: "text/plain" },
      recorded: [
        fetched(builder, "specs.acme-billing.test:8443", {
          outcome: "ok",
          bytes: spec.length,
        }),
      ],
    });
  });

  it("ends a fetch whose body never ends at its deadline, its time counted from the request", async () => {
    dns.set("specs.acme-billing.test", ["34.120.10.9"]);
    servers.set(
      specOrigin,
      (request) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start: (controller) => {
              controller.enqueue(new TextEncoder().encode('{"openapi":'));
              request.signal.addEventListener("abort", () => {
                controller.error(request.signal.reason);
              });
            },
          }),
          { headers: { "content-type": "application/json" } }
        )
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const fetching = errorOf(
      async () => await fetchSpec(`${specOrigin}/openapi.json`)
    ).finally(() => {
      settled = true;
    });
    while (sent.length === 0) {
      // oxlint-disable-next-line no-await-in-loop -- waiting on the request
      await scheduler.wait(5);
    }
    vi.advanceTimersByTime(specFetchTimeoutMs - 1);
    await scheduler.wait(50);
    const beforeDeadline = settled;
    vi.advanceTimersByTime(1);

    expect({ refusal: await fetching, beforeDeadline }).toStrictEqual({
      refusal: {
        code: "connection.spec_unavailable",
        details: { reason: "timeout" },
      },
      beforeDeadline: false,
    });
  });

  it("refuses someone who doesn't build before anything is sent, and records it", async () => {
    dns.set("specs.acme-billing.test", ["34.120.10.9"]);
    servers.set(specOrigin, () => Response.json({ openapi: "3.1.0" }));
    const member = someone("user");

    const refusal = await errorOf(
      async () => await fetchSpec(`${specOrigin}/openapi.json`, member)
    );

    expect({ refusal, sent, recorded: await recorded() }).toStrictEqual({
      refusal: { code: "role.forbidden" },
      sent: [],
      recorded: [
        fetched(member, "specs.acme-billing.test", {
          outcome: "refused",
          reason: "role.forbidden",
        }),
      ],
    });
  });
});
