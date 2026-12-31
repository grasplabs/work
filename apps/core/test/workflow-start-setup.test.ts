import { startPrefillOf } from "@grasp-os/shared/start-prefill";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  chatOf,
  codeResults,
  codeStep,
  readResult,
  says,
} from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { nativeMailConnection } from "./mail-connection.ts";
import { signedInApi, unique } from "./sign-in.ts";

// The chat helping with what starts a workflow (workflows/start-setup.ts).
// First the ways it can go wrong: the agent adding, changing or turning on
// a start, or asking an admin for one; an email start's address, a
// webhook's secret or a value a run starts with reaching the model;
// another builder's start described; a link for what its person couldn't
// add, or for a workflow they don't build. Then that the link it hands
// them holds what Start opens filled in with.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** A value only its builder may see: what a start gives each run. */
const fixedValue = "4111-only-the-builder";

/** A workflow of `builder`'s, not published, that takes a subject and maybe a code. */
const intake = async (builder: Person): Promise<string> => {
  const { workflowResources } = builder.api;
  const { id } = await workflowResources.create(`intake-${unique()}`);
  const { revision } = await workflowResources.draft(id);
  await workflowResources.edit(id, {
    revision,
    source: JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({
        subject: { kind: "string" },
        code: { kind: "string", optional: true },
      }),
      steps: [],
    }),
  });
  return id;
};

/** What the code `body` returned in a chat of `person`'s, and all the model read of it. */
const inChat = async (person: Person, body: string) => {
  const chat = await chatOf(person.userId, codeStep(body), says("Done."));
  await chat.ask("Help me with what starts this");
  const [result] = await codeResults(chat.stub, chat.chat.id);
  const text = result?.text ?? "";
  return { text, returned: readResult(text).returned };
};

/** Code that answers each of `calls`, or why it was refused. */
const each = (calls: Record<string, string>): string => `
  const results = {};
  ${Object.entries(calls)
    .map(
      ([name, call]) =>
        `try { results[${JSON.stringify(name)}] = await ${call}; } catch (error) { results[${JSON.stringify(name)}] = "refused"; }`
    )
    .join("\n")}
  return results;`;

/** Every trigger there is, and every permission one asked for. */
const kept = async () => {
  const [triggers, asked] = await env.DB.batch([
    env.DB.prepare(
      "SELECT id, enabled, config_hash FROM trigger_resources ORDER BY id"
    ),
    env.DB.prepare(
      "SELECT id, status FROM permissions WHERE subject_type = 'trigger' ORDER BY id"
    ),
  ]);
  return { triggers: triggers?.results, asked: asked?.results };
};

const linksSchema = z.record(
  z.string(),
  z.object({
    link: z.string(),
    left: z.object({
      fields: z.array(z.string()),
      part: z.string().optional(),
    }),
  })
);

describe("the chat helping with what starts a workflow", () => {
  it("reads how its person's starts stand and that others are there, never an address, a secret or a value", async () => {
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const workflow = await intake(builder);
    const { source, secret } = await admin.api.workflowResources.sources.create(
      {
        name: `Shop ${unique()}`,
      }
    );
    const { triggers } = builder.api.workflowResources;
    const email = await triggers.create({
      kind: "email",
      workflowId: workflow,
      config: {
        name: "Invoices",
        input: {
          fields: { subject: "/subject" },
          defaults: { code: fixedValue },
        },
      },
    });
    await triggers.create({
      kind: "schedule",
      workflowId: workflow,
      config: {
        schedule: { cron: "0 9 * * 1", timeZone: "UTC" },
        input: { subject: fixedValue },
        missedOccurrences: "coalesce",
      },
    });
    await builder.api.workflowResources.members.add(workflow, {
      type: "person",
      id: admin.userId,
      role: "builder",
    });
    await admin.api.workflowResources.triggers.create({
      kind: "webhook",
      workflowId: workflow,
      config: { source: source.id, type: "order.paid" },
    });

    const { text, returned } = await inChat(
      builder,
      `return await tools.workflowBuildStarts({ workflow: ${JSON.stringify(workflow)} });`
    );

    expect({
      returned,
      leaks: [email.address ?? "no address", secret, fixedValue].filter(
        (value) => text.includes(value)
      ),
    }).toStrictEqual({
      returned: {
        starts: [
          {
            kind: "email",
            enabled: true,
            start: "requested",
            events: null,
            own: {
              address: true,
              name: "Invoices",
              fields: { subject: "/subject" },
              fixed: ["code"],
            },
          },
          {
            kind: "schedule",
            enabled: true,
            start: "requested",
            events: null,
            own: {
              schedule: { cron: "0 9 * * 1", timeZone: "UTC" },
              nextAt: null,
              fixed: ["subject"],
            },
          },
          { kind: "webhook", enabled: true, start: "requested", events: null },
        ],
        input: [
          { name: "code", required: false },
          { name: "subject", required: true },
        ],
        webhooks: [{ id: source.id, name: source.name }],
      },
      leaks: [],
    });
  });

  it("hands over a link that opens Start filled in, and adds, changes and asks for nothing", async () => {
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const other = await signedInApi(idp, "builder");
    const workflow = await intake(builder);
    const theirs = await intake(other);
    const { source } = await admin.api.workflowResources.sources.create({
      name: `Shop ${unique()}`,
    });
    const connection = await nativeMailConnection();
    const before = await kept();
    const prepare = (start: unknown, id = workflow) =>
      `tools.workflowBuildPrepareStart(${JSON.stringify({ workflow: id, start })})`;
    const starts = {
      email: {
        kind: "email",
        name: "Invoices",
        fields: { subject: "/subject" },
      },
      schedule: { kind: "schedule", cron: "0 9 * * 1", timeZone: "UTC" },
      webhook: { kind: "webhook", source: source.id, type: "order.paid" },
      connector: {
        kind: "connector",
        connectionId: connection.id,
        event: "m365.mail.received",
        fields: { subject: "/payload/subject" },
      },
    };
    const { returned } = await inChat(
      builder,
      each(
        Object.fromEntries(
          Object.entries(starts).map(([name, start]) => [name, prepare(start)])
        )
      )
    );
    const refused = await inChat(
      builder,
      each({
        unknownField: prepare({ kind: "email", fields: { total: "/text" } }),
        neverComes: prepare({
          kind: "schedule",
          cron: "0 9 31 2 *",
          timeZone: "UTC",
        }),
        noWebhook: prepare({ kind: "webhook", source: "none", type: "paid" }),
        noEvent: prepare({
          kind: "connector",
          connectionId: connection.id,
          event: "m365.mail.sent",
        }),
        withValue: prepare({ ...starts.schedule, input: { subject: "x" } }),
        notTheirs: prepare(starts.email, theirs),
        readNotTheirs: `tools.workflowBuildStarts({ workflow: ${JSON.stringify(theirs)} })`,
      })
    );
    const links = linksSchema.parse(returned);

    expect({
      opens: Object.fromEntries(
        Object.entries(links).map(([name, { link }]) => {
          const url = new URL(link, "https://grasp.test");
          return [
            name,
            {
              path: url.pathname,
              start: startPrefillOf(
                JSON.parse(url.searchParams.get("start") ?? "null")
              ),
            },
          ];
        })
      ),
      left: Object.fromEntries(
        Object.entries(links).map(([name, { left }]) => [name, left.fields])
      ),
      refused: refused.returned,
      after: await kept(),
    }).toStrictEqual({
      opens: Object.fromEntries(
        Object.entries(starts).map(([name, start]) => [
          name,
          { path: `/workflows/${workflow}`, start },
        ])
      ),
      left: { email: [], schedule: ["subject"], webhook: [], connector: [] },
      refused: {
        unknownField: "refused",
        neverComes: "refused",
        noWebhook: "refused",
        noEvent: "refused",
        withValue: "refused",
        notTheirs: "refused",
        readNotTheirs: "refused",
      },
      after: before,
    });
  });
});
