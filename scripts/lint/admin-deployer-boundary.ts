/**
 * admin-deployer-boundary (admin): the admin's screens, chat and MCP reach
 * the deploy pipeline only through the deployer's one interface
 * (apps/admin/src/deployer.ts), and know its answers only by the contract
 * (`@grasp-os/shared/deployer`), never by importing a module of the
 * pipeline's: the pipeline can then become a Worker of its own by moving
 * its files, with nothing on the admin's side to untangle.
 *
 * Each file of apps/admin/src is on one side. The pipeline's are listed
 * here (`pipelinePaths`); so are the few both sides use until the
 * pipeline moves out, which each Worker then gets its own of
 * (`neutralPaths`). Every other file is the admin's. The rule refuses an
 * import across, static, dynamic or re-exported, either way: the admin's
 * of a pipeline file, but for the interface itself and the act server
 * functions (`actFunctions`), which staff's changes still call until the
 * interface takes acts too; and the pipeline's of an admin file, but for
 * those act server functions, which still do the admin's part of an act.
 */

interface Node {
  type: string;
  source?: { value?: unknown } | null;
  [key: string]: unknown;
}

interface Context {
  filename: string;
  report: (report: { node: Node; messageId: string }) => void;
}

/** Where the admin's source starts, in a file's path. */
const adminSource = "apps/admin/src/";

/** The deploy pipeline's folders and files, from apps/admin/src. */
const pipelinePaths: readonly string[] = [
  "alerts/",
  "cloudflare/",
  "deploy/",
  "hosting/",
  "provision/",
  "releases/",
  "rollout/",
  "clients/apply.ts",
  "clients/functions.ts",
  "clients/grid.ts",
  "clients/queries.ts",
  "clients/settings.ts",
  "clients/setup.ts",
  "clients/teams-bot.ts",
  "clients/teams-package.ts",
  "clients/trail.ts",
  "deployer.ts",
  "failure-kind.ts",
  "run-object.ts",
  "runners.ts",
  "workflow-runs.ts",
  "workflow-steps.ts",
];

/** What both sides use until the pipeline is a Worker of its own: neither side's. */
const neutralPaths: readonly string[] = [
  "db/",
  "access-token.ts",
  "client-domain.ts",
  "core-address.ts",
  "env.d.ts",
  "failure-code.ts",
  "live-reads.ts",
  // The admin's `AdminLive` object, here only because the pipeline's
  // writes call `notifyChange`: at the cut the deployer reaches it through
  // a binding.
  "live.ts",
  "routeTree.gen.ts",
  "secrets-store.ts",
  // The Worker's entry, wiring both sides: split at the cut.
  "server.ts",
];

/**
 * The act server functions, which the admin's pages still import until
 * the deployer's interface takes acts too: then they're the interface's
 * calls, on the admin's side, and this list goes.
 */
const actFunctions: readonly string[] = [
  "alerts/functions.ts",
  "clients/functions.ts",
  "hosting/functions.ts",
  "provision/functions.ts",
  "rollout/functions.ts",
];

/** The pipeline's files the admin's may import: its interface, and its acts for now. */
const allowed: ReadonlySet<string> = new Set(["deployer.ts", ...actFunctions]);

/** Whether `file` (from apps/admin/src) is one of `paths`: a folder's, or itself. */
const isIn = (file: string, paths: readonly string[]): boolean =>
  paths.some((each) =>
    each.endsWith("/") ? file.startsWith(each) : file === each
  );

/** `file`'s side: the pipeline's, neither's, or the admin's. */
const sideOf = (file: string): "pipeline" | "neutral" | "admin" => {
  if (isIn(file, neutralPaths)) {
    return "neutral";
  }
  return isIn(file, pipelinePaths) ? "pipeline" : "admin";
};

/** `path` without `.` and `..` segments, as a file's path within the source. */
const normalize = (path: string): string => {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") {
      parts.pop();
    } else if (part !== "." && part !== "") {
      parts.push(part);
    }
  }
  return parts.join("/");
};

/** Where `specifier`, imported by `file` (both from apps/admin/src), leads; null for a package's. */
const targetOf = (file: string, specifier: string): string | null => {
  if (!specifier.startsWith(".")) {
    return null;
  }
  const folder = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  return normalize(`${folder}/${specifier}`);
};

export const adminDeployerBoundary = {
  meta: {
    type: "problem",
    docs: {
      description:
        "The admin reaches the deploy pipeline only through its interface (src/deployer.ts) and the contract (@grasp-os/shared/deployer).",
    },
    messages: {
      crossed:
        "The admin's side doesn't import the deploy pipeline's modules: read through `deployer(env)` (src/deployer.ts), and take its answers' types from `@grasp-os/shared/deployer`.",
      crossedBack:
        "The deploy pipeline doesn't import the admin's modules: what both use belongs in a file both may (`neutralPaths`), or in `@grasp-os/shared/deployer`.",
    },
    schema: [],
  },
  create: (context: Context) => {
    const at = context.filename.replaceAll("\\", "/").lastIndexOf(adminSource);
    const file =
      at === -1
        ? null
        : context.filename.replaceAll("\\", "/").slice(at + adminSource.length);
    const side = file === null ? null : sideOf(file);
    const check = (node: Node): void => {
      const specifier = node.source?.value;
      if (file === null || typeof specifier !== "string") {
        return;
      }
      const target = targetOf(file, specifier);
      if (target === null) {
        return;
      }
      if (
        side === "admin" &&
        sideOf(target) === "pipeline" &&
        !allowed.has(target)
      ) {
        context.report({ node, messageId: "crossed" });
      }
      if (
        side === "pipeline" &&
        sideOf(target) === "admin" &&
        !actFunctions.includes(file)
      ) {
        context.report({ node, messageId: "crossedBack" });
      }
    };
    if (side === null || side === "neutral") {
      return {};
    }
    return {
      ImportDeclaration: check,
      ImportExpression: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
    };
  },
};
