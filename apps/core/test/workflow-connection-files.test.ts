import { attachmentLimits } from "@grasp-os/shared/connector-attachments";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import type { PermissionRequest } from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { appFor } from "../src/apps/apps.ts";
import { approveBinding } from "../src/bindings/approvals.ts";
import { workflowRunFiles } from "../src/db/core/schema.ts";
import {
  grantPermission,
  requestPermission,
} from "../src/permissions/permissions.ts";
import { requireResourceRole } from "../src/permissions/resources.ts";
import { publishCatalogContract } from "../src/workflows/catalog.ts";
import { resourceRunFor } from "../src/workflows/resource-runs.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { attachRunFiles } from "../src/workflows/run-files.ts";
import { startWorkflow } from "../src/workflows/starts.ts";
import { allEvents } from "./audit-events.ts";
import { chooseAudience } from "./brain-audiences.ts";
import {
  consentCode,
  graphAttachmentUrl,
  graphSentUrl,
} from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import { pdfWithText } from "./pdf-file.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { outcome, routed, signedInApi, unique } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// A workflow's connection calls that keep a file (`into`) or attach run
// files (`from`), as steps of its own, from their threat model
// (sealed-run.ts, resource-calls.ts): only an action whose contract
// answers a file keeps one, and only one whose contract takes files
// attaches any, refused at publication otherwise; a kept file is the
// run's own, typed by its bytes, and read whole as text, a PDF's
// extracted; an
// attachment is a finished file of this run, named by its ID, and one of
// another run's is found nowhere, so nothing is sent; receipts carry a
// file's digest, never its name. Through the real connect, with Microsoft
// Graph as the outside system.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

const identityOf = (userId: string, role: Role): Identity => ({
  userId,
  email: `${userId}@acme.test`,
  name: "Person",
  role,
  teams: [],
  staff: false,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
});

const rolesOf = (by: Identity) => ({
  app: async (named: string, role: "user" | "builder") =>
    await appFor(env, by, named, role),
  resource: async (
    ref: Parameters<typeof requireResourceRole>[2],
    needed: Parameters<typeof requireResourceRole>[3]
  ) => {
    await requireResourceRole(env, by, ref, needed);
  },
});

/** A permission `by` asks for and `admin` grants. */
const granted = async (
  by: Identity,
  admin: Identity,
  request: PermissionRequest
): Promise<string> => {
  const asked = await requestPermission(env, by, request, rolesOf(by));
  await grantPermission(env, admin, asked.id, { version: null });
  return asked.id;
};

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The outside systems connect reaches (test/connect-providers.ts). */
const providers = (): Fetcher => {
  const fetcher = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(fetcher)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return fetcher;
};

/** JSON text as the value it holds. */
const jsonOf = (text: string): unknown => {
  const value: unknown = JSON.parse(text);
  return value;
};

/** A shared Microsoft 365 account `admin` connects, as `subject`. */
const connectShared = async (admin: Person, subject: string) => {
  const { url } = await admin.api.connections.start({
    provider: "microsoft",
    scope: "shared",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(authorization, acmeTenant, subject),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: admin.session },
  });
  const listed = await admin.api.connections.list();
  const connection = listed.find(
    ({ accountName }) => accountName?.startsWith(`${subject}@`) === true
  );
  if (
    connection?.accountName === undefined ||
    connection.accountName === null
  ) {
    throw new Error("Expected the shared connection");
  }
  await chooseAudience(admin.api, connection.id, { kind: "everyone" });
  return { id: connection.id, mailbox: connection.accountName };
};

/** An attachment on message `message` of `mailbox`, as Graph will answer it. */
const attach = async (
  mailbox: string,
  message: string,
  attachment: {
    id: string;
    name: string;
    contentType: string;
    bytes: Uint8Array;
  }
): Promise<void> => {
  let binary = "";
  for (const byte of attachment.bytes) {
    binary += String.fromCodePoint(byte);
  }
  await providers().fetch(graphAttachmentUrl, {
    method: "POST",
    body: JSON.stringify({
      mailbox,
      message,
      id: attachment.id,
      name: attachment.name,
      contentType: attachment.contentType,
      contentBytes: btoa(binary),
    }),
  });
};

/**
 * Reads attachment `args.attachment` of `args.message` into the run's
 * files, reads it back whole, writes a note of its own and mails it,
 * attached from the run's files (`args.attach`, or the note).
 */
const steps = [
  {
    id: "kept",
    type: "call",
    connection: "attachments",
    action: "users.messages.attachments.get",
    args: {
      mailbox: { $expr: "args.mailbox" },
      message: { $expr: "args.message" },
      attachment: { $expr: "args.attachment" },
    },
    into: "runFiles",
  },
  {
    id: "text",
    type: "call",
    files: "runFiles",
    action: "read",
    args: { file: { $expr: "kept.file.file" } },
  },
  {
    id: "note",
    type: "call",
    files: "runFiles",
    action: "write",
    args: {
      name: "note.txt",
      type: "text/plain",
      text: { $expr: '"Read: " + text.text' },
    },
  },
  {
    id: "sent",
    type: "call",
    connection: "mail",
    action: "users.sendMail",
    args: {
      mailbox: { $expr: "args.mailbox" },
      message: {
        subject: "Invoice",
        body: { content: "Attached." },
        toRecipients: [
          { emailAddress: { address: "billing@northwind.example.org" } },
        ],
      },
      attachments: [
        { file: { $expr: 'args.attach === "" ? note.file : args.attach' } },
      ],
    },
    from: "runFiles",
  },
];

/**
 * A definition of `steps`, its attachments and mail contracts `mail` and
 * files `files`.
 */
const definitionOf = (
  mail: MailContracts,
  files: string,
  of: readonly unknown[] = steps
): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: {
      kind: "object",
      fields: {
        mailbox: { kind: "string" },
        message: { kind: "string" },
        attachment: { kind: "string" },
        attach: { kind: "string" },
      },
    },
    returns: {
      kind: "object",
      fields: {
        name: { kind: "string" },
        type: { kind: "string" },
        sha256: { kind: "string" },
        text: { kind: "string" },
      },
    },
    result: {
      name: { $expr: "kept.file.name" },
      type: { $expr: "kept.file.type" },
      sha256: { $expr: "kept.file.sha256" },
      text: { $expr: "text.text" },
    },
    bindings: {
      connectors: {
        attachments: { contract: mail.attachments },
        mail: { contract: mail.mail },
      },
      files: { runFiles: { contract: files } },
    },
    steps: of,
  });

/** The keys of a workflow's catalog contracts for attachments and sends. */
interface MailContracts {
  attachments: string;
  mail: string;
}

/**
 * The catalog contract of exactly the shapes the native connector makes
 * for `tool` of `contract`, answering or taking files as it does
 * (`declared`): its key.
 */
const nativeContract = async (
  admin: Identity,
  connectionId: string,
  contract: string,
  tool: string,
  declared: { readOnly?: true; answersFile?: true; takesFiles?: true }
): Promise<string> => {
  const served = await env.CONNECT.connectorContract({
    contract,
    connectionId,
  });
  const action = Object.values(served.actions).find(
    (each) => each.tool === tool
  );
  if (action === undefined) {
    throw new Error(`Expected ${tool} in the contract`);
  }
  const key = `mail-${unique()}`;
  await publishCatalogContract(env, admin, {
    key,
    kind: "connector",
    operations: {
      [tool]: {
        input: JSON.stringify({
          format: "json",
          document: jsonOf(action.input),
        }),
        output: JSON.stringify({
          format: "json",
          document: jsonOf(action.output),
        }),
        ...declared,
      },
    },
  });
  return key;
};

/**
 * The catalog contracts of exactly the shapes the native connector makes
 * for its reads of attachments and its sends, answering and taking files
 * as it does: their keys.
 */
const mailContracts = async (
  admin: Identity,
  connectionId: string
): Promise<MailContracts> => ({
  attachments: await nativeContract(
    admin,
    connectionId,
    "microsoft-365.users.messages.attachments@1",
    "users.messages.attachments.get",
    { readOnly: true, answersFile: true }
  ),
  mail: await nativeContract(
    admin,
    connectionId,
    "microsoft-365.users@1",
    "users.sendMail",
    { takesFiles: true }
  ),
});

/**
 * A workflow of a builder's that keeps a shared Microsoft 365 account's
 * attachments and mails the run's files, its attachments, mail and files
 * permissions approved by an admin: the builder, the workflow and the
 * mailbox.
 */
const filingWorkflow = async () => {
  const adminPerson = await signedInApi(idp, "admin");
  const builderPerson = await signedInApi(idp, "builder");
  const admin = identityOf(adminPerson.userId, "admin");
  const builder = identityOf(builderPerson.userId, "builder");
  const { id: connectionId, mailbox } = await connectShared(
    adminPerson,
    `files-${unique()}`
  );
  const mail = await mailContracts(admin, connectionId);
  const filesKey = `files-${unique()}`;
  await publishCatalogContract(env, admin, { key: filesKey, kind: "files" });
  const workflow = await createWorkflowResource(
    env,
    builder,
    `files-${unique()}`
  );
  await publishDefinition(
    env,
    builder,
    workflow.id,
    definitionOf(mail, filesKey)
  );
  const bind = async (alias: string, action: string, contract: string) => {
    const permissionId = await granted(builder, admin, {
      subject: { type: "workflow", workflowId: workflow.id },
      object: { type: "connection", connectionId },
      actions: [action],
      binding: `MAIL_${unique().toUpperCase().replaceAll("-", "_")}`,
    });
    await approveBinding(
      env,
      admin,
      { type: "workflow", id: workflow.id },
      {
        alias,
        target: { kind: "connector", permissionId, contract },
        reviewed: { version: 1 },
      }
    );
  };
  await bind(
    "attachments",
    "users.messages.attachments.get",
    "microsoft-365.users.messages.attachments@1"
  );
  await bind("mail", "users.sendMail", "microsoft-365.users@1");
  await approveBinding(
    env,
    admin,
    { type: "workflow", id: workflow.id },
    {
      alias: "runFiles",
      target: { kind: "files" },
      reviewed: { version: 1 },
    }
  );
  return { admin, builder, workflow, mailbox, connectionId };
};

/** Runs version 1 of the workflow for `by` on `input`: how it ended. */
const ran = async (
  by: Identity,
  id: string,
  input: {
    mailbox: string;
    message: string;
    attachment: string;
    attach?: string;
  }
) => {
  const { runId } = await startWorkflow(
    env,
    { type: "person", person: by },
    id,
    {
      expected: 1,
      args: { attach: "", ...input },
      key: unique(),
    }
  );
  if (runId === null) {
    throw new Error("The start admitted no run");
  }
  const run: WorkflowResourceRun = await vi.waitFor(
    async () => {
      const read = await resourceRunFor(env, by, id, runId);
      expect(read.endedAt).not.toBeNull();
      return read;
    },
    { timeout: 120_000, interval: 100 }
  );
  return {
    runId,
    end:
      run.status === "completed"
        ? { status: run.status, output: run.result }
        : { status: run.status, code: run.error?.code },
  };
};

const sentSchema = z.array(
  z.object({
    mailbox: z.string(),
    attachments: z.array(
      z.object({ name: z.string(), contentBytes: z.string() })
    ),
  })
);

/** The messages Graph was given for `mailbox`. */
const sentFor = async (mailbox: string) => {
  const response = await providers().fetch(graphSentUrl);
  return sentSchema
    .parse(await response.json())
    .filter((message) => message.mailbox === mailbox);
};

/** The receipts of run `runId`'s connector calls, as the audit log keeps them. */
const connectorReceiptsOf = async (runId: string) => {
  const events = await allEvents();
  return events
    .filter(
      (event) =>
        event.action === "workflow.run.called" &&
        event.target?.id === runId &&
        event.detail?.call === "grasp.connector"
    )
    .map(({ detail }) => detail ?? {});
};

describe("a workflow's connection calls keeping and attaching run files", () => {
  it("keep an attachment as the run's own file, read it back whole, and mail exactly a file the run wrote, the receipts carrying digests and never names", async () => {
    const { builder, workflow, mailbox } = await filingWorkflow();
    const csv = new TextEncoder().encode("amount,due\n120,2026-11-01\n");
    await attach(mailbox, "m1", {
      id: "a1",
      name: "invoice.csv",
      contentType: "text/csv; charset=utf-8",
      bytes: csv,
    });
    const { runId, end } = await ran(builder, workflow.id, {
      mailbox,
      message: "m1",
      attachment: "a1",
    });
    const sent = await sentFor(mailbox);
    const receipts = await connectorReceiptsOf(runId);
    expect({
      end,
      sent: sent.map(({ attachments }) =>
        attachments.map(({ name, contentBytes }) => [name, atob(contentBytes)])
      ),
      named: /invoice\.csv|note\.txt/u.exec(JSON.stringify(receipts)),
    }).toStrictEqual({
      end: {
        status: "completed",
        output: {
          name: "invoice.csv",
          type: "text/csv",
          sha256: await sha256HexOfBytes(csv),
          text: "amount,due\n120,2026-11-01\n",
        },
      },
      sent: [[["note.txt", "Read: amount,due\n120,2026-11-01\n"]]],
      named: null,
    });
  });

  it("read the text of a PDF attachment, and fail on a scan, which has none, before anything is sent", async () => {
    const { builder, workflow, mailbox } = await filingWorkflow();
    const invoice = pdfWithText(
      "BT /F1 12 Tf 0 1900 Td 16 TL (Invoice 2026-114) Tj T* (Total due: EUR 1,240.50) Tj ET"
    );
    const scanned = await env.ASSETS.fetch("https://assets/uploads/scan.pdf");
    const attached = { invoice, scan: await scanned.bytes() };
    const endOf = async (id: keyof typeof attached) => {
      await attach(mailbox, "m2", {
        id,
        name: `${id}.pdf`,
        contentType: "application/pdf",
        bytes: attached[id],
      });
      const { end } = await ran(builder, workflow.id, {
        mailbox,
        message: "m2",
        attachment: id,
      });
      return end;
    };
    const text = "## Page 1\n\nInvoice 2026-114\nTotal due: EUR 1,240.50";
    const read = await endOf("invoice");
    const scan = await endOf("scan");
    const sent = await sentFor(mailbox);
    expect({
      read,
      scan,
      sent: sent.map(({ attachments }) =>
        attachments.map(({ name, contentBytes }) => [name, atob(contentBytes)])
      ),
    }).toStrictEqual({
      read: {
        status: "completed",
        output: {
          name: "invoice.pdf",
          type: "application/pdf",
          sha256: await sha256HexOfBytes(invoice),
          text,
        },
      },
      scan: { status: "failed", code: "upload.no_text" },
      sent: [[["note.txt", `Read: ${text}`]]],
    });
  });

  it("attach nothing of another run's: its file is found nowhere and nothing is sent", async () => {
    const { builder, workflow, mailbox } = await filingWorkflow();
    await attach(mailbox, "m3", {
      id: "a1",
      name: "invoice.csv",
      contentType: "text/csv",
      bytes: new TextEncoder().encode("a,b\n1,2\n"),
    });
    const first = await ran(builder, workflow.id, {
      mailbox,
      message: "m3",
      attachment: "a1",
    });
    const theirs = await env.DB.prepare(
      "SELECT id FROM workflow_run_files WHERE run_id = ? AND name = 'note.txt'"
    )
      .bind(first.runId)
      .first<{ id: string }>();
    const { length: before } = await sentFor(mailbox);
    const second = await ran(builder, workflow.id, {
      mailbox,
      message: "m3",
      attachment: "a1",
      attach: theirs?.id ?? "",
    });
    const { length: after } = await sentFor(mailbox);
    expect({
      first: first.end.status,
      second: second.end,
      sent: after - before,
    }).toStrictEqual({
      first: "completed",
      second: { status: "failed", code: "file.not_found" },
      sent: 0,
    });
  });

  it.each([
    ["more files than a write takes", attachmentLimits.files + 1, 1],
    ["more bytes than a write takes", 2, attachmentLimits.totalBytes / 2 + 1],
  ])("are refused, none read, past %s", async (_what, count, size) => {
    const { workflow } = await filingWorkflow();
    const runId = `run-${unique()}`;
    const ids = Array.from({ length: count }, () => crypto.randomUUID());
    for (const id of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one insert each: D1 binds 100 values at most
      await drizzle(env.DB)
        .insert(workflowRunFiles)
        .values({
          id,
          runId,
          workflowResourceId: workflow.id,
          name: "note.txt",
          type: "text/plain",
          size,
          sha256: "0".repeat(64),
          openedBy: "step",
          openKey: id,
          state: "done",
          createdAt: new Date(),
          finishedAt: new Date(),
        });
    }
    // None has bytes in the store: a read of one would fail otherwise.
    expect({
      all: await outcome(attachRunFiles(env, { runId }, ids)),
      twice: await outcome(
        attachRunFiles(env, { runId }, [ids[0] ?? "", ids[0] ?? ""])
      ),
    }).toStrictEqual({
      all: "file.attach_too_large",
      twice: "file.attach_too_large",
    });
  });

  it("are refused at publication where the action's contract doesn't answer or take files", async () => {
    const adminPerson = await signedInApi(idp, "admin");
    const builderPerson = await signedInApi(idp, "builder");
    const admin = identityOf(adminPerson.userId, "admin");
    const builder = identityOf(builderPerson.userId, "builder");
    const { id: connectionId } = await connectShared(
      adminPerson,
      `plain-${unique()}`
    );
    // An action that neither answers nor takes files, for both.
    const listed = "users.messages.list";
    const plain = await nativeContract(
      admin,
      connectionId,
      "microsoft-365.users.messages@1",
      listed,
      { readOnly: true }
    );
    const filesKey = `files-${unique()}`;
    await publishCatalogContract(env, admin, { key: filesKey, kind: "files" });
    const workflow = await createWorkflowResource(
      env,
      builder,
      `plain-${unique()}`
    );
    const refused = await publishDefinition(
      env,
      builder,
      workflow.id,
      definitionOf(
        { attachments: plain, mail: plain },
        filesKey,
        steps.map((step) =>
          step.connection === undefined ? step : { ...step, action: listed }
        )
      )
    )
      .then(() => [])
      .catch((error: unknown) =>
        z
          .object({
            details: z.object({
              problems: z.array(
                z.object({ code: z.string(), pointer: z.string() })
              ),
            }),
          })
          .parse(error)
          .details.problems.map(({ code, pointer }) => [pointer, code])
      );
    expect(refused).toStrictEqual([
      ["/steps/0/into", "connector.no_file_answer"],
      ["/steps/3/from", "connector.takes_no_files"],
    ]);
  });
});
