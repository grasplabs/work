import type { BindingTarget } from "@grasp-os/shared/binding-approvals";
import { toBase64 } from "@grasp-os/shared/encoding";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  approvalContract,
  modelStepContract,
  runFilesContract,
} from "../src/builtins/release-contracts.ts";
import { builtins, fingerprintOf, thisRelease } from "../src/builtins/start.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { consentCode } from "./connect-providers.ts";
import { confirmedAnswer } from "./decisions.ts";
import {
  deliver,
  emailTriggerFor,
  invoiceMail,
  runsOf,
} from "./email-triggers.ts";
import { mockIdp } from "./idp.ts";
import {
  askedModel,
  decisionOf,
  endedRun,
  jsonWorkflowAppsOf,
  objectSchema,
} from "./json-workflow-apps.ts";
import type { Person } from "./json-workflow-apps.ts";
import { answeringProvider } from "./model-provider.ts";
import { pdfWithText } from "./pdf-file.ts";
import { graphSent } from "./resource-connectors-harness.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { routed, unique } from "./sign-in.ts";

// An invoice's whole way through one workflow: a PDF mailed to the
// workflow's own address, its text read, its details taken by a model, a
// person asked above a threshold, and the invoice forwarded to bookkeeping
// from a shared mailbox. What each part refuses is its own tests'
// (email-trigger-resources, workflow-run-files, workflow-decisions,
// workflow-connection-files), and its test on a sample email is
// workflow-candidate-runs'; here, what only the parts together can get
// wrong: the wrong branch taken, a send before or without a yes, and a
// message delivered again paying for, asking or sending anything twice.
//
// Set up as people do, over their sessions. The outside systems are
// scripted: the model provider, which answers from the text it was sent,
// and Microsoft Graph (test/connect-providers.ts).

const idp = mockIdp();
const { signedIn } = jsonWorkflowAppsOf(idp);

const text = { kind: "string" };
const bookkeeping = "bookkeeping@northwind.example.org";

/** The workflow, forwarding from `mailbox` through the send of `contract`. */
const definitionOf = (mailbox: string, contract: string): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: objectSchema({ invoice: { kind: "file" } }),
    returns: objectSchema({
      status: text,
      number: text,
      total: { kind: "number" },
    }),
    result: {
      status: "forwarded",
      number: { $expr: "details.number" },
      total: { $expr: "details.total" },
    },
    bindings: {
      model: { contract: modelStepContract },
      decisions: { approval: { contract: approvalContract } },
      files: { runFiles: { contract: runFilesContract } },
      connectors: { mail: { contract } },
    },
    steps: [
      {
        id: "pdf",
        type: "call",
        files: "runFiles",
        action: "read",
        args: { file: { $expr: "args.invoice.id" } },
      },
      {
        id: "details",
        type: "generate",
        instructions: "Read the invoice's number and its total in euros.",
        input: { invoice: { $expr: "pdf.text" } },
        returns: objectSchema({ number: text, total: { kind: "number" } }),
      },
      {
        id: "large",
        type: "if",
        condition: { $expr: "details.total > 500" },
        // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
        then: [
          {
            id: "approval",
            type: "decide",
            decision: "approval",
            recipients: ["role:admin"],
            prompt: "Pay this invoice?",
            input: {
              number: { $expr: "details.number" },
              total: { $expr: "details.total" },
            },
            timeout: "7 days",
          },
          {
            id: "refused",
            type: "end",
            if: { $expr: "approval.timedOut || !approval.approved" },
            result: {
              status: "not approved",
              number: { $expr: "details.number" },
              total: { $expr: "details.total" },
            },
          },
        ],
      },
      {
        id: "forward",
        type: "call",
        connection: "mail",
        action: "users.sendMail",
        args: {
          mailbox,
          message: {
            subject: { $expr: '"To pay: " + details.number' },
            body: { content: "The invoice is attached." },
            toRecipients: [{ emailAddress: { address: bookkeeping } }],
          },
          attachments: [{ file: { $expr: "args.invoice.id" } }],
        },
        from: "runFiles",
      },
    ],
  });

/** A shared Microsoft 365 mailbox `admin` connects, for everyone's use. */
const sharedMailbox = async (admin: Person) => {
  const subject = `invoices-${unique()}`;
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
  const found = listed.find(
    ({ accountName }) => accountName?.startsWith(`${subject}@`) === true
  );
  const mailbox = z.string().parse(found?.accountName);
  const id = z.string().parse(found?.id);
  await chooseAudience(admin.api, id, { kind: "everyone" });
  return { id, mailbox };
};

const sentSchema = z.object({
  mailbox: z.string(),
  subject: z.string(),
  to: z.array(z.string()),
  attachments: z.array(
    z.object({ name: z.string(), contentBytes: z.string() })
  ),
});

/** The invoice's details, as the text of the PDF in a model request has them. */
const detailsIn = (request: string) => {
  const found =
    /Invoice (?<number>INV-\d+).*Total due: EUR (?<total>[\d.]+)/u.exec(
      request
    );
  return found?.groups === undefined
    ? undefined
    : { number: found.groups.number, total: Number(found.groups.total) };
};

/**
 * The workflow, live and approved, with its own address: `receive` mails it
 * an invoice twice, as a sending server that missed the answer does, and
 * `effects` is all it asked of a model and sent since.
 */
const invoiceWorkflow = async () => {
  const admin = await signedIn("admin");
  const builder = await signedIn("builder");
  // The contracts every release ships, as a deployment has them.
  await builtins(env).ensureInstalled(await fingerprintOf(thisRelease));
  const provider = await answeringProvider(
    (requests) => {
      const found = detailsIn(JSON.stringify(requests.at(-1)?.body) ?? "");
      return found === undefined
        ? undefined
        : { text: JSON.stringify(found), inputTokens: 10, outputTokens: 5 };
    },
    { models: [askedModel] }
  );
  const { id: connectionId, mailbox } = await sharedMailbox(admin);

  // The send, picked from the actions the builder is offered.
  const offered = await builder.api.workflowResources.actions();
  const send = offered.find(
    ({ action, connections }) =>
      action === "users.sendMail" && connections.includes(connectionId)
  );
  if (send === undefined) {
    throw new Error("The send isn't offered");
  }
  const { source, connector, action } = send;
  const { contract } = await builder.api.workflowResources.prepareAction({
    source,
    connector,
    action,
  });

  const { workflow, trigger, address } = await emailTriggerFor(builder, {
    definition: () => definitionOf(mailbox, contract),
    input: { fields: { invoice: "/attachments/0/file" }, defaults: {} },
  });
  const permission = await builder.api.permissions.request({
    subject: { type: "workflow", workflowId: workflow },
    object: { type: "connection", connectionId },
    actions: [action],
    binding: "MAIL",
  });
  await admin.api.permissions.grant(permission.id, { version: null });
  const subject = { type: "workflow" as const, id: workflow };
  const targets: Record<string, BindingTarget> = {
    ai: { kind: "model", model: askedModel },
    approval: { kind: "decision", deciders: ["role:admin"] },
    runFiles: { kind: "files" },
    mail: {
      kind: "connector",
      permissionId: permission.id,
      contract: "microsoft-365.users@1",
    },
  };
  for (const [alias, target] of Object.entries(targets)) {
    // oxlint-disable-next-line no-await-in-loop -- one approval at a time
    await admin.api.bindingApprovals.approve(subject, {
      alias,
      target,
      reviewed: { version: 1 },
    });
  }

  const receive = async (number: string, total: string) => {
    const pdf = toBase64(
      pdfWithText(
        `BT /F1 12 Tf 0 1900 Td 16 TL (Northwind Supplies) Tj T* (Invoice ${number}) Tj T* (Total due: EUR ${total}) Tj ET`
      )
    );
    const message = invoiceMail({
      to: address,
      subject: "Our invoice",
      messageId: `${unique()}@acme.test`,
      filename: `${number}.pdf`,
    }).replace("JVBERi0=", pdf);
    const again = async () => {
      // With the header another hop adds.
      const { rejected } = await deliver(
        address,
        `Received: from mx2.acme.test; Mon, 28 Sep 2026 08:00:02 +0000\r\n${message}`
      );
      return rejected;
    };
    await deliver(address, message);
    await again();
    const [run] = await runsOf(trigger.id);
    return { runId: z.string().parse(run?.id), pdf, again };
  };
  const effects = async () => {
    const runs = await runsOf(trigger.id);
    const sent = z.array(z.unknown()).parse(await graphSent());
    return {
      runs: runs.length,
      asked: provider.requests.length,
      sent: sent
        .map((message) => sentSchema.safeParse(message).data)
        .filter((message) => message?.mailbox === mailbox)
        .map((message) => ({
          subject: message?.subject,
          to: message?.to,
          attachments: message?.attachments.map(({ name, contentBytes }) => ({
            name,
            contentBytes,
          })),
        })),
    };
  };
  /** Run `runId` once ended: what it came to. */
  const ended = async (runId: string) => {
    const run = await endedRun(builder, workflow, runId);
    return { status: run.status, result: run.result, code: run.error?.code };
  };
  return { admin, receive, effects, ended };
};

describe("an invoice mailed to a workflow", { timeout: 120_000 }, () => {
  it("is forwarded once without asking anyone when it is under the threshold", async () => {
    const { admin, receive, effects, ended } = await invoiceWorkflow();
    const { runId, pdf, again } = await receive("INV-101", "240.50");

    const end = await ended(runId);
    const { items: waiting } = await admin.api.decisions.waiting();
    const redelivered = await again();

    expect({
      end,
      waiting: waiting.filter(({ run }) => run === runId),
      redelivered,
      effects: await effects(),
    }).toStrictEqual({
      end: {
        status: "completed",
        result: { status: "forwarded", number: "INV-101", total: 240.5 },
        code: undefined,
      },
      waiting: [],
      redelivered: undefined,
      effects: {
        runs: 1,
        asked: 1,
        sent: [
          {
            subject: "To pay: INV-101",
            to: [bookkeeping],
            attachments: [{ name: "INV-101.pdf", contentBytes: pdf }],
          },
        ],
      },
    });
  });

  it("above the threshold waits for a person with nothing sent, and is forwarded once when they approve", async () => {
    const { admin, receive, effects, ended } = await invoiceWorkflow();
    const { runId, pdf, again } = await receive("INV-102", "1240.50");

    const decision = await decisionOf(admin, runId);
    await again();
    const { items: waiting } = await admin.api.decisions.waiting();
    const before = await effects();
    await confirmedAnswer(admin, decision, { approved: true });
    const end = await ended(runId);
    await again();

    expect({
      asks: waiting
        .filter(({ run }) => run === runId)
        .map(({ description, input }) => ({ description, input })),
      before,
      end,
      after: await effects(),
    }).toStrictEqual({
      asks: [
        {
          description: "Pay this invoice?",
          input: { number: "INV-102", total: 1240.5 },
        },
      ],
      before: { runs: 1, asked: 1, sent: [] },
      end: {
        status: "completed",
        result: { status: "forwarded", number: "INV-102", total: 1240.5 },
        code: undefined,
      },
      after: {
        runs: 1,
        asked: 1,
        sent: [
          {
            subject: "To pay: INV-102",
            to: [bookkeeping],
            attachments: [{ name: "INV-102.pdf", contentBytes: pdf }],
          },
        ],
      },
    });
  });

  it("is never forwarded once declined, however often it is delivered", async () => {
    const { admin, receive, effects, ended } = await invoiceWorkflow();
    const { runId, again } = await receive("INV-103", "9800.00");

    const decision = await decisionOf(admin, runId);
    await confirmedAnswer(admin, decision, { approved: false });
    const end = await ended(runId);
    await again();
    const { items: waiting } = await admin.api.decisions.waiting();

    expect({
      end,
      waiting: waiting.filter(({ id }) => id === decision),
      effects: await effects(),
    }).toStrictEqual({
      end: {
        status: "completed",
        result: { status: "not approved", number: "INV-103", total: 9800 },
        code: undefined,
      },
      waiting: [],
      effects: { runs: 1, asked: 1, sent: [] },
    });
  });
});
