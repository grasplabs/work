import { isLabService } from "@grasp-os/shared/interview-lab";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { accessJwt, mockAccess } from "../../deployer/test/access.ts";
import { manageInterview } from "../src/interview-lab/manage.ts";
import { callServerFn } from "./pages.ts";

mockAccess();

// A link grants access to the participant. Only staff can issue it, and
// neither the list nor a later read may disclose it to another caller.
describe("Interview Lab", () => {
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
    const created = await callServerFn(manageInterview, {
      action: "create",
      invite: {
        name: "Maya",
        team: "",
        company: "",
        title: "",
        kind: "own",
        locale: "en",
        version: "Stephen v1",
        retentionDays: 30,
      },
    });
    if (created.type !== "created") {
      throw new Error("Could not issue a lab invite");
    }
    const { id, url } = created;
    expect(new URL(url).origin).toBe("https://interviews.test");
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
});
