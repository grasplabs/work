import { sampleRunFileId } from "@grasp-os/shared/run-files";
import type { WorkflowTrigger } from "@grasp-os/shared/workflow-triggers";
import { describe, expect, it } from "vite-plus/test";

import { emailArgsOf, emailStartsOf, readsAttachment } from "./sample-email.ts";
import type { SampleEmail } from "./sample-email.ts";

// What a sample email gives a draft's test to start with: what the
// trigger's own mapping takes of it, whatever the fields are called, and
// never a value it didn't bring.

const email: SampleEmail = {
  from: "bo@example.com",
  subject: "Factuur 12",
  message: "Hierbij de factuur.",
  attachment: true,
};
const at = new Date("2026-10-28T09:00:00.000Z");
const text = { kind: "string" };
const object = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

describe("what a sample email gives a run to start with", () => {
  it("fills in each field from where the mapping says, not by its name, with its fixed values", () => {
    expect(
      emailArgsOf(
        object({
          subject: text,
          wie: { kind: "string", email: true },
          factuur: { kind: "file" },
          ontvangen: { kind: "string", datetime: true },
          team: text,
        }),
        {
          fields: {
            subject: "/text",
            wie: "/from/address",
            factuur: "/attachments/0/file",
            ontvangen: "/date",
          },
          defaults: { team: "Finance" },
        },
        email,
        at
      )
    ).toStrictEqual({
      ok: true,
      args: {
        subject: "Hierbij de factuur.",
        wie: "bo@example.com",
        factuur: { id: sampleRunFileId },
        ontvangen: "2026-10-28T09:00:00.000Z",
        team: "Finance",
      },
    });
  });

  it("names a field it must give and doesn't, and leaves out one it may", () => {
    const mapping = {
      fields: { file: "/attachments/0/file" },
      defaults: {},
    };
    const without = { ...email, attachment: false };
    const given = (fields: Record<string, unknown>) =>
      emailArgsOf(object(fields), mapping, without, at);

    expect(given({ file: { kind: "file" } })).toStrictEqual({
      ok: false,
      field: "file",
      why: "missing",
    });
    expect(
      given({
        file: { kind: "file", optional: true },
        language: { kind: "string", default: "nl" },
      })
    ).toStrictEqual({ ok: true, args: {} });
    // Named as the email's own subject is, which nothing maps there.
    expect(
      given({ file: { kind: "file", optional: true }, subject: text })
    ).toStrictEqual({ ok: false, field: "subject", why: "missing" });
    // An ID has an example in a test, but no default a run would take.
    expect(
      given({ file: { kind: "file", optional: true }, order: { kind: "id" } })
    ).toStrictEqual({ ok: false, field: "order", why: "missing" });
  });

  it("names a field that can't take what it gives, and one the draft doesn't ask for", () => {
    const mapping = { fields: { total: "/subject" }, defaults: {} };

    expect(
      emailArgsOf(object({ total: { kind: "number" } }), mapping, email, at)
    ).toStrictEqual({ ok: false, field: "total", why: "unfit" });
    expect(emailArgsOf(object({}), mapping, email, at)).toStrictEqual({
      ok: false,
      field: "total",
      why: "surplus",
    });
  });
});

describe("the email starts a sample may come in at", () => {
  it("are the workflow's email triggers, waiting for approval or off too, whose mapping is known", () => {
    const state = {
      owner: "ada",
      workflowId: "workflow-1",
      principal: "ada",
      enabled: false,
      createdAt: "2026-10-28T09:00:00.000Z",
      nextAt: null,
      address: "t-1",
      source: null,
      stopped: false,
      start: "requested",
      events: null,
      eventAction: null,
      eventDescription: null,
      eventChanged: false,
    } as const;
    const input = { fields: { message: "/text" }, defaults: {} };
    const triggers: WorkflowTrigger[] = [
      { ...state, id: "one", kind: "email", config: { input, name: "Orders" } },
      { ...state, id: "two", kind: "email", config: null },
      { ...state, id: "three", kind: "schedule", config: null },
    ];

    expect(emailStartsOf(triggers)).toStrictEqual([
      { id: "one", name: "Orders", mapping: input },
    ]);
  });

  it("take an attachment only where their mapping reads one", () => {
    expect(
      ["/attachments", "/attachments/0/file", "/subject"].map((pointer) =>
        readsAttachment({ fields: { field: pointer }, defaults: {} })
      )
    ).toStrictEqual([true, true, false]);
  });
});
