import type { LabInvite } from "@grasp-os/shared/interview-lab";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

const invite: LabInvite = {
  name: "Sam",
  team: "Support",
  company: "Example",
  title: "Specialist",
  locale: "en",
  kind: "own",
  version: "pilot",
  retentionDays: 7,
};

const metadata = {
  promptVersion: "prompt-3",
  model: "model-1",
  voice: "voice-2",
  conversationSettings: "settings-4",
};

const configure = async (voice?: string) => {
  await runInDurableObject(env.LAB.getByName("research"), (instance) => {
    Reflect.set(instance, "env", {
      ...env,
      LAB_AGENTS: JSON.stringify({
        recordingEnabled: false,
        providerRetentionDays: 30,
        agents: { pilot: "agent_saved" },
        metadata:
          voice === undefined ? undefined : { pilot: { ...metadata, voice } },
      }),
    });
  });
};

describe("interviewer versions", () => {
  beforeEach(reset);

  it("preserves the issued configuration and refuses to reuse a label with a different voice", async () => {
    const store = env.LAB.getByName("research");
    await configure(metadata.voice);
    const created = await store.manage("staff", { action: "create", invite });
    if (created.type !== "created") {
      throw new Error(JSON.stringify(created));
    }
    await configure("voice-3");
    await expect(
      store.manage("staff", { action: "create", invite })
    ).resolves.toMatchObject({ type: "error" });
    await expect(
      store.manage("staff", { action: "list" })
    ).resolves.toMatchObject({ versions: [] });
    await expect(
      store.manage("staff", { action: "read", id: created.id })
    ).resolves.toMatchObject({
      interview: {
        agent: "agent_saved",
        configuration: {
          ...metadata,
          assignmentMode: "manual",
          activeVersions: ["pilot"],
          rubricRevision: "research-2",
          recordingEnabled: false,
          trainingAllowed: false,
        },
      },
    });
    await configure(metadata.voice);
    await expect(
      store.manage("staff", { action: "create", invite })
    ).resolves.toMatchObject({ type: "created" });
  });

  it("keeps the existing rubric for own work and verifies the pinned interviewer", async () => {
    const store = env.LAB.getByName("research");
    await runInDurableObject(store, (_, state) => {
      state.storage.kv.put("version:pilot", {
        ...metadata,
        agent: "agent_saved",
        rubricRevision: "research-2",
      });
    });
    await configure("different-voice");
    await expect(
      store.manage("staff", { action: "create", invite })
    ).resolves.toMatchObject({ type: "error" });
    await configure(metadata.voice);
    const created = await store.manage("staff", { action: "create", invite });
    if (created.type !== "created") {
      throw new Error("Missing invitation");
    }
    await expect(
      store.manage("staff", { action: "read", id: created.id })
    ).resolves.toMatchObject({
      interview: {
        configuration: { ...metadata, rubricRevision: "research-2" },
      },
    });
  });

  it("keeps agent-only pins usable without attributing new metadata to them", async () => {
    const store = env.LAB.getByName("research");
    await configure(metadata.voice);
    await runInDurableObject(store, (_, state) => {
      state.storage.kv.put("version:pilot", "agent_saved");
    });
    await expect(
      store.manage("staff", { action: "create", invite })
    ).resolves.toMatchObject({ type: "error" });
    await configure();
    const result = await store.manage("staff", { action: "create", invite });
    if (result.type !== "created") {
      throw new Error(JSON.stringify(result));
    }
    await expect(
      store.manage("staff", { action: "read", id: result.id })
    ).resolves.toMatchObject({
      interview: {
        configuration: {
          promptVersion: "unspecified",
          voice: "unspecified",
          model: "unspecified",
          conversationSettings: "unspecified",
        },
      },
    });
  });
});
