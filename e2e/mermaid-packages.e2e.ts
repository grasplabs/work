import { expect } from "@playwright/test";

import { test } from "./csp.ts";
import { chatAskingForPackages } from "./dependency-request.ts";
import { apiOf, peopleIn, release } from "./people.ts";

// mermaid, end to end: a large package that loads each kind of diagram
// from files of its own only as it draws one. Asked for in the chat,
// approved on its card by the App's builder, built by the package
// builder, and drawn in the App's frame: its later files served from the
// build's own directory under the frame's policy, as its first.

/** How long the App may take to build and draw. */
const drawn = { timeout: 90_000 };

const flowPage = `import { createFileRoute } from "@tanstack/react-router";
import mermaid from "mermaid";
import { useEffect, useRef } from "react";

const Flow = () => {
  const diagram = useRef<HTMLPreElement>(null);
  useEffect(() => {
    mermaid.initialize({ startOnLoad: false });
    if (diagram.current !== null) {
      void mermaid.run({ nodes: [diagram.current] });
    }
  }, []);
  return (
    <main className="p-4">
      <h1 className="text-lg font-medium">Flow</h1>
      <pre ref={diagram} aria-label="Flow diagram">
        {"flowchart LR\\n  Asked --> Approved --> Drawn"}
      </pre>
    </main>
  );
};
export const Route = createFileRoute("/")({ component: Flow });
`;

test("a builder approves mermaid, and a page draws a diagram with it", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("mermaidPackages");
  const { core, api } = apiOf(builder);
  try {
    const name = `Flow ${crypto.randomUUID().slice(0, 8)}`;
    const { id: app } = await api.apps.create({ name });
    const chat = await chatAskingForPackages(
      api,
      `Build ${name}`,
      app,
      "asksMermaid"
    );

    const page = await pageOf(builder);
    await page.goto(`/chats/${chat.id}`);
    const card = page
      .getByRole("region", { name: "Package requests" })
      .filter({ hasText: "mermaid@11.17.2" });
    const heading = card
      .getByRole("button")
      .filter({ hasText: `Packages for ${name}` });
    await expect(heading).toBeVisible(drawn);
    if ((await heading.getAttribute("aria-expanded")) === "false") {
      await heading.click(drawn);
    }
    await card
      .getByRole("button", { name: `Approve the packages for ${name}` })
      .click(drawn);
    await expect(card).toHaveCount(0, drawn);

    await release(api, app, { "src/routes/index.tsx": flowPage });
    await page.goto(`/apps/${app}/full`);
    const frame = page.frameLocator('iframe[title="App"]');
    await expect(frame.getByRole("heading", { name: "Flow" })).toBeVisible(
      drawn
    );
    const diagram = frame.getByLabel("Flow diagram").locator("svg");
    await expect(diagram).toHaveCount(1, drawn);
    await expect(diagram).toContainText("Approved");
  } finally {
    core[Symbol.dispose]();
  }
});
