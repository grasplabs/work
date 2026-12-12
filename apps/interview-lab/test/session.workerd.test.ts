import { randomToken } from "@grasp-os/shared/encoding";
import { labNotice, isLabService } from "@grasp-os/shared/interview-lab";
import type { LabCommand, LabInvite } from "@grasp-os/shared/interview-lab";
import type { InterviewSave } from "@grasp-os/shared/interview-links";
import {
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import type { StudyInterview } from "../src/record.ts";

const origin = "https://interviews.test";
const invite: LabInvite = {
  name: "Alex Smith",
  company: "Example",
  team: "Support",
  title: "Specialist",
  locale: "nl",
  kind: "own",
  version: "Stephen v1",
  retentionDays: 7,
};
const save: InterviewSave = {
  version: 0,
  progress: {
    person: "progress",
    told: true,
    mode: "type",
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
const openVoice = {
  action: "openVoice",
  input: {
    event: "start",
    locale: "en",
    facts: [],
    phase: "open",
    minutes: 0,
    adding: false,
    before: [],
    textOnly: true,
  },
};

const manage = async (command: LabCommand) => {
  const admin: unknown = Reflect.get(env, "INTERVIEW_LAB");
  if (!isLabService(admin)) {
    throw new Error("Missing LabAdmin service binding");
  }
  return await admin.manage("", command);
};

const create = async (retentionDays = invite.retentionDays) => {
  const result = await manage({
    action: "create",
    invite: { ...invite, retentionDays },
  });
  if (result.type !== "created") {
    throw new Error(JSON.stringify(result));
  }
  const { id, url } = result;
  const token = new URL(url).hash.slice(1);
  expect(token).toBeTruthy();
  expect(url).toBe(`${origin}/?i=${id}#${token}`);
  return { id, token, cookie: `__Host-lab=${randomToken()}` };
};

interface Browser {
  id: string;
  cookie: string;
}

const post = async (
  { id, cookie }: Browser,
  endpoint: "session" | "interview" | "speech",
  body: unknown,
  requestOrigin: string | null = origin
) => {
  const headers = new Headers({
    "content-type": "application/json",
    "x-interview-id": id,
  });
  if (cookie !== "") {
    headers.set("cookie", cookie);
  }
  if (requestOrigin !== null) {
    headers.set("origin", requestOrigin);
  }
  return await exports.default.fetch(`${origin}/api/${endpoint}`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
};

const success = async (response: Response) => {
  expect(response.ok).toBeTruthy();
  return await response.json();
};

const refused = async (response: Response, code?: string) => {
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  const error = z
    .strictObject({ code: z.string().min(1) })
    .parse(await response.json());
  expect(error.code).toMatch(code ?? /^interview[.]/u);
};

const claim = async () => {
  const browser = await create();
  await success(await post(browser, "session", { token: browser.token }));
  return browser;
};

describe("Interview lab sessions", () => {
  beforeEach(reset);

  it("isolates the participant window and permits only the research workspace for conversation", async () => {
    const page = await exports.default.fetch(`${origin}/`);
    await page.body?.cancel();
    expect(page.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(page.headers.get("strict-transport-security")).toContain("max-age=");
    const policy = page.headers.get("content-security-policy");
    expect(policy).toContain("wss://api.eu.residency.elevenlabs.io");
    expect(policy).toContain("wss://livekit.rtc.eu.residency.elevenlabs.io");
    expect(policy).not.toContain("wss://api.elevenlabs.io");
  });

  it("sets a protected browser cookie without claiming the invitation on a link preview", async () => {
    const { id, token } = await create();
    const page = await exports.default.fetch(`${origin}/?i=${id}`);
    await page.body?.cancel();
    const cookie = page.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^__Host-lab=[\w-]{43};/u);
    expect(cookie.split("; ")).toStrictEqual(
      expect.arrayContaining([
        "Path=/",
        "HttpOnly",
        "Secure",
        "SameSite=Lax",
        "Max-Age=2592000",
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
      .strictObject({ locale: z.string(), expiresAt: z.number() })
      .parse(session);
    expect(metadata.locale).toBe(invite.locale);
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
        { action: "participate", input: true },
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
    const request = { action: "save", input: save };
    await refused(
      await post(browser, "interview", request),
      "interview.not_participating"
    );
    await refused(
      await post(browser, "interview", {
        action: "participate",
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
          input: labNotice,
        })
      )
    ).resolves.toMatchObject({ notice: labNotice });
    await expect(
      success(await post(browser, "interview", request))
    ).resolves.toMatchObject({ saved: true, version: 1 });
  });

  it("retains a consented interview for its stated year and drops unused invites after 30 days", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const now = Date.now();
      const day = 86_400_000;
      const unused = await create(365);
      const opened = await create(365);
      const browser = await create(365);
      await success(await post(opened, "session", { token: opened.token }));
      vi.setSystemTime(now + 20 * day);
      const claimed = await post(browser, "session", { token: browser.token });
      expect(claimed.headers.get("set-cookie")).toContain("Max-Age=31536000");
      await expect(success(claimed)).resolves.toMatchObject({
        expiresAt: now + 365 * day,
      });
      await success(
        await post(browser, "interview", {
          action: "participate",
          input: labNotice,
        })
      );
      vi.setSystemTime(now + 30 * day);
      await refused(await post(unused, "session", { token: unused.token }));
      await refused(
        await post(opened, "interview", {
          action: "participate",
          input: labNotice,
        })
      );
      await expect(
        runDurableObjectAlarm(env.LAB.getByName("research"))
      ).resolves.toBeTruthy();
      await expect(manage({ action: "list" })).resolves.toMatchObject({
        rows: [{ id: browser.id, expiresAt: now + 365 * day }],
      });
      vi.setSystemTime(now + 365 * day - 1);
      await success(await post(browser, "session", {}));
      vi.setSystemTime(now + 365 * day);
      await refused(await post(browser, "session", {}));
      await expect(
        manage({ action: "read", id: browser.id })
      ).resolves.toMatchObject({ type: "error" });
    } finally {
      vi.useRealTimers();
    }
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
          input: labNotice,
        })
      );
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

  it("suspends speech, joins and grading without spending quota when a version is reassigned", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const browser = await claim();
      const store = env.LAB.getByName("research");
      await success(
        await post(browser, "interview", {
          action: "participate",
          input: labNotice,
        })
      );
      // Override only this instance's bindings. reset() discards it before the next test.
      await runInDurableObject(store, (instance) => {
        Reflect.set(instance, "env", {
          ...env,
          LAB_AGENTS: JSON.stringify({
            recordingEnabled: false,
            providerRetentionDays: 30,
            agents: { [invite.version]: "agent_replacement" },
          }),
          LAB_MISTRAL_KEY: "test",
        });
      });
      const speech = await post(browser, "speech", line);
      expect(speech.status).toBe(503);
      await refused(
        await post(browser, "interview", openVoice),
        "interview.voice_not_started"
      );
      await expect(
        runInDurableObject(store, (_, state) => {
          const record = state.storage.kv.get<StudyInterview>(browser.id);
          return [record?.voiceStarts, record?.speechCharacters];
        })
      ).resolves.toStrictEqual([0, 0]);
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

  it("speaks the guide and opens a typed conversation through the Worker's regional fetch", async () => {
    const browser = await claim();
    await refused(
      await post(browser, "speech", line),
      "interview.not_participating"
    );
    await success(
      await post(browser, "interview", {
        action: "participate",
        input: labNotice,
      })
    );
    const speech = await post(browser, "speech", line);
    expect(speech.status).toBe(200);
    await expect(speech.text()).resolves.toContain("SUQz");
    const joined = await post(browser, "interview", openVoice);
    await expect(success(joined)).resolves.toMatchObject({
      location: "eu-residency",
      signedUrl:
        "wss://api.eu.residency.elevenlabs.io/v1/convai/conversation?agent_id=agent_test&conversation_signature=signed",
    });
  });

  it("keeps staff notes and credentials private", async () => {
    const browser = await claim();
    const { id } = browser;
    await success(
      await post(browser, "interview", {
        action: "participate",
        input: labNotice,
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

  it.each(["invited", "opened"])(
    "revokes an interview in the %s state",
    async (state) => {
      const browser = state === "invited" ? await create() : await claim();
      const { id, token } = browser;
      await manage({ action: "revoke", id });
      await refused(await post(browser, "session", { token }));
      await refused(await post(browser, "session", {}));
      await refused(await post(browser, "interview", { action: "open" }));
      await expect(manage({ action: "read", id })).resolves.toMatchObject({
        type: "detail",
        interview: { status: "revoked" },
      });
    }
  );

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
              "SELECT action,staff FROM access_log WHERE interview=? ORDER BY rowid",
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
          input: labNotice,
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
});
