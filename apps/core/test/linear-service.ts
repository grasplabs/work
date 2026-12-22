/**
 * Linear's MCP server, as the connect Worker reaches it in core's tests:
 * connect's own faithful fake (connect's test/linear-mcp-fake.ts), run in
 * Node behind the `LINEAR` service of the outside systems' Worker
 * (test/connect-providers.ts), which sends it every request to its
 * origins: Linear's own, which the built-in Linear serves, the copy's
 * (`linearCopyOrigin`), which a test adds by its URL, the one a test finds
 * by its website (`linearFoundOrigin`), and the one connect's
 * `sample-notes` fixture serves (`sampleNotesOrigin`). Their state lives in
 * this process for the whole run, so a test file adds its own connector
 * and never resets it under another. Tests stand in for the person
 * approving the sign-in through `linearConsentUrl`. Imported by
 * vite.config.ts (Node) and the tests (workerd), which read only its URLs.
 */
import { z } from "zod";

import {
  linearCopyOrigin,
  linearMcpFake,
  linearOrigin,
} from "../../connect/test/linear-mcp-fake.ts";
import { appClients } from "../../connect/test/provider-config.ts";

/**
 * Where tests approve a sign-in at Linear: POST `{ url }`, the
 * authorization URL connect built, answered with what Linear's redirect
 * back carries (`Consent`).
 */
export const linearConsentUrl = "https://linear-control.test/consent";

/**
 * Linear's server at another address of its own, which only the press's
 * tests add (channels-press.test.ts): what they make it refuse
 * (`linearVersionsUrl`) no request of another file's takes.
 */
export const linearPressOrigin = "https://mcp.linear-press.example";

/**
 * Where connect's `sample-notes` fixture says its vendor's server is: the
 * built-in that signs in with Grasp's own app, which knows that app as
 * registered for the stage's relay the tests use (connections.test.ts),
 * and counts and lists its installations at `/user/installations`.
 */
const sampleNotesOrigin = "https://mcp.sample-notes.test";

/** The page where Grasp's app at Sample notes' vendor is installed, as core's tests give connect. */
export const sampleNotesInstallPage = `${sampleNotesOrigin}/apps/grasp-sample/installations/new`;

/**
 * Where tests set how many installations of Grasp's app Sample notes'
 * vendor counts from now on: POST `{ count }`. One until a test says
 * otherwise, so a sign-in elsewhere finds it installed.
 */
export const sampleNotesInstallationsUrl =
  "https://linear-control.test/installations";

const installationsRequestSchema = z.object({
  count: z.number().int().min(0),
});

/** How many installations Sample notes' vendor counts now. */
let sampleNotesInstallations = 1;

/**
 * Linear's server where a search by an app's website looks for one: under
 * a domain kept for documentation (RFC 2606) that has a real suffix.
 */
export const linearFoundOrigin = "https://mcp.example.com";

/** The origins the `LINEAR` service answers. */
export const linearOrigins = [
  linearOrigin,
  linearCopyOrigin,
  linearFoundOrigin,
  linearPressOrigin,
  sampleNotesOrigin,
];

/**
 * Where tests make Linear's next tool call fail with a structured error:
 * POST `{ url, error }`, Linear's server at `url` then answering its next
 * `tools/call` with `error` as its structured content.
 */
export const linearToolErrorUrl = "https://linear-control.test/tool-error";

/**
 * Where tests make Linear's server refuse its next request as speaking no
 * protocol version but `supported`: POST `{ url, supported }`, the server
 * at `url` then answering its next request to `/mcp` with MCP's
 * unsupported-version error, as a server that moved on does.
 */
export const linearVersionsUrl = "https://linear-control.test/versions";

const consentRequestSchema = z.object({ url: z.string() });

const versionsRequestSchema = z.object({
  url: z.string(),
  supported: z.array(z.string()),
});

const toolErrorRequestSchema = z.object({
  url: z.string(),
  error: z.union([z.string(), z.record(z.string(), z.unknown())]),
});

const toolCallSchema = z.object({
  id: z.union([z.string(), z.number()]),
  method: z.literal("tools/call"),
});

const fakes = new Map<string, ReturnType<typeof linearMcpFake>>();

/** The fake at `origin`, new: Sample notes' knows Grasp's app there. */
const newFake = (origin: string): ReturnType<typeof linearMcpFake> => {
  const fake = linearMcpFake(origin);
  if (origin === sampleNotesOrigin) {
    const app = appClients["connector:sample-notes"];
    fake.registrations.push({
      clientId: app.id,
      clientSecret: app.secret,
      clientName: "Grasp",
      redirectUris: ["https://auth.joingrasp.app/callback/connections"],
      grantTypes: ["authorization_code", "refresh_token"],
      responseTypes: ["code"],
      tokenEndpointAuthMethod: "client_secret_basic",
      applicationType: "web",
    });
  }
  return fake;
};

/** The fake at `url`'s origin, made on first use. */
const fakeAt = (url: string): ReturnType<typeof linearMcpFake> => {
  const { origin } = new URL(url);
  const fake = fakes.get(origin) ?? newFake(origin);
  fakes.set(origin, fake);
  return fake;
};

/** The `LINEAR` service's answer to `request`, in Node. */
export const linearService = async (request: Request): Promise<Response> => {
  if (request.url === sampleNotesInstallationsUrl) {
    ({ count: sampleNotesInstallations } = installationsRequestSchema.parse(
      await request.json()
    ));
    return new Response(null, { status: 204 });
  }
  if (
    request.method === "GET" &&
    request.url === `${sampleNotesOrigin}/user/installations`
  ) {
    // Each an organization's, reaching all of it, as connect's fixture
    // reads them.
    return Response.json({
      total_count: sampleNotesInstallations,
      installations: Array.from(
        { length: sampleNotesInstallations },
        (_, at) => ({
          account: { login: `account-${at}`, type: "Organization" },
          repository_selection: "all",
          suspended_at: null,
        })
      ),
    });
  }
  if (request.url === linearConsentUrl) {
    const { url } = consentRequestSchema.parse(await request.json());
    return Response.json(fakeAt(url).consent(url));
  }
  if (request.url === linearVersionsUrl) {
    const { url, supported } = versionsRequestSchema.parse(
      await request.json()
    );
    fakeAt(url).next = async (sent) => {
      const { id } = z
        .object({ id: z.union([z.string(), z.number()]) })
        .parse(await sent.json());
      return Response.json(
        {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32_022,
            message: "Unsupported protocol version",
            data: {
              supported,
              requested: sent.headers.get("mcp-protocol-version"),
            },
          },
        },
        { status: 400 }
      );
    };
    return new Response(null, { status: 204 });
  }
  if (request.url === linearToolErrorUrl) {
    const { url, error } = toolErrorRequestSchema.parse(await request.json());
    const fake = fakeAt(url);
    const failing = async (sent: Request): Promise<Response | undefined> => {
      let body: unknown;
      try {
        body = JSON.parse(await sent.clone().text());
      } catch {
        body = undefined;
      }
      const call = toolCallSchema.safeParse(body);
      if (!call.success) {
        fake.next = failing;
        return undefined;
      }
      return Response.json({
        jsonrpc: "2.0",
        id: call.data.id,
        result:
          typeof error === "string"
            ? {
                resultType: "complete",
                content: [{ type: "text", text: error }],
                isError: true,
              }
            : {
                resultType: "complete",
                content: [{ type: "text", text: JSON.stringify(error) }],
                structuredContent: error,
                isError: true,
              },
      });
    };
    fake.next = failing;
    return new Response(null, { status: 204 });
  }
  return await fakeAt(request.url).handle(request);
};
