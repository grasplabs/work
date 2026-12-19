import type {
  AiStatusReport,
  PlatformSpendRow,
} from "@grasp-os/shared/ai-status-report";
import { env } from "cloudflare:workers";
import { ne } from "drizzle-orm";
import { createElement } from "react";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { adminDatabase } from "../../deployer/src/db/act.ts";
import { clients } from "../../deployer/src/db/schema.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { livePlacedClient, placedRelease } from "../../deployer/test/placed.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import {
  aiStatusOf,
  emptyAdminSnapshot,
  monthBack,
} from "../../deployer/test/snapshots.ts";
import { OrganizationPlatformSpend } from "../src/admin/platform-spend.tsx";
import { fetchClientAiStatus } from "../src/clients/org-functions.ts";
import { platformSpend } from "../src/clients/platform-spend.ts";
import { fetchPlatformSpend } from "../src/platform-ai-functions.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { callServerFn, rendered } from "./pages.ts";
import { platformPage } from "./platform-page.ts";

// What Grasp's own AI features cost on its keys, read only: on an
// organization's AI use, this month and last by feature and by model, as
// its core reports them; on Platform → AI, every active organization's
// summed, with those that cost the most. Each client's core is the fake
// core's (test/cloudflare-api.ts), answering the signed AI status
// request as core does. How it can go wrong, tried below: another month's
// spend counted in this one, an organization ordered wrongly or one that
// cost nothing listed, and anything there to cap or change.

const token = "test-deployer-token-platform-ai-spend-9b31e2";
const cloudflare = mockCloudflare(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();

const db = adminDatabase(env.DB);

/**
 * A live organization named `name`, whose core reports `spend` on Grasp's
 * keys, and its own AI on Grasp's key against its limit when it runs on it.
 */
const liveClient = async (
  name: string,
  spend:
    | { thisMonth?: PlatformSpendRow[]; lastMonth?: PlatformSpendRow[] }
    | "unreported",
  graspAi?: AiStatusReport["graspAi"]
) => {
  const release = await placedRelease("feat(core): platform AI spend");
  const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
  const { core } = await livePlacedClient(cloudflare, release, {
    id: clientId,
    name,
    signIn: null,
  });
  core.admin = emptyAdminSnapshot(name);
  // `unreported`: as a core of an earlier release answers, its spend left out.
  const { platformSpend: _left, ...unreported } = aiStatusOf([]);
  core.ai =
    spend === "unreported"
      ? { ...unreported, graspAi }
      : { ...aiStatusOf([], spend), graspAi };
  return clientId;
};

const conversion = (micros: number): PlatformSpendRow => ({
  feature: "conversion",
  model: "openai/gpt-5.4-mini",
  micros,
});
const transcription = (micros: number): PlatformSpendRow => ({
  feature: "transcription",
  model: "openai/gpt-4o-transcribe",
  micros,
});
const speech = (micros: number): PlatformSpendRow => ({
  feature: "speech",
  model: "mistral/voxtral-mini-tts-3-0",
  micros,
});

/** Markup as its words, its tags left out. */
const words = (part: string) =>
  part
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

/**
 * The bars named `label` (a split of one organization's spend, this month
 * over last) on a page: their months as their name says them, then each
 * row's name with this month's and last month's amounts.
 */
const barsText = (html: string, label: string): string[] => {
  const at = html.indexOf(`>${label}, `);
  if (at === -1) {
    return [];
  }
  const figure = html.slice(at + 1, html.indexOf("</figure>", at));
  const rows = figure
    .split("<li")
    .slice(1)
    .map((row) => {
      const name = words(
        row.slice(
          row.indexOf(">", row.indexOf("<span")) + 1,
          row.indexOf("</span>")
        )
      );
      return [name, ...(words(row).match(/\$[\d,.]+/gu) ?? [])].join(" ");
    });
  return [words(figure.slice(0, figure.indexOf("</span>"))), ...rows];
};

/**
 * The organizations that cost the most on a page, each row as where it
 * leads, then its words.
 */
const organizationRows = (html: string): string[] => {
  const at = html.search(/<ul[^>]*aria-labelledby="spend-by-organization"/u);
  if (at === -1) {
    return [];
  }
  return html
    .slice(at, html.indexOf("</ul>", at))
    .split("<li")
    .slice(1)
    .flatMap((row) => {
      const href = /href="(?<href>[^"]+)"/u.exec(row)?.groups?.href;
      return href === undefined ? [] : [`${href} ${words(`<li${row}`)}`];
    });
};

/** "2026-10" as the pages say it: "Oct 2026". */
const monthWords = (period: string): string =>
  new Date(`${period}-01T00:00:00Z`).toLocaleString("en", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/**
 * What an organization's AI use says of Grasp's own features, as staff's
 * browser shows it: its core's AI status, read through the Worker's entry
 * as the page reads it, rendered (src/admin/platform-spend.tsx).
 */
const spendOf = async (clientId: string): Promise<string> => {
  const status = await callServerFn(
    fetchClientAiStatus,
    { clientId },
    { email: "staff@grasp.test" }
  ).catch(() => null);
  return await rendered(
    createElement(OrganizationPlatformSpend, {
      status: Promise.resolve(status),
    })
  );
};

describe("what Grasp's own AI features cost", () => {
  useStoreSecrets({ deployer: token });
  // Each test's organizations are its own: an earlier test's are offboarded.
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(ne(clients.status, "offboarded"));
  });

  it("reads who the organizations are once for the whole page, however many it asks", async () => {
    await liveClient("Acme", { thisMonth: [conversion(1000)] });
    await liveClient("Bolt", { thisMonth: [conversion(2000)] });
    await liveClient("Cobalt", { thisMonth: [conversion(3000)] });
    // The admin's env, its binding to the deployer counting each read of
    // the directory.
    let directoryReads = 0;
    const counted = new Proxy(env.DEPLOYER, {
      get: (target, name): unknown => {
        if (name === "directory") {
          directoryReads += 1;
        }
        const value: unknown = Reflect.get(target, name, target);
        // An RPC method is called on the binding itself.
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });

    const spend = await platformSpend({ ...env, DEPLOYER: counted });

    expect({
      organizations: spend.organizations,
      directoryReads,
    }).toStrictEqual({ organizations: 3, directoryReads: 1 });
  });

  it("shows an organization's spend on Grasp's keys this month and last, by feature and by model, read only", async () => {
    const clientId = await liveClient("Noordkade", {
      thisMonth: [
        transcription(2_000_000),
        conversion(1_250_000),
        speech(300_000),
      ],
      lastMonth: [speech(500_000)],
    });

    const html = await spendOf(clientId);
    const [thisMonth, lastMonth] = [
      monthWords(monthBack(0)),
      monthWords(monthBack(1)),
    ];

    expect({
      // This month's and last month's in all, as figures.
      inAll: words(
        html.slice(
          html.indexOf('aria-label="Platform AI spend summary"'),
          html.indexOf("</ul>", html.indexOf("Platform AI spend summary"))
        )
      )
        .replace(/^[^>]*>/u, "")
        .trim(),
      byFeature: barsText(html, "By feature"),
      byModel: barsText(html, "By model"),
      dollars: html.includes("US dollars at list prices"),
      // Nothing to cap or change.
      controls: ["<input", "<select", "<button"].some((tag) =>
        html.slice(html.indexOf("Platform AI spend")).includes(tag)
      ),
    }).toStrictEqual({
      inAll: `${thisMonth} $3.55 ${lastMonth} $0.50`,
      byFeature: [
        `By feature, ${thisMonth} and ${lastMonth}`,
        "Transcription $2.00 $0.00",
        "Document conversion $1.25 $0.00",
        "Speech $0.30 $0.50",
      ],
      byModel: [
        `By model, ${thisMonth} and ${lastMonth}`,
        "OpenAI gpt-4o-transcribe $2.00 $0.00",
        "OpenAI gpt-5.4-mini $1.25 $0.00",
        "Mistral AI voxtral-mini-tts-3-0 $0.30 $0.50",
      ],
      dollars: true,
      controls: false,
    });
  });

  it("reads the AI status of a core on an earlier release, which reports no spend, as not answered, leaving it out of the sums", async () => {
    const before = await liveClient("Oudegracht", "unreported");
    await liveClient("Acme", { thisMonth: [conversion(1_250_000)] });

    const own = { html: await spendOf(before) };
    const spend = await callServerFn(fetchPlatformSpend);
    const platform = { html: await platformPage() };

    expect({
      saysUnavailable: own.html.includes(
        "Core unreachable, so platform AI spend is currently unavailable."
      ),
      sum: spend.thisMonth.micros,
      unread: spend.unread.map(({ name }) => name),
      platformSays: platform.html.includes(
        "Excluded because core is unreachable: Oudegracht."
      ),
    }).toStrictEqual({
      saysUnavailable: true,
      sum: 1_250_000,
      unread: ["Oudegracht"],
      platformSays: true,
    });
  });

  it("sums every active organization's on Platform → AI, this month and last, with those that cost the most this month first and none that cost nothing", async () => {
    const thisPeriod = monthBack(0);
    const lastPeriod = monthBack(1);
    const acme = await liveClient(
      "Acme",
      {
        thisMonth: [
          conversion(1_250_000),
          speech(300_000),
          transcription(2_000_000),
        ],
        lastMonth: [speech(500_000)],
      },
      { spentMicros: 3_000_000, limitMicros: 200_000_000, reached: false }
    );
    // Nothing this month: after every organization that spent this month.
    const brightline = await liveClient("Brightline", {
      lastMonth: [conversion(9_000_000)],
    });
    const calder = await liveClient("Calder", {
      thisMonth: [transcription(5_000_000)],
    });
    // Nothing either month: last, and not in the table of those that cost the most.
    await liveClient("Dunmore", {});

    const spend = await callServerFn(fetchPlatformSpend);
    const html = await platformPage();
    const [thisMonth, lastMonth] = [
      monthWords(thisPeriod),
      monthWords(lastPeriod),
    ];

    expect({
      thisMonth: spend.thisMonth,
      lastMonth: spend.lastMonth,
      each: spend.byOrganization.map(
        ({ name, thisMonth: now, lastMonth: before, graspAi }) => ({
          name,
          now,
          before,
          graspAi,
        })
      ),
      organizations: spend.organizations,
      unread: spend.unread.map(({ name }) => name),
      shown: organizationRows(html),
    }).toStrictEqual({
      thisMonth: {
        period: thisPeriod,
        micros: 8_550_000,
        byFeature: [
          { feature: "transcription", micros: 7_000_000 },
          { feature: "conversion", micros: 1_250_000 },
          { feature: "speech", micros: 300_000 },
        ],
        byModel: [
          { model: "openai/gpt-4o-transcribe", micros: 7_000_000 },
          { model: "openai/gpt-5.4-mini", micros: 1_250_000 },
          { model: "mistral/voxtral-mini-tts-3-0", micros: 300_000 },
        ],
      },
      lastMonth: {
        period: lastPeriod,
        micros: 9_500_000,
        byFeature: [
          { feature: "conversion", micros: 9_000_000 },
          { feature: "speech", micros: 500_000 },
        ],
        byModel: [
          { model: "openai/gpt-5.4-mini", micros: 9_000_000 },
          { model: "mistral/voxtral-mini-tts-3-0", micros: 500_000 },
        ],
      },
      each: [
        { name: "Calder", now: 5_000_000, before: 0, graspAi: null },
        {
          name: "Acme",
          now: 3_550_000,
          before: 500_000,
          // Its own AI on Grasp's key against its limit.
          graspAi: { spent: 3_000_000, limit: 200_000_000 },
        },
        { name: "Brightline", now: 0, before: 9_000_000, graspAi: null },
        { name: "Dunmore", now: 0, before: 0, graspAi: null },
      ],
      organizations: 4,
      unread: [],
      shown: [
        `/organizations/${calder}/ai-use Calder $5.00 in ${thisMonth} · $0.00 in ${lastMonth}`,
        `/organizations/${acme}/ai-use Acme $3.55 in ${thisMonth} · $0.50 in ${lastMonth}`,
        `/organizations/${brightline}/ai-use Brightline $0.00 in ${thisMonth} · $9.00 in ${lastMonth}`,
      ],
    });
  });
});
