import { connectorCheckRequest } from "@grasp-os/compiler";
import type { Diagnostic } from "@grasp-os/compiler";
import {
  answerListMax,
  answerTextMaxLength,
  buildDiagnostics,
  connectorFileProblems,
  specMaxBytes,
  specPart,
  specTooLarge,
} from "@grasp-os/compiler/connector-check";
import type { ConnectorToolsAnswer } from "@grasp-os/compiler/connector-check";
import {
  connectorCodeMaxLength,
  toolReachSchema,
} from "@grasp-os/shared/connect";
import type { ToolReach } from "@grasp-os/shared/connect";
import { log } from "@grasp-os/shared/log";
import { z } from "zod";

import { diagnosticSchema } from "./app-gate.ts";
import { PlatformBoundError, platformRunner } from "./platform-sandbox.ts";
import type { PlatformEnv } from "./platform-sandbox.ts";
import { inOrderReader } from "./sandbox-session.ts";

// A connector's source checked, and its tools generated from its vendor's
// OpenAPI spec, in the sandbox: its files type-checked against the
// connector SDK's types by the type checker, as an App's code is, and built
// by the package builder's `connector` target; its tools held to the
// mirror rule, and generated from a spec, by the spec reader alone, a
// fresh isolate for each call. A spec is a vendor's text: core hands it
// over as bytes, a chunk at a time, and parses none of it. What is wrong comes back as diagnostics an agent
// can act on. Threat model, and what bounds each:
// - A spec built to exhaust its reader (huge, nested deep, `$ref` cycles,
//   YAML aliases) holds the isolate it is read in, never core: the
//   generator's own limits refuse what they can say, the isolate's memory
//   and CPU stop the rest, and that stop is the spec's (`limits`).
// - A spec that names other documents (`$ref` to a URL) would make its
//   reader fetch: the reader fetches nothing, and the spec reader's
//   isolate has no network.
// - Source built to hold the checker (a type that expands without end)
//   stops at tsrs's ceiling or the isolate's bounds, and says so; source
//   that imports anything but the SDK fails its build, whatever its types.
// - A connector's declared shapes and manifest come from code that ran:
//   the spec reader checks both before it reads them.
// Nothing here is kept: whoever asks keeps what it answers.

/** A connector's own files and the module that exports it. */
export interface ConnectorSource {
  /** Each file's text, by its path within the connector's folder. */
  readonly files: Readonly<Record<string, string>>;
  /** The module that exports its connector, among `files`. */
  readonly entry: string;
}

/** What a connector's check found, and its built code when nothing failed it. */
export interface ConnectorCheck {
  readonly diagnostics: Diagnostic[];
  readonly code?: string;
}

/** What the type checker answers (the compiler's checker.ts `TypeCheckAnswer`). */
const checkAnswerSchema = z.object({
  diagnostics: z.array(diagnosticSchema),
  files: z.number(),
  memoryBytes: z.number(),
  cold: z.boolean(),
});

/** What the compiler's `connector` target answers. */
const buildAnswerSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), code: z.string() }),
  z.object({ ok: z.literal(false), refusals: z.array(z.string()) }),
]);

/** The text of an answer of the spec reader's, as it bounds it. */
const answerText = z.string().max(answerTextMaxLength);

/** What the spec reader answers of a spec or a connector that fails. */
const answerDiagnosticsSchema = z
  .array(diagnosticSchema.extend({ message: answerText }))
  .max(answerListMax + 1);

/** What the spec reader's `connectorTools` answers. */
const toolsAnswerSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    source: z.string().max(connectorCodeMaxLength),
    sha256: z.string().max(64),
    tools: z.number(),
    skipped: z
      .array(z.object({ operation: answerText, reason: answerText }))
      .max(answerListMax),
    moreSkipped: z.number().int().min(0),
  }),
  z.object({ ok: z.literal(false), diagnostics: answerDiagnosticsSchema }),
]);

const megabyte = 1024 * 1024;

/**
 * A spec larger than the spec reader reads, refused as it would refuse it,
 * before an isolate is started for it.
 */
const tooLarge = (spec: Uint8Array): Diagnostic[] | undefined =>
  spec.byteLength > specMaxBytes
    ? [{ rule: "openapi", severity: "error", message: specTooLarge }]
    : undefined;

/**
 * What a stop of the sandbox that was the input's own says (its CPU, its
 * memory, or more than a session takes), for `input`: what was being done
 * with what, and what to change. Any other stop (a deadline the load
 * caused, a crash, no place) is no verdict on the input, and is thrown on
 * for its caller to say "try again".
 */
const limitsOf = (error: unknown, input: Input): Diagnostic[] => {
  if (!(error instanceof PlatformBoundError) || !error.own) {
    throw error;
  }
  const needs = error.verdict === "cpu" ? "time" : "memory";
  return [
    {
      rule: "limits",
      severity: "error",
      message:
        error.verdict === "refused"
          ? `${input.large} too large to hand to the sandbox at once. ${input.advice}`
          : `${input.doing} needs more ${needs} than the sandbox gives one run. ${input.advice}`,
    },
  ];
};

/** What a stop names of each input, and what to change. */
interface Input {
  readonly doing: string;
  readonly large: string;
  readonly advice: string;
}

const sourceStop: Input = {
  doing: "Checking the connector",
  large: "Its files are",
  advice: "Simplify the connector's types, or split a very large file.",
};

const specStop: Input = {
  doing: "Reading the spec",
  large: "The spec is",
  advice:
    "Use a smaller spec, or one with only the operations the connector needs.",
};

/** The type check of `files` (the compiler's checker.ts), and what it took. */
const typeChecked = async (
  env: PlatformEnv,
  whose: string,
  files: ConnectorSource["files"]
): Promise<{ diagnostics: Diagnostic[]; mb?: number; cold?: boolean }> => {
  try {
    const answer = checkAnswerSchema.parse(
      await platformRunner(env, whose).run("type-checker", "check", [
        connectorCheckRequest(files),
      ])
    );
    return {
      diagnostics: answer.diagnostics,
      mb: Math.round(answer.memoryBytes / megabyte),
      cold: answer.cold,
    };
  } catch (error) {
    return { diagnostics: limitsOf(error, sourceStop) };
  }
};

/** The build of `source` by the compiler's `connector` target. */
const built = async (
  env: PlatformEnv,
  whose: string,
  { files, entry }: ConnectorSource
): Promise<{ diagnostics: Diagnostic[]; code?: string }> => {
  try {
    const answer = buildAnswerSchema.parse(
      await platformRunner(env, whose).run("package-builder", "connector", [
        files,
        entry,
      ])
    );
    if (!answer.ok) {
      return { diagnostics: buildDiagnostics(answer.refusals) };
    }
    // What connect takes to add a connector holds its code to this
    // (`addBuiltConnectorSchema`): a check that passed it would leave the
    // refusal to the last step. In bytes, never fewer than the characters
    // that schema counts.
    if (
      new TextEncoder().encode(answer.code).byteLength > connectorCodeMaxLength
    ) {
      return {
        diagnostics: [
          {
            rule: "limits",
            severity: "error",
            message: `The connector's built code comes to more than ${connectorCodeMaxLength / 1024 / 1024} MiB, more than a connector may have. Keep large tables and other data out of its code, and keep only the tools it needs.`,
          },
        ],
      };
    }
    return { diagnostics: [], code: answer.code };
  } catch (error) {
    return { diagnostics: limitsOf(error, sourceStop) };
  }
};

/**
 * Checks a connector's source (`whose`: whose check it is, within the
 * builders' share of the sandbox): its files type-checked against the
 * connector SDK's types and built into its module, at once. Its code
 * comes back only when nothing failed either. Throws as the sandbox does
 * when it had no place, or the load stopped it: nothing of the source's.
 */
export const checkConnector = async (
  env: PlatformEnv,
  whose: string,
  source: ConnectorSource
): Promise<ConnectorCheck> => {
  const refused = connectorFileProblems(source.files, source.entry);
  if (refused.length > 0) {
    return { diagnostics: refused };
  }
  const started = Date.now();
  const [checked, build] = await Promise.all([
    typeChecked(env, whose, source.files),
    built(env, whose, source),
  ]);
  const diagnostics = [...checked.diagnostics, ...build.diagnostics];
  const passed = !diagnostics.some(({ severity }) => severity === "error");
  // Where Cloudflare's numbers come from: what a check takes there.
  log.info("connectors.check", {
    files: Object.keys(source.files).length,
    sourceLength: Object.values(source.files).reduce(
      (sum, text) => sum + text.length,
      0
    ),
    ...(checked.mb === undefined ? {} : { typeCheckMb: checked.mb }),
    ...(checked.cold === undefined
      ? {}
      : { checker: checked.cold ? "cold" : "warm" }),
    ...(build.code === undefined ? {} : { codeLength: build.code.length }),
    errors: diagnostics.filter(({ severity }) => severity === "error").length,
    ms: Date.now() - started,
  });
  return passed && build.code !== undefined
    ? { diagnostics, code: build.code }
    : { diagnostics };
};

/** How a connector's tools are generated from its spec: what no spec says. */
export interface SpecOptions {
  /** The spec's name for the security scheme it signs in with, where it offers several. */
  readonly scheme?: string;
  /** Whom its tools reach: `others` unless the connector says less. */
  readonly reach?: ToolReach;
}

const specOptionsSchema = z.strictObject({
  scheme: z.string().min(1).max(256).optional(),
  reach: toolReachSchema.optional(),
});

/** Where a spec was read from: an absolute HTTPS URL, which a relative server in it is read against. */
const specUrlSchema = z.url({ protocol: /^https$/u });

/**
 * A connector's tools from its vendor's OpenAPI spec (`spec`, its text's
 * bytes, read from `url`), generated in the spec reader's isolate:
 * the source of its `tools.gen.ts`, or why the spec gives none. Throws as
 * {@link checkConnector} does.
 */
export const generateConnectorTools = async (
  env: PlatformEnv,
  whose: string,
  spec: Uint8Array,
  url: string,
  options: SpecOptions = {}
): Promise<ConnectorToolsAnswer> => {
  const where = specUrlSchema.safeParse(url);
  const how = specOptionsSchema.safeParse(options);
  if (!where.success || !how.success) {
    return {
      ok: false,
      diagnostics: [
        {
          rule: "openapi",
          severity: "error",
          message: where.success
            ? "The spec's options aren't a scheme name and whom its tools reach."
            : "Where the spec was read from isn't an HTTPS URL.",
        },
      ],
    };
  }
  const refused = tooLarge(spec);
  if (refused !== undefined) {
    return { ok: false, diagnostics: refused };
  }
  const started = Date.now();
  let answer: ConnectorToolsAnswer;
  try {
    answer = toolsAnswerSchema.parse(
      await platformRunner(env, whose).run("spec-reader", "connectorTools", [
        spec.byteLength,
        inOrderReader([[specPart, spec]]),
        where.data,
        how.data,
      ])
    );
  } catch (error) {
    answer = { ok: false, diagnostics: limitsOf(error, specStop) };
  }
  log.info("connectors.generate", {
    specBytes: spec.byteLength,
    ...(answer.ok
      ? {
          tools: answer.tools,
          skipped: answer.skipped.length + answer.moreSkipped,
        }
      : { errors: answer.diagnostics.length }),
    ms: Date.now() - started,
  });
  return answer;
};

/** What a connector's isolate answered of it, which the mirror rule reads. */
export interface ConnectorDeclared {
  /**
   * Its declared shapes (`DeclaredShapes`, @grasp-os/runtime/connector/declared),
   * unchecked; undefined where it doesn't answer `declarationMethod`
   * (@grasp-os/runtime/connector's protocol.ts), as a connector built
   * before it was asked doesn't.
   */
  readonly declared: unknown;
  /** The manifest it made, unchecked. */
  readonly manifest: unknown;
}

/**
 * A connector's tools held to the mirror rule in the spec reader's
 * isolate, from what its own isolate answered (`declared`), and against
 * `spec`, the bytes of the spec its tools were generated from, where it
 * declares one. A connector that declares no spec (no `openapi`) is held
 * to the naming rule alone: whether a connector made in the product must
 * declare one is its caller's decision, not made here. Throws as
 * {@link checkConnector} does.
 */
export const checkConnectorMirror = async (
  env: PlatformEnv,
  whose: string,
  { declared, manifest }: ConnectorDeclared,
  spec?: Uint8Array
): Promise<Diagnostic[]> => {
  // Not a connector that declares nothing: one whose code is older than
  // the question, which its next publish answers.
  if (declared === undefined) {
    return [
      {
        rule: "mirror",
        severity: "error",
        message:
          "The connector was built before Grasp asked a connector what it declares, so its tools can't be held to the mirror rule. Publish it again.",
      },
    ];
  }
  const refused = spec === undefined ? undefined : tooLarge(spec);
  if (refused !== undefined) {
    return refused;
  }
  try {
    return answerDiagnosticsSchema.parse(
      await platformRunner(env, whose).run("spec-reader", "connectorMirror", [
        declared,
        manifest,
        spec?.byteLength ?? null,
        inOrderReader(spec === undefined ? [] : [[specPart, spec]]),
      ])
    );
  } catch (error) {
    return limitsOf(error, specStop);
  }
};
