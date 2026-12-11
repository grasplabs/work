import { describe, expect, it } from "vite-plus/test";

import { unmetNeeds } from "../src/chat.ts";
import type { ChatPlanNeed } from "../src/chat.ts";

/** A plan of one workflow that needs `needs`. */
const planNeeding = (...needs: ChatPlanNeed[]) => ({
  parts: [
    {
      kind: "workflow" as const,
      name: "Invoice reminders",
      does: "Reminds clients of open invoices.",
      needs,
    },
  ],
  who: "Finance team",
});

const outlook: ChatPlanNeed = {
  source: "native",
  provider: "microsoft",
  name: "Outlook",
};
const tracker: ChatPlanNeed = {
  source: "connector",
  provider: "mcp_0123456789abcdef0123456789abcdef",
  name: "Tracker",
};
const hubspot: ChatPlanNeed = {
  source: "composio",
  provider: "hubspot",
  name: "HubSpot",
};

describe("a plan's needs", () => {
  it("meets a native need only by a native connection of its provider, and any other need only by a connection that isn't native", () => {
    expect({
      nativeByConnector: unmetNeeds(planNeeding(outlook), [
        { source: "connector", provider: "microsoft", status: "active" },
      ]),
      nativeByComposio: unmetNeeds(planNeeding(outlook), [
        { source: "composio", provider: "microsoft", status: "active" },
      ]),
      connectorByNative: unmetNeeds(planNeeding(tracker), [
        { source: "native", provider: tracker.provider, status: "active" },
      ]),
      native: unmetNeeds(planNeeding(outlook), [
        { source: "native", provider: "microsoft", status: "active" },
      ]),
      connector: unmetNeeds(planNeeding(tracker), [
        { source: "connector", provider: tracker.provider, status: "active" },
      ]),
    }).toStrictEqual({
      nativeByConnector: [outlook],
      nativeByComposio: [outlook],
      connectorByNative: [tracker],
      native: [],
      connector: [],
    });
  });

  it("meets nothing by a connection that isn't active", () => {
    expect(
      unmetNeeds(planNeeding(outlook, tracker, hubspot), [
        { source: "native", provider: "microsoft", status: "needs_reauth" },
        {
          source: "connector",
          provider: tracker.provider,
          status: "disconnected",
        },
        { source: "composio", provider: "hubspot", status: "needs_reauth" },
      ])
    ).toStrictEqual([outlook, tracker, hubspot]);
  });

  // A stored plan's need of a Composio toolkit stays met by a connection
  // that isn't native of the same provider, a connector's too: when a
  // built-in replaces the toolkit under its name, plans proposed before
  // don't wait again.
  it("meets a stored Composio need by a toolkit's or a connector's connection of its provider", () => {
    expect({
      toolkit: unmetNeeds(planNeeding(hubspot), [
        { source: "composio", provider: "hubspot", status: "active" },
      ]),
      connector: unmetNeeds(planNeeding(hubspot), [
        { source: "connector", provider: "hubspot", status: "active" },
      ]),
      other: unmetNeeds(planNeeding(hubspot), [
        { source: "composio", provider: "salesforce", status: "active" },
      ]),
    }).toStrictEqual({ toolkit: [], connector: [], other: [hubspot] });
  });

  it("names each unmet need once, however many parts need it", () => {
    expect(
      unmetNeeds(
        {
          parts: [
            {
              kind: "app",
              name: "Pipeline",
              does: "Shows deals.",
              needs: [hubspot],
            },
            {
              kind: "workflow",
              name: "Deal digest",
              does: "Mails the week's deals.",
              needs: [hubspot, outlook],
            },
          ],
          who: "Sales",
        },
        []
      )
    ).toStrictEqual([hubspot, outlook]);
  });
});
