import { productionInterviewAgent } from "@grasp-os/shared/interview-context";
import type {
  InterviewerVersionInput,
  LabInvite,
} from "@grasp-os/shared/interview-lab";
import { labCommandSchema } from "@grasp-os/shared/interview-lab";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { ZodError } from "zod";

import { InterviewerVersions } from "../src/versions.ts";

const invite: LabInvite = {
  name: "Sam",
  team: "Support",
  company: "Example",
  title: "Specialist",
  locale: "en",
  kind: "own",
  version: "Pilot",
  retentionDays: 7,
};

const pilot: InterviewerVersionInput = {
  label: "Pilot",
  agentId: "agent_saved",
  promptVersion: "prompt-3",
  model: "model-1",
  voice: "voice-2",
  conversationSettings: "settings-4",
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
          versions.add({ ...pilot, agentId }, "a@grasp.test", 1)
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
    await expect(add({ ...pilot, voice: "voice-3" })).resolves.toMatchObject({
      type: "error",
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
});
