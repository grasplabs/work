import { readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { coreDevVarArgs, devAdminCallSecret } from "./core-dev-vars.ts";
import { parseJsonc } from "./jsonc.ts";

const core = path.resolve(import.meta.dirname, "../apps/core");

/** The secrets core's wrangler config requires, which wrangler loads from `.dev.vars`. */
const required = (): string[] =>
  z
    .object({ secrets: z.object({ required: z.array(z.string()) }) })
    .parse(parseJsonc(readFileSync(path.join(core, "wrangler.jsonc"), "utf-8")))
    .secrets.required;

describe("core's local secrets", () => {
  it("gives core every secret its .dev.vars example names under `vp run dev`: required, or passed as a var", () => {
    const names = Object.keys(
      parseEnv(readFileSync(path.join(core, ".dev.vars.example"), "utf-8"))
    );
    const filled = names.map((name) => `${name}=value-of-${name}`).join("\n");
    const passed = coreDevVarArgs(filled)
      .filter((arg) => arg !== "--var")
      .map((arg) => arg.slice(0, arg.indexOf(":")));

    expect(
      names.filter((name) => ![...required(), ...passed].includes(name))
    ).toStrictEqual([]);
  });

  it("defaults the pilot off and forwards only explicit overrides", () => {
    const example = parseEnv(
      readFileSync(path.join(core, ".dev.vars.example"), "utf-8")
    );
    expect([
      example.HOME_DECISION_FILTER,
      example.HOME_DECISION_POLICY,
      coreDevVarArgs(""),
      coreDevVarArgs("HOME_DECISION_FILTER=true"),
    ]).toStrictEqual(["false", "", [], ["--var", "HOME_DECISION_FILTER:true"]]);
  });

  it("passes the admin call secret as .dev.vars sets it, quoted or not, and nothing when it's unset or empty", () => {
    expect({
      plain: coreDevVarArgs("ADMIN_CALL_SECRET=a+b/c=\n"),
      quoted: devAdminCallSecret(
        'BETTER_AUTH_SECRET=x\nADMIN_CALL_SECRET="q"\n'
      ),
      empty: coreDevVarArgs("ADMIN_CALL_SECRET=\n"),
      unset: coreDevVarArgs("BETTER_AUTH_SECRET=x\n"),
    }).toStrictEqual({
      plain: ["--var", "ADMIN_CALL_SECRET:a+b/c="],
      quoted: "q",
      empty: [],
      unset: [],
    });
  });
});
