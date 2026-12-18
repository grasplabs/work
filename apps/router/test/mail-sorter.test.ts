import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import {
  mailFromHeader,
  mailIngressPath,
  mailSentAtHeader,
  mailSha256Header,
  mailSignatureHeader,
  mailSizeHeader,
  mailToHeader,
  verifyMail,
} from "@grasp-os/shared/mail-ingress";
import {
  deriveRouterSecret,
  routerSecretHeader,
} from "@grasp-os/shared/router";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import router from "../src/index.ts";
import {
  fakeNamespace,
  mapHost,
  routerKeyAdmin,
  testRouterKey,
} from "./fixtures.ts";

/** What became of a message: the reason it bounced with, if it did. */
interface Disposition {
  rejected?: string;
}

const raw = [
  "From: Ben <ben@acme.test>",
  "To: acme+invoices@joingrasp.email",
  "Subject: Invoice INV-7",
  "",
  "Please pay by Friday.",
  "",
].join("\r\n");

/** Hands `router` a message for `to`, as Email Routing does, in `stage`'s router (`env`). */
const deliver = async (
  to: string,
  {
    body = raw,
    rawSize,
    env: routerEnv = env,
  }: { body?: string; rawSize?: number; env?: Env } = {}
): Promise<Disposition> => {
  const bytes = new TextEncoder().encode(body);
  const disposition: Disposition = {};
  const message: ForwardableEmailMessage = {
    from: "bounces@acme.test",
    to,
    raw: new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    headers: new Headers(),
    rawSize: rawSize ?? bytes.byteLength,
    canBeForwarded: true,
    setReject: (reason) => {
      disposition.rejected = reason;
    },
    forward: async () =>
      await Promise.reject(new Error("The router never forwards mail")),
    reply: async () =>
      await Promise.reject(new Error("The router never replies to mail")),
  };
  await router.email(message, routerEnv);
  return disposition;
};

/** The signed delivery `sent` carries, as core reads it from its headers. */
const signedOf = (sent: { headers: Headers } | undefined) => ({
  to: sent?.headers.get(mailToHeader) ?? "",
  from: sent?.headers.get(mailFromHeader) ?? "",
  sha256: sent?.headers.get(mailSha256Header) ?? "",
  size: Number(sent?.headers.get(mailSizeHeader)),
  sentAt: sent?.headers.get(mailSentAtHeader) ?? "",
});

// Each organization's inbox is `<client id>@<the stage's inbound mail
// domain>` (@grasp-os/shared/inbound-mail); the router finds the client
// by the inbox's local part in its own hostname map, at
// `<id>.<the stage's client domain>`, and by nothing else in the message.
// The route cache lives for the isolate, across tests: each test uses
// hostnames of its own.
describe("the mail sorter", () => {
  const cores = fakeNamespace(
    [
      "acme",
      "globex",
      "tagged",
      "known",
      "beta",
      "prod",
      "bounce",
      "large",
      "public",
    ].map((client) => `grasp-core-${client}`)
  );

  beforeAll(async () => {
    const admin = await routerKeyAdmin();
    await admin.create(testRouterKey);
  });

  it("hands mail for a client's inbox to that client's core alone, in any case, signed for exactly its recipient", async () => {
    await mapHost("acme.joingrasp.app", {
      clientId: "acme",
      script: "grasp-core-acme",
      generation: 2,
    });
    await mapHost("globex.joingrasp.app", {
      clientId: "globex",
      script: "grasp-core-globex",
      generation: 1,
    });
    cores.answerWith(() => new Response(null, { status: 202 }));

    const disposition = await deliver("ACME@JoinGrasp.Email");

    expect(disposition).toStrictEqual({});
    expect(cores.received).toHaveLength(1);
    const [sent] = cores.received;
    const secret = await deriveRouterSecret(testRouterKey, "acme", 2);
    const mail = signedOf(sent);
    const bytes = new TextEncoder().encode(raw);
    expect({
      url: sent?.url,
      method: sent?.method,
      secret: sent?.headers.get(routerSecretHeader),
      mail: { ...mail, sentAt: undefined },
      body: sent?.body,
    }).toStrictEqual({
      url: `https://acme.joingrasp.app${mailIngressPath}`,
      method: "POST",
      secret,
      mail: {
        to: "ACME@JoinGrasp.Email",
        from: "bounces@acme.test",
        sha256: await sha256HexOfBytes(bytes),
        size: bytes.byteLength,
        sentAt: undefined,
      },
      body: raw,
    });
    const signature = sent?.headers.get(mailSignatureHeader) ?? "";
    // Signed with acme's router secret, which globex's core doesn't hold.
    await expect(verifyMail(secret, mail, signature)).resolves.toBeTruthy();
    await expect(
      verifyMail(
        await deriveRouterSecret(testRouterKey, "globex", 1),
        mail,
        signature
      )
    ).resolves.toBeFalsy();
  });

  it("hands stage-scoped Teammate managed mail (<handle>.<org>-<4digits>@<stage-domain>) to that client's core and refuses cross-stage domains", async () => {
    await mapHost("acme.joingrasp.app", {
      clientId: "acme",
      script: "grasp-core-acme",
      generation: 2,
    });
    cores.answerWith(() => new Response(null, { status: 202 }));

    const prodOk = await deliver("nova.acme-4821@graspmail.com");
    const wrongStage = await deliver("nova.acme-4821@graspmail-staging.com");

    expect({
      prodOk,
      wrongStageRejected: typeof wrongStage.rejected === "string",
      deliveredToAcme: cores.received.some(
        (sent) =>
          sent.url === `https://acme.joingrasp.app${mailIngressPath}` &&
          sent.headers.get(mailToHeader) === "nova.acme-4821@graspmail.com"
      ),
    }).toStrictEqual({
      prodOk: {},
      wrongStageRejected: true,
      deliveredToAcme: true,
    });
  });

  it("hands mail for an inbox with a +tag to its client's core, signed for the whole recipient, tag and all", async () => {
    await mapHost("tagged.joingrasp.app", {
      clientId: "tagged",
      script: "grasp-core-tagged",
      generation: 1,
    });
    cores.answerWith(() => new Response(null, { status: 202 }));

    const dispositions = [
      await deliver("tagged+invoices@joingrasp.email"),
      await deliver("Tagged+Reply-0f+x@joingrasp.email."),
    ];

    const secret = await deriveRouterSecret(testRouterKey, "tagged", 1);
    const signed = await Promise.all(
      cores.received.map(async (sent) => {
        const mail = signedOf(sent);
        return {
          url: sent.url,
          to: mail.to,
          valid: await verifyMail(
            secret,
            mail,
            sent.headers.get(mailSignatureHeader) ?? ""
          ),
          // The same signature doesn't cover another recipient.
          retagged: await verifyMail(
            secret,
            { ...mail, to: "tagged+payroll@joingrasp.email" },
            sent.headers.get(mailSignatureHeader) ?? ""
          ),
        };
      })
    );
    const url = `https://tagged.joingrasp.app${mailIngressPath}`;
    expect({ dispositions, signed }).toStrictEqual({
      dispositions: [{}, {}],
      signed: [
        {
          url,
          to: "tagged+invoices@joingrasp.email",
          valid: true,
          retagged: false,
        },
        {
          url,
          to: "Tagged+Reply-0f+x@joingrasp.email.",
          valid: true,
          retagged: false,
        },
      ],
    });
  });

  it("bounces mail no client's inbox receives, and sends it nowhere: another domain, an unknown or reserved name, or the address form before inboxes", async () => {
    await mapHost("known.joingrasp.app", {
      clientId: "known",
      script: "grasp-core-known",
      generation: 1,
    });
    // A reserved label no client is, whatever the map says.
    for (const label of ["www", "auth", "admin", "mail"]) {
      // oxlint-disable-next-line no-await-in-loop -- one entry at a time
      await mapHost(`${label}.joingrasp.app`, {
        clientId: "known",
        script: "grasp-core-known",
        generation: 1,
      });
    }

    const dispositions = await Promise.all(
      [
        // No client is called that.
        "nobody@joingrasp.email",
        "nobody+invoices@joingrasp.email",
        // Reserved, though the map has an entry for each.
        "www@joingrasp.email",
        "auth+x@joingrasp.email",
        "admin@joingrasp.email",
        "mail@joingrasp.email",
        // The address form before inboxes: the client's own hostname.
        "invoices@known.joingrasp.app",
        "known@known.joingrasp.app",
        // Another domain: staging's, a look-alike, a subdomain, a parent.
        "known@joingrasp-staging.email",
        "known@joingrasp.email.evil.test",
        "known@inbox.joingrasp.email",
        "known@email",
        "known@joingrasp.app",
        // A Kelvin sign, which Unicode lower-cases to "k": ASCII only.
        "\u212Anown@joingrasp.email",
        // Mailboxes every domain is expected to have, which no client is.
        "postmaster@joingrasp.email",
        "abuse@joingrasp.email",
        // Not one client's label, or no inbox at all.
        "known.staging@joingrasp.email",
        "known+@joingrasp.email",
        '"known@x"@joingrasp.email',
        "known@",
        "@joingrasp.email",
        "no-domain",
      ].map(async (to) => await deliver(to))
    );

    expect(dispositions).toStrictEqual(
      dispositions.map(() => ({ rejected: "No such address." }))
    );
    expect(cores.received).toStrictEqual([]);
  });

  it("sorts staging's mail by staging's inbound domain alone, to staging's hosts", async () => {
    await mapHost("beta.staging.joingrasp.app", {
      clientId: "beta",
      script: "grasp-core-beta",
      generation: 1,
    });
    await mapHost("prod.joingrasp.app", {
      clientId: "prod",
      script: "grasp-core-prod",
      generation: 1,
    });
    cores.answerWith(() => new Response(null, { status: 202 }));
    const staging: Env = { ...env, STAGE: "staging" };

    const dispositions = {
      staging: await deliver("beta+invoices@joingrasp-staging.email", {
        env: staging,
      }),
      productionsDomain: await deliver("beta@joingrasp.email", {
        env: staging,
      }),
      productionsClient: await deliver("prod@joingrasp-staging.email", {
        env: staging,
      }),
    };

    expect({
      dispositions,
      reached: cores.received.map(({ url }) => url),
    }).toStrictEqual({
      dispositions: {
        staging: {},
        productionsDomain: { rejected: "No such address." },
        productionsClient: { rejected: "No such address." },
      },
      reached: [`https://beta.staging.joingrasp.app${mailIngressPath}`],
    });
  });

  it("bounces with core's reason, and fails for now, for the sender to try again, when core doesn't take it", async () => {
    await mapHost("bounce.joingrasp.app", {
      clientId: "bounce",
      script: "grasp-core-bounce",
      generation: 1,
    });
    cores.answerWith(() =>
      Response.json({ reason: "No such address." }, { status: 422 })
    );
    await expect(
      deliver("bounce+nobody@joingrasp.email")
    ).resolves.toStrictEqual({
      rejected: "No such address.",
    });

    for (const status of [500, 503, 403]) {
      cores.answerWith(() => new Response("no", { status }));
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      await expect(deliver("bounce+invoices@joingrasp.email")).rejects.toThrow(
        `(${status})`
      );
    }
  });

  it("bounces a message too large to pass on, without reading it", async () => {
    await mapHost("large.joingrasp.app", {
      clientId: "large",
      script: "grasp-core-large",
      generation: 1,
    });

    await expect(
      deliver("large+invoices@joingrasp.email", {
        rawSize: 26 * 1024 * 1024,
      })
    ).resolves.toStrictEqual({ rejected: "The message is too large." });
    expect(cores.received).toStrictEqual([]);
  });

  it("never lets a public request reach core's mail ingress, or carry its headers", async () => {
    await mapHost("public.grasp.test", {
      clientId: "public",
      script: "grasp-core-public",
      generation: 1,
    });

    const direct = await exports.default.fetch(
      `https://public.grasp.test${mailIngressPath}`,
      { method: "POST", body: raw }
    );
    await exports.default.fetch("https://public.grasp.test/api/things", {
      method: "POST",
      headers: {
        [mailToHeader]: "public+invoices@joingrasp.email",
        [mailFromHeader]: "ceo@acme.test",
        [mailSha256Header]: "0".repeat(64),
        [mailSizeHeader]: "1",
        [mailSentAtHeader]: new Date().toISOString(),
        [mailSignatureHeader]: "0".repeat(64),
      },
      body: raw,
    });

    expect(direct.status).toBe(404);
    expect(cores.received.map(({ url }) => url)).toStrictEqual([
      "https://public.grasp.test/api/things",
    ]);
    expect(
      [
        mailToHeader,
        mailFromHeader,
        mailSha256Header,
        mailSizeHeader,
        mailSentAtHeader,
        mailSignatureHeader,
      ].map((name) => cores.received[0]?.headers.get(name))
    ).toStrictEqual([null, null, null, null, null, null]);
  });
});
