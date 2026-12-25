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

/**
 * A mail connection's lists of messages: which field each says is only how
 * a message begins, and whether the tool it names to open one is there.
 */
const mailListsOf = async (provider: string, server: string) => {
  const tools = await toolsOf(
    await addConnection({ provider, serverKind: "native", server })
  );
  return (
    tools
      // Not a chat's messages, which come whole.
      .filter(({ name }) => /(?<!chats)\.messages\.list$/u.test(name))
      .map(({ name, description }) => {
        const { field, opens } =
          /\((?<field>\w+) is only how a message begins: open the message with (?<opens>[\w.]+) /u.exec(
            description
          )?.groups ?? {};
        return {
          name,
          field,
          opens: tools.some((each) => each.name === opens),
        };
      })
  );
};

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

  it("leave out where a workflow's run names its files, which no chat has", async () => {
    const shown = await Promise.all(
      (
        [
          [
            "google",
            "google-workspace",
            "gmail.users.messages.send",
            "subject",
          ],
          ["microsoft", "microsoft-365", "users.sendMail", "message"],
        ] as const
      ).map(async ([provider, server, tool, other]) => {
        const native = await addConnection({
          provider,
          serverKind: "native",
          server,
        });
        const searched = await toolsOf(native);
        const [full] = await toolsOf(native, [tool]);
        return [searched.find(({ name }) => name === tool), full].map(
          (each) => {
            const names = Object.keys(propertiesOf(each?.input));
            return {
              attachments: names.includes("attachments"),
              other: names.includes(other),
            };
          }
        );
      })
    );

    const without = { attachments: false, other: true };
    expect(shown).toStrictEqual([
      [without, without],
      [without, without],
    ]);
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

  it("say of each list of mail that it gives only how a message begins, and which tool opens one", async () => {
    expect({
      gmail: await mailListsOf("google", "google-workspace"),
      outlook: await mailListsOf("microsoft", "microsoft-365"),
    }).toStrictEqual({
      gmail: [
        { name: "gmail.users.messages.list", field: "snippet", opens: true },
        { name: "gmail.users.me.messages.list", field: "snippet", opens: true },
      ],
      outlook: [
        { name: "users.messages.list", field: "bodyPreview", opens: true },
        {
          name: "users.mailFolders.messages.list",
          field: "bodyPreview",
          opens: true,
        },
        {
          name: "me.mailFolders.messages.list",
          field: "bodyPreview",
          opens: true,
        },
      ],
    });
  });
});
