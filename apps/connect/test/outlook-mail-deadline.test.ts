import microsoft365 from "@grasp-os/connector-microsoft-365";
import { syncContentMethod, syncPageLimits } from "@grasp-os/runtime/connector";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

// How long and how far a read of Microsoft 365's mail content for the Brain goes
// (mail-items.ts): the connector's own server, called in this isolate so
// its clock is the test's, with Graph mocked behind `fetch`. Connect's
// egress and the source's index aren't part of it: those are
// outlook-mail-declared-sync.test.ts's. The ways it can go wrong: a read
// whose time runs out while it reads a file, answering that file with no
// content, which tells the Brain it has none for good; and a message too
// large for any read left out of every read, asked for again for ever.

const messagesPath = "/v1.0/me/messages";

/** What Graph was asked for, in order: each request's path. */
let asked: string[] = [];

/** How far the answer to a path moves the clock, in ms. */
let slowness = new Map<string, number>();

/**
 * Graph: each attachment of message `m` as a small file, and its bytes;
 * and message `big`, whose text alone passes what any read answers.
 */
const graph = (url: URL): Response => {
  if (url.pathname === `${messagesPath}/big`) {
    return Response.json({
      id: "big",
      subject: "Big",
      body: { content: "x".repeat(syncPageLimits.contentBytes + 1) },
    });
  }
  const [, attachment, value] =
    /^\/v1\.0\/me\/messages\/m\/attachments\/(?<attachment>[^/]+)(?<value>\/\$value)?$/u.exec(
      url.pathname
    ) ?? [];
  if (attachment === undefined) {
    return Response.json(
      { error: { code: "ErrorItemNotFound" } },
      { status: 404 }
    );
  }
  return value === undefined
    ? Response.json({
        "@odata.type": "#microsoft.graph.fileAttachment",
        id: attachment,
        name: `${attachment}.txt`,
        contentType: "text/plain",
        size: 5,
        isInline: false,
      })
    : new Response("bytes");
};

/** The connector's answer to one JSON-RPC request of `method`. */
const call = async (
  method: string,
  params: Record<string, unknown>
): Promise<unknown> => {
  const response = await microsoft365.fetch(
    new Request("https://connector.internal/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
  );
  return await response.json();
};

describe("how long and how far a read of the mail's content goes", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-08T09:00:00Z"));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(new Request(input, init).url);
      asked.push(url.pathname);
      vi.setSystemTime(Date.now() + (slowness.get(url.pathname) ?? 0));
      return await Promise.resolve(graph(url));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    asked = [];
    slowness = new Map();
  });

  it("leaves a file whose time ran out while it was read for the Brain to ask again, never answering it with none", async () => {
    // Reading the first file's details takes the read's whole time.
    slowness = new Map([
      [`${messagesPath}/m/attachments/a`, syncPageLimits.millis],
    ]);
    const answer = await call(syncContentMethod, {
      name: "mail-declared",
      arguments: { folder: "inbox" },
      ids: ["inbox/m/a", "inbox/m/b"],
    });
    expect({ answer, asked }).toMatchObject({
      answer: { result: { contents: [] } },
      asked: [`${messagesPath}/m/attachments/a`],
    });
  });

  it("answers none for a message no read could ever answer, rather than leaving it to be asked for again and again", async () => {
    const answer = await call(syncContentMethod, {
      name: "mail-declared",
      arguments: { folder: "inbox" },
      ids: ["inbox/big", "inbox/m/a"],
    });
    expect(answer).toMatchObject({
      result: {
        contents: [
          { id: "inbox/big", content: null },
          { id: "inbox/m/a", content: { type: "file" } },
        ],
      },
    });
  });

  it("reads each file's content while the read has time", async () => {
    const answer = await call(syncContentMethod, {
      name: "mail-declared",
      arguments: { folder: "inbox" },
      ids: ["inbox/m/a", "inbox/m/b"],
    });
    expect(answer).toMatchObject({
      result: {
        contents: [
          { id: "inbox/m/a", content: { type: "file", base64: btoa("bytes") } },
          { id: "inbox/m/b", content: { type: "file", base64: btoa("bytes") } },
        ],
      },
    });
  });
});
