import { describe, expect, it } from "vite-plus/test";

import { oxcWasmModule } from "../oxc-wasm/wasm.ts";
import { startOxc } from "./oxc.ts";
import { pagePathErrors } from "./path-checks.ts";
import { routeTree } from "./route-tree.ts";

// The pages' syntax is oxc's, on oxc.wasm, as the compiler's isolate
// starts it.
startOxc(await oxcWasmModule());

const root = `import { createRootRoute, Outlet } from "@tanstack/react-router";

export const Route = createRootRoute({ component: Outlet });
`;

const route = (path: string): string =>
  `import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("${path}")({ component: Page });

function Page() {
  return null;
}
`;

describe("an App's route tree", () => {
  it("places each page in the tree, whatever shape its file takes", async () => {
    const tree = await routeTree({
      "src/routes/__root.tsx": root,
      // Exports besides its route are the App's own: Grasp reads none.
      "src/routes/index.tsx": `${route("/")}export const title = "Home";\n`,
      "src/routes/tasks.tsx": route("/tasks"),
      "src/routes/tasks.index.tsx": route("/tasks/"),
      "src/routes/tasks_.new.tsx": route("/tasks_/new"),
      "src/routes/tasks.$taskId.tsx": route("/tasks/$taskId"),
      "src/routes/_layout.tsx": route("/_layout"),
      "src/routes/_layout.inbox.tsx": route("/_layout/inbox"),
      "src/routes/(admin)/settings.tsx": route("/(admin)/settings"),
      "src/components/card.tsx": "export const Card = () => null;\n",
    });
    // Each page placed in the tree: one left out would be refused.
    expect({
      diagnostics: tree.diagnostics,
      generated: tree.source !== undefined,
    }).toStrictEqual({ diagnostics: [], generated: true });
  });

  it("builds a page as the generator corrects it: its route's path as its file names it", async () => {
    const tree = await routeTree({
      "src/routes/__root.tsx": root,
      "src/routes/index.tsx": route("/"),
      "src/routes/about.tsx": route("/wrong"),
    });
    expect({
      diagnostics: tree.diagnostics,
      about: tree.routes["src/routes/about.tsx"]?.includes(
        'createFileRoute("/about")'
      ),
      index: tree.routes["src/routes/index.tsx"],
    }).toStrictEqual({
      diagnostics: [],
      about: true,
      index: route("/"),
    });
  });

  it("is refused a virtual route config among the pages", () => {
    expect(
      pagePathErrors({
        "src/routes/index.tsx": route("/"),
        "src/routes/admin/__virtual.ts": "export default {};\n",
      }).map((each) => [each.rule, each.file])
    ).toStrictEqual([["pages", "src/routes/admin/__virtual.ts"]]);
  });

  it("refuses a page that exports no route, which TanStack would pass over", async () => {
    const tree = await routeTree({
      "src/routes/__root.tsx": root,
      "src/routes/index.tsx": "export default () => null;\n",
      "src/routes/-helpers/format.ts": "export const format = String;\n",
    });
    expect(tree).toMatchObject({
      diagnostics: [{ rule: "routes", file: "src/routes/index.tsx" }],
    });
  });

  it("leaves a page that doesn't parse to its compile, routing the others", async () => {
    const tree = await routeTree({
      "src/routes/__root.tsx": root,
      "src/routes/index.tsx": route("/"),
      "src/routes/broken.tsx": "export const Route = (",
    });
    expect({
      diagnostics: tree.diagnostics,
      routed: tree.source?.includes("./routes/index"),
    }).toStrictEqual({ diagnostics: [], routed: true });
  });

  it("says why the generator refuses a route", async () => {
    const tree = await routeTree({
      "src/routes/__root.tsx": root,
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

const path = "/";
export const Route = createFileRoute(path)({});
`,
    });
    expect(tree.source).toBeUndefined();
    expect(tree.diagnostics[0]?.message ?? "").not.toContain("routes-");
  });
});
