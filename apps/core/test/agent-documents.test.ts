import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { firstAgentId } from "../src/agents/agents.ts";
import { dropOwnAgentsOf } from "../src/agents/builder.ts";
import { dropAgentWakesFor } from "../src/agents/wakes.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { keptAgent } from "./instruction-saves.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// A guessed agent or document ID must not reveal or delete another person's
// file. Only a successful deletion should be recorded, without name or text.
const idp = mockIdp();
const seed = async (agentId: string) => {
  const id = crypto.randomUUID();
  const addedAt = Date.now();
  await env.DB.prepare(
    "INSERT INTO agent_documents (id,agent_id,name,type,bytes,text,added_by,added_at) VALUES (?,?,'notes.md','text/markdown',6,'secret','test',?)"
  )
    .bind(id, agentId, addedAt)
    .run();
  return {
    id,
    name: "notes.md",
    type: "text/markdown",
    bytes: 6,
    addedAt: new Date(addedAt).toISOString(),
  };
};
/** How many documents core keeps for `agentId`. */
const keptFor = async (agentId: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS documents FROM agent_documents WHERE agent_id = ?"
  )
    .bind(agentId)
    .first<{ documents: number }>();
  return row?.documents ?? 0;
};

describe("previous agent documents", () => {
  it("lists only authorized records and metadata, deletes their text once and audits each deletion", async () => {
    const {
      api: { connections: admin },
    } = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "user");
    const { connections: mine } = owner.api;
    const {
      api: { connections: other },
    } = await signedInApi(idp, "user");
    const personal = await keptAgent(undefined, owner.userId);
    const company = await keptAgent();
    const own = await seed(personal);
    const shared = await seed(company);
    const first = await seed(firstAgentId);
    const companyAgents = await admin.agents();
    const personalAgents = await mine.ownAgents();
    expect({
      company: companyAgents.map((a) => a.id),
      personal: personalAgents.map((a) => a.id),
      other: await other.ownAgents(),
    }).toStrictEqual({
      company: [firstAgentId, company],
      personal: [personal],
      other: [],
    });
    expect({
      list: await outcome(mine.agents()),
      record: await outcome(admin.agent(personal)),
      listByAdmin: await outcome(admin.agentDocuments(personal)),
      deleteByAdmin: await outcome(admin.deleteAgentDocument(personal, own.id)),
      listByOther: await outcome(other.agentDocuments(personal)),
      deleteByOther: await outcome(other.deleteAgentDocument(personal, own.id)),
      listByMember: await outcome(mine.agentDocuments(company)),
      deleteByMember: await outcome(
        mine.deleteAgentDocument(company, shared.id)
      ),
      guessedPersonal: await outcome(
        admin.deleteAgentDocument(company, own.id)
      ),
      guessedCompany: await outcome(
        mine.deleteAgentDocument(personal, shared.id)
      ),
    }).toStrictEqual({
      list: "role.forbidden",
      record: "agent.not_found",
      listByAdmin: "agent.not_found",
      deleteByAdmin: "agent.not_found",
      listByOther: "role.forbidden",
      deleteByOther: "role.forbidden",
      listByMember: "role.forbidden",
      deleteByMember: "role.forbidden",
      guessedPersonal: "agent.document_not_found",
      guessedCompany: "agent.document_not_found",
    });
    expect({
      own: await mine.agentDocuments(personal),
      company: await admin.agentDocuments(company),
      first: await admin.agentDocuments(firstAgentId),
    }).toStrictEqual({ own: [own], company: [shared], first: [first] });
    await mine.deleteAgentDocument(personal, own.id);
    await admin.deleteAgentDocument(company, shared.id);
    const removals = await Promise.all([
      outcome(admin.deleteAgentDocument(firstAgentId, first.id)),
      outcome(admin.deleteAgentDocument(firstAgentId, first.id)),
    ]);
    expect(removals.toSorted()).toStrictEqual([
      "agent.document_not_found",
      "ok",
    ]);
    await expect(
      Promise.all([personal, company, firstAgentId].map(keptFor))
    ).resolves.toStrictEqual([0, 0, 0]);
    const events = await allEvents();
    for (const document of [own, shared, first]) {
      expect(
        events
          .filter(({ detail }) => detail?.documentId === document.id)
          .map(({ action, detail }) => ({ action, detail }))
      ).toStrictEqual([
        {
          action: "agent.document.removed",
          detail: {
            documentId: document.id,
            type: document.type,
            bytes: document.bytes,
          },
        },
      ]);
    }
  });

  it("erases personal records, their text and the person's wakes while preserving company records", async () => {
    const admin = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "user");
    const personal = await keptAgent(undefined, owner.userId);
    const company = await keptAgent();
    await seed(personal);
    const kept = await seed(company);
    await env.DB.prepare(
      "INSERT INTO agent_wakes (id,agent_id,cron,time_zone,person_id,opening,state,made_by,made_at,changed_by,changed_at) VALUES (?,?,'0 9 * * *','UTC',?,'Read notes','on','test',0,'test',0)"
    )
      .bind(crypto.randomUUID(), company, owner.userId)
      .run();
    const before = await admin.api.connections.agent(company);
    expect(before.wakes).toMatchObject([{ opening: "Read notes" }]);
    await dropOwnAgentsOf(env, owner.userId);
    await dropAgentWakesFor(env, owner.userId);
    await expect(keptFor(personal)).resolves.toBe(0);
    await expect(owner.api.connections.ownAgents()).resolves.toStrictEqual([]);
    const after = await admin.api.connections.agent(company);
    expect(after.wakes).toStrictEqual([]);
    await expect(
      admin.api.connections.agentDocuments(company)
    ).resolves.toStrictEqual([kept]);
  });
});
