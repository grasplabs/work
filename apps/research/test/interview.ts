import { randomToken } from "@grasp-os/shared/encoding";
import { isLabService } from "@grasp-os/shared/interview-lab";
import type { LabCommand, LabInvite } from "@grasp-os/shared/interview-lab";
import { env, exports } from "cloudflare:workers";
import { expect } from "vite-plus/test";

export const origin = "https://interviews.test";
export const invite: LabInvite = {
  name: "Alex Smith",
  company: "Example",
  team: "Support",
  title: "Specialist",
  locale: "nl",
  kind: "own",
  version: "Stephen v1",
  retentionDays: 7,
};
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
  expect(url).toBe(`${origin}/experiments/interview?i=${id}#${token}`);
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

export const claim = async () => {
  const browser = await create();
  await success(await post(browser, "session", { token: browser.token }));
  return browser;
};

export const providerResponse =
  (body: unknown): typeof fetch =>
  async (input, init) => {
    const request = new Request(input, init);
    await request.text();
    return Response.json(body);
  };
