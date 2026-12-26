/**
 * `github-setup.ts --check` against a stand-in for `gh`: what the nightly
 * run says when GitHub's settings aren't the reviewed ones.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

const script = path.join(import.meta.dirname, "github-setup.ts");
const github = path.join(import.meta.dirname, "../.github");

/** What the stand-in reads of a file in .github/environments. */
const environmentSchema = z.looseObject({
  wait_timer: z.number(),
  prevent_self_review: z.boolean(),
  reviewers: z.array(z.object({ type: z.string(), id: z.number() })),
  branch_policies: z.array(z.looseObject({})),
});
const rulesetSchema = z.looseObject({
  rules: z.array(z.looseObject({ type: z.string() })),
});
type Ruleset = z.infer<typeof rulesetSchema>;

/** The stand-in `gh`: answers a read with what `answers.json`, beside it, has for its path. */
const standIn = `#!${process.execPath}
const { readFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "repo") {
  console.log("grasplabs/work");
} else {
  const answers = JSON.parse(readFileSync(__dirname + "/answers.json", "utf-8"));
  const asked = args[1].replace("repos/grasplabs/work/", "").split("?")[0];
  if (args.length !== 2 || !(asked in answers)) {
    throw new Error("Not a read the check makes: " + args.join(" "));
  }
  console.log(JSON.stringify(answers[asked]));
}
`;

describe("the nightly check of GitHub's settings", () => {
  let dir = "";
  let main: Ruleset;
  let environments: Record<string, unknown>;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "github-setup-"));
    await writeFile(path.join(dir, "gh"), standIn, { mode: 0o755 });
    main = rulesetSchema.parse(
      JSON.parse(
        await readFile(path.join(github, "rulesets/main.json"), "utf-8")
      )
    );
    const files = await readdir(path.join(github, "environments"));
    const described = await Promise.all(
      files.map(async (file) => ({
        name: path.basename(file, ".json"),
        ...environmentSchema.parse(
          JSON.parse(
            await readFile(path.join(github, "environments", file), "utf-8")
          )
        ),
      }))
    );
    environments = {
      environments: {
        environments: described.map(
          ({ wait_timer, prevent_self_review, reviewers, ...environment }) => ({
            ...environment,
            protection_rules: [
              { type: "wait_timer", wait_timer },
              {
                type: "required_reviewers",
                prevent_self_review,
                reviewers: reviewers.map(({ type, id }) => ({
                  type,
                  reviewer: { id },
                })),
              },
            ],
          })
        ),
      },
      ...Object.fromEntries(
        described.map(({ name, branch_policies }) => [
          `environments/${name}/deployment-branch-policies`,
          { branch_policies },
        ])
      ),
    };
  });

  afterEach(async () => {
    await rm(dir, { recursive: true });
  });

  /** What the check says, when GitHub has these rulesets, and whether it passed. */
  const check = async (rulesets: readonly Record<string, unknown>[]) => {
    await writeFile(
      path.join(dir, "answers.json"),
      JSON.stringify({
        ...environments,
        rulesets: rulesets.map(({ name }, id) => ({ id, name })),
        ...Object.fromEntries(
          rulesets.map((ruleset, id) => [`rulesets/${id}`, ruleset])
        ),
      })
    );
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [script, "--check"],
      { env: { PATH: dir }, encoding: "utf-8" }
    );
    return { passed: status === 0, said: stdout + stderr };
  };

  /** `main` with its rule of `type` as `change` makes it. */
  const withRule = (type: string, change: object): Ruleset => ({
    ...main,
    rules: main.rules.map((rule) =>
      rule.type === type ? { ...rule, ...change } : rule
    ),
  });

  it("passes when GitHub has what the folders say, and fields of its own beside it", async () => {
    const { passed, said } = await check([
      { ...main, id: 7, updated_at: "2026-12-24T00:00:00Z" },
    ]);

    expect(passed).toBeTruthy();
    expect(said).toContain("environments and rulesets are as");
  });

  it("passes when GitHub doesn't show who may bypass a ruleset, and says it wasn't compared", async () => {
    const { bypass_actors: _hidden, ...shown } = main;

    const { passed, said } = await check([shown]);

    expect(passed).toBeTruthy();
    expect(said).toContain("Who may bypass ruleset main wasn't compared");
  });

  it.each([
    [
      "a ruleset switched off",
      () => [{ ...main, enforcement: "disabled" }],
      'ruleset main.enforcement is "disabled", should be "active"',
    ],
    [
      "a required check any app may post",
      () => [
        withRule("required_status_checks", {
          parameters: { required_status_checks: [{ context: "check" }] },
        }),
      ],
      "required_status_checks[0].integration_id is undefined, should be 15368",
    ],
    [
      "a rule taken away",
      () => [
        {
          ...main,
          rules: main.rules.filter(({ type }) => type !== "merge_queue"),
        },
      ],
      "ruleset main.rules is ",
    ],
    [
      "someone more who may bypass it",
      () => [{ ...main, bypass_actors: [{ actor_type: "Team" }, {}] }],
      "ruleset main.bypass_actors is ",
    ],
    [
      "a ruleset missing on GitHub",
      () => [],
      "ruleset main is in .github/rulesets, not on GitHub",
    ],
    [
      "a ruleset nobody described",
      () => [main, { name: "extra" }],
      "ruleset extra is on GitHub, not in .github/rulesets",
    ],
  ])("fails on %s", async (_name, rulesets, difference) => {
    const { passed, said } = await check(rulesets());

    expect(passed).toBeFalsy();
    expect(said).toContain(difference);
  });

  it("fails on an environment GitHub has and the folder doesn't", async () => {
    environments = {
      ...environments,
      environments: { environments: [{ name: "spare" }] },
    };

    const { passed, said } = await check([main]);

    expect(passed).toBeFalsy();
    expect(said).toContain("spare: on GitHub, not in .github/environments");
  });
});
