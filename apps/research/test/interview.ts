import { randomToken } from "@grasp-os/shared/encoding";
import { isLabService } from "@grasp-os/shared/interview-lab";
import type {
  InterviewerVersionInput,
  LabCommand,
  StaffInvite,
} from "@grasp-os/shared/interview-lab";
import { reset, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { expect } from "vite-plus/test";

import { InterviewStore } from "../src/interviews.ts";
import type { StudyInterview } from "../src/record.ts";

export const origin = "https://interviews.test";
export const invite = {
  name: "Alex Smith",
  version: "Stephen v1",
  retentionDays: 7,
} satisfies StaffInvite;
export const openVoice = {
  action: "openVoice",
  input: {
    event: "start",
    locale: "en",
    facts: [],
    phase: "open",
    minutes: 0,
    adding: false,
    before: [],
    textOnly: false,
  },
};

export const manage = async (command: LabCommand) => {
  const admin: unknown = Reflect.get(env, "INTERVIEW_LAB");
  if (!isLabService(admin)) {
    throw new Error("Missing LabAdmin service binding");
  }
  return await admin.manage("", command);
};

/** The interviewer version the tests' invitations use, as staff add it. */
export const stephen: InterviewerVersionInput = {
  label: "Stephen v1",
  agentId: "agent_test",
  promptVersion: "agtvrsn_saved",
  model: "gpt-4o-mini",
  voice: "voice_week",
  conversationSettings: "agtvrsn_saved",
  providerRecordingOff: true,
  providerRetentionDays: 30,
};

/** An empty study with the tests' interviewer version added. */
export const resetLab = async () => {
  await reset();
  const added = await manage({ action: "addVersion", version: stephen });
  expect(added).toStrictEqual({ type: "done" });
};

export const create = async (retentionDays = invite.retentionDays) => {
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
  expect(url).toBe(`${origin}/interviews/${id}#${token}`);
  return { id, token, cookie: `__Host-lab=${randomToken()}` };
};

export interface Browser {
  id: string;
  cookie: string;
}

export const post = async (
  { id, cookie }: Browser,
  endpoint: "session" | "interview" | "speech" | "results",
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

export const success = async (response: Response) => {
  expect(response.ok).toBeTruthy();
  return await response.json();
};

export const selfChoice = {
  action: "chooseInterview",
  input: {
    role: "self",
    name: "Alex Smith",
    company: "Example",
    team: "Support",
    title: "Specialist",
    locale: "nl",
    kind: "own",
  },
} as const;

export const claim = async () => {
  const browser = await create();
  await success(await post(browser, "session", { token: browser.token }));
  await success(await post(browser, "interview", selfChoice));
  return browser;
};

export const providerResponse =
  (body: unknown): typeof fetch =>
  async (input, init) => {
    const request = new Request(input, init);
    await request.text();
    return Response.json(body);
  };

/** The interview `id` as the lab stores it, inside its object. */
export const storedInterview = (state: DurableObjectState, id: string) =>
  new InterviewStore(drizzle(state.storage)).read(id);

/** Stores `record` as the lab would, inside its object. */
export const storeInterview = (
  state: DurableObjectState,
  record: StudyInterview
) => {
  new InterviewStore(drizzle(state.storage)).write(record);
};

export const setPreviousNotice = async (
  { id }: Browser,
  notice: number,
  trainingAllowed = notice >= 16
) => {
  await runInDurableObject(env.LAB.getByName("research"), (_, ctx) => {
    const record = storedInterview(ctx, id);
    if (!record) {
      throw new Error("Missing interview");
    }
    if (record.configuration) {
      record.configuration.trainingAllowed = trainingAllowed;
    }
    storeInterview(ctx, { ...record, notice });
  });
};
