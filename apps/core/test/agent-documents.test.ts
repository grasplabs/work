import { agentDocumentsTextMaxBytes } from "@grasp-os/shared/agents";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { firstAgentId } from "../src/agents.ts";
import { chatFileTextMaxBytes } from "../src/chat-files.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// An agent's documents: an admin gives an agent a file, and core keeps its
// text for when agents work again. These start from the ways it can fail:
// someone who isn't the company's own admin adding, listing or removing
// one; two under one name, or a file that isn't what its name says, taken;
// more text kept than an agent holds, by files added one by one or at
// once; a deleted agent's documents left behind, or one added to it after;
// one removed from an agent no longer whose it was, or a removal answered
// as done that removed nothing; a change unrecorded, recorded twice, or
// recorded with the file's name or words.

const idp = mockIdp();

const slow = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** An agent everyone reaches, made by `admin`. */
const agentFor = async (admin: Person, name: string) => {
  const agent = await admin.api.connections.makeAgent({
    name,
    face: "orb-evergreen",
    job: "",
    modelRole: null,
  });
  await admin.api.connections.setAgentReach(agent.id, true, {
    who: "everyone",
  });
  return agent;
};

/** The audit actions recorded of the document `documentId`, in order. */
const recordedOf = async (documentId: string): Promise<string[]> => {
  const events = await allEvents();
  return events
    .filter(({ detail }) => detail?.documentId === documentId)
    .map(({ action }) => action);
};

/** More documents than one at a time, made at once. */
const manyDocuments = 50;

/** How many documents core keeps for `agentId`. */
const keptFor = async (agentId: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS documents FROM agent_documents WHERE agent_id = ?"
  )
    .bind(agentId)
    .first<{ documents: number }>();
  return row?.documents ?? 0;
};

// With a character outside Unicode's basic range: two units to
// JavaScript, one to SQLite.
const secret = "Invoices over 5,000 euros need two signatures. ✍🏽";
const fileName = "Close checklist - confidential.md";

describe("an agent's documents", slow, () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM agents"),
      env.DB.prepare("DELETE FROM agent_reach"),
      env.DB.prepare("DELETE FROM agent_tool_classes"),
      env.DB.prepare("DELETE FROM agent_documents"),
      env.DB.prepare("DELETE FROM org_settings WHERE kind = 'own_agents'"),
    ]);
  });

  it("are added, listed and removed by the company's own admins alone, and recorded without their names or words", async () => {
    const admin = await signedInApi(idp, "admin");
    const user = await signedInApi(idp, "user");
    const claire = await agentFor(admin, "Claire");
    const file = { name: fileName, bytes: utf8(`# Close\n\n${secret}`) };

    const refused = [
      await outcome(user.api.connections.addAgentDocument(claire.id, file)),
      await outcome(user.api.connections.agentDocuments(claire.id)),
    ];
    const added = await admin.api.connections.addAgentDocument(claire.id, file);
    const listed = await admin.api.connections.agentDocuments(claire.id);
    const refusedRemove = await outcome(
      user.api.connections.removeAgentDocument(claire.id, added.id)
    );
    const keptAfterRefusals = await keptFor(claire.id);
    await admin.api.connections.removeAgentDocument(claire.id, added.id);
    const events = await allEvents();
    const recorded = events.filter(
      ({ action, target }) =>
        action.startsWith("agent.document.") && target?.id === claire.id
    );

    expect({
      refused,
      refusedRemove,
      keptAfterRefusals,
      listed: listed.map(({ id, name, type, bytes }) => [
        id,
        name,
        type,
        bytes,
      ]),
      after: await admin.api.connections.agentDocuments(claire.id),
      removedAgain: await outcome(
        admin.api.connections.removeAgentDocument(claire.id, added.id)
      ),
      recorded: recorded.map(({ action, detail }) => [action, detail]),
      named: JSON.stringify(recorded).includes("confidential"),
      quoted: JSON.stringify(recorded).includes("signatures"),
    }).toStrictEqual({
      refused: ["role.forbidden", "role.forbidden"],
      refusedRemove: "role.forbidden",
      keptAfterRefusals: 1,
      listed: [[added.id, fileName, "md", file.bytes.byteLength]],
      after: [],
      removedAgain: "agent.document_unknown",
      recorded: [
        [
          "agent.document.added",
          { documentId: added.id, type: "md", bytes: file.bytes.byteLength },
        ],
        [
          "agent.document.removed",
          { documentId: added.id, type: "md", bytes: file.bytes.byteLength },
        ],
      ],
      named: false,
      quoted: false,
    });
  });

  it("take only files that are what their names say, one under each name, as many as an agent is given", async () => {
    const admin = await signedInApi(idp, "admin");
    const claire = await agentFor(admin, "Claire");
    const add = async (name: string, bytes: Uint8Array) =>
      await outcome(
        admin.api.connections.addAgentDocument(claire.id, { name, bytes })
      );

    const outcomes = {
      notPdf: await add("policy.pdf", utf8("not a PDF")),
      noType: await add("policy.exe", utf8("MZ")),
      empty: await add("empty.md", utf8("   ")),
      unknownAgent: await outcome(
        admin.api.connections.addAgentDocument("nobody-made-this", {
          name: "a.md",
          bytes: utf8("a"),
        })
      ),
      first: await add("a.md", utf8("a")),
      // The same file again, as a caller whose answer was lost sends it.
      again: await add("a.md", utf8("a")),
      sameName: await add("a.md", utf8("another")),
    };
    // All at once.
    const more = await Promise.all(
      Array.from(
        { length: manyDocuments },
        async (_each, index) =>
          await add(`more-${index}.md`, utf8(`more ${index}`))
      )
    );
    const listed = await admin.api.connections.agentDocuments(claire.id);

    expect({
      outcomes,
      more: more.every((ended) => ended === "ok"),
      listed: listed.length,
      oldestFirst: listed[0]?.name,
    }).toStrictEqual({
      outcomes: {
        notPdf: "agent.document_unsupported",
        noType: "agent.document_unsupported",
        empty: "upload.no_text",
        unknownAgent: "agent.unknown",
        first: "ok",
        again: "ok",
        sameName: "agent.document_named",
      },
      more: true,
      listed: manyDocuments + 1,
      oldestFirst: "a.md",
    });
  });

  it("hold together no more text than an agent keeps, however they are added, until one is removed", async () => {
    const admin = await signedInApi(idp, "admin");
    const claire = await agentFor(admin, "Claire");
    const add = async (name: string, bytes: Uint8Array) =>
      await outcome(
        admin.api.connections.addAgentDocument(claire.id, { name, bytes })
      );
    // Each as much text as one document holds.
    const large = utf8("a".repeat(chatFileTextMaxBytes));
    const room = agentDocumentsTextMaxBytes / chatFileTextMaxBytes;

    // All at once, one more than there is room for: the insert itself
    // holds the most, so they never pass together.
    const filled = await Promise.all(
      Array.from(
        { length: room + 1 },
        async (_each, index) => await add(`large-${index}.txt`, large)
      )
    );
    const past = await add("small.txt", utf8("one more word"));
    const keptWhenFull = await admin.api.connections.agentDocuments(claire.id);
    const [first] = keptWhenFull;
    if (first === undefined) {
      throw new Error("No document was kept");
    }
    await admin.api.connections.removeAgentDocument(claire.id, first.id);

    expect({
      added: filled.filter((ended) => ended === "ok").length,
      refused: filled.filter((ended) => ended !== "ok"),
      past,
      keptWhenFull: keptWhenFull.length,
      afterRemoving: await add("small.txt", utf8("one more word")),
    }).toStrictEqual({
      added: room,
      refused: ["agent.documents_full"],
      past: "agent.documents_full",
      keptWhenFull: room,
      afterRemoving: "ok",
    });
  });

  it("go with their agent when it is deleted, and none is added to it after", async () => {
    const admin = await signedInApi(idp, "admin");
    const claire = await agentFor(admin, "Claire");
    await admin.api.connections.addAgentDocument(claire.id, {
      name: "a.md",
      bytes: utf8("a"),
    });
    await admin.api.connections.deleteAgent(claire.id);

    expect({
      kept: await keptFor(claire.id),
      added: await outcome(
        admin.api.connections.addAgentDocument(claire.id, {
          name: "b.md",
          bytes: utf8("b"),
        })
      ),
      listed: await outcome(admin.api.connections.agentDocuments(claire.id)),
    }).toStrictEqual({
      kept: 0,
      added: "agent.unknown",
      listed: "agent.unknown",
    });
  });

  it("are removed from the first agent, which has no row until it is changed, as from any other", async () => {
    const admin = await signedInApi(idp, "admin");
    const added = await admin.api.connections.addAgentDocument(firstAgentId, {
      name: "a.md",
      bytes: utf8("a"),
    });
    await admin.api.connections.removeAgentDocument(firstAgentId, added.id);

    expect({
      listed: await admin.api.connections.agentDocuments(firstAgentId),
      kept: await keptFor(firstAgentId),
      recorded: await recordedOf(added.id),
    }).toStrictEqual({
      listed: [],
      kept: 0,
      recorded: ["agent.document.added", "agent.document.removed"],
    });
  });

  it("are removed from a person's own agent by its owner while it is theirs, and kept once the company took it on", async () => {
    const ann = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mine = await ann.api.connections.makeOwnAgent({
      name: "Scribe",
      face: "orb-evergreen",
      job: "Drafts my weekly notes.",
      modelRole: null,
    });
    const add = async (name: string) =>
      await ann.api.connections.addAgentDocument(mine.id, {
        name,
        bytes: utf8(name),
      });
    const removed = await add("a.md");
    const kept = await add("b.md");
    await ann.api.connections.removeAgentDocument(mine.id, removed.id);
    const listedWhileHers = await ann.api.connections.agentDocuments(mine.id);
    await ann.api.connections.offerOwnAgent(mine.id, true);
    await admin.api.connections.adoptAgent(mine.id);

    expect({
      listedWhileHers: listedWhileHers.map(({ id }) => id),
      removedAfter: await outcome(
        ann.api.connections.removeAgentDocument(mine.id, kept.id)
      ),
      kept: await keptFor(mine.id),
      recordedRemoved: await recordedOf(removed.id),
      recordedKept: await recordedOf(kept.id),
    }).toStrictEqual({
      listedWhileHers: [kept.id],
      removedAfter: "role.forbidden",
      kept: 1,
      recordedRemoved: ["agent.document.added", "agent.document.removed"],
      recordedKept: ["agent.document.added"],
    });
  });

  it("removed twice at once are removed once, recorded once, and only one removal is answered as done", async () => {
    const admin = await signedInApi(idp, "admin");
    const added = await admin.api.connections.addAgentDocument(firstAgentId, {
      name: "a.md",
      bytes: utf8("a"),
    });
    const removals = await Promise.all([
      outcome(
        admin.api.connections.removeAgentDocument(firstAgentId, added.id)
      ),
      outcome(
        admin.api.connections.removeAgentDocument(firstAgentId, added.id)
      ),
    ]);

    expect({
      removals: removals.toSorted(),
      kept: await keptFor(firstAgentId),
      recorded: await recordedOf(added.id),
    }).toStrictEqual({
      removals: ["agent.document_unknown", "ok"],
      kept: 0,
      recorded: ["agent.document.added", "agent.document.removed"],
    });
  });
});
