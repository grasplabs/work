/**
 * A person's, or the company's, own Gmail for core's tests: a mailbox in
 * the fake Google (test/stephen-google-fake.ts), and a connection to it
 * made through connect's own sign-in, for tests whose people have no
 * session.
 */
import { env } from "cloudflare:workers";
import { z } from "zod";

import {
  askedAnd,
  consentCode,
  googleHoldUrl,
  stephenGoogleUrl,
} from "./connect-providers.ts";
import { suiteToolsChosen } from "./mail-connection.ts";
import { clientOrigin, signInConfig } from "./sign-in-config.ts";
import { unique } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

/** What reached the fake Google (test/stephen-google-fake.ts `control`). */
const readsSchema = z.object({ reads: z.array(z.string()) });

/** The rights a person gives to have their mail read. */
export const gmailRights =
  "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/gmail.readonly";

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

/** Sets a world in the fake Google or Graph at `controlUrl`. */
export const worldHolds = async (
  controlUrl: string,
  world: unknown
): Promise<void> => {
  await providers().fetch(controlUrl, {
    method: "POST",
    body: JSON.stringify(world),
  });
};

/**
 * Holds every call to Gmail's mailboxes at Google (connect-providers.ts
 * `googleHoldUrl`) until `release`: `reached` once one waits there.
 */
export const gmailHeld = async () => {
  await worldHolds(googleHoldUrl, {
    hold: true,
    prefix: "https://gmail.googleapis.com/gmail/v1/users/",
  });
  return {
    reached: async (): Promise<boolean> => {
      const response = await providers().fetch(googleHoldUrl);
      const body: unknown = await response.json();
      return z.object({ reached: z.boolean() }).parse(body).reached;
    },
    release: async (): Promise<void> => {
      await worldHolds(googleHoldUrl, { hold: false });
    },
  };
};

const bytesOf = (data: string | Uint8Array): Uint8Array =>
  typeof data === "string" ? new TextEncoder().encode(data) : data;

/** A part's data as Gmail's API encodes it: its bytes (a text's UTF-8) in base64url, unpadded. */
const base64Url = (data: string | Uint8Array): string => {
  let binary = "";
  for (const byte of bytesOf(data)) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
};

/**
 * A message as Gmail holds it (`format=full`): `subject`, and `body`, and
 * with `attachment` a file in its part `1` too, a text file unless its
 * `type` says otherwise.
 */
export const gmailMessage = (
  id: string,
  subject: string,
  body: string,
  attachment?: { name: string; data: string | Uint8Array; type?: string }
) => {
  const headers = [
    { name: "From", value: "Ben <ben@acme.test>" },
    { name: "Subject", value: subject },
    { name: "Message-ID", value: `<${id}@mail.gmail.com>` },
  ];
  const text = {
    mimeType: "text/plain",
    body: {
      size: new TextEncoder().encode(body).byteLength,
      data: base64Url(body),
    },
  };
  return {
    id,
    threadId: id,
    labelIds: ["INBOX"],
    snippet: subject,
    internalDate: String(Date.parse("2026-11-12T09:00:00Z")),
    payload:
      attachment === undefined
        ? { ...text, headers }
        : {
            mimeType: "multipart/mixed",
            headers,
            parts: [
              { partId: "0", ...text },
              {
                partId: "1",
                filename: attachment.name,
                mimeType: attachment.type ?? "text/plain",
                body: {
                  size: bytesOf(attachment.data).byteLength,
                  data: base64Url(attachment.data),
                },
              },
            ],
          },
  };
};

/**
 * `owner`'s own connection to their Gmail, or without one a shared
 * connection an admin makes to a Gmail of the company's, each tool as what
 * it is (`suiteToolsChosen`), through connect's own sign-in. `holds` sets
 * the messages its mailbox holds, and `read` tells what was read of it.
 */
export const gmailConnection = async (owner?: string) => {
  const subject = owner ?? `company-${unique()}`;
  const mailbox = `${subject}@acme.test`;
  const person = {
    userId: owner ?? "test-admin",
    role: owner === undefined ? ("admin" as const) : ("user" as const),
    staff: false,
    email: owner === undefined ? "test-admin@acme.test" : mailbox,
    accounts: [],
  };
  const { url } = await env.CONNECT.startConnection({
    person,
    provider: "google",
    scope: owner === undefined ? "shared" : "personal",
    origin: clientOrigin,
    tenant: signInConfig.google.hostedDomain,
    returnTo: "/",
    classes: [],
  });
  const authorization = new URL(url);
  const { connectionId: id } = await env.CONNECT.finishConnection({
    person,
    state: authorization.searchParams.get("state") ?? "",
    code: consentCode(
      authorization,
      signInConfig.google.hostedDomain,
      subject,
      askedAnd(authorization, gmailRights)
    ),
    classes: [],
    sharedMailbox: false,
  });
  await suiteToolsChosen(id, "google");
  return {
    id,
    mailbox,
    holds: async (
      messages: readonly ReturnType<typeof gmailMessage>[]
    ): Promise<void> => {
      await worldHolds(stephenGoogleUrl, { mailbox, events: [], messages });
    },
    /** The path of each read that reached the mailbox, oldest first. */
    read: async (): Promise<string[]> => {
      const answer = await providers().fetch(stephenGoogleUrl);
      return readsSchema
        .parse(await answer.json())
        .reads.filter((path) => path.includes(mailbox));
    },
  };
};
