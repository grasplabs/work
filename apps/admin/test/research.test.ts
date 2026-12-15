import { isLabService } from "@grasp-os/shared/interview-lab";
import type { LabCommand, PersonaInput } from "@grasp-os/shared/interview-lab";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { accessJwt, mockAccess } from "../../deployer/test/access.ts";
import { manageInterview } from "../src/research/manage.ts";
import { callServerFn } from "./pages.ts";

mockAccess();

// Every persona revision, as staff read them through the admin.
const personas = async () => {
  const result = await callServerFn(manageInterview, { action: "research" });
  if (result.type !== "research") {
    throw new Error("Could not read Research");
  }
  return result.personas;
};

// A link grants access to the participant. Only staff can issue it, and
// neither the list nor a later read may disclose it to another caller.
describe("Research", () => {
  it("checks the staff pages audience again at the lab binding", async () => {
    const service: unknown = env.INTERVIEW_LAB;
    if (!isLabService(service)) {
      throw new Error("Missing lab binding");
    }
    const email = "staff@grasp.test";
    const list = { action: "list" } as const;
    await expect(service.manage("", list)).resolves.toMatchObject({
      type: "error",
    });
    await expect(
      service.manage(await accessJwt(email, { application: "mcp" }), list)
    ).resolves.toMatchObject({ type: "error" });
    await expect(
      service.manage(await accessJwt(email), list)
    ).resolves.toMatchObject({ type: "list" });
  });

  it("issues a personal link once and keeps the interview behind staff Access", async () => {
    // The interviewer version staff add before issuing any link.
    const version = `Stephen ${crypto.randomUUID()}`;
    const added = await callServerFn(manageInterview, {
      action: "addVersion",
      version: {
        label: version,
        agentId: "agent_test",
        promptVersion: "prompt-1",
        model: "model-1",
        voice: "voice-1",
        conversationSettings: "settings-1",
        providerRecordingOff: true,
        providerRetentionDays: 0,
      },
    });
    if (added.type !== "done") {
      throw new Error("Could not add an interviewer version");
    }
    const created = await callServerFn(manageInterview, {
      action: "create",
      invite: {
        name: "Maya",
        team: "",
        company: "",
        title: "",
        kind: "own",
        locale: "en",
        version,
        retentionDays: 30,
      },
    });
    if (created.type !== "created") {
      throw new Error("Could not issue a lab invite");
    }
    const { id, url } = created;
    // The token travels in the fragment, so no server ever logs it.
    const link = new URL(url);
    expect({
      origin: link.origin,
      path: link.pathname,
      query: link.search,
      token: /^#[\w-]{43}$/u.test(link.hash),
    }).toStrictEqual({
      origin: "https://research.test",
      path: `/interviews/${id}`,
      query: "",
      token: true,
    });
    const read = { action: "read", id } as const;
    await expect(
      callServerFn(manageInterview, read, { email: null })
    ).rejects.toThrow("403");
    const detail = await callServerFn(manageInterview, read);
    const list = await callServerFn(manageInterview, { action: "list" });
    expect(detail).toMatchObject({
      type: "detail",
      interview: { id, name: "Maya" },
    });
    expect(
      list.type === "list" && list.rows.some((row) => row.id === id)
    ).toBeTruthy();
    expect(JSON.stringify([detail, list])).not.toContain(url);
    await callServerFn(manageInterview, { action: "delete", id });
  });

  it("saves each persona edit as a new revision through the staff binding and refuses a stale one", async () => {
    const persona: PersonaInput = {
      name: "Ines",
      title: "Controller",
      company: "Northwind",
      team: "Finance",
      kind: "own",
      background: "Runs the monthly close.",
      facts: ["Closes the books on day five"],
    };
    const first = await personas();
    const before = new Set(first.map(({ id }) => id));
    await expect(
      callServerFn(manageInterview, { action: "savePersona", persona })
    ).resolves.toStrictEqual({ type: "done" });
    const saved = await personas();
    const created = saved.find(({ id }) => !before.has(id));
    if (created === undefined) {
      throw new Error("The persona wasn't saved");
    }
    const edit: LabCommand = {
      action: "savePersona",
      id: created.id,
      version: created.version,
      persona: { ...persona, facts: [...persona.facts, "Reports to the CFO"] },
    };
    await expect(callServerFn(manageInterview, edit)).resolves.toStrictEqual({
      type: "done",
    });
    await expect(callServerFn(manageInterview, edit)).resolves.toMatchObject({
      type: "error",
    });
    const all = await personas();
    const history = all.filter(({ id }) => id === created.id);
    expect(
      history.map(({ version, facts }) => ({ version, facts }))
    ).toStrictEqual([
      {
        version: created.version + 1,
        facts: ["Closes the books on day five", "Reports to the CFO"],
      },
      { version: created.version, facts: ["Closes the books on day five"] },
    ]);
  });
});
