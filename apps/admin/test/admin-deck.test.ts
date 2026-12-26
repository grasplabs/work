import { opportunityDeckSchema } from "@grasp-os/shared/opportunity-deck";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { adminDatabase } from "../../deployer/src/db/act.ts";
import { clients } from "../../deployer/src/db/schema.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { livePlacedClient, placedRelease } from "../../deployer/test/placed.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import {
  deckFileFn,
  deckFn,
} from "../src/clients/opportunity-deck-functions.ts";
import { mockCloudflare } from "./cloudflare.ts";
import fixture from "./opportunity-deck.fixture.json";
import { callServerFn } from "./pages.ts";

// The opportunity deck, as staff ask an organization's core for it
// (src/clients/opportunity-deck.ts). Each client's core is the fake's: it
// checks the signature with that client's own key for the deck's purpose,
// as core does (core's src/admin-deck.ts, whose own tests try the
// signature's attacks). How the file is drawn is tested in
// test/deck-html.test.ts.

const token = "test-deployer-token-admin-deck-7c40be";

const cloudflare = mockCloudflare(token);
mockAccess();

const db = adminDatabase(env.DB);
const staff = { email: "ops@grasp.test" };
const deck = opportunityDeckSchema.parse(fixture);

/** An active client running a new release, as a deploy made it live. */
const liveClient = async () => {
  const release = await placedRelease("feat(core): the deck");
  const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
  const { core } = await livePlacedClient(cloudflare, release, {
    id: clientId,
    name: `Noordkade ${clientId}`,
    signIn: null,
  });
  return { clientId, core };
};

/** Where `clientId`'s deck stands, as staff read it. */
const statusOf = async (clientId: string) =>
  await callServerFn(deckFn, { clientId, ask: { kind: "status" } }, staff);

/** The deck of `clientId` as a file, for `caller`. */
const fileOf = async (
  clientId: string,
  caller: { email: string | null } = staff
) => await callServerFn(deckFileFn, { clientId }, caller);

describe("the opportunity deck from an organization's Steps", () => {
  useStoreSecrets({ deployer: token });

  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });

  it("goes to the organization asked for alone, signed with its own key, naming the staff member; the deck itself only in the file", async () => {
    const asked = await liveClient();
    const other = await liveClient();
    asked.core.deck = deck;

    const status = await statusOf(asked.clientId);
    const file = await fileOf(asked.clientId);

    expect({
      status,
      file: {
        refused: file.refused,
        named: file.refused === null && file.name.endsWith(".html"),
        drawn: file.refused === null && file.html.includes(deck.company),
      },
      asks: asked.core.deckAsks.map(({ ask, staff: by }) => [
        ask.kind,
        by.email,
      ]),
      other: other.core.deckAsks.length,
    }).toStrictEqual({
      status: { refused: null, making: null, madeAt: deck.at, heldBack: null },
      file: { refused: null, named: true, drawn: true },
      asks: [
        ["status", staff.email],
        ["read", staff.email],
      ],
      other: 0,
    });
  });

  it("reaches no core for a caller Access doesn't vouch for, or an organization not deployed", async () => {
    const { clientId, core } = await liveClient();
    core.deck = deck;
    const nobody = await fileOf(clientId, { email: null })
      .then(() => "answered")
      .catch(() => "refused");
    const unknown = await fileOf("no-such-client");

    expect({ nobody, unknown, asked: core.deckAsks.length }).toStrictEqual({
      nobody: "refused",
      unknown: { refused: "not_deployed" },
      asked: 0,
    });
  });

  it("says when there is no deck, when the company keeps Grasp's staff out, and when its core redirects, which is never followed", async () => {
    const { clientId, core } = await liveClient();
    const none = await fileOf(clientId);
    core.deck = "shut_out";
    const shutOut = await fileOf(clientId);
    core.deck = deck;
    core.redirectsTo = "https://elsewhere.example";
    const moved = await fileOf(clientId);

    expect({
      none,
      shutOut,
      moved,
      redirected: cloudflare.redirected(),
    }).toStrictEqual({
      none: { refused: "no_deck" },
      shutOut: { refused: "shut_out" },
      moved: { refused: "not_answered" },
      redirected: [],
    });
  });
});
