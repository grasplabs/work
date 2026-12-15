import {
  agentVersionInput,
  isLabService,
} from "@grasp-os/shared/interview-lab";
import type {
  LabCommand,
  LabRow,
  PersonaInput,
} from "@grasp-os/shared/interview-lab";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { accessJwt, mockAccess } from "../../deployer/test/access.ts";
import {
  manageInterview,
  readAllInterviews,
  readInterviews,
} from "../src/research/manage.ts";
import { researchAgents } from "./lab-settings.ts";
import { callServerFn } from "./pages.ts";

const inspectedVersion = async (label: string) => {
  const list = await callServerFn(manageInterview, { action: "listAgents" });
  if (list.type !== "agents" || !list.agents[0]) {
    throw new Error("Missing Research agent");
  }
  const read = await callServerFn(manageInterview, {
    action: "inspectAgent",
    agentId: list.agents[0].agentId,
  });
  const version =
    read.type === "agent" ? agentVersionInput(label, read.agent) : null;
  if (!version) {
    throw new Error("Cannot verify Research agent");
  }
  return version;
};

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
  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const { url } = request;
      const response = researchAgents(new URL(url));
      if (
        response &&
        request.method === "GET" &&
        (await request.text()) === ""
      ) {
        return response;
      }
      throw new Error(`Unexpected outbound request to ${url}`);
    });
  });
  mockAccess();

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
      version: await inspectedVersion(version),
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
      interview: {
        id,
        name: "Maya",
        configuration: { model: "claude-sonnet-4-5@20250929" },
      },
    });
    expect(
      list.type === "list" && list.rows.some((row) => row.id === id)
    ).toBeTruthy();
    expect(JSON.stringify([detail, list])).not.toContain(url);
    await callServerFn(manageInterview, { action: "delete", id });
  });

  it("adds an interviewer version once, archives it and reads every page of interviews in one call", async () => {
    const label = `Stephen ${crypto.randomUUID()}`;
    const version = await inspectedVersion(label);
    const add = { action: "addVersion", version } as const;
    await expect(callServerFn(manageInterview, add)).resolves.toStrictEqual({
      type: "done",
    });
    // A label is never reused.
    await expect(callServerFn(manageInterview, add)).resolves.toMatchObject({
      type: "error",
    });
    // More than the lab's page of 100, so the list takes two pages.
    const created = await Promise.all(
      Array.from({ length: 101 }, async (_, index) => {
        const result = await callServerFn(manageInterview, {
          action: "create",
          invite: {
            name: `Participant ${index}`,
            team: "",
            company: "",
            title: "",
            kind: "own",
            locale: "en",
            version: label,
            retentionDays: 30,
          },
        });
        if (result.type !== "created") {
          throw new Error("Could not issue a lab invite");
        }
        return result.id;
      })
    );
    const first = await callServerFn(manageInterview, { action: "list" });
    const all = await callServerFn(readInterviews);
    const ids = all.type === "list" ? all.rows.map(({ id }) => id) : [];
    expect({
      paged: first.type === "list" && first.before !== null,
      before: all.type === "list" ? all.before : "not a list",
      missing: created.filter((id) => !ids.includes(id)),
      once: new Set(ids).size === ids.length,
    }).toStrictEqual({ paged: true, before: null, missing: [], once: true });
    await expect(
      callServerFn(readInterviews, undefined, { email: null })
    ).rejects.toThrow("403");
    const archive = await callServerFn(manageInterview, {
      action: "archiveVersion",
      label,
    });
    const research = await callServerFn(manageInterview, {
      action: "research",
    });
    // An archived version takes no new invite.
    const late = await callServerFn(manageInterview, {
      action: "create",
      invite: {
        name: "Late",
        team: "",
        company: "",
        title: "",
        kind: "own",
        locale: "en",
        version: label,
        retentionDays: 30,
      },
    });
    expect({
      archive,
      archived:
        research.type === "research"
          ? research.versions.find((each) => each.label === label)
          : undefined,
      late: late.type,
    }).toMatchObject({
      archive: { type: "done" },
      archived: {
        ...version,
        createdBy: "staff@grasp.test",
        archivedBy: "staff@grasp.test",
      },
      late: "error",
    });
    await Promise.all(
      created.map(
        async (id) =>
          await callServerFn(manageInterview, { action: "delete", id })
      )
    );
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

  it("stops paging on a stagnant cursor, empty non-terminal page, or page bound", async () => {
    const row: LabRow = {
      id: "row-1",
      name: "Ada",
      team: "",
      title: "",
      company: "",
      locale: "en",
      kind: "own",
      version: "v1",
      retentionDays: 30,
      status: "invited",
      createdAt: 1,
      completedAt: null,
      expiresAt: 2,
      durationMs: 0,
      rating: null,
      facts: 0,
      corrections: 0,
      turns: 0,
      review: null,
    };
    const stagnant = await readAllInterviews(
      async () =>
        await Promise.resolve({ type: "list", rows: [row], before: 50 }),
      5
    );
    const empty = await readAllInterviews(
      async () => await Promise.resolve({ type: "list", rows: [], before: 50 }),
      5
    );
    let cursor = 100;
    const bounded = await readAllInterviews(async () => {
      cursor -= 1;
      return await Promise.resolve({
        type: "list",
        rows: [row],
        before: cursor,
      });
    }, 3);
    expect([stagnant.type, empty.type, bounded.type]).toStrictEqual([
      "error",
      "error",
      "error",
    ]);
  });
});
