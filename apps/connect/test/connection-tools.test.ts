import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { addConnection } from "./connect.ts";

/** The top-level properties of an input schema's JSON text. */
const propertiesOf = (input = '{"properties":{}}') =>
  z
    .object({ properties: z.record(z.string(), z.unknown()) })
    .parse(JSON.parse(input)).properties;

/** A connection's tools as a search reads them, or `actions` in full. */
const toolsOf = async (connectionId: string, actions?: string[]) =>
  await exports.default.connectionTools({
    connectionId,
    ...(actions === undefined ? {} : { actions }),
  });

describe("a connection's tools, as the chat's tool search reads them", () => {
  it("are a native connection's as its manifest says: their types and limits alone for a search, in full where named", async () => {
    const native = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "microsoft-365",
    });
    const searched = await toolsOf(native);
    const send = searched.find(({ name }) => name === "users.sendMail");
    const [full] = await toolsOf(native, ["users.sendMail"]);
    const list = searched.find(({ name }) => name === "users.messages.list");

    expect({
      searched: {
        described: (send?.description ?? "") !== "",
        smaller: (send?.input.length ?? 0) < (full?.input.length ?? 0),
        output: send?.output,
        page: propertiesOf(list?.input).top,
      },
      full: {
        name: full?.name,
        description: full?.description === send?.description,
        output: full?.output === null ? null : "served",
      },
      sameNames:
        Object.keys(propertiesOf(send?.input)).join(",") ===
        Object.keys(propertiesOf(full?.input)).join(","),
    }).toStrictEqual({
      searched: {
        described: true,
        smaller: true,
        output: null,
        page: { type: "integer", minimum: 1, maximum: 50 },
      },
      full: {
        name: "users.sendMail",
        description: true,
        output: "served",
      },
      sameNames: true,
    });
  });

  it("are none of a connection no manifest describes, or of one that's gone", async () => {
    // A native connection of a connector this release doesn't bundle.
    const unknown = await addConnection({
      provider: "nowhere",
      serverKind: "native",
      server: "nowhere",
    });
    const gone = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "microsoft-365",
      status: "disconnected",
    });

    expect({
      unknown: await toolsOf(unknown),
      gone: await toolsOf(gone),
    }).toStrictEqual({ unknown: [], gone: [] });
  });
});
