/**
 * Applies the repository settings, the branch rulesets in `.github/rulesets`
 * and the deployment environments in `.github/environments` to GitHub, so
 * they are versioned and reviewed like code. Re-run after any change:
 * rulesets are updated by name, environments created or updated by name
 * with their branch policies made to match, and an environment the folder
 * doesn't describe is deleted, with its secrets: one nobody describes is
 * one no rule guards. Needs `gh` signed in as an admin of the repository.
 *
 * An environment's file is GitHub's own body for it, plus its
 * `branch_policies` (the branches that may deploy to it, as GitHub lists
 * them) and `can_admins_bypass`, which GitHub reports but whose API to set
 * it isn't documented: what still differs after applying is printed, to be
 * set by hand in the environment's settings. Staging lets admins bypass its
 * rules (its one rule: main alone deploys) and production doesn't: the
 * owner's decision of 5 December 2026.
 *
 * `--check` changes nothing: it reads the environments GitHub has and fails
 * naming each difference from the folder's (CI's nightly `environments`
 * job, with its own token: this public repository's environments are
 * readable by anyone).
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const RULESETS_DIR = path.join(import.meta.dirname, "../.github/rulesets");
const ENVIRONMENTS_DIR = path.join(
  import.meta.dirname,
  "../.github/environments"
);

/** Squash merges into main through the merge queue, nothing else. */
const REPOSITORY_SETTINGS = {
  allow_auto_merge: true,
  allow_merge_commit: false,
  allow_rebase_merge: false,
  allow_squash_merge: true,
  allow_update_branch: true,
  default_branch: "main",
  delete_branch_on_merge: true,
  security_and_analysis: {
    secret_scanning: { status: "enabled" },
    secret_scanning_push_protection: { status: "enabled" },
  },
  squash_merge_commit_message: "PR_BODY",
  squash_merge_commit_title: "PR_TITLE",
};

const gh = (args: string[], input?: string): string =>
  execFileSync("gh", args, { encoding: "utf-8", input });

/** `gh api`'s answer to `args`, parsed. */
const api = (args: string[]): unknown => JSON.parse(gh(["api", ...args]));

/** `value[key]` when value is an object, else undefined. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/** An environment as its file describes it, and as it's compared. */
interface Environment {
  wait_timer: number;
  prevent_self_review: boolean;
  reviewers: { type: string; id: number }[];
  can_admins_bypass: boolean;
  deployment_branch_policy: {
    protected_branches: boolean;
    custom_branch_policies: boolean;
  } | null;
  branch_policies: { name: string; type: string }[];
}

/** `environment` in one order, so two that say the same compare equal. */
const sorted = (environment: Environment): Environment => ({
  wait_timer: environment.wait_timer,
  prevent_self_review: environment.prevent_self_review,
  reviewers: environment.reviewers
    .map(({ type, id }) => ({ type, id }))
    .toSorted((a, b) => a.id - b.id),
  can_admins_bypass: environment.can_admins_bypass,
  deployment_branch_policy:
    environment.deployment_branch_policy === null
      ? null
      : {
          protected_branches:
            environment.deployment_branch_policy.protected_branches,
          custom_branch_policies:
            environment.deployment_branch_policy.custom_branch_policies,
        },
  branch_policies: environment.branch_policies
    .map(({ name, type }) => ({ name, type }))
    .toSorted((a, b) =>
      `${a.type} ${a.name}`.localeCompare(`${b.type} ${b.name}`)
    ),
});

/** The environments the folder describes, by name (each file named after its environment). */
const described = (): Map<string, Environment> =>
  new Map(
    readdirSync(ENVIRONMENTS_DIR)
      .filter((file) => file.endsWith(".json"))
      .map((file) => {
        // SAFETY: the folder's files are reviewed as code, in GitHub's shape;
        // a field one lacks shows as a difference, never as a pass.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        const environment = JSON.parse(
          readFileSync(path.join(ENVIRONMENTS_DIR, file), "utf-8")
        ) as Environment;
        return [path.basename(file, ".json"), sorted(environment)] as const;
      })
  );

/** The branches environment `name` lets deploy, with their ids. */
const branchPolicies = (
  repo: string,
  name: string
): { id: number; name: string; type: string }[] =>
  listOf(
    field(
      api([
        `repos/${repo}/environments/${encodeURIComponent(name)}/deployment-branch-policies?per_page=100`,
      ]),
      "branch_policies"
    )
  ).map((policy) => ({
    id: Number(field(policy, "id")),
    name: String(field(policy, "name")),
    type: String(field(policy, "type")),
  }));

/** The environments GitHub has, by name, in the files' shape. */
const live = (repo: string): Map<string, Environment> =>
  new Map(
    listOf(
      field(api([`repos/${repo}/environments?per_page=100`]), "environments")
    ).map((environment) => {
      const name = String(field(environment, "name"));
      const rules = listOf(field(environment, "protection_rules"));
      const rule = (type: string): unknown =>
        rules.find((each) => field(each, "type") === type);
      const reviewing = rule("required_reviewers");
      const policy = field(environment, "deployment_branch_policy");
      const custom = field(policy, "custom_branch_policies") === true;
      return [
        name,
        sorted({
          wait_timer: Number(field(rule("wait_timer"), "wait_timer") ?? 0),
          prevent_self_review: field(reviewing, "prevent_self_review") === true,
          reviewers: listOf(field(reviewing, "reviewers")).map((each) => ({
            type: String(field(each, "type")),
            id: Number(field(field(each, "reviewer"), "id")),
          })),
          can_admins_bypass: field(environment, "can_admins_bypass") === true,
          deployment_branch_policy:
            policy === null || policy === undefined
              ? null
              : {
                  protected_branches:
                    field(policy, "protected_branches") === true,
                  custom_branch_policies: custom,
                },
          branch_policies: custom ? branchPolicies(repo, name) : [],
        }),
      ] as const;
    })
  );

/** How GitHub's environments differ from the folder's, one line each. */
const differences = (repo: string): string[] => {
  const wanted = described();
  const found = live(repo);
  const lines: string[] = [];
  for (const [name, environment] of found) {
    const want = wanted.get(name);
    if (want === undefined) {
      lines.push(
        `${name}: on GitHub, not in .github/environments: delete it, with its secrets`
      );
      continue;
    }
    for (const [key, value] of Object.entries(want)) {
      const is = JSON.stringify(Reflect.get(environment, key));
      const should = JSON.stringify(value);
      if (is !== should) {
        lines.push(`${name}: ${key} is ${is}, should be ${should}`);
      }
    }
  }
  for (const name of wanted.keys()) {
    if (!found.has(name)) {
      lines.push(`${name}: in .github/environments, not on GitHub`);
    }
  }
  return lines;
};

const repo = gh([
  "repo",
  "view",
  "--json",
  "nameWithOwner",
  "--jq",
  ".nameWithOwner",
]).trim();

if (process.argv.includes("--check")) {
  const lines = differences(repo);
  for (const line of lines) {
    console.error(
      `::error title=GitHub environments::${line} (vp run github:setup applies it, or says to set it by hand)`
    );
  }
  if (lines.length > 0) {
    process.exit(1);
  }
  console.info("The GitHub environments are as .github/environments says");
  process.exit(0);
}

gh(
  ["api", "--method", "PATCH", `repos/${repo}`, "--input", "-"],
  JSON.stringify(REPOSITORY_SETTINGS)
);
console.info(`Updated settings for ${repo}`);

// Ruleset ids by name, one "<id> <name>" per line.
const existing = new Map(
  gh([
    "api",
    `repos/${repo}/rulesets`,
    "--jq",
    String.raw`.[] | "\(.id) \(.name)"`,
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id = "", name = ""] = line.split(" ");
      return [name, id] as const;
    })
);

// Each file is named after its ruleset: main.json holds "main".
for (const file of readdirSync(RULESETS_DIR)) {
  const name = path.basename(file, ".json");
  const body = readFileSync(path.join(RULESETS_DIR, file), "utf-8");
  const id = existing.get(name);
  const [method, endpoint] =
    id === undefined
      ? ["POST", `repos/${repo}/rulesets`]
      : ["PUT", `repos/${repo}/rulesets/${id}`];
  gh(["api", "--method", method, endpoint, "--input", "-"], body);
  console.info(`${id === undefined ? "Created" : "Updated"} ruleset ${name}`);
}

const environments = described();
for (const [name, environment] of environments) {
  const {
    branch_policies: policies,
    can_admins_bypass: _bypass,
    ...body
  } = environment;
  gh(
    [
      "api",
      "--method",
      "PUT",
      `repos/${repo}/environments/${encodeURIComponent(name)}`,
      "--input",
      "-",
    ],
    JSON.stringify(body)
  );
  if (environment.deployment_branch_policy?.custom_branch_policies === true) {
    const have = branchPolicies(repo, name);
    for (const policy of have) {
      if (
        !policies.some(
          ({ name: want, type }) => want === policy.name && type === policy.type
        )
      ) {
        gh([
          "api",
          "--method",
          "DELETE",
          `repos/${repo}/environments/${encodeURIComponent(name)}/deployment-branch-policies/${policy.id}`,
        ]);
      }
    }
    for (const policy of policies) {
      if (
        !have.some(
          ({ name: is, type }) => is === policy.name && type === policy.type
        )
      ) {
        gh(
          [
            "api",
            "--method",
            "POST",
            `repos/${repo}/environments/${encodeURIComponent(name)}/deployment-branch-policies`,
            "--input",
            "-",
          ],
          JSON.stringify(policy)
        );
      }
    }
  }
  console.info(`Updated environment ${name}`);
}
for (const name of live(repo).keys()) {
  if (!environments.has(name)) {
    gh([
      "api",
      "--method",
      "DELETE",
      `repos/${repo}/environments/${encodeURIComponent(name)}`,
    ]);
    console.info(`Deleted environment ${name}, which no file describes`);
  }
}
for (const line of differences(repo)) {
  console.warn(`Set by hand in the environment's settings: ${line}`);
}
