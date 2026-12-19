import { productionInterviewAgent } from "@grasp-os/shared/interview-context";
import type {
  InterviewerVersionInput,
  StaffInvite,
} from "@grasp-os/shared/interview-lab";
import {
  agentPrivacyProblem,
  agentVersionInput,
  labCommandSchema,
} from "@grasp-os/shared/interview-lab";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { ZodError } from "zod";

import { InterviewerVersions } from "../src/versions.ts";

const invite: StaffInvite = {
  name: "Sam",
  version: "Pilot",
  retentionDays: 7,
};

const pilot: InterviewerVersionInput = {
  label: "Pilot",
  agentId: "agent_saved",
  promptVersion: "agtvrsn_saved",
  model: "gpt-4o-mini",
  voice: "voice_week",
  conversationSettings: "agtvrsn_saved",
  providerRecordingOff: true,
  providerRetentionDays: 0,
};

const store = () => env.LAB.getByName("research");
const add = async (version: InterviewerVersionInput, staff = "a@grasp.test") =>
  await store().manage(staff, { action: "addVersion", version });
const archive = async (label: string) =>
  await store().manage("b@grasp.test", { action: "archiveVersion", label });
const research = async () => {
  const result = await store().manage("staff", { action: "research" });
  if (result.type !== "research") {
    throw new Error(JSON.stringify(result));
  }
  return result;
};

const parse = (version: unknown) =>
  labCommandSchema.safeParse({ action: "addVersion", version }).success;

describe("interviewer versions", () => {
  beforeEach(reset);

  it("accepts only a complete, provider-safe configuration", () => {
    expect(parse(pilot)).toBeTruthy();
    for (const change of [
      { agentId: productionInterviewAgent },
      { agentId: "agent saved" },
      { providerRecordingOff: false },
      { providerRetentionDays: 31 },
      { providerRetentionDays: 1.5 },
      { voice: "" },
      { label: "" },
      { extra: "field" },
    ]) {
      expect(parse({ ...pilot, ...change })).toBeFalsy();
    }
  });

  it("never stores client interviews' agent, however it is added", async () => {
    await research();
    const stored = await runInDurableObject(store(), (_, state) => {
      const versions = new InterviewerVersions(drizzle(state.storage));
      for (const agentId of [productionInterviewAgent, "agent_x&agent_id=y"]) {
        expect(() =>
          versions.add({ ...pilot, agentId }, "a@grasp.test", 1, {
            providerVersionId: null,
            zeroRetentionMode: false,
          })
        ).toThrow(ZodError);
      }
      return versions.list();
    });
    expect(stored).toStrictEqual([]);
  });

  it("refuses to create an interview before its version is added", async () => {
    await expect(
      store().manage("staff", { action: "create", invite })
    ).resolves.toStrictEqual({
      type: "error",
      message: "Add an interviewer version before creating an interview.",
    });
  });

  it("pins the issued configuration and refuses to reuse a label", async () => {
    await expect(add(pilot)).resolves.toStrictEqual({ type: "done" });
    await expect(add(pilot)).resolves.toMatchObject({
      type: "error",
      code: "label_taken",
    });
    const created = await store().manage("staff", { action: "create", invite });
    if (created.type !== "created") {
      throw new Error(JSON.stringify(created));
    }
    const { agentId: _, label: __, ...metadata } = pilot;
    await expect(
      store().manage("staff", { action: "read", id: created.id })
    ).resolves.toMatchObject({
      interview: {
        agent: "agent_saved",
        configuration: {
          promptVersion: metadata.promptVersion,
          model: metadata.model,
          voice: metadata.voice,
          conversationSettings: metadata.conversationSettings,
          assignmentMode: "manual",
          activeVersions: ["Pilot"],
          recordingEnabled: false,
          trainingAllowed: false,
        },
      },
    });
    await expect(research()).resolves.toMatchObject({
      versions: [
        {
          ...pilot,
          createdBy: "a@grasp.test",
          archivedAt: null,
          archivedBy: null,
        },
      ],
    });
  });

  it("archives a version once, keeps it listed, and audits both changes", async () => {
    await add(pilot);
    const results = [
      await archive("Pilot"),
      await archive("Pilot"),
      await archive("Missing"),
      await add(pilot),
      await store().manage("staff", { action: "create", invite }),
    ];
    expect(results.map(({ type }) => type)).toStrictEqual([
      "done",
      "error",
      "error",
      "error",
      "error",
    ]);
    await expect(research()).resolves.toMatchObject({
      versions: [{ label: "Pilot", archivedBy: "b@grasp.test" }],
    });
    await expect(
      runInDurableObject(store(), (_, state) =>
        state.storage.sql
          .exec<{ action: string; staff: string; interview: string | null }>(
            "SELECT action, staff_email AS staff, interview_id AS interview FROM access_log WHERE action LIKE '%Version' ORDER BY id"
          )
          .toArray()
      )
    ).resolves.toStrictEqual([
      { action: "addVersion", staff: "a@grasp.test", interview: null },
      { action: "archiveVersion", staff: "b@grasp.test", interview: null },
    ]);
  });

  it("refuses to activate a version that is missing or archived", async () => {
    const { settings } = await research();
    const activate = async (versions: string[]) => {
      const { settings: expected } = await research();
      return await store().manage("staff", {
        action: "settings",
        expected,
        settings: { ...settings, publicRegistration: true, versions },
      });
    };
    await expect(activate(["Pilot"])).resolves.toMatchObject({
      type: "error",
    });
    await add(pilot);
    await expect(activate(["Pilot"])).resolves.toStrictEqual({ type: "done" });
    await archive("Pilot");
    await expect(research()).resolves.toMatchObject({
      settings: { publicRegistration: false, versions: [] },
    });
    await expect(activate(["Pilot"])).resolves.toMatchObject({
      type: "error",
    });
  });

  it("lists agent pages, inspects settings and saves only verified versions", async () => {
    const lab = store();
    const staff = "c@grasp.test";
    const first = await lab.manage(staff, { action: "listAgents" });
    expect(first).toStrictEqual({
      type: "agents",
      agents: [{ agentId: "agent_week", name: "Week" }],
      nextCursor: "next+page=",
    });
    await expect(
      lab.manage(staff, { action: "listAgents", cursor: "next+page=" })
    ).resolves.toStrictEqual({
      type: "agents",
      agents: [{ agentId: "agent_zero", name: "Zero" }],
    });
    const save = async (label: string, agentId: string) => {
      const result = await lab.manage(staff, {
        action: "inspectAgent",
        agentId,
      });
      if (result.type !== "agent") {
        throw new Error("Expected an agent");
      }
      expect(result).toStrictEqual({ type: "agent", agent: result.agent });
      const version = agentVersionInput(label, result.agent);
      if (!version) {
        throw new Error("Expected an eligible agent");
      }
      await expect(
        lab.manage(staff, {
          action: "addVersion",
          version,
          zeroRetentionMode: result.agent.zeroRetentionMode,
        })
      ).resolves.toStrictEqual({ type: "done" });
    };
    await save("Week", "agent_week");
    await save("Zero", "agent_zero");
    const { versions } = await research();
    expect(versions).toMatchObject([
      { label: "Week", providerRetentionDays: 7, createdBy: staff },
      { label: "Zero", providerRetentionDays: 0, createdBy: staff },
    ]);
    await expect(
      runInDurableObject(lab, (_, state) =>
        state.storage.sql
          .exec(
            "SELECT action FROM access_log WHERE staff_email = ? ORDER BY id",
            staff
          )
          .toArray()
      )
    ).resolves.toStrictEqual(
      [
        "listAgents",
        "listAgents",
        "inspectAgent",
        "addVersion",
        "inspectAgent",
        "addVersion",
      ].map((action) => ({ action }))
    );
  });

  it("rejects a switch between zero retention mode and scheduled deletion at zero days", async () => {
    const results = [
      await store().manage("a@grasp.test", {
        action: "addVersion",
        version: pilot,
        zeroRetentionMode: true,
      }),
      await add({ ...pilot, agentId: "agent_zero" }),
    ];
    for (const result of results) {
      expect(result.type === "error" && result.message).toContain(
        "The agent’s settings changed"
      );
    }
    const { versions } = await research();
    expect(versions).toStrictEqual([]);
  });

  it.each([
    { model: "different" },
    { voice: "different" },
    { promptVersion: "different" },
    { conversationSettings: "different" },
    { providerRetentionDays: 7 },
  ])("rejects a stale or forged selection %j", async (change) => {
    await expect(add({ ...pilot, ...change })).resolves.toMatchObject({
      type: "error",
    });
    const { versions } = await research();
    expect(versions).toStrictEqual([]);
  });

  it.each(["agent_unset", "agent_disabled"])(
    "requires transcript and PII deletion when inspecting and saving %s",
    async (agentId) => {
      const result = await store().manage("a@grasp.test", {
        action: "inspectAgent",
        agentId,
      });
      if (result.type !== "agent") {
        throw new Error("Expected an agent");
      }
      const problem = agentPrivacyProblem(result.agent);
      expect(problem).toContain("Delete Transcript and Derived Fields (PII)");
      expect(agentVersionInput(pilot.label, result.agent)).toBeNull();
      await expect(add({ ...pilot, agentId })).resolves.toStrictEqual({
        type: "error",
        message: problem,
      });
      const { versions } = await research();
      expect(versions).toStrictEqual([]);
    }
  );

  it("refuses an agent ElevenLabs records, keeps too long or doesn't know, saying what to change", async () => {
    const refused = await Promise.all(
      ["agent_recorded", "agent_forever", "agent_ninety", "agent_missing"].map(
        async (agentId) =>
          await add({ ...pilot, label: agentId, agentId }).then((result) =>
            result.type === "error" ? result.message : result.type
          )
      )
    );
    const { versions } = await research();
    expect({
      refused,
      stored: versions,
    }).toStrictEqual({
      refused: [
        expect.stringContaining("Turn off voice recording"),
        expect.stringContaining("without limit"),
        expect.stringContaining("90 days. Set retention to 0–30 days"),
        expect.stringContaining("ElevenLabs has no agent with this ID"),
      ],
      stored: [],
    });
  });

  it.each([
    "agent_outage",
    "agent_busy",
    "agent_redirect",
    "agent_incomplete",
    "agent_default",
    "agent_invalid",
  ])("blocks manual assertions for %s", async (agentId) => {
    await expect(add({ ...pilot, agentId })).resolves.toMatchObject({
      type: "error",
    });
    const { versions } = await research();
    expect(versions).toStrictEqual([]);
  });

  it("commits one version and one audit event when two staff race to save a label", async () => {
    const staff = ["first@grasp.test", "second@grasp.test"];
    const results = await Promise.all(
      staff.map(async (email) => await add(pilot, email))
    );
    expect(results.map(({ type }) => type).toSorted()).toStrictEqual([
      "done",
      "error",
    ]);
    const winner = staff[results.findIndex(({ type }) => type === "done")];
    const { versions } = await research();
    expect(versions).toMatchObject([{ createdBy: winner }]);
    await expect(
      runInDurableObject(store(), (_, state) =>
        state.storage.sql
          .exec(
            "SELECT staff_email FROM access_log WHERE action = 'addVersion'"
          )
          .toArray()
      )
    ).resolves.toStrictEqual([{ staff_email: winner }]);
  });

  it.each(["agent_scoped", "agent_denied"])(
    "requires agent read permission to save %s",
    async (agentId) => {
      const result = await add({ ...pilot, agentId });
      expect(result.type === "error" && result.message).toContain(
        "permission to read"
      );
      const { versions } = await research();
      expect(versions).toStrictEqual([]);
    }
  );

  it("rejects employee agents and oversized cursors at the staff boundary", () => {
    expect(
      labCommandSchema.safeParse({
        action: "inspectAgent",
        agentId: productionInterviewAgent,
      }).success
    ).toBeFalsy();
    expect(
      labCommandSchema.safeParse({
        action: "listAgents",
        cursor: "x".repeat(1025),
      }).success
    ).toBeFalsy();
  });
});
