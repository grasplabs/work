import { once } from "node:events";
import type { Server } from "node:http";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { createBuilderHttpServer } from "../src/main.ts";

// The builder's HTTP server (src/main.ts), as the gateway's object reaches
// it in its container, with a handler of the test's own whose answer the
// test writes part by part. The ways it can fail, tried here:
// 1. It holds an answer whole before it sends any of it, so a large one
//    sits in the container's memory twice and reaches nobody until done.
// 2. An answer that fails part-way reaches its reader as a whole, shorter
//    one.
// 3. A reader that goes leaves the answer being made for nobody.

const servers: Server[] = [];

const text = (part: Uint8Array | undefined): string =>
  new TextDecoder().decode(part);

/**
 * A server whose handler answers every request with what the test writes
 * to `writer`, listening on a free port; the address of its build route.
 */
const answering = async () => {
  const { readable, writable } = new TransformStream<Uint8Array>();
  const server = createBuilderHttpServer(
    async () => await Promise.resolve(new Response(readable)),
    1024
  );
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/build`,
    writer: writable.getWriter(),
  };
};

/** The reader of `response`'s body. */
const readerOf = (response: Response) => {
  if (response.body === null) {
    throw new Error("The answer has no body");
  }
  return response.body.getReader();
};

const encoded = (value: string): Uint8Array => new TextEncoder().encode(value);

describe("the builder's HTTP server", () => {
  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      server.close();
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await once(server, "close");
    }
  });

  it("passes an answer on as it is made: its first part arrives before the next is written", async () => {
    const { url, writer } = await answering();
    // Its headers go out with its first part.
    void writer.write(encoded("first "));
    const response = await fetch(url, { method: "POST", body: "{}" });
    const reader = readerOf(response);
    const first = await reader.read();
    void writer.write(encoded("and the rest"));
    void writer.close();
    const rest = await reader.read();
    const end = await reader.read();

    expect({
      status: response.status,
      first: text(first.value),
      rest: text(rest.value),
      done: end.done,
    }).toStrictEqual({
      status: 200,
      first: "first ",
      rest: "and the rest",
      done: true,
    });
  });

  it("cuts the connection when the answer fails part-way, so its reader never takes the part for the whole", async () => {
    const { url, writer } = await answering();
    void writer.write(encoded("part"));
    const response = await fetch(url, { method: "POST", body: "{}" });
    const reader = readerOf(response);
    const part = await reader.read();
    void writer.abort(new Error("The build failed."));

    expect(text(part.value)).toBe("part");
    await expect(reader.read()).rejects.toThrow("terminated");
  });

  it("tells the handler its asker went, so a build nobody waits for stops", async () => {
    const { promise: heard, resolve: hear } = Promise.withResolvers<true>();
    const { promise: reached, resolve: reach } = Promise.withResolvers<true>();
    const server = createBuilderHttpServer(async (request) => {
      reach(true);
      await once(request.signal, "abort");
      hear(true);
      return new Response("too late");
    }, 1024);
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    const port =
      typeof address === "object" && address !== null ? address.port : 0;
    const going = new AbortController();
    const asking = fetch(`http://127.0.0.1:${port}/build`, {
      method: "POST",
      body: "{}",
      signal: going.signal,
    }).catch(() => "gone");
    await reached;
    going.abort();

    await expect(Promise.all([heard, asking])).resolves.toStrictEqual([
      true,
      "gone",
    ]);
  });

  it("stops making the answer when its reader goes", async () => {
    const { url, writer } = await answering();
    const going = new AbortController();
    void writer.write(encoded("part"));
    const response = await fetch(url, {
      method: "POST",
      body: "{}",
      signal: going.signal,
    });
    await readerOf(response).read();
    going.abort();

    // The answer's stream is cancelled, which errors what writes it.
    await expect(writer.closed).rejects.toBeDefined();
  });
});
