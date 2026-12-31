import { mailError } from "@grasp-os/mail/sender";
import { randomToken } from "@grasp-os/shared/encoding";
import {
  agentVersionInput,
  labNoticeFor,
} from "@grasp-os/shared/interview-lab";
import { factRevision } from "@grasp-os/shared/interview-links";
import type { InterviewSave } from "@grasp-os/shared/interview-links";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { grader } from "../src/providers.ts";
import { rowRevision } from "../src/record.ts";
import { join, upload } from "./audio.ts";
import {
  origin,
  invite,
  openVoice,
  manage,
  create,
  post,
  success,
  claim,
  selfChoice,
  providerResponse,
  resetLab,
  setPreviousNotice,
  storedInterview,
  storeInterview,
} from "./interview.ts";
import type { Browser } from "./interview.ts";

const assignedChoice = {
  action: "chooseInterview",
  input: { role: "assigned", locale: "nl" },
};
const voiceAgreement = { action: "agreeVoiceProcessing", input: 1 };
const labNotice = labNoticeFor(undefined, "benchmarked");
const closeCall = async (browser: Browser) => {
  const pass = await join(browser);
  await success(
    await post(browser, "interview", { action: "closeVoice", input: pass })
  );
  return { ...browser, pass, at: Date.now(), clip: crypto.randomUUID() };
};
const recordCall = async (browser: Browser) => {
  await expect(upload(await closeCall(browser))).resolves.toBe(204);
};

const save: InterviewSave = {
  version: 0,
  progress: {
    person: "progress",
    told: true,
    mode: "talk",
    lines: [{ from: "person", text: "I answer questions." }],
    facts: [],
    phase: "steps",
    wants: "answer",
    startedAt: 100,
    confirmed: 0,
    adding: false,
    addedAt: 0,
  },
};

const line = { interview: {}, language: "en", text: "Hi", stream: true };
const refused = async (response: Response, code?: string) => {
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  const error = z
    .strictObject({ code: z.string().min(1) })
    .parse(await response.json());
  expect(error.code).toMatch(code ?? /^interview[.]/u);
};

const research = async () => {
  const result = await manage({ action: "research" });
  if (result.type !== "research") {
    throw new Error("Missing research catalog");
  }
  return result;
};

const verifiedEnrollment = () => {
  const request = globalThis.fetch;
  const verified = providerResponse({
    success: true,
    action: "enroll",
    hostname: "interviews.test",
  });
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) =>
      new URL(input instanceof Request ? input.url : input).hostname ===
      "challenges.cloudflare.com"
        ? await verified(input, init)
        : await request(input, init)
    );
};

const mailbox = async (
  messageId = "test-message",
  missing?: "voice" | "audio" | "email"
) => {
  const messages: string[] = [];
  await runInDurableObject(env.LAB.getByName("research"), (instance) => {
    Reflect.set(instance, "env", {
      ...env,
      RESEARCH_AUDIO: missing === "audio" ? undefined : env.RESEARCH_AUDIO,
      LAB_ELEVENLABS_KEY:
        missing === "voice" ? undefined : env.LAB_ELEVENLABS_KEY,
      LAB_TURNSTILE_SECRET: "test-secret",
      LAB_TURNSTILE_SITE_KEY: "test-site",
      RESEARCH_MAIL:
        missing === "email"
          ? undefined
          : {
              send: ({ text }: { text: string }) => {
                messages.push(text);
                return { messageId };
              },
            },
    });
  });
  return messages;
};

const fromMessage = (message?: string) => {
  const link = message?.split("\n").find((value) => value.startsWith(origin));
  if (link === undefined) {
    throw new Error("Missing invitation link");
  }
  const url = new URL(link);
  return {
    id: z.uuid().parse(url.pathname.split("/").at(-1)),
    token: url.hash.slice(1),
    cookie: `__Host-lab=${randomToken()}`,
  };
};

const registerAgent = async (agentId: string) => {
  const inspected = await manage({ action: "inspectAgent", agentId });
  if (inspected.type !== "agent") {
    throw new Error("Missing test agent");
  }
  const version = agentVersionInput("Second version", inspected.agent);
  if (!version) {
    throw new Error("Missing verified version");
  }
  await expect(
    manage({
      action: "addVersion",
      version,
      zeroRetentionMode: inspected.agent.zeroRetentionMode,
    })
  ).resolves.toStrictEqual({ type: "done" });
  return version.label;
};

const testAgent = (agentId: string, versionId: string | null, days: number) =>
  providerResponse({
    agent_id: agentId,
    version_id: versionId,
    conversation_config: {
      agent: { prompt: { llm: "gpt-4o-mini", prompt: "Updated prompt" } },
      tts: { voice_id: "voice_week" },
    },
    platform_settings: {
      privacy: {
        record_voice: false,
        retention_days: days,
        delete_transcript_and_pii: true,
      },
    },
  });

const startRole = async (
  retentionDays = invite.retentionDays,
  version = invite.version
) => {
  const name = "Robin Day";
  await manage({
    action: "savePersona",
    id: crypto.randomUUID(),
    persona: {
      name,
      team: "Dispatch",
      company: "Example",
      title: "Dispatcher",
      kind: "own",
      background: "You plan local deliveries.",
      facts: ["I plan the morning routes.", "I send late parcels by bike."],
      factGuides: [
        { topic: "responsibilities", depth: "surface" },
        { topic: "exceptions", depth: "hidden" },
      ],
    },
  });
  const { personas } = await research();
  const role = personas.find((item) => item.name === name);
  if (!role) {
    throw new Error("Missing persona");
  }
  const result = await manage({
    action: "create",
    invite: {
      ...invite,
      version,
      retentionDays,
      persona: { id: role.id, version: role.version, variant: "distracted" },
    },
  });
  if (result.type !== "created") {
    throw new Error("Missing invitation");
  }
  const browser = fromMessage(result.url);
  await success(await post(browser, "session", { token: browser.token }));
  await success(await post(browser, "interview", assignedChoice));
  await success(
    await post(browser, "interview", {
      action: "participate",
      record: true,
      input: labNoticeFor(role, "benchmarked"),
      training: true,
    })
  );
  return { role, browser };
};

/** Mistral's answer that grades `scoredRole`'s interview. */
const roleGrade = (evaluation: unknown) =>
  providerResponse({
    choices: [
      {
        finish_reason: "stop",
        message: { content: JSON.stringify(evaluation) },
      },
    ],
  });

const scoredRole = async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const evaluation = {
    coverage: "mixed",
    flow: "good",
    understanding: "good",
    problems: ["cut_short"],
    findings: [],
    adherence: { rating: "unclear", lines: [] },
    consistency: { rating: "consistent", lines: [1] },
    accuracy: [{ evidence: 0, verdict: "supported", line: 1 }],
    matches: [
      {
        target: 0,
        evidence: 0,
        discovery: "prompted",
        answer: 1,
        question: 0,
      },
    ],
  };
  const { role, browser } = await startRole();
  await recordCall(browser);
  const provider = vi
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(roleGrade(evaluation));
  try {
    const store = env.LAB.getByName("research");
    await runInDurableObject(store, (instance) => {
      Reflect.set(instance, "env", { ...env, LAB_MISTRAL_KEY: "test" });
    });
    const [text] = role.facts;
    if (text === undefined) {
      throw new Error("Missing role facts");
    }
    const fact = { id: "f1", tag: "step" as const, text, record: text };
    const progress = {
      ...save.progress,
      person: "completed",
      lines: [
        { from: "stephen", text: "What do you do?" },
        { from: "person", text },
      ],
      facts: [fact],
    };
    await success(
      await post(browser, "interview", {
        action: "save",
        input: { version: 0, progress },
      })
    );
    await success(
      await post(browser, "interview", {
        action: "approve",
        input: [{ id: fact.id, revision: await factRevision(fact) }],
      })
    );
    vi.setSystemTime(Date.now() + 3000);
    await runDurableObjectAlarm(store);
    return { browser, text, fact, progress, store, evaluation };
  } finally {
    provider.mockRestore();
    vi.useRealTimers();
  }
};

const day = 86_400_000;
const readInterview = async (id: string) => {
  const result = await manage({ action: "read", id });
  if (result.type !== "detail") {
    throw new Error("Missing interview");
  }
  return result.interview;
};
const storedRecord = async ({ id }: Browser) =>
  await runInDurableObject(env.LAB.getByName("research"), (_, ctx) =>
    storedInterview(ctx, id)
  );

/** A call recorded when the given notice was current. */
const agreed = async (notice = labNotice) => {
  const role = notice % 2 === 1 ? await startRole() : undefined;
  const browser = role?.browser ?? (await claim());
  if (!role) {
    await success(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNotice,
        training: true,
      })
    );
  }
  await recordCall(browser);
  await setPreviousNotice(browser, notice);
  return browser;
};
const complete = async (browser: Browser) =>
  await success(
    await post(browser, "interview", {
      action: "save",
      recordingProtocol: 2,
      input: { ...save, progress: { ...save.progress, person: "completed" } },
    })
  );
/** An own-work interview invited by email and agreed to: its link, and the claim's cookie. */
const emailed = async (retentionDays: number) => {
  const messages = await mailbox();
  await manage({
    action: "email",
    invite: { ...invite, retentionDays },
    emails: ["alex@example.com"],
    message: "Thanks for helping",
  });
  const own = fromMessage(messages.at(-1));
  const claimed = await post(own, "session", { token: own.token });
  await success(await post(own, "interview", selfChoice));
  await success(
    await post(own, "interview", {
      action: "participate",
      record: true,
      input: labNotice,
      training: true,
    })
  );
  return { own, cookie: claimed.headers.get("set-cookie") ?? "" };
};
/** Lets every interview of the default invite run its course. */
const expireAll = async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.now() + invite.retentionDays * day);
    await runDurableObjectAlarm(env.LAB.getByName("research"));
  } finally {
    vi.useRealTimers();
  }
};

const catalog = async () => {
  const response = await exports.default.fetch(`${origin}/api/catalog`);
  return await success(response);
};

const enroll = async (input: unknown) =>
  await exports.default.fetch(`${origin}/api/enroll`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      "cf-connecting-ip": "192.0.2.1",
    },
    body: JSON.stringify(input),
  });

describe("Grasp Research sessions", () => {
  beforeEach(resetLab);

  it("keeps an existing unclaimed link's language and profile through consent", async () => {
    const browser = await create();
    await runInDurableObject(env.LAB.getByName("research"), (_, state) => {
      const record = storedInterview(state, browser.id);
      if (!record) {
        throw new Error("Missing invitation");
      }
      record.awaitingChoice = undefined;
      record.participantName = undefined;
      record.invite = {
        ...record.invite,
        name: "Chris Lee",
        locale: "es",
        kind: "lead",
      };
      storeInterview(state, record);
    });
    const session = await success(
      await post(browser, "session", { token: browser.token })
    );
    expect(session).toMatchObject({ locale: "es", participating: false });
    expect(session).not.toHaveProperty("choice");
    await refused(await post(browser, "interview", selfChoice));
    await success(
      await post(browser, "interview", {
        action: "participate",
        input: labNotice,
        training: true,
        record: true,
      })
    );
    await expect(
      success(await post(browser, "interview", { action: "open" }))
    ).resolves.toMatchObject({ name: "Chris", kind: "lead" });
  });

  it("requires a claimed link and a valid choice before opening or agreeing", async () => {
    const browser = await create();
    await refused(await post(browser, "interview", selfChoice));
    const session = await success(
      await post(browser, "session", { token: browser.token })
    );
    expect(JSON.stringify(session)).not.toContain(invite.name);
    await expect(manage({ action: "list" })).resolves.toMatchObject({
      rows: [{ awaitingChoice: true, name: invite.name }],
    });
    await Promise.all(
      [
        { action: "open" },
        {
          action: "participate",
          input: labNotice,
          record: true,
          training: true,
        },
        assignedChoice,
        {
          action: "chooseInterview",
          input: { role: "self", locale: "fr", name: "Sam" },
        },
        {
          action: "chooseInterview",
          input: { role: "random", locale: "nl", name: "Injected" },
        },
      ].map(async (command) => {
        await refused(await post(browser, "interview", command));
      })
    );
    await success(await post(browser, "interview", { action: "delete" }));
    await refused(await post(browser, "session", {}));
  });

  it("remembers a participant’s language choice when the private link reopens", async () => {
    const browser = await create();
    await success(await post(browser, "session", { token: browser.token }));
    await success(await post(browser, "interview", selfChoice));
    const reopened = await success(await post(browser, "session", {}));
    expect(reopened).toMatchObject({
      locale: selfChoice.input.locale,
      languageChosen: true,
    });
    expect(reopened).not.toHaveProperty("choice");
  });

  it("uses the participant's own name and kind while keeping the staff label private", async () => {
    const browser = await create();
    await success(await post(browser, "session", { token: browser.token }));
    const choose = {
      action: "chooseInterview",
      input: {
        role: "self",
        name: "Sam Lee",
        kind: "lead",
        team: "Service",
        locale: "fr",
      },
    };
    const chosen = await success(await post(browser, "interview", choose));
    expect(chosen).toMatchObject({
      locale: "fr",
      participating: false,
      recordingRequired: true,
    });
    expect(chosen).not.toHaveProperty("choice");
    await expect(
      success(await post(browser, "interview", { action: "open" }))
    ).resolves.toMatchObject({
      name: "Sam",
      kind: "lead",
      team: "Service",
      company: "",
    });
    const detail = await readInterview(browser.id);
    expect(detail).toMatchObject({
      name: invite.name,
      locale: "fr",
      kind: "lead",
      consentAt: null,
    });
    expect(detail).not.toHaveProperty("awaitingChoice");
    await success(
      await post(browser, "interview", {
        action: "participate",
        input: labNotice,
        training: true,
        record: true,
      })
    );
    await refused(await post(browser, "interview", selfChoice));
  });

  it("offers current roles on private links while registration is closed and pins the selection", async () => {
    const {
      personas: [first, second],
    } = await research();
    if (!first || !second) {
      throw new Error("Missing roles");
    }
    await expect(catalog()).resolves.toMatchObject({
      registrationOpen: false,
      personas: [],
    });
    const browser = await create();
    const pending = await success(
      await post(browser, "session", { token: browser.token })
    );
    const options = z
      .object({
        choice: z.object({ personas: z.array(z.object({ id: z.string() })) }),
      })
      .parse(pending);
    expect(options.choice.personas).toContainEqual({ id: first.id });
    const select = async (personaId: string) =>
      await post(browser, "interview", {
        action: "chooseInterview",
        input: { role: "persona", locale: "de", personaId },
      });
    await manage({
      action: "archivePersona",
      id: first.id,
      version: first.version,
    });
    await refused(await select(first.id));
    const chosen = await success(await select(second.id));
    expect(chosen).toMatchObject({
      locale: "de",
      persona: { id: second.id, version: second.version },
    });
    await manage({
      action: "archivePersona",
      id: second.id,
      version: second.version,
    });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toStrictEqual(chosen);
    await expect(readInterview(browser.id)).resolves.toMatchObject({
      personaVersion: second,
      configuration: { rubricRevision: "research-3", assignmentMode: "manual" },
    });
    await refused(
      await post(browser, "interview", {
        action: "participate",
        input: labNotice,
        training: true,
        record: true,
      }),
      "interview.notice_changed"
    );
    await success(
      await post(browser, "interview", {
        action: "participate",
        input: labNoticeFor(second, "benchmarked"),
        training: true,
        record: true,
      })
    );
  });

  it("commits exactly one random role and language across simultaneous tabs", async () => {
    const browser = await create();
    await success(await post(browser, "session", { token: browser.token }));
    const random = async (locale: string) =>
      await post(browser, "interview", {
        action: "chooseInterview",
        input: { role: "random", locale },
      });
    const [left, right] = await Promise.all([random("fr"), random("nl")]);
    const chosen = await success(left.ok ? left : right);
    expect(chosen).toHaveProperty("persona.variant");
    await refused(left.ok ? right : left);
    expect(chosen).toMatchObject({
      locale: left.ok ? "fr" : "nl",
    });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toStrictEqual(chosen);
    await refused(await post(browser, "interview", selfChoice));
  });

  it("pins a private role across revisions and only discloses it to the claiming browser", async () => {
    const { personas } = await research();
    const [original] = personas;
    if (!original) {
      throw new Error("Missing seed persona");
    }
    const {
      id,
      version,
      archived: _archived,
      createdAt: _created,
      ...profile
    } = original;
    const persona = { id, version, variant: "reserved" as const };
    const command = {
      action: "create" as const,
      invite: { ...invite, persona },
    };
    const issued = await manage(command);
    if (issued.type !== "created") {
      throw new Error("Missing invitation");
    }
    await expect(
      manage({
        action: "savePersona",
        id,
        version,
        persona: { ...profile, name: "Updated name" },
      })
    ).resolves.toStrictEqual({ type: "done" });
    await expect(manage(command)).resolves.toMatchObject({ type: "error" });
    await expect(
      manage({ action: "archivePersona", id, version: version + 1 })
    ).resolves.toStrictEqual({ type: "done" });
    const browser = fromMessage(issued.url);
    await refused(await post(browser, "session", {}));
    await refused(await post(browser, "results", {}));
    await expect(
      success(await post(browser, "session", { token: browser.token }))
    ).resolves.toMatchObject({
      choice: { personas: [] },
      persona: {
        ...original,
        factGuides: original.factGuides?.map(({ topic }) => ({ topic })),
        variant: "reserved",
      },
    });
    await refused(await post(browser, "interview", selfChoice));
    await expect(
      success(await post(browser, "interview", assignedChoice))
    ).resolves.toMatchObject({
      locale: "nl",
      persona: { id, version, variant: "reserved", name: original.name },
    });
    await refused(await post(browser, "results", {}));
  });

  it("requires the role review disclosure on new guided invitations", async () => {
    const {
      personas: [role],
    } = await research();
    if (!role) {
      throw new Error("Missing role");
    }
    const issued = await manage({
      action: "create",
      invite: {
        ...invite,
        persona: { id: role.id, version: role.version, variant: "open" },
      },
    });
    if (issued.type !== "created") {
      throw new Error("Missing invitation");
    }
    const browser = fromMessage(issued.url);
    const claimed = await success(
      await post(browser, "session", { token: browser.token })
    );
    expect(claimed).not.toHaveProperty("persona.factGuides.0.depth");
    await success(await post(browser, "interview", assignedChoice));
    await expect(
      manage({ action: "read", id: issued.id })
    ).resolves.toMatchObject({
      interview: { configuration: { rubricRevision: "research-3" } },
    });
    await refused(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNotice,
        training: true,
      }),
      "interview.notice_changed"
    );
    await refused(
      await post(browser, "interview", openVoice),
      "interview.not_participating"
    );
    await success(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNoticeFor(role, "benchmarked"),
        training: true,
      })
    );
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      participating: true,
      recordingConsent: true,
    });
  });

  it("prevents a stale page from completing after recording removal and permits full deletion", async () => {
    const browser = await agreed(16);
    await success(
      await post(browser, "interview", { action: "removeRecording" })
    );
    await refused(
      await post(browser, "interview", {
        action: "save",
        input: { ...save, progress: { ...save.progress, person: "completed" } },
      }),
      "interview.withdrawn"
    );
    await expect(
      manage({ action: "read", id: browser.id })
    ).resolves.toMatchObject({
      interview: {
        recordingRequired: true,
        status: "started",
        completedAt: null,
      },
    });
    await success(await post(browser, "interview", { action: "delete" }));
    await refused(await post(browser, "session", {}));
  });

  it("lets a participant who accepted the earlier guided notice finish without recording", async () => {
    const { role, browser } = await startRole();
    await runInDurableObject(env.LAB.getByName("research"), (_, ctx) => {
      const previous = storedInterview(ctx, browser.id);
      if (!previous?.configuration) {
        throw new Error("Missing interview");
      }
      storeInterview(ctx, {
        ...previous,
        notice: labNoticeFor(role, "optional"),
        recordingConsent: undefined,
        recordedMs: undefined,
        configuration: { ...previous.configuration, recordingEnabled: false },
      });
    });
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      participating: true,
      recordingRequired: false,
      recordingConsent: false,
    });
    await success(
      await post(browser, "interview", {
        action: "save",
        input: { ...save, progress: { ...save.progress, person: "completed" } },
      })
    );
    await expect(
      manage({ action: "read", id: browser.id })
    ).resolves.toMatchObject({
      interview: { recordingRequired: false, status: "completed" },
    });
  });

  it("only shares a completed assessment with the owning browser and staff", async () => {
    const browser = await claim();
    await refused(await post(browser, "results", {}), "interview.closed");
    await success(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNotice,
        training: true,
      })
    );
    const finalClip = await closeCall(browser);
    const completion = {
      action: "save",
      input: { ...save, progress: { ...save.progress, person: "completed" } },
    };
    await refused(
      await post(browser, "interview", completion),
      "interview.voice_closing"
    );
    await expect(upload(finalClip)).resolves.toBe(204);
    await success(await post(browser, "interview", completion));
    const assessment = await success(await post(browser, "results", {}));
    await expect(
      manage({ action: "read", id: browser.id })
    ).resolves.toMatchObject({
      interview: { assessment },
    });
    await refused(
      await post(
        { ...browser, cookie: `__Host-lab=${randomToken()}` },
        "results",
        {}
      )
    );
    await manage({ action: "delete", id: browser.id });
    await refused(await post(browser, "results", {}));
  });

  it("reports whether enrollment is configured without returning verification keys", async () => {
    await expect(research()).resolves.toMatchObject({
      enrollmentConfigured: false,
      invitationSetup: { voice: true, audio: true, email: false },
    });
    await runInDurableObject(env.LAB.getByName("research"), (instance) => {
      Reflect.set(instance, "env", {
        ...env,
        LAB_ELEVENLABS_KEY: undefined,
        RESEARCH_MAIL: { send: () => ({ messageId: "test-message" }) },
      });
    });
    await expect(research()).resolves.toMatchObject({
      enrollmentConfigured: false,
      invitationSetup: { voice: false, audio: true, email: true },
    });
    await mailbox();
    await expect(research()).resolves.toMatchObject({
      enrollmentConfigured: true,
      invitationSetup: {
        voice: true,
        audio: true,
        email: true,
        verification: true,
      },
    });
    expect(JSON.stringify(await research())).not.toContain("test-secret");
  });

  it("keeps the catalog public and gates registration on verification and configured agents", async () => {
    await mailbox();
    const { settings, personas } = await research();
    const [role] = personas;
    if (!role) {
      throw new Error("Missing persona");
    }
    const request = {
      email: "test@example.com",
      locale: "en",
      role: "persona",
      personaId: role.id,
      turnstileToken: "valid",
    };
    await expect(enroll(request)).resolves.toMatchObject({ status: 503 });
    await expect(
      enroll({ ...request, version: invite.version })
    ).resolves.toMatchObject({ status: 400 });
    const closed = JSON.stringify(await catalog());
    await manage({
      action: "settings",
      expected: settings,
      settings: {
        ...settings,
        publicRegistration: true,
        versions: [invite.version],
      },
    });
    const publicData = await catalog();
    expect(publicData).toMatchObject({
      registrationOpen: true,
      turnstileSiteKey: "test-site",
    });
    // Its roles show only while anyone can sign up for one, and never what is private to them.
    const shown = JSON.stringify(publicData);
    expect({
      closed: closed.includes(role.name),
      open: shown.includes(role.name),
      background: shown.includes(role.background),
      secret: shown.includes("test-secret"),
    }).toStrictEqual({
      closed: false,
      open: true,
      background: false,
      secret: false,
    });
  });

  it("closes registration without recording storage even when verification and mail are configured", async () => {
    await mailbox(undefined, "audio");
    const { settings } = await research();
    await manage({
      action: "settings",
      expected: settings,
      settings: {
        ...settings,
        publicRegistration: true,
        versions: [invite.version],
      },
    });
    const request = {
      email: "test@example.com",
      locale: "en",
      role: "random",
      turnstileToken: "valid",
    };
    await expect(research()).resolves.toMatchObject({
      enrollmentConfigured: false,
      invitationSetup: { voice: true, audio: false, email: true },
    });
    await expect(catalog()).resolves.toMatchObject({
      registrationOpen: false,
      turnstileSiteKey: null,
    });
    await expect(enroll(request)).resolves.toMatchObject({ status: 503 });
  });

  it("leaves the last email for a valid choice when a role has been archived", async () => {
    const messages = await mailbox();
    const { settings, personas } = await research();
    const [role] = personas;
    if (!role) {
      throw new Error("Missing persona");
    }
    await manage({
      action: "settings",
      expected: settings,
      settings: {
        ...settings,
        dailyLimit: 1,
        publicRegistration: true,
        versions: [invite.version],
      },
    });
    await manage({
      action: "archivePersona",
      id: role.id,
      version: role.version,
    });
    const verify = verifiedEnrollment();
    try {
      const request = {
        email: "participant@example.com",
        locale: "en",
        turnstileToken: "valid",
      };
      const archived = await enroll({
        ...request,
        role: "persona",
        personaId: role.id,
      });
      const retry = await enroll({ ...request, role: "random" });
      expect([archived.status, retry.status, messages.length]).toStrictEqual([
        400, 202, 1,
      ]);
    } finally {
      verify.mockRestore();
    }
  });

  it("issues one private link after verification and silently accepts a repeat", async () => {
    const messages = await mailbox();
    const { settings, personas } = await research();
    const [role] = personas;
    if (!role) {
      throw new Error("Missing persona");
    }
    const request = {
      email: "test@example.com",
      locale: "en",
      role: "persona",
      personaId: role.id,
      turnstileToken: "valid",
    };
    await manage({
      action: "settings",
      expected: settings,
      settings: {
        ...settings,
        publicRegistration: true,
        versions: [invite.version],
      },
    });
    const verify = verifiedEnrollment().mockImplementationOnce(
      providerResponse({ success: false })
    );
    try {
      await expect(enroll(request)).resolves.toMatchObject({ status: 403 });
      const accepted = await enroll(request);
      expect([accepted.status, await accepted.json()]).toStrictEqual([
        202,
        { ok: true },
      ]);
      const repeat = await enroll(request);
      expect([
        repeat.status,
        await repeat.json(),
        messages.length,
      ]).toStrictEqual([202, { ok: true }, 1]);
      const browser = fromMessage(messages[0]);
      await expect(
        success(await post(browser, "session", { token: browser.token }))
      ).resolves.toMatchObject({
        languageChosen: true,
        locale: request.locale,
        persona: {
          ...role,
          factGuides: role.factGuides?.map(({ topic }) => ({ topic })),
        },
      });
      await expect(
        manage({ action: "read", id: browser.id })
      ).resolves.toMatchObject({
        interview: { delivery: "sent", returning: false, email: request.email },
      });
      await refused(await post(browser, "interview", assignedChoice));
    } finally {
      verify.mockRestore();
    }
  });

  it("hides staff invitations while enforcing the same public IP limit", async () => {
    const messages = await mailbox();
    const { settings } = await research();
    await manage({
      action: "settings",
      expected: settings,
      settings: {
        ...settings,
        publicRegistration: true,
        versions: [invite.version],
      },
    });
    const email = "staff-invited@example.com";
    await expect(
      manage({ action: "email", invite, emails: [email], message: "" })
    ).resolves.toMatchObject({ sent: 1 });
    const request = {
      email,
      locale: "en",
      role: "random",
      turnstileToken: "valid",
    };
    const verify = verifiedEnrollment();
    try {
      const repeats = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const response = await enroll(request);
          return [response.status, await response.json()];
        })
      );
      expect(repeats).toStrictEqual(
        Array.from({ length: 5 }, () => [202, { ok: true }])
      );
      await expect(enroll(request)).resolves.toMatchObject({ status: 429 });
      expect(messages).toHaveLength(1);
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        rows: [{ email }],
      });
    } finally {
      verify.mockRestore();
    }
  });

  it("keeps an unconfirmed delivery private and counts repeats toward the daily limit", async () => {
    const messages = await mailbox("");
    const { settings } = await research();
    await manage({
      action: "settings",
      expected: settings,
      settings: {
        ...settings,
        dailyLimit: 4,
        publicRegistration: true,
        versions: [invite.version],
      },
    });
    const request = {
      email: "example@example.com",
      locale: "en",
      role: "random",
      turnstileToken: "valid",
    };
    const verify = verifiedEnrollment();
    try {
      const first = await enroll(request);
      const repeat = await enroll(request);
      const limited = await enroll(request);
      expect([first.status, repeat.status, limited.status]).toStrictEqual([
        202, 202, 429,
      ]);
      expect(messages).toHaveLength(1);
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        rows: [{ delivery: "unconfirmed" }],
      });
    } finally {
      verify.mockRestore();
    }
  });

  it("sends staff invitations in English without the private label", async () => {
    const messages = await mailbox();
    await manage({
      action: "email",
      invite,
      emails: ["test@example.com"],
      message: "",
    });
    expect(messages[0]).toContain("Use your personal link");
    expect(messages[0]).not.toContain(invite.name);
  });

  it("rotates mailed links before claim and counts returning addresses only while retained", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const messages = await mailbox();
      const email = "test@example.com";
      const command = {
        action: "email" as const,
        invite,
        emails: [email],
        message: "Welcome",
      };
      await manage(command);

      const first = fromMessage(messages[0]);
      const resend = { action: "resend" as const, id: first.id };
      await expect(manage(resend)).resolves.toMatchObject({ type: "error" });
      vi.setSystemTime(Date.now() + 900_000);
      await expect(manage(resend)).resolves.toStrictEqual({ type: "done" });
      await refused(await post(first, "session", { token: first.token }));
      const second = fromMessage(messages[1]);
      await success(await post(second, "session", { token: second.token }));
      vi.setSystemTime(Date.now() + 900_000);
      await expect(manage(resend)).resolves.toMatchObject({ type: "error" });
      await manage(command);
      const repeat = fromMessage(messages[2]);
      await expect(
        manage({ action: "read", id: repeat.id })
      ).resolves.toMatchObject({ interview: { returning: true } });
      await manage({ action: "delete", id: first.id });
      await manage({ action: "delete", id: repeat.id });
      vi.setSystemTime(Date.now() + 900_000);
      await manage(command);
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        rows: [{ email, returning: false }],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps only the new link usable when a resend's acknowledgement is lost", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const messages: string[] = [];
      await runInDurableObject(env.LAB.getByName("research"), (instance) => {
        Reflect.set(instance, "env", {
          ...env,
          RESEARCH_MAIL: {
            send: ({ text }: { text: string }) => {
              messages.push(text);
              if (messages.length > 1) {
                throw new Error("connection reset");
              }
              return { messageId: "accepted" };
            },
          },
        });
      });
      await manage({
        action: "email",
        invite,
        emails: ["one@example.com"],
        message: "",
      });
      const first = fromMessage(messages[0]);
      vi.setSystemTime(Date.now() + 900_000);
      await expect(
        manage({ action: "resend", id: first.id })
      ).resolves.toStrictEqual({ type: "unconfirmed" });
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        rows: [{ id: first.id, delivery: "unconfirmed", status: "invited" }],
      });
      await refused(await post(first, "session", { token: first.token }));
      const second = fromMessage(messages[1]);
      await success(await post(second, "session", { token: second.token }));
      await refused(await post(first, "session", { token: first.token }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the delivered link usable when the mail service refuses a resend", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const messages: string[] = [];
      await runInDurableObject(env.LAB.getByName("research"), (instance) => {
        Reflect.set(instance, "env", {
          ...env,
          RESEARCH_MAIL: {
            send: ({ text }: { text: string }) => {
              messages.push(text);
              if (messages.length > 1) {
                throw mailError("E_DAILY_LIMIT_EXCEEDED", "Today's are sent");
              }
              return { messageId: "accepted" };
            },
          },
        });
      });
      await manage({
        action: "email",
        invite,
        emails: ["one@example.com"],
        message: "",
      });
      const first = fromMessage(messages[0]);
      vi.setSystemTime(Date.now() + 900_000);
      await expect(
        manage({ action: "resend", id: first.id })
      ).resolves.toStrictEqual({
        type: "error",
        message:
          "The new email was not sent. The previous link still works. This attempt counts toward the daily limit. Wait 15 minutes before trying again.",
      });
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        rows: [{ id: first.id, delivery: "sent", status: "invited" }],
      });
      await success(await post(first, "session", { token: first.token }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a staff revocation final when an unconfirmed delivery returns", async () => {
    const messages: string[] = [];
    const underWay: unknown[] = [];
    await runInDurableObject(env.LAB.getByName("research"), (instance) => {
      Reflect.set(instance, "env", {
        ...env,
        RESEARCH_MAIL: {
          send: async ({ text }: { text: string }) => {
            messages.push(text);
            const { id } = fromMessage(text);
            const staff = "researcher@grasp.test";
            underWay.push(
              await instance.manage(staff, { action: "list" }),
              await instance.manage(staff, { action: "read", id })
            );
            await instance.manage(staff, { action: "revoke", id });
            throw new Error("connection reset");
          },
        },
      });
    });
    await expect(
      manage({
        action: "email",
        invite,
        emails: ["one@example.com"],
        message: "",
      })
    ).resolves.toStrictEqual({
      type: "delivery",
      sent: 0,
      failed: 0,
      failedAddresses: [],
      unconfirmedAddresses: ["one@example.com"],
      limited: [],
      cooldown: [],
    });
    const browser = fromMessage(messages[0]);
    expect(underWay).toMatchObject([
      { rows: [{ id: browser.id, status: "invited", delivery: "pending" }] },
      { interview: { status: "invited", delivery: "pending" } },
    ]);
    await refused(await post(browser, "session", { token: browser.token }));
    await expect(
      Promise.all([
        manage({ action: "list" }),
        manage({ action: "read", id: browser.id }),
      ])
    ).resolves.toMatchObject([
      {
        rows: [{ id: browser.id, status: "revoked", delivery: "unconfirmed" }],
      },
      { interview: { status: "revoked", delivery: "unconfirmed" } },
    ]);
    await expect(
      manage({ action: "resend", id: browser.id })
    ).resolves.toMatchObject({ type: "error" });
    expect(messages).toHaveLength(1);
  });

  it.each(["revoke", "delete"] as const)(
    "reports a resend as unavailable when staff %s the interview while it is under way",
    async (action) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const messages = await mailbox();
        await manage({
          action: "email",
          invite,
          emails: ["one@example.com"],
          message: "",
        });
        const first = fromMessage(messages[0]);
        vi.setSystemTime(Date.now() + 900_000);
        await runInDurableObject(env.LAB.getByName("research"), (instance) => {
          Reflect.set(instance, "env", {
            ...env,
            RESEARCH_MAIL: {
              send: async ({ text }: { text: string }) => {
                messages.push(text);
                await instance.manage("researcher@grasp.test", {
                  action,
                  id: first.id,
                });
                return { messageId: "accepted" };
              },
            },
          });
        });
        await expect(
          manage({ action: "resend", id: first.id })
        ).resolves.toStrictEqual({
          type: "error",
          message: "This interview is no longer available.",
        });
        expect(messages).toHaveLength(2);
        const second = fromMessage(messages[1]);
        await refused(await post(second, "session", { token: second.token }));
        await expect(manage({ action: "list" })).resolves.toMatchObject({
          rows:
            action === "revoke"
              ? [{ id: first.id, status: "revoked", delivery: "unconfirmed" }]
              : [],
        });
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("shows an invitation as unconfirmed once no running send can answer for it", async () => {
    const messages: string[] = [];
    await runInDurableObject(
      env.LAB.getByName("research"),
      (instance, state) => {
        Reflect.set(instance, "env", {
          ...env,
          RESEARCH_MAIL: {
            send: async ({ text }: { text: string }) => {
              messages.push(text);
              // Past the interview's write, as a real send would be.
              await scheduler.wait(1);
              state.abort("Simulated interruption while sending");
            },
          },
        });
      }
    );
    await expect(
      manage({
        action: "email",
        invite,
        emails: ["one@example.com"],
        message: "",
      })
    ).rejects.toThrow("Simulated interruption while sending");
    const { id } = fromMessage(messages[0]);
    const unconfirmed = async () => {
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        rows: [{ id, delivery: "unconfirmed" }],
      });
      await expect(manage({ action: "read", id })).resolves.toMatchObject({
        interview: { delivery: "unconfirmed" },
      });
    };
    await unconfirmed();
    // As an older version stored a send under way, list row included.
    await runInDurableObject(env.LAB.getByName("research"), (_, state) => {
      const record = storedInterview(state, id);
      if (!record) {
        throw new Error("Missing interview");
      }
      storeInterview(state, { ...record, delivery: "pending" });
    });
    await unconfirmed();
  });

  it("keeps a staff deletion final when delivery completes later", async () => {
    const messages: string[] = [];
    await runInDurableObject(env.LAB.getByName("research"), (instance) => {
      Reflect.set(instance, "env", {
        ...env,
        RESEARCH_MAIL: {
          send: async ({ text }: { text: string }) => {
            messages.push(text);
            const { id } = fromMessage(text);
            await instance.manage("researcher@grasp.test", {
              action: "delete",
              id,
            });
            return { messageId: "accepted" };
          },
        },
      });
    });
    await expect(
      manage({
        action: "email",
        invite,
        emails: ["one@example.com"],
        message: "",
      })
    ).resolves.toMatchObject({ sent: 1 });
    const browser = fromMessage(messages[0]);
    await refused(await post(browser, "session", { token: browser.token }));
    await expect(manage({ action: "list" })).resolves.toMatchObject({
      rows: [],
    });
  });

  it.each(["voice", "audio", "email"] as const)(
    "preserves links and the last send when %s is unavailable",
    async (missing) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const messages = await mailbox();
        const { settings } = await research();
        await manage({
          action: "settings",
          expected: settings,
          settings: { ...settings, dailyLimit: 2 },
        });
        const batch = {
          action: "email" as const,
          invite,
          emails: ["one@example.com"],
          message: "",
        };
        await manage(batch);
        const first = fromMessage(messages[0]);
        vi.setSystemTime(Date.now() + 900_000);
        const blocked = await mailbox(undefined, missing);
        const next = { ...batch, emails: ["two@example.com"] };
        expect([
          await manage({ action: "resend", id: first.id }),
          await manage(next),
        ]).toMatchObject([{ type: "error" }, { type: "error" }]);
        await expect(manage({ action: "list" })).resolves.toMatchObject({
          rows: [{ id: first.id, delivery: "sent" }],
        });
        await expect(
          manage({ action: "create", invite })
        ).resolves.toMatchObject({
          type: missing === "email" ? "created" : "error",
        });
        expect(blocked).toHaveLength(0);
        await mailbox();
        await success(await post(first, "session", { token: first.token }));
        await expect(manage(next)).resolves.toMatchObject({ sent: 1 });
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("sends a single staff invitation per address even when casing differs", async () => {
    const messages = await mailbox();
    await expect(
      manage({
        action: "email",
        invite,
        emails: ["One@example.com", "one@example.com"],
        message: "",
      })
    ).resolves.toMatchObject({
      type: "delivery",
      sent: 1,
      cooldown: [],
      limited: [],
    });
    expect(messages).toHaveLength(1);
  });

  it("distinguishes unconfirmed mail from addresses skipped without an invitation", async () => {
    await runInDurableObject(env.LAB.getByName("research"), (instance) => {
      Reflect.set(instance, "env", {
        ...env,
        RESEARCH_MAIL: {
          send: ({ to }: { to: string }) => {
            if (to === "one@example.com") {
              throw new Error("connection reset");
            }
            return to === "two@example.com"
              ? { messageId: "" }
              : { messageId: "accepted" };
          },
        },
      });
    });
    const attempt = {
      action: "email" as const,
      invite,
      emails: ["one@example.com", "two@example.com", "three@example.com"],
      message: "",
    };
    await expect(manage(attempt)).resolves.toStrictEqual({
      type: "delivery",
      sent: 1,
      failed: 0,
      failedAddresses: [],
      unconfirmedAddresses: ["one@example.com", "two@example.com"],
      limited: [],
      cooldown: [],
    });
    await expect(manage(attempt)).resolves.toStrictEqual({
      type: "delivery",
      sent: 0,
      failed: 0,
      failedAddresses: [],
      unconfirmedAddresses: [],
      limited: [],
      cooldown: attempt.emails,
    });
    const { rows } = z
      .object({
        rows: z.array(z.object({ email: z.string(), delivery: z.string() })),
      })
      .parse(await manage({ action: "list" }));
    expect(
      Object.fromEntries(rows.map(({ email, delivery }) => [email, delivery]))
    ).toStrictEqual({
      "one@example.com": "unconfirmed",
      "two@example.com": "unconfirmed",
      "three@example.com": "sent",
    });
  });

  it("reports invalid staff choices before spending the last send on a batch or resend", async () => {
    const messages = await mailbox();
    const { settings, personas } = await research();
    const [role] = personas;
    if (!role) {
      throw new Error("Missing persona");
    }
    const persona = {
      id: role.id,
      version: role.version,
      variant: "open" as const,
    };
    const batch = {
      action: "email" as const,
      invite: { ...invite, persona },
      emails: ["one@example.com"],
      message: "",
    };
    await manage({
      action: "settings",
      expected: settings,
      settings: { ...settings, dailyLimit: 2 },
    });
    await manage(batch);
    const { id } = fromMessage(messages[0]);
    await manage({
      action: "archivePersona",
      id: role.id,
      version: role.version,
    });
    const invalidRole = {
      type: "error",
      message: "Choose a current persona and try again.",
    };
    await expect(manage({ action: "resend", id })).resolves.toStrictEqual(
      invalidRole
    );
    const next = { ...batch, emails: ["two@example.com", "three@example.com"] };
    await expect(manage(next)).resolves.toStrictEqual(invalidRole);
    await expect(
      manage({ ...next, invite: { ...invite, version: "Unknown" } })
    ).resolves.toMatchObject({
      type: "error",
      message: "Add an interviewer version before creating an interview.",
    });
    await expect(manage({ ...next, invite })).resolves.toStrictEqual({
      type: "delivery",
      sent: 1,
      failed: 0,
      failedAddresses: [],
      unconfirmedAddresses: [],
      limited: ["three@example.com"],
      cooldown: [],
    });
    expect(messages).toHaveLength(2);
  });

  it("applies the daily send budget across a batch and rejects oversized requests", async () => {
    const messages = await mailbox();
    const { settings } = await research();
    await manage({
      action: "settings",
      expected: settings,
      settings: { ...settings, dailyLimit: 1 },
    });
    const batch = {
      action: "email" as const,
      invite,
      emails: ["one@example.com", "two@example.com"],
      message: "",
    };
    await expect(
      manage({
        ...batch,
        emails: Array.from(
          { length: 21 },
          (_, index) => `test${index}@example.com`
        ),
      })
    ).resolves.toMatchObject({ type: "error" });
    await expect(manage(batch)).resolves.toStrictEqual({
      type: "delivery",
      sent: 1,
      failed: 0,
      failedAddresses: [],
      unconfirmedAddresses: [],
      limited: ["two@example.com"],
      cooldown: [],
    });
    expect(messages).toHaveLength(1);
    await expect(manage({ action: "list" })).resolves.toMatchObject({
      rows: [{ delivery: "sent" }],
    });
  });

  it("scores only approved evidence and clears the result on a same-length edit", async () => {
    const { browser, text, fact, progress } = await scoredRole();
    const score = 50;
    const weightedScore = 25;
    const results = await success(await post(browser, "results", {}));
    expect(results).toMatchObject({
      score,
      weightedScore,
      discovered: [text],
      pending: false,
    });
    expect(results).not.toHaveProperty("roleReview");
    const summary = {
      score,
      weightedScore,
      roleReview: {
        adherence: "unclear",
        consistency: "consistent",
        prompted: 1,
        supported: 1,
      },
    };
    await expect(manage({ action: "list" })).resolves.toMatchObject({
      rows: [summary],
    });
    await success(
      await post(browser, "interview", {
        action: "save",
        input: {
          version: 1,
          progress: { ...progress, facts: [{ ...fact, text: "Correction" }] },
        },
      })
    );
    await expect(
      success(await post(browser, "results", {}))
    ).resolves.toMatchObject({ score: null, discovered: [], pending: true });
    const updated = await manage({ action: "read", id: browser.id });
    if (updated.type !== "detail") {
      throw new Error("Missing interview");
    }
    expect([
      updated.interview.roleReview,
      updated.interview.weightedScore,
    ]).toStrictEqual([undefined, undefined]);
  });

  it("removes the previous grade during a manual review and after provider failure", async () => {
    const { browser, store } = await scoredRole();
    const { id } = browser;
    // A refused request, which trying again won't change.
    const provider = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 400 }));
    try {
      await expect(manage({ action: "review", id })).resolves.toMatchObject({
        type: "done",
      });
      await expect(manage({ action: "read", id })).resolves.toMatchObject({
        interview: {
          reviewStatus: "pending",
          review: null,
          grader: null,
          findings: [],
        },
      });
      await runDurableObjectAlarm(store);
      await expect(
        success(await post(browser, "results", {}))
      ).resolves.toMatchObject({ score: null, discovered: [], pending: false });
      await expect(manage({ action: "read", id })).resolves.toMatchObject({
        interview: {
          reviewStatus: "failed",
          review: null,
          grader: null,
          findings: [],
        },
      });
      const list = await manage({ action: "list" });
      if (list.type !== "list") {
        throw new Error("Missing list");
      }
      const [row] = list.rows;
      expect([
        row?.score,
        row?.weightedScore,
        row?.roleReview,
        row?.review,
      ]).toStrictEqual([undefined, undefined, undefined, null]);
    } finally {
      provider.mockRestore();
    }
  });

  it("retries a review after a minute, then five, while the grader is down, then fails", async () => {
    const { browser, store } = await scoredRole();
    const { id } = browser;
    const provider = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("offline"));
    const review = async () =>
      await runInDurableObject(store, async (_, state) => {
        const record = storedInterview(state, id);
        return {
          status: record?.reviewStatus,
          attempts: record?.reviewAttempts,
          due:
            record?.reviewAt === null
              ? null
              : (record?.reviewAt ?? 0) - Date.now(),
          alarm: ((await state.storage.getAlarm()) ?? 0) - Date.now(),
        };
      });
    try {
      await manage({ action: "review", id });
      vi.setSystemTime(Date.now() + 2000);
      await runDurableObjectAlarm(store);
      await expect(review()).resolves.toStrictEqual({
        status: "pending",
        attempts: 1,
        due: 60_000,
        alarm: 60_000,
      });
      vi.setSystemTime(Date.now() + 60_000);
      await runDurableObjectAlarm(store);
      await expect(review()).resolves.toMatchObject({
        status: "pending",
        attempts: 2,
        due: 300_000,
      });
      vi.setSystemTime(Date.now() + 300_000);
      await runDurableObjectAlarm(store);
      await expect(review()).resolves.toMatchObject({
        status: "failed",
        attempts: 3,
        due: null,
      });
      expect(provider).toHaveBeenCalledTimes(3);
    } finally {
      provider.mockRestore();
      vi.useRealTimers();
    }
  });

  it("joins the research voice agent without disclosing the private brief", async () => {
    const { role, browser } = await startRole();
    const session = await success(await post(browser, "interview", openVoice));
    expect(session).toMatchObject({
      location: "us",
      conversationToken: "test-conversation",
    });
    const context = JSON.stringify(session);
    expect(context).not.toContain(role.background);
    for (const fact of role.facts) {
      expect(context).not.toContain(fact);
    }
    expect(context).not.toContain("distracted");
  });

  it("keeps links with unspecified settings out of registration, invitations and calls", async () => {
    const messages = await mailbox();
    const { settings } = await research();
    await manage({
      action: "settings",
      expected: settings,
      settings: {
        ...settings,
        publicRegistration: true,
        versions: [invite.version],
      },
    });
    const { browser } = await startRole();
    const email = {
      action: "email" as const,
      invite,
      emails: ["test@example.com"],
      message: "",
    };
    await manage(email);
    const mailed = fromMessage(messages[0]);
    const { settings: current } = await research();
    // The earliest links had only an agent ID. A matching unknown
    // configuration on both sides must not authorize a call.
    await runInDurableObject(env.LAB.getByName("research"), (_, state) => {
      const record = storedInterview(state, browser.id);
      if (!record) {
        throw new Error("Missing interview");
      }
      state.storage.sql.exec(
        "UPDATE interviewer_versions SET provider_version_id = NULL, zero_retention_mode = NULL, prompt_version = 'unspecified', model = 'unspecified', voice = 'unspecified', conversation_settings = 'unspecified' WHERE label = ?",
        invite.version
      );
      storeInterview(state, { ...record, configuration: undefined });
    });
    const provider = vi.spyOn(globalThis, "fetch");
    try {
      const results = [
        await manage({
          action: "settings",
          expected: current,
          settings: current,
        }),
        await manage({ action: "create", invite }),
        await manage(email),
        await manage({ action: "resend", id: mailed.id }),
      ];
      expect(results.map(({ type }) => type)).toStrictEqual([
        "error",
        "error",
        "error",
        "error",
      ]);
      const signup = await enroll({
        email: "next@example.com",
        locale: "en",
        role: "random",
        turnstileToken: "valid",
      });
      expect({
        catalog: await catalog(),
        status: signup.status,
        sent: messages.length,
      }).toMatchObject({
        catalog: { registrationOpen: false },
        status: 503,
        sent: 1,
      });
      await refused(
        await post(browser, "interview", openVoice),
        "interview.voice_not_started"
      );
      await expect(storedRecord(browser)).resolves.toMatchObject({
        voiceStarts: 0,
      });
      expect(provider).not.toHaveBeenCalled();
    } finally {
      provider.mockRestore();
    }
  });

  it("uses a matching live provider ID for an older saved version without guessing a revision", async () => {
    await runInDurableObject(env.LAB.getByName("research"), (_, state) => {
      state.storage.sql.exec(
        "UPDATE interviewer_versions SET provider_version_id = NULL, zero_retention_mode = NULL WHERE label = ?",
        invite.version
      );
    });
    const { browser } = await startRole();
    const provider = vi.spyOn(globalThis, "fetch");
    try {
      await closeCall(browser);
      provider.mockImplementationOnce(
        testAgent("agent_test", "agtvrsn_new", 30)
      );
      await refused(
        await post(browser, "interview", openVoice),
        "interview.voice_not_started"
      );
      expect(
        provider.mock.calls.map(([url]) => new Request(url).url)
      ).toStrictEqual([
        "https://api.elevenlabs.io/v1/convai/agents/agent_test",
        "https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=agent_test&version_id=agtvrsn_saved",
        "https://api.elevenlabs.io/v1/convai/agents/agent_test",
      ]);
    } finally {
      provider.mockRestore();
    }
  });

  it("uses the saved revision after a newer one goes live, checking both privacy settings", async () => {
    const { browser } = await startRole();
    const newer = testAgent("agent_test", "agtvrsn_new", 30);
    const provider = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(newer);
    try {
      await closeCall(browser);
      expect(
        provider.mock.calls.map(([url]) => new Request(url).url)
      ).toStrictEqual([
        "https://api.elevenlabs.io/v1/convai/agents/agent_test",
        "https://api.elevenlabs.io/v1/convai/agents/agent_test?version_id=agtvrsn_saved",
        "https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=agent_test&version_id=agtvrsn_saved",
      ]);
      provider.mockImplementationOnce(
        testAgent("agent_test", "agtvrsn_new", 31)
      );
      await refused(
        await post(browser, "interview", openVoice),
        "interview.voice_not_started"
      );
      provider
        .mockImplementationOnce(newer)
        .mockImplementationOnce(testAgent("agent_test", "agtvrsn_saved", 31));
      await refused(
        await post(browser, "interview", openVoice),
        "interview.voice_not_started"
      );
      expect(provider).toHaveBeenCalledTimes(6);
      await expect(storedRecord(browser)).resolves.toMatchObject({
        voiceStarts: 1,
      });
    } finally {
      provider.mockRestore();
    }
  });

  it("compares unversioned prompts locally and never sends a fingerprint as a revision", async () => {
    const version = await registerAgent("agent_unversioned");
    const { browser } = await startRole(7, version);
    const provider = vi.spyOn(globalThis, "fetch");
    try {
      await closeCall(browser);
      provider.mockImplementationOnce(testAgent("agent_unversioned", null, 7));
      await refused(
        await post(browser, "interview", openVoice),
        "interview.voice_not_started"
      );
      expect(
        provider.mock.calls.map(([url]) => new Request(url).url)
      ).toStrictEqual([
        "https://api.elevenlabs.io/v1/convai/agents/agent_unversioned",
        "https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=agent_unversioned",
        "https://api.elevenlabs.io/v1/convai/agents/agent_unversioned",
      ]);
    } finally {
      provider.mockRestore();
    }
  });

  it("refuses scheduled deletion at zero days when zero retention mode was verified", async () => {
    const version = await registerAgent("agent_zero");
    const { browser } = await startRole(7, version);
    const provider = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(testAgent("agent_zero", "agtvrsn_saved", 0));
    try {
      await refused(
        await post(browser, "interview", openVoice),
        "interview.voice_not_started"
      );
      expect(provider).toHaveBeenCalledOnce();
      await join(browser);
    } finally {
      provider.mockRestore();
    }
  });

  it("blocks changed interviewers before creating or mailing links without using the delivery budget", async () => {
    const messages = await mailbox();
    const version = await registerAgent("agent_unversioned");
    const { settings } = await research();
    await manage({
      action: "settings",
      expected: settings,
      settings: {
        ...settings,
        publicRegistration: true,
        versions: [version],
        dailyLimit: 1,
      },
    });
    const input = { ...invite, version };
    const email = "participant@example.com";
    const turnstile = verifiedEnrollment();
    const verified = turnstile.getMockImplementation();
    if (!verified) {
      throw new Error("Missing verification handler");
    }
    const changed = testAgent("agent_unversioned", null, 7);
    const request = {
      email,
      role: "random",
      locale: "en",
      turnstileToken: "valid",
    };
    try {
      turnstile
        .mockImplementationOnce(changed)
        .mockImplementationOnce(changed)
        .mockImplementationOnce(verified)
        .mockImplementationOnce(changed);
      const createResult = await manage({ action: "create", invite: input });
      const emailResult = await manage({
        action: "email",
        invite: input,
        emails: [email],
        message: "",
      });
      expect(createResult.type === "error" && createResult.message).toContain(
        "changed in ElevenLabs"
      );
      expect(emailResult).toStrictEqual(createResult);
      const refusedSignup = await enroll(request);
      expect([refusedSignup.status, messages.length]).toStrictEqual([503, 0]);
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        rows: [],
      });
      const accepted = await enroll(request);
      expect([accepted.status, messages.length]).toStrictEqual([202, 1]);
    } finally {
      turnstile.mockRestore();
    }
  });

  it.each([
    ["agent_recorded", "research.agent_privacy"],
    ["agent_forever", "research.agent_privacy"],
    ["agent_archived", "research.agent_unavailable"],
    ["agent_outage", "research.agent_unavailable"],
    ["agent_saved", "research.agent_changed"],
  ] as const)(
    "checks current privacy before issuing a token for previously attested %s",
    async (agentId, failure) => {
      const { browser } = await startRole();
      // An existing link from before provider verification was required.
      await runInDurableObject(env.LAB.getByName("research"), (_, state) => {
        const record = storedInterview(state, browser.id);
        if (!record?.configuration) {
          throw new Error("Missing interview configuration");
        }
        state.storage.sql.exec(
          "UPDATE interviewer_versions SET agent_id = ?, provider_version_id = NULL, prompt_version = 'manual', conversation_settings = 'manual' WHERE label = ?",
          agentId,
          invite.version
        );
        record.agent = agentId;
        record.configuration.promptVersion = "manual";
        record.configuration.conversationSettings = "manual";
        storeInterview(state, record);
      });
      const provider = vi.spyOn(globalThis, "fetch");
      const log = vi.spyOn(console, "error");
      try {
        const response = await post(browser, "interview", openVoice);
        expect(
          log.mock.calls.filter(
            ([code]) =>
              typeof code === "string" && code.startsWith("research.agent_")
          )
        ).toStrictEqual([[failure]]);
        await refused(response, "interview.voice_not_started");
        expect(
          provider.mock.calls.map(([url]) => new Request(url).url)
        ).toStrictEqual([
          `https://api.elevenlabs.io/v1/convai/agents/${agentId}`,
        ]);
        await expect(storedRecord(browser)).resolves.toMatchObject({
          voiceStarts: 0,
        });
      } finally {
        log.mockRestore();
        provider.mockRestore();
      }
    }
  );

  it.each([
    { field: "version", version: "agtvrsn_new" },
    { field: "model", model: "another-model" },
    { field: "voice", voice: "another-voice" },
    { field: "retention", days: 8 },
  ])(
    "refuses a changed $field on resume without spending a start, then joins the restored version",
    async ({ version, model, voice, days }) => {
      // The weekly agent lets the retention change stay within the general
      // 30-day ceiling while exceeding this particular version's promise.
      const { browser } = await startRole(7, await registerAgent("agent_week"));
      await closeCall(browser);
      const changed = providerResponse({
        agent_id: "agent_week",
        version_id: version ?? "agtvrsn_saved",
        conversation_config: {
          agent: { prompt: { llm: model ?? "gpt-4o-mini" } },
          tts: { voice_id: voice ?? "voice_week" },
        },
        platform_settings: {
          privacy: {
            record_voice: false,
            retention_days: days ?? 7,
            delete_transcript_and_pii: true,
          },
        },
      });
      const provider = vi
        .spyOn(globalThis, "fetch")
        .mockImplementationOnce(changed);
      if (version !== undefined) {
        // A provider ignoring the requested historical revision must fail closed.
        provider.mockImplementationOnce(changed);
      }
      try {
        await refused(
          await post(browser, "interview", openVoice),
          "interview.voice_not_started"
        );
        expect(provider).toHaveBeenCalledTimes(version === undefined ? 1 : 2);
        await expect(storedRecord(browser)).resolves.toMatchObject({
          voice: null,
          voiceStarts: 1,
        });
        await join(browser);
        expect(
          provider.mock.calls.map(([url]) => new Request(url).url)
        ).toStrictEqual([
          "https://api.elevenlabs.io/v1/convai/agents/agent_week",
          ...(version === undefined
            ? []
            : [
                "https://api.elevenlabs.io/v1/convai/agents/agent_week?version_id=agtvrsn_saved",
              ]),
          "https://api.elevenlabs.io/v1/convai/agents/agent_week",
          "https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=agent_week&version_id=agtvrsn_saved",
        ]);
      } finally {
        provider.mockRestore();
      }
    }
  );

  it.each(["second tab", "recording withdrawal"])(
    "rechecks the call when a %s intervenes during agent inspection",
    async (interruption) => {
      const { browser } = await startRole();
      const request = globalThis.fetch;
      let interrupted: unknown;
      const secondTab = interruption === "second tab";
      if (!secondTab) {
        await setPreviousNotice(browser, 17);
      }
      const provider = vi
        .spyOn(globalThis, "fetch")
        .mockImplementationOnce(async (input, init) => {
          const response = await post(
            browser,
            "interview",
            secondTab ? openVoice : { action: "removeRecording" }
          );
          interrupted = await response.json();
          return await request(input, init);
        });
      try {
        const first = await post(browser, "interview", openVoice);
        expect(interrupted).toStrictEqual(
          secondTab ? { code: "interview.voice_elsewhere" } : { removed: true }
        );
        expect(first.ok).toBe(secondTab);
        await expect(first.json()).resolves.toMatchObject(
          secondTab
            ? { conversationToken: "test-conversation" }
            : { code: "interview.voice_not_started" }
        );
        const inspect = "/v1/convai/agents/agent_test";
        expect(
          provider.mock.calls.map(
            ([url]) => new URL(new Request(url).url).pathname
          )
        ).toStrictEqual(
          secondTab ? [inspect, "/v1/convai/conversation/token"] : [inspect]
        );
      } finally {
        provider.mockRestore();
      }
    }
  );

  it("blocks new invitations and voice while paused but preserves withdrawal", async () => {
    const browser = await claim();
    await success(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNotice,
        training: true,
      })
    );
    const { settings } = await research();
    await manage({
      action: "settings",
      expected: settings,
      settings: { ...settings, paused: true },
    });
    await expect(manage({ action: "create", invite })).resolves.toMatchObject({
      type: "error",
    });
    await refused(
      await post(browser, "interview", openVoice),
      "interview.voice_not_started"
    );
    await refused(await post(browser, "speech", line));
    await success(await post(browser, "interview", { action: "withdraw" }));
  });

  it("isolates the participant window and permits only the research workspace for conversation", async () => {
    const page = await exports.default.fetch(`${origin}/interviews`);
    await page.body?.cancel();
    expect(page.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(page.headers.get("strict-transport-security")).toContain("max-age=");
    const policy = page.headers.get("content-security-policy");
    const connections = policy
      ?.split("; ")
      .find((directive) => directive.startsWith("connect-src "));
    expect(new Set(connections?.split(" ").slice(1))).toStrictEqual(
      new Set([
        "'self'",
        "wss://api.elevenlabs.io",
        "wss://livekit.rtc.elevenlabs.io",
        "https://livekit.rtc.elevenlabs.io",
      ])
    );
  });

  it("sets a protected browser cookie without claiming the invitation on a link preview", async () => {
    const { id, token } = await create();
    const page = await exports.default.fetch(`${origin}/interviews/${id}`);
    await page.body?.cancel();
    const cookie = page.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^__Host-lab=[\w-]{43};/u);
    expect(cookie.split("; ")).toStrictEqual(
      expect.arrayContaining([
        "Path=/",
        "HttpOnly",
        "Secure",
        "SameSite=Lax",
        `Max-Age=${400 * 86_400}`,
      ])
    );
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    await expect(manage({ action: "read", id })).resolves.toMatchObject({
      interview: { status: "invited" },
    });
    await success(
      await post({ id, cookie: cookie.split(";")[0] ?? "" }, "session", {
        token,
      })
    );
  });

  it("binds a simultaneous claim to exactly one browser and resumes only that browser", async () => {
    const first = await create();
    const second = { id: first.id, cookie: `__Host-lab=${randomToken()}` };
    const credentials = { token: first.token };
    const [left, right] = await Promise.all([
      post(first, "session", credentials),
      post(second, "session", credentials),
    ]);
    const winner = left.ok ? first : second;
    const loser = left.ok ? second : first;
    const session = await success(left.ok ? left : right);
    const metadata = z
      .strictObject({
        locale: z.string(),
        choice: z.strictObject({
          personas: z
            .array(
              z.strictObject({
                id: z.uuid(),
                version: z.number(),
                title: z.string(),
                name: z.string(),
                company: z.string(),
              })
            )
            .min(1),
        }),
        expiresAt: z.number(),
        participating: z.literal(false),
        recordingAvailable: z.literal(true),
        recordingRequired: z.literal(true),
        recordingConsent: z.literal(false),
        trainingAllowed: z.literal(false),
        recorded: z.literal(false),
      })
      .parse(session);
    expect(metadata.locale).toBe("en");
    await refused(left.ok ? right : left);
    await expect(
      success(await post(winner, "session", {}))
    ).resolves.toStrictEqual(session);
    await refused(await post(loser, "session", {}));
    await refused(await post(loser, "session", credentials));
    await refused(await post(loser, "interview", { action: "open" }));
  });

  it("requires a cookie and an invitation for the first claim, then checks the interview id", async () => {
    const browser = await create();
    const credentials = { token: browser.token };
    await refused(
      await post({ ...browser, cookie: "" }, "session", credentials)
    );
    await refused(await post(browser, "session", {}));
    await refused(await post(browser, "session", { token: randomToken() }));
    await refused(await post(browser, "interview", { action: "open" }));
    await success(await post(browser, "session", credentials));
    await refused(
      await post({ ...browser, cookie: "" }, "interview", { action: "open" })
    );
    await expect(
      manage({ action: "read", id: browser.id })
    ).resolves.toMatchObject({ interview: { status: "opened" } });
    const other = await claim();
    await refused(
      await post({ ...browser, id: other.id }, "interview", { action: "open" })
    );
  });

  it.each([null, "https://interviews.test.example", "http://interviews.test"])(
    "rejects origin %s on both endpoints",
    async (source) => {
      const browser = await create();
      const credentials = { token: browser.token };
      await refused(await post(browser, "session", credentials, source));
      await expect(
        manage({ action: "read", id: browser.id })
      ).resolves.toMatchObject({ interview: { status: "invited" } });
      await success(await post(browser, "session", credentials));
      await success(await post(browser, "interview", selfChoice));
      await refused(
        await post(browser, "interview", { action: "withdraw" }, source)
      );
      await success(await post(browser, "interview", { action: "open" }));
    }
  );

  it("rejects malformed requests and private commands on the public endpoint", async () => {
    const browser = await create();
    await refused(await post(browser, "session", "{"));
    await refused(
      await post({ ...browser, id: "invalid" }, "session", {
        token: browser.token,
      })
    );
    await success(await post(browser, "session", { token: browser.token }));
    await Promise.all(
      [
        "{",
        { action: "list" },
        { action: "read", id: browser.id },
        { action: "participate", record: true, input: true },
      ].map(async (body) => {
        await refused(await post(browser, "interview", body));
      })
    );
    await expect(
      manage({ action: "read", id: browser.id })
    ).resolves.toMatchObject({ interview: { consentAt: null } });
  });

  it("requires current consent before saving", async () => {
    const browser = await claim();
    const { id } = browser;
    const metrics = {
      device: "phone",
      participantMs: 2000,
      interviewerMs: 1000,
      silenceMs: 500,
      overlapMs: 100,
      responses: 1,
      responseMs: 200,
      interruptions: 1,
      connectionFailures: 0,
      microphoneFailures: 1,
    };
    const request = { action: "save", input: save, metrics };
    await refused(
      await post(browser, "interview", request),
      "interview.not_participating"
    );
    await refused(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNotice + 1,
      }),
      "interview.notice_changed"
    );
    await expect(manage({ action: "read", id })).resolves.toMatchObject({
      type: "detail",
      interview: { status: "opened", progress: null, consentAt: null },
    });
    await expect(
      success(
        await post(browser, "interview", {
          action: "participate",
          record: true,
          input: labNotice,
          training: true,
        })
      )
    ).resolves.toMatchObject({ notice: labNotice });
    await refused(
      await post(browser, "interview", {
        ...request,
        metrics: { ...metrics, audio: "no" },
      }),
      "interview.invalid"
    );
    await expect(
      success(await post(browser, "interview", request))
    ).resolves.toMatchObject({ saved: true, version: 1 });
    await expect(
      success(
        await post(browser, "interview", {
          ...request,
          metrics: { ...metrics, participantMs: 0 },
        })
      )
    ).resolves.toMatchObject({ saved: false });
    await expect(manage({ action: "read", id })).resolves.toMatchObject({
      interview: { metrics },
    });
  });

  it("expires even an opened invitation at its shorter retention deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const deadline = Date.now() + 7 * day;
      const browser = await claim();
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.toMatchObject({ expiresAt: deadline });
      vi.setSystemTime(deadline);
      await refused(
        await post(browser, "interview", {
          action: "participate",
          input: labNotice,
          training: true,
          record: true,
        })
      );
      await refused(await post(browser, "session", {}));
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { record: true },
    { record: true, training: false },
    { record: false, training: true },
    { record: true, training: true, input: 14 },
  ])(
    "requires the current recording and training agreement before joining: %j",
    async (permissions) => {
      const browser = await claim();
      const before = await storedRecord(browser);
      await refused(
        await post(browser, "interview", {
          action: "participate",
          input: labNotice,
          ...permissions,
        }),
        "interview.notice_changed"
      );
      await expect(storedRecord(browser)).resolves.toStrictEqual(before);
      await success(
        await post(browser, "interview", {
          action: "participate",
          input: labNotice,
          record: true,
          training: true,
        })
      );
    }
  );

  it.each([14, 15, 16, 17])(
    "keeps an explicit training opt-in under notice %i until withdrawn",
    async (notice) => {
      const browser = await agreed(notice);
      await setPreviousNotice(browser, notice, true);
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.toMatchObject({
        participating: true,
        trainingAllowed: true,
        separateAudioDeletion: true,
      });
      await success(
        await post(browser, "interview", { action: "withdrawTraining" })
      );
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.toMatchObject({
        participating: true,
        trainingAllowed: false,
        recordingConsent: true,
      });
    }
  );

  it("stores an explicit training choice on a guided interview", async () => {
    const { browser } = await startRole(1825);
    await expect(storedRecord(browser)).resolves.toMatchObject({
      notice: 19,
      configuration: { trainingAllowed: true },
    });
  });

  it("preserves an earlier agreement's actual deadline on resume", async () => {
    const browser = await agreed(12);
    const expiresAt = Date.now() + 2 * day;
    await runInDurableObject(env.LAB.getByName("research"), (_, ctx) => {
      const record = storedInterview(ctx, browser.id);
      if (!record) {
        throw new Error("Missing interview");
      }
      storeInterview(ctx, { ...record, expiresAt });
    });
    await success(
      await post(browser, "interview", {
        action: "participate",
        input: 12,
        record: true,
      })
    );
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      expiresAt,
      trainingAllowed: false,
    });
  });

  it("pauses a stale call and keeps its recording when training permission is withdrawn", async () => {
    const browser = await claim();
    const optIn = {
      action: "participate",
      input: labNotice,
      record: true,
      training: true,
    };
    const withdraw = { action: "withdrawTraining" };
    await refused(
      await post(browser, "interview", withdraw),
      "interview.not_participating"
    );
    await refused(
      await post(browser, "interview", { ...optIn, record: false }),
      "interview.notice_changed"
    );
    await refused(
      await post(browser, "interview", { ...optIn, training: "yes" }),
      "interview.invalid"
    );
    await success(await post(browser, "interview", optIn));
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({ trainingAllowed: true });
    await refused(
      await post(browser, "interview", { ...optIn, training: false }),
      "interview.notice_changed"
    );
    await refused(
      await post({ ...browser, cookie: "" }, "interview", withdraw)
    );
    const pass = await join(browser);
    await expect(
      upload({ ...browser, pass, at: Date.now(), clip: crypto.randomUUID() })
    ).resolves.toBe(204);
    await success(await post(browser, "interview", withdraw));
    await success(await post(browser, "interview", withdraw));
    await refused(
      await post(browser, "interview", optIn),
      "interview.notice_changed"
    );
    await refused(
      await post(browser, "interview", { action: "renewVoice", input: pass }),
      "interview.voice_not_started"
    );
    await expect(
      upload({ ...browser, pass, at: Date.now(), clip: crypto.randomUUID() })
    ).resolves.toBe(204);
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({
      participating: true,
      recordingConsent: true,
      recorded: true,
      trainingAllowed: false,
    });
    await expect(
      manage({ action: "read", id: browser.id })
    ).resolves.toMatchObject({
      interview: {
        configuration: { trainingAllowed: false },
        recording: { clips: [{}, {}] },
      },
    });
  });

  it("never adds training permission from another tab after agreement", async () => {
    const browser = await agreed(14);
    await refused(
      await post(browser, "interview", {
        action: "participate",
        input: 14,
        record: true,
        training: true,
      }),
      "interview.notice_changed"
    );
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({ trainingAllowed: false });
  });

  it.each(["removeRecording", "revoke", "withdraw", "delete"])(
    "ends training permission on %s",
    async (action) => {
      const browser = await claim();
      const optIn = {
        action: "participate",
        input: labNotice,
        record: true,
        training: true,
      };
      await success(await post(browser, "interview", optIn));
      if (action === "removeRecording") {
        await setPreviousNotice(browser, 16);
      }
      await (action === "revoke"
        ? manage({ action, id: browser.id })
        : success(await post(browser, "interview", { action })));
      await refused(await post(browser, "interview", optIn));
      const record = await storedRecord(browser);
      expect(record?.configuration?.trainingAllowed).toBe(
        action === "withdraw" || action === "delete" ? undefined : false
      );
    }
  );

  it.each([12, 13, 14, 15])(
    "keeps notice %i valid for US voice without a new agreement",
    async (notice) => {
      const browser = await agreed(notice);
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.not.toHaveProperty("needsVoiceConsent");
      await closeCall(browser);
      await refused(
        await post(browser, "interview", {
          action: "participate",
          input: notice + 2,
          record: true,
          training: true,
        }),
        "interview.notice_changed"
      );
    }
  );

  it("retains a consented interview for up to five years and drops unused invites after 30 days", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const now = Date.now();
      const unused = await create(1825);
      const opened = await create(1825);
      const browser = await create(1825);
      await success(await post(opened, "session", { token: opened.token }));
      vi.setSystemTime(now + 20 * day);
      const claimed = await post(browser, "session", { token: browser.token });
      expect(claimed.headers.get("set-cookie")).toContain("Max-Age=34560000");
      const unconsented: unknown = await success(claimed);
      await success(await post(browser, "interview", selfChoice));
      await success(
        await post(browser, "interview", {
          action: "participate",
          record: true,
          input: labNotice,
          training: true,
        })
      );
      const consented: unknown = await success(
        await post(browser, "session", {})
      );
      // The agreement shows the same deadline before and after acceptance.
      expect([unconsented, consented]).toMatchObject([
        { expiresAt: now + 1825 * day },
        { expiresAt: now + 1825 * day },
      ]);
      vi.setSystemTime(now + 30 * day);
      await refused(await post(unused, "session", { token: unused.token }));
      await refused(
        await post(opened, "interview", {
          action: "participate",
          record: true,
          input: labNotice,
          training: true,
        })
      );
      await expect(
        runDurableObjectAlarm(env.LAB.getByName("research"))
      ).resolves.toBeTruthy();
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        rows: [{ id: browser.id, expiresAt: now + 1825 * day }],
      });
      vi.setSystemTime(now + 1825 * day - 1);
      await success(await post(browser, "session", {}));
      vi.setSystemTime(now + 1825 * day);
      await refused(await post(browser, "session", {}));
      await expect(
        manage({ action: "read", id: browser.id })
      ).resolves.toMatchObject({ type: "error" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts a retention of at most five years", async () => {
    await expect(
      Promise.all(
        [1825, 1826].map(
          async (retentionDays) =>
            await manage({
              action: "create",
              invite: { ...invite, retentionDays },
            })
        )
      )
    ).resolves.toMatchObject([
      { type: "created" },
      { type: "error", message: "Check the fields and try again." },
    ]);
  });

  it("erases contact details after 30 days and keeps the interview, recordings and role until it expires", async () => {
    const messages = await mailbox();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.now();
      const store = env.LAB.getByName("research");
      await manage({
        action: "email",
        invite: { ...invite, retentionDays: 365 },
        emails: ["alex@example.com"],
        message: "Thanks for helping",
      });
      const own = fromMessage(messages[0]);
      await success(await post(own, "session", { token: own.token }));
      await success(await post(own, "interview", selfChoice));
      await success(
        await post(own, "interview", {
          action: "participate",
          record: true,
          input: labNotice,
          training: true,
        })
      );
      await recordCall(own);
      await success(
        await post(own, "interview", { action: "save", input: save })
      );
      await setPreviousNotice(own, 10);
      const { browser: role } = await startRole(365);
      vi.setSystemTime(start + 30 * day - 1);
      await expect(readInterview(own.id)).resolves.toMatchObject({
        name: invite.name,
        email: "alex@example.com",
      });
      vi.setSystemTime(start + 30 * day);
      await expect(runDurableObjectAlarm(store)).resolves.toBeTruthy();
      const kept = await readInterview(own.id);
      const stored = await runInDurableObject(store, (_, ctx) => ({
        due: ctx.storage.sql
          .exec("SELECT recipient_email, contact_expires_at FROM interviews")
          .toArray(),
        // Anywhere the interviews are kept, their cached rows too.
        leaks: ctx.storage.sql
          .exec<{ record: string; row: string }>(
            "SELECT record_json AS record, row_json AS row FROM interviews"
          )
          .toArray()
          .filter(({ record, row }) =>
            /Alex Smith|alex@example\.com|Thanks for helping/u.test(
              record + row
            )
          ),
      }));
      expect({
        own: kept,
        // Whether it was delivered and to a returning participant name
        // no one, and stay.
        contact: ["email", "delivery", "returning"].filter((key) =>
          Object.hasOwn(kept, key)
        ),
        role: await readInterview(role.id),
        stored,
        session: await success(await post(own, "session", {})),
      }).toMatchObject({
        own: {
          name: "Participant",
          company: "",
          team: "",
          title: "",
          status: "started",
          progress: { lines: save.progress.lines },
          recording: { clips: [{}] },
        },
        contact: ["delivery", "returning"],
        role: {
          name: "Robin Day",
          company: "Example",
          team: "Dispatch",
          title: "Dispatcher",
        },
        stored: {
          due: [
            { recipient_email: null, contact_expires_at: null },
            { recipient_email: null, contact_expires_at: null },
          ],
          leaks: [],
        },
        session: { participating: true, recordingConsent: true },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides expired contact details and prevents voice additions before the erasure alarm runs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { own } = await emailed(365);
      await recordCall(own);
      await success(
        await post(own, "interview", {
          action: "save",
          input: {
            ...save,
            progress: { ...save.progress, person: "completed" },
          },
        })
      );
      vi.setSystemTime(Date.now() + 30 * day);
      const detail = await readInterview(own.id);
      const list = await manage({ action: "list" });
      expect(detail).toMatchObject({
        name: "Participant",
        status: "completed",
      });
      expect(list).toMatchObject({ rows: [{ name: "Participant" }] });
      expect(JSON.stringify([detail, list])).not.toMatch(
        /Alex Smith|alex@example\.com|Thanks for helping/u
      );
      await expect(
        success(await post(own, "session", {}))
      ).resolves.toMatchObject({
        voiceLimitReached: true,
      });
      const repeat = await emailed(365);
      await expect(readInterview(repeat.own.id)).resolves.toMatchObject({
        returning: false,
      });
      await refused(await post(own, "interview", openVoice), "interview.ended");
    } finally {
      vi.useRealTimers();
    }
  });

  it("erases the contact details due in batches and schedules the rest", async () => {
    const { own } = await emailed(365);
    const store = env.LAB.getByName("research");
    const now = Date.now();
    const old = await runInDurableObject(store, (_, ctx) => {
      const record = storedInterview(ctx, own.id);
      if (!record) {
        throw new Error("Missing interview");
      }
      // More past their 30 days than one alarm erases.
      const ids = Array.from({ length: 120 }, () => crypto.randomUUID());
      for (const id of ids) {
        storeInterview(ctx, { ...record, id, createdAt: now - 40 * day });
      }
      storeInterview(ctx, { ...record, createdAt: now - 10 * day });
      return ids;
    });
    await runDurableObjectAlarm(store);
    await runDurableObjectAlarm(store);
    const after = await runInDurableObject(store, async (_, ctx) => ({
      alarm: await ctx.storage.getAlarm(),
      due: Object.fromEntries(
        ctx.storage.sql
          .exec<{
            id: string;
            due: number | null;
          }>("SELECT id, contact_expires_at AS due FROM interviews")
          .toArray()
          .map(({ id, due }) => [id, due])
      ),
      kept: old.filter((id) =>
        /Alex Smith|alex@example\.com|Thanks for helping/u.test(
          JSON.stringify(storedInterview(ctx, id))
        )
      ),
      young: storedInterview(ctx, own.id)?.email,
    }));
    expect({
      ...after,
      due: {
        old: [...new Set(old.map((id) => after.due[id]))],
        own: after.due[own.id],
      },
      alarm: (after.alarm ?? 0) > now,
    }).toStrictEqual({
      alarm: true,
      due: { old: [null], own: now - 10 * day + 30 * day },
      kept: [],
      young: "alex@example.com",
    });
  });

  it("never erases the contact details of an interview kept less than 30 days before it expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.now();
      const store = env.LAB.getByName("research");
      const { own } = await emailed(14);
      await expect(
        runInDurableObject(store, (_, ctx) =>
          ctx.storage.sql
            .exec(
              "SELECT contact_expires_at FROM interviews WHERE id = ?",
              own.id
            )
            .toArray()
        )
      ).resolves.toStrictEqual([{ contact_expires_at: null }]);
      vi.setSystemTime(start + 14 * day - 1);
      await runDurableObjectAlarm(store);
      await expect(readInterview(own.id)).resolves.toMatchObject({
        name: invite.name,
        email: "alex@example.com",
      });
      vi.setSystemTime(start + 14 * day);
      await runDurableObjectAlarm(store);
      await expect(
        manage({ action: "read", id: own.id })
      ).resolves.toMatchObject({ type: "error" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("never resumes an unfinished interview on the participant's own work once its details are erased, and still lets them read or delete it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.now();
      const { own } = await emailed(365);
      await recordCall(own);
      await success(
        await post(own, "interview", { action: "save", input: save })
      );
      await setPreviousNotice(own, 10);
      const { browser: role } = await startRole(365);
      vi.setSystemTime(start + 30 * day);
      await runDurableObjectAlarm(env.LAB.getByName("research"));
      await expect(
        success(await post(own, "session", {}))
      ).resolves.not.toHaveProperty("needsVoiceConsent");
      await refused(
        await post(own, "interview", voiceAgreement),
        "interview.ended"
      );
      await refused(await post(own, "interview", openVoice), "interview.ended");
      await expect(
        success(await post(own, "interview", { action: "open" }))
      ).resolves.toMatchObject({ progress: { lines: save.progress.lines } });
      // A role's profile is fictional and stays: it goes on.
      await expect(join(role)).resolves.toStrictEqual(expect.any(String));
      await expect(
        success(await post(own, "interview", { action: "delete" }))
      ).resolves.toStrictEqual({ deleted: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps only anonymous statistics of a completed interview once it runs its course", async () => {
    const { browser, text, store } = await scoredRole();
    const interview = await readInterview(browser.id);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(interview.expiresAt);
      await expect(runDurableObjectAlarm(store)).resolves.toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
    const { benchmarks } = await research();
    expect(benchmarks).toStrictEqual([
      {
        version: invite.version,
        locale: selfChoice.input.locale,
        kind: "own",
        persona: interview.persona,
        personaName: "Robin Day",
        score: interview.score,
        weightedScore: interview.weightedScore,
        rating: null,
        facts: 1,
        corrections: 0,
        durationMs: Math.round(interview.durationMs / 10_000) * 10_000,
        review: interview.review,
        roleReview: interview.roleReview,
        month: new Date(interview.createdAt).toISOString().slice(0, 7),
      },
    ]);
    const archived = JSON.stringify(benchmarks);
    expect({
      weighted: interview.weightedScore !== undefined,
      linked: [browser.id, invite.name, text].filter((value) =>
        archived.includes(value)
      ),
      list: await manage({ action: "list" }),
      audio: await env.RESEARCH_AUDIO.list(),
      columns: await runInDurableObject(
        store,
        (_, ctx) => ctx.storage.sql.exec("SELECT * FROM benchmarks").columnNames
      ),
    }).toMatchObject({
      weighted: true,
      linked: [],
      list: { rows: [] },
      audio: { objects: [] },
      columns: ["id", "data_json"],
    });
  });

  it.each([
    [
      "deleted by the participant",
      async (browser: Browser) => {
        await success(await post(browser, "interview", { action: "delete" }));
      },
    ],
    [
      "withdrawn from by stopping the recording",
      async (browser: Browser) => {
        await setPreviousNotice(browser, 16);
        await success(
          await post(browser, "interview", { action: "removeRecording" })
        );
      },
    ],
    [
      "revoked by staff",
      async (browser: Browser) => {
        await manage({ action: "revoke", id: browser.id });
      },
    ],
  ])("leaves no statistics of a completed interview %s", async (_, end) => {
    const browser = await agreed();
    await complete(browser);
    await end(browser);
    await expireAll();
    await expect(research()).resolves.toMatchObject({ benchmarks: [] });
  });

  it("leaves no statistics of an interview that was never completed", async () => {
    await agreed();
    await expireAll();
    await expect(research()).resolves.toMatchObject({ benchmarks: [] });
  });

  it.each([6, 7, 8, 9, 10, 11])(
    "requires a separate US voice agreement while preserving notice %i",
    async (notice) => {
      const browser = await agreed(notice);
      const original = await storedRecord(browser);
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.toMatchObject({
        participating: true,
        recordingRequired: notice >= 8,
        recordingConsent: true,
        recorded: true,
        needsVoiceConsent: "resume",
      });
      const participation = {
        action: "participate",
        input: notice,
        record: true,
      };
      await success(await post(browser, "interview", participation));
      await refused(
        await post(browser, "interview", {
          ...participation,
          input: notice % 2 === 1 ? 19 : 18,
        }),
        "interview.notice_changed"
      );
      await refused(
        await post(browser, "interview", { ...voiceAgreement, input: 2 }),
        "interview.invalid"
      );
      await refused(
        await post({ ...browser, cookie: "" }, "interview", voiceAgreement)
      );
      await refused(
        await post(browser, "interview", openVoice),
        "interview.voice_not_started"
      );
      await refused(
        await post(browser, "speech", line),
        "interview.voice_not_started"
      );
      await success(await post(browser, "interview", voiceAgreement));
      const accepted = await storedRecord(browser);
      if (!accepted) {
        throw new Error("Missing interview");
      }
      const { voiceProcessingConsentAt, ...unchanged } = accepted;
      expect(voiceProcessingConsentAt).toBeTypeOf("number");
      expect(unchanged).toStrictEqual(original);
      await success(await post(browser, "interview", voiceAgreement));
      await expect(storedRecord(browser)).resolves.toStrictEqual(accepted);
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.not.toHaveProperty("needsVoiceConsent");
      await closeCall(browser);
    }
  );

  it.each([6, 7, 8, 9, 10, 11, 12, 13, 14, 15])(
    "preserves recording and statistics terms on completion under notice %i",
    async (notice) => {
      const browser = await agreed(notice);
      await success(await post(browser, "interview", voiceAgreement));
      await refused(
        await post(browser, "interview", {
          action: "participate",
          input: notice,
          record: true,
          training: true,
        }),
        "interview.notice_changed"
      );
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.toMatchObject({
        participating: true,
        trainingAllowed: false,
      });
      await complete(browser);
      await expect(readInterview(browser.id)).resolves.toMatchObject({
        status: "completed",
        recordingRequired: notice >= 8,
      });
      await expireAll();
      const { benchmarks } = await research();
      expect(benchmarks).toHaveLength(notice >= 10 ? 1 : 0);
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        rows: [],
      });
    }
  );

  it("allows spoken additions and renewal after completion under the current notice", async () => {
    const browser = await agreed();
    await complete(browser);
    await expect(
      success(
        await post(browser, "interview", {
          action: "save",
          input: { ...save, version: 1 },
        })
      )
    ).resolves.toMatchObject({ saved: true });
    const pass = await join(browser);
    await success(
      await post(browser, "interview", { action: "renewVoice", input: pass })
    );
    await success(
      await post(browser, "interview", { action: "closeVoice", input: pass })
    );
  });

  it("keeps earlier results available and asks for agreement only before adding by voice", async () => {
    const browser = await agreed(10);
    await complete(browser);
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toMatchObject({ needsVoiceConsent: "add" });
    const reopen = { action: "save", input: { ...save, version: 1 } };
    await refused(
      await post(browser, "interview", reopen),
      "interview.notice_changed"
    );
    await success(await post(browser, "results", {}));
    await refused(
      await post(browser, "interview", openVoice),
      "interview.voice_not_started"
    );
    await success(await post(browser, "interview", voiceAgreement));
    await expect(
      success(await post(browser, "interview", reopen))
    ).resolves.toMatchObject({ saved: true });
    await closeCall(browser);
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.not.toHaveProperty("needsVoiceConsent");
  });

  it.each(["withdrawn", "revoked"])(
    "keeps a %s earlier interview closed to voice",
    async (status) => {
      const browser = await agreed(10);
      await (status === "withdrawn"
        ? success(
            await post(browser, "interview", { action: "removeRecording" })
          )
        : manage({ action: "revoke", id: browser.id }));
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.not.toHaveProperty("needsVoiceConsent");
      await refused(await post(browser, "interview", voiceAgreement));
      await refused(await post(browser, "interview", openVoice));
      await success(await post(browser, "interview", { action: "withdraw" }));
      await refused(await post(browser, "session", {}));
    }
  );

  it("requires the current disclosure for an invitation opened without consent", async () => {
    const browser = await claim();
    await setPreviousNotice(browser, 10);
    await refused(
      await post(browser, "interview", voiceAgreement),
      "interview.not_participating"
    );
    await refused(
      await post(browser, "interview", {
        action: "participate",
        input: 10,
        record: true,
      }),
      "interview.notice_changed"
    );
    await success(
      await post(browser, "interview", {
        action: "participate",
        input: labNotice,
        training: true,
        record: true,
      })
    );
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.not.toHaveProperty("needsVoiceConsent");
    await closeCall(browser);
  });

  it("keeps the browser's one cookie as long as browsers do, whatever this interview's retention, as it opens the others too", async () => {
    const { cookie } = await emailed(14);
    expect(cookie).toContain(`Max-Age=${400 * 86_400};`);
  });

  it.each(["pending", "failed"])(
    "says no review comes once staff revoke a completed interview whose review is %s",
    async (reviewStatus) => {
      const browser = await agreed();
      await complete(browser);
      await runInDurableObject(env.LAB.getByName("research"), (_, state) => {
        state.storage.sql.exec(
          "UPDATE interviews SET record_json = json_set(record_json, '$.reviewStatus', ?) WHERE id = ?",
          reviewStatus,
          browser.id
        );
      });
      const before = await readInterview(browser.id);
      await manage({ action: "revoke", id: browser.id });

      expect([
        before,
        await readInterview(browser.id),
        await manage({ action: "review", id: browser.id }),
      ]).toMatchObject([
        { status: "completed", reviewStatus },
        { status: "revoked", reviewStatus: "unavailable" },
        {
          type: "error",
          message: "This link was revoked, so no AI review can run.",
        },
      ]);
    }
  );

  it("says no review comes once staff revoke an interview while its review runs", async () => {
    const { browser, store } = await scoredRole();
    const { id } = browser;
    const during: unknown[] = [];
    const provider = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(async () => {
        during.push(await readInterview(id));
        await manage({ action: "revoke", id });
        during.push(await readInterview(id));
        return new Response(null, { status: 400 });
      });
    try {
      await manage({ action: "review", id });
      await runDurableObjectAlarm(store);
    } finally {
      provider.mockRestore();
    }

    expect(during).toMatchObject([
      { status: "completed", reviewStatus: "pending" },
      { status: "revoked", reviewStatus: "unavailable" },
    ]);
  });

  it("records a change in the staff trail only once it is made", async () => {
    const { id } = await claim();
    const { settings } = await research();
    const change = { action: "settings" as const, settings };
    const refusals = [
      await manage({ ...change, expected: { ...settings, dailyLimit: 7 } }),
      await manage({
        action: "archivePersona",
        id: crypto.randomUUID(),
        version: 1,
      }),
      await manage({ action: "note", id, line: null, text: "Too early" }),
      await manage({ action: "review", id }),
    ];
    const made = await manage({ ...change, expected: settings });
    const trail = await runInDurableObject(
      env.LAB.getByName("research"),
      (_, state) =>
        state.storage.sql
          .exec<{ action: string }>("SELECT action FROM access_log ORDER BY id")
          .toArray()
          .map(({ action }) => action)
    );

    expect({
      refusals: refusals.map(({ type }) => type),
      made,
      trail,
    }).toStrictEqual({
      refusals: ["error", "error", "error", "error"],
      made: { type: "done" },
      trail: ["addVersion", "create", "research", "settings"],
    });
  });

  it("queues a review on completion and expires access before the erasure alarm", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const browser = await claim();
      const { id } = browser;
      const store = env.LAB.getByName("research");
      await success(
        await post(browser, "interview", {
          action: "participate",
          record: true,
          input: labNotice,
          training: true,
        })
      );
      await recordCall(browser);
      await success(
        await post(browser, "interview", {
          action: "save",
          input: {
            ...save,
            progress: { ...save.progress, person: "completed" },
          },
        })
      );
      vi.setSystemTime(Date.now() + 3000);
      await expect(runDurableObjectAlarm(store)).resolves.toBeTruthy();
      await expect(manage({ action: "read", id })).resolves.toMatchObject({
        type: "detail",
        interview: { status: "completed", reviewStatus: "unavailable" },
      });
      vi.setSystemTime(Date.now() + invite.retentionDays * 86_400_000);
      await refused(await post(browser, "interview", { action: "open" }));
      await expect(manage({ action: "read", id })).resolves.toMatchObject({
        type: "error",
      });
      await expect(runDurableObjectAlarm(store)).resolves.toBeTruthy();
      vi.useRealTimers();
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        type: "list",
        rows: [],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an archived version's interviews working but refuses new invites with it", async () => {
    const browser = await claim();
    await success(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNotice,
        training: true,
      })
    );
    await expect(
      manage({ action: "archiveVersion", label: invite.version })
    ).resolves.toMatchObject({ type: "done" });
    await expect(research()).resolves.toMatchObject({
      settings: { versions: [], publicRegistration: false },
      versions: [
        { label: invite.version, archivedBy: "researcher@grasp.test" },
      ],
    });
    await expect(join(browser)).resolves.toStrictEqual(expect.any(String));
    await expect(manage({ action: "create", invite })).resolves.toStrictEqual({
      type: "error",
      message: "This version is archived. Choose a current one.",
    });
  });

  it("grades an archived version's completed interview again", async () => {
    const { browser, store, evaluation } = await scoredRole();
    const { id } = browser;
    await expect(
      manage({ action: "archiveVersion", label: invite.version })
    ).resolves.toMatchObject({ type: "done" });
    const provider = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(roleGrade(evaluation));
    try {
      await expect(manage({ action: "review", id })).resolves.toMatchObject({
        type: "done",
      });
      await runDurableObjectAlarm(store);
      expect(provider).toHaveBeenCalledOnce();
      await expect(manage({ action: "read", id })).resolves.toMatchObject({
        interview: { reviewStatus: "ready", grader },
      });
    } finally {
      provider.mockRestore();
    }
  });

  // Archiving leaves a version as it was (above); only a row changed under
  // its pin, which nothing but a corrupted database does, stops it.
  it("suspends speech, joins and grading without spending quota when a version's row no longer matches its pin", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const browser = await claim();
      const store = env.LAB.getByName("research");
      await success(
        await post(browser, "interview", {
          action: "participate",
          record: true,
          input: labNotice,
          training: true,
        })
      );
      await recordCall(browser);
      // Versions are append-only, so only a corrupted row can drift from its pin.
      await runInDurableObject(store, (instance, state) => {
        state.storage.sql.exec(
          "UPDATE interviewer_versions SET agent_id = 'agent_replacement'"
        );
        Reflect.set(instance, "env", { ...env, LAB_MISTRAL_KEY: "test" });
      });
      const speech = await post(browser, "speech", line);
      expect(speech.status).toBe(503);
      await refused(
        await post(browser, "interview", openVoice),
        "interview.voice_not_started"
      );
      await expect(
        runInDurableObject(store, (_, state) => {
          const record = storedInterview(state, browser.id);
          return [record?.voiceStarts, record?.speechCharacters];
        })
      ).resolves.toStrictEqual([1, 0]);
      await success(
        await post(browser, "interview", {
          action: "save",
          input: {
            ...save,
            progress: { ...save.progress, person: "completed" },
          },
        })
      );
      vi.setSystemTime(Date.now() + 3000);
      await runDurableObjectAlarm(store);
      await expect(
        manage({ action: "read", id: browser.id })
      ).resolves.toMatchObject({
        interview: { reviewStatus: "unavailable" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a streaming speech reply once it exceeds the byte limit", async () => {
    const browser = await claim();
    await success(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNotice,
        training: true,
      })
    );
    const cancel = vi.fn<() => void>();
    let chunks = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(256 * 1024));
        chunks += 1;
        if (chunks === 16) {
          controller.close();
        }
      },
      cancel,
    });
    const provider = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(stream));
    try {
      const response = await post(browser, "speech", line);
      expect(response.status).toBe(502);
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      provider.mockRestore();
    }
  });

  it("limits short guide requests even before opening the conversation", async () => {
    const browser = await claim();
    await success(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNotice,
        training: true,
      })
    );
    await runInDurableObject(env.LAB.getByName("research"), (_, ctx) => {
      const record = storedInterview(ctx, browser.id);
      if (!record) {
        throw new Error("Missing interview");
      }
      storeInterview(ctx, { ...record, speechCharacters: 11_800 });
    });
    const last = await post(browser, "speech", line);
    expect(last.status).toBe(200);
    await last.text();
    const refusedSpeech = await post(browser, "speech", line);
    expect(refusedSpeech.status).toBe(429);
    await refusedSpeech.text();
  });

  it("speaks the guide and refuses typed conversations and saves", async () => {
    const browser = await claim();
    await refused(
      await post(browser, "speech", line),
      "interview.not_participating"
    );
    await success(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNotice,
        training: true,
      })
    );
    const speech = await post(browser, "speech", line);
    expect(speech.status).toBe(200);
    await expect(speech.text()).resolves.toContain("SUQz");
    await refused(
      await post(browser, "interview", {
        action: "openVoice",
        input: { ...openVoice.input, textOnly: true },
      }),
      "interview.invalid"
    );
    await refused(
      await post(browser, "interview", {
        action: "save",
        input: { ...save, progress: { ...save.progress, mode: "type" } },
      }),
      "interview.invalid"
    );
  });

  it("keeps staff notes and credentials private", async () => {
    const browser = await claim();
    const { id } = browser;
    await success(
      await post(browser, "interview", {
        action: "participate",
        record: true,
        input: labNotice,
        training: true,
      })
    );
    await success(
      await post(browser, "interview", { action: "save", input: save })
    );
    const note = { line: 0, text: "Ask about routing" };
    await manage({ action: "note", id, ...note });
    const detail = await manage({ action: "read", id });
    expect(detail).toMatchObject({
      type: "detail",
      interview: {
        id,
        status: "started",
        notes: [{ ...note, author: "researcher@grasp.test" }],
        progress: { lines: save.progress.lines },
      },
    });
    const list = await manage({ action: "list" });
    expect(list).toMatchObject({
      type: "list",
      rows: [{ id, status: "started" }],
    });
    const opened = await success(
      await post(browser, "interview", { action: "open" })
    );
    expect(opened).toMatchObject({
      name: "Alex",
      progress: { lines: save.progress.lines },
    });
    for (const secret of [
      note.text,
      "researcher@grasp.test",
      "agent_test",
      id,
    ]) {
      expect(JSON.stringify(opened)).not.toContain(secret);
    }
    for (const secret of [
      browser.token,
      browser.cookie.slice("__Host-lab=".length),
    ]) {
      expect(JSON.stringify([list, detail, opened])).not.toContain(secret);
    }
  });

  it("revokes an interview in the invited state", async () => {
    const browser = await create();
    const { id, token } = browser;
    await manage({ action: "revoke", id });
    await refused(await post(browser, "session", { token }));
    await refused(await post(browser, "session", {}));
    await refused(await post(browser, "interview", { action: "open" }));
    await expect(manage({ action: "read", id })).resolves.toMatchObject({
      type: "detail",
      interview: { status: "revoked" },
    });
  });

  it("revokes an interview in the opened state, telling its browser only that", async () => {
    const browser = await claim();
    const { id, token } = browser;
    await manage({ action: "revoke", id });
    const closed = { locale: selfChoice.input.locale, revoked: true };
    await expect(
      success(await post(browser, "session", { token }))
    ).resolves.toStrictEqual(closed);
    await expect(
      success(await post(browser, "session", {}))
    ).resolves.toStrictEqual(closed);
    await refused(await post(browser, "interview", { action: "open" }));
    await expect(manage({ action: "read", id })).resolves.toMatchObject({
      type: "detail",
      interview: { status: "revoked" },
    });
  });

  it("keeps the staff trail after deletion and expires it even when the study is idle", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const now = Date.now();
      const store = env.LAB.getByName("research");
      const { id } = await claim();
      const trail = async () =>
        await runInDurableObject(store, (_, state) =>
          state.storage.sql
            .exec<{ action: string; staff: string }>(
              "SELECT action, staff_email AS staff FROM access_log WHERE interview_id = ? ORDER BY id",
              id
            )
            .toArray()
        );
      await manage({ action: "read", id });
      await manage({ action: "delete", id });
      await expect(manage({ action: "read", id })).resolves.toMatchObject({
        type: "error",
      });
      const deadline = now + 30 * 86_400_000;
      vi.setSystemTime(deadline - 1);
      await runDurableObjectAlarm(store);
      await expect(trail()).resolves.toStrictEqual(
        ["create", "read", "delete"].map((action) => ({
          action,
          staff: "researcher@grasp.test",
        }))
      );
      await expect(
        runInDurableObject(
          store,
          async (_, state) => await state.storage.getAlarm()
        )
      ).resolves.toBe(deadline);
      vi.setSystemTime(deadline);
      await runDurableObjectAlarm(store);
      await expect(trail()).resolves.toStrictEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { action: "delete", expected: { deleted: true } },
    { action: "withdraw", expected: { withdrawn: true } },
    { action: "staff deletion", expected: { type: "done" } },
  ])(
    "$action removes the interview and invalidates access",
    async ({ action, expected }) => {
      const browser = await claim();
      const { id, token } = browser;
      await success(
        await post(browser, "interview", {
          action: "participate",
          record: true,
          input: labNotice,
          training: true,
        })
      );
      await success(
        await post(browser, "interview", { action: "save", input: save })
      );
      const result =
        action === "staff deletion"
          ? await manage({ action: "delete", id })
          : await success(await post(browser, "interview", { action }));
      expect(result).toMatchObject(expected);
      await refused(await post(browser, "interview", { action: "open" }));
      await refused(await post(browser, "session", { token }));
      await expect(manage({ action: "read", id })).resolves.toMatchObject({
        type: "error",
      });
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        type: "list",
        rows: [],
      });
    }
  );

  it.each([
    { action: "delete", expected: { deleted: true } },
    { action: "withdraw", expected: { withdrawn: true } },
  ])(
    "lets a participant $action after staff revoke the link",
    async ({ action, expected }) => {
      const browser = await agreed();
      await expect(
        manage({ action: "revoke", id: browser.id })
      ).resolves.toMatchObject({ type: "done" });
      await refused(await post(browser, "interview", { action: "open" }));
      // Reopened in the same browser, the link says it was closed, and
      // nothing more; another browser, even with the token, gets nothing.
      await expect(
        success(await post(browser, "session", {}))
      ).resolves.toStrictEqual({
        locale: selfChoice.input.locale,
        revoked: true,
      });
      await refused(
        await post(
          { ...browser, cookie: `__Host-lab=${randomToken()}` },
          "session",
          {
            token: browser.token,
          }
        )
      );
      await expect(
        success(await post(browser, "interview", { action }))
      ).resolves.toMatchObject(expected);
      await expect(
        manage({ action: "read", id: browser.id })
      ).resolves.toMatchObject({ type: "error" });
    }
  );

  it("expires every interview due even when one of them can't be read", async () => {
    const broken = await agreed();
    await agreed();
    const failures = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await runInDurableObject(env.LAB.getByName("research"), (_, ctx) => {
        ctx.storage.sql.exec(
          "UPDATE interviews SET record_json = '{' WHERE id = ?",
          broken.id
        );
      });
      await expireAll();
      await expect(
        runInDurableObject(env.LAB.getByName("research"), (_, ctx) =>
          ctx.storage.sql
            .exec<{ id: string }>("SELECT id FROM interviews")
            .toArray()
        )
      ).resolves.toStrictEqual([]);
      expect(failures.mock.calls).toStrictEqual([
        ["research.benchmark_failed"],
      ]);
    } finally {
      failures.mockRestore();
    }
  });

  it("waits an hour after a run that fails rather than running again at once", async () => {
    const broken = await agreed();
    const store = env.LAB.getByName("research");
    const failures = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await runInDurableObject(store, (_, ctx) => {
        ctx.storage.sql.exec(
          "UPDATE interviews SET record_json = '{', review_due_at = 1 WHERE id = ?",
          broken.id
        );
      });
      const before = Date.now();
      await runDurableObjectAlarm(store);
      expect(failures.mock.calls).toStrictEqual([["research.alarm_failed"]]);
      await expect(
        runInDurableObject(
          store,
          async (_, state) => await state.storage.getAlarm()
        )
      ).resolves.toBeGreaterThanOrEqual(before + 60 * 60_000);
    } finally {
      failures.mockRestore();
    }
  });

  it("makes a list row again once its format is out of date", async () => {
    const browser = await agreed();
    const store = env.LAB.getByName("research");
    const { rows } = z
      .object({ rows: z.array(z.unknown()) })
      .parse(await manage({ action: "list" }));
    await runInDurableObject(store, (_, ctx) => {
      ctx.storage.sql.exec(
        "UPDATE interviews SET row_rev = 0, row_json = '{}' WHERE id = ?",
        browser.id
      );
    });
    await expect(manage({ action: "list" })).resolves.toMatchObject({ rows });
    await expect(
      runInDurableObject(store, (_, ctx) =>
        ctx.storage.sql
          .exec<{ rev: number }>(
            "SELECT row_rev AS rev FROM interviews WHERE id = ?",
            browser.id
          )
          .one()
      )
    ).resolves.toStrictEqual({ rev: rowRevision });
  });

  it("keeps voice working for an interview whose grading rubric was bumped", async () => {
    const browser = await agreed();
    await runInDurableObject(env.LAB.getByName("research"), (_, ctx) => {
      const record = storedInterview(ctx, browser.id);
      if (!record?.configuration) {
        throw new Error("Missing interview");
      }
      storeInterview(ctx, {
        ...record,
        configuration: {
          ...record.configuration,
          rubricRevision: "research-9",
        },
      });
    });
    await expect(join(browser)).resolves.toStrictEqual(expect.any(String));
  });
});
