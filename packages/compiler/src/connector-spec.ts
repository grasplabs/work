// A connector's tools from its vendor's OpenAPI spec, and its tools held to
// the mirror rule against that spec, as the spec reader's isolate runs
// them (spec-reader.ts): a spec is a vendor's text, hostile input, read
// only there, where nothing reaches the network and the runtime bounds its
// memory and CPU. What it gets wrong comes back as diagnostics an agent can
// act on; a spec too large for the isolate is stopped there, and core says
// so (core's connections/connector-check.ts).

import { connectorManifestSchema } from "@grasp-os/runtime/connector";
import type { ConnectorManifest, Route } from "@grasp-os/runtime/connector";
import { truncate } from "@grasp-os/runtime/connector/names";
import { readWhole } from "@grasp-os/shared/chunks";
import type { ChunkRead } from "@grasp-os/shared/chunks";
import { connectorCodeMaxLength } from "@grasp-os/shared/connectors";

import {
  answerListMax,
  answerTextMaxLength,
  specMaxBytes,
  specPart,
  specTooLarge,
} from "./connector-check.ts";
import type { ConnectorToolsAnswer } from "./connector-check.ts";
import { errorDiagnostic } from "./diagnostic.ts";
import type { Diagnostic } from "./diagnostic.ts";
import { checkMirror, declaredShapesSchema, mirrorToolsOf } from "./mirror.ts";
import type { MirrorProblem } from "./mirror.ts";
import { SpecError } from "./openapi-document.ts";
import { generateConnector } from "./openapi-source.ts";
import type { GenerateOptions } from "./openapi-source.ts";
import { readSpec } from "./openapi.ts";
import type { Spec } from "./openapi.ts";

/** A refusal of the spec, for whoever gave it. */
const specRefusal = (message: string): Diagnostic[] => [
  errorDiagnostic("openapi", message),
];

/**
 * What reading a spec threw, said as the spec's refusal: what the reader
 * said of it (`SpecError`). Anything else is thrown on: it is no verdict
 * on the spec.
 */
const refusalOf = (error: unknown): Diagnostic[] => {
  if (error instanceof SpecError) {
    return specRefusal(error.message);
  }
  throw error;
};

/**
 * The text of the spec of `size` bytes, read through `read` (core's
 * `inOrderReader`, as `specPart`), or why it isn't read: larger than
 * `specMaxBytes`, which is refused before a byte is read or held, or not
 * UTF-8.
 */
const specText = async (
  size: number,
  read: ChunkRead
): Promise<string | Diagnostic[]> => {
  if (size > specMaxBytes) {
    return specRefusal(specTooLarge);
  }
  const bytes = await readWhole(read, specPart, size);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      bytes
    );
  } catch {
    return specRefusal("The spec isn't UTF-8 text.");
  }
};

/**
 * `diagnostics` as an answer gives them: the first `answerListMax`, each
 * message at most `answerTextMaxLength`, and one that counts the rest.
 */
const answered = (diagnostics: readonly Diagnostic[]): Diagnostic[] => {
  const shown = diagnostics.slice(0, answerListMax).map((diagnostic) => ({
    ...diagnostic,
    message: truncate(diagnostic.message, answerTextMaxLength),
  }));
  const more = diagnostics.length - shown.length;
  const [last] = diagnostics.slice(-1);
  return more === 0 || last === undefined
    ? shown
    : [
        ...shown,
        {
          rule: last.rule,
          severity: last.severity,
          message:
            more === 1
              ? "And one more problem like these."
              : `And ${more} more problems like these.`,
        },
      ];
};

/** The tools made from the spec, or why there are none, as found. */
const toolsOf = async (
  size: number,
  read: ChunkRead,
  url: string,
  options: GenerateOptions
): Promise<
  | { ok: true; source: string; spec: Spec }
  | { ok: false; diagnostics: Diagnostic[] }
> => {
  const text = await specText(size, read);
  if (typeof text !== "string") {
    return { ok: false, diagnostics: text };
  }
  try {
    const { source, spec } = await generateConnector(text, url, options);
    // A spec's shared schemas are typed again in each operation that
    // answers them, so a spec well within `specMaxBytes` can make source
    // larger than a connector's code may be: refused here, not handed on.
    if (new TextEncoder().encode(source).byteLength > connectorCodeMaxLength) {
      return {
        ok: false,
        diagnostics: [
          errorDiagnostic(
            "limits",
            `The tools made from the spec come to more than ${connectorCodeMaxLength / 1024 / 1024} MiB of code, more than a connector may have. Use a spec with only the operations the connector needs.`
          ),
        ],
      };
    }
    return { ok: true, source, spec };
  } catch (error) {
    return { ok: false, diagnostics: refusalOf(error) };
  }
};

/**
 * The connector's tools from the spec of `size` bytes, read through
 * `read`, which was read from `url`: the source of `tools.gen.ts` as the
 * repo's script writes it (scripts/connectors/connector-openapi.ts), or why the spec
 * gives none. Bounded whatever the spec: the source by a connector's code,
 * the operations it left out and the diagnostics by `answerListMax`, and
 * each of their texts by `answerTextMaxLength`.
 */
export const connectorToolsOf = async (
  size: number,
  read: ChunkRead,
  url: string,
  options: GenerateOptions
): Promise<ConnectorToolsAnswer> => {
  const made = await toolsOf(size, read, url, options);
  if (!made.ok) {
    return { ok: false, diagnostics: answered(made.diagnostics) };
  }
  const { source, spec } = made;
  return {
    ok: true,
    source,
    sha256: spec.sha256,
    tools: spec.operations.length,
    skipped: spec.skipped
      .slice(0, answerListMax)
      .map(({ method, path, reason }) => ({
        operation: `${method} ${truncate(path)}`,
        reason: truncate(reason, answerTextMaxLength),
      })),
    moreSkipped: Math.max(0, spec.skipped.length - answerListMax),
  };
};

/** A problem of the mirror rule, as a diagnostic. */
const mirrorDiagnostic = (problem: MirrorProblem): Diagnostic =>
  errorDiagnostic(
    "mirror",
    `${truncate("tool" in problem ? problem.tool : problem.route)}: ${problem.message}`
  );

/** A problem of the connector as a whole, as the mirror check says it. */
const mirrorError = (message: string): Diagnostic[] => [
  errorDiagnostic("mirror", message),
];

/** Every route a manifest lets its connector send: its actions', syncs' and sign-in's. */
const manifestRoutes = (manifest: ConnectorManifest): Route[] => [
  ...Object.values(manifest.actions).flatMap(({ routes }) => routes),
  ...Object.values(manifest.events ?? {}).flatMap((event) => [
    ...(event.routes ?? []),
    ...(event.places?.routes ?? []),
    ...(event.content?.routes ?? []),
  ]),
  ...(manifest.addresses?.routes ?? []),
];

/** The mirror rule's problems with a connector, as found. */
const mirrorProblemsOf = async (
  declared: unknown,
  manifest: unknown,
  size: number | null,
  read: ChunkRead
): Promise<Diagnostic[]> => {
  const shapes = declaredShapesSchema.safeParse(declared);
  const made = connectorManifestSchema.safeParse(manifest);
  if (!shapes.success || !made.success) {
    return mirrorError(
      "What the connector declares can't be read as a connector's declaration and manifest."
    );
  }
  const { openapi } = shapes.data;
  if (openapi === undefined && size !== null) {
    return mirrorError(
      "A spec was given, but the connector declares none: declare `openapi` as the generated tools.gen.ts exports it, or check it without a spec."
    );
  }
  let spec: Spec | undefined;
  if (openapi !== undefined) {
    // What a spec doesn't say is said only where this repo's reviewed
    // connectors are built (connect's build.ts): taken from a connector a
    // company builds, its own code would name the host its spec is held to.
    if (openapi.server !== undefined || openapi.list !== undefined) {
      return mirrorError(
        "Its `openapi` says where the API is or how it answers lists, in place of the spec: leave out `server` and `list`, and generate its tools from what the spec says."
      );
    }
    if (size === null) {
      return mirrorError(
        `It declares the spec its tools were generated from (${truncate(openapi.url)}): give that spec to hold its tools to it.`
      );
    }
    const text = await specText(size, read);
    if (typeof text !== "string") {
      return text;
    }
    try {
      spec = await readSpec(text, openapi.url, openapi);
    } catch (error) {
      return refusalOf(error);
    }
    if (spec.sha256 !== openapi.sha256) {
      return mirrorError(
        `The spec given isn't the one its tools were generated from: its SHA-256 is ${spec.sha256}, and the connector records ${truncate(openapi.sha256)}. Generate its tools again from this spec, or give the spec they were generated from.`
      );
    }
    // Held to a spec, it calls the API the spec describes, nowhere else:
    // its one host is the spec's, so every route of its manifest is on it
    // (the manifest's own rule), and its base is the spec's.
    const base = shapes.data.base ?? "";
    const { hosts } = made.data;
    if (base !== spec.base || hosts.length !== 1 || hosts[0] !== spec.host) {
      return mirrorError(
        `It calls ${hosts.map((host) => `${host}${truncate(base)}`).join(", ")}, and its spec is of ${spec.host}${truncate(spec.base)} alone: a connector held to a spec calls that API and no other.`
      );
    }
    // Nor does a redirect take it elsewhere: a route that names hosts to
    // follow one to (a download's storage) reaches past the spec's API.
    const redirected = manifestRoutes(made.data).find(
      ({ redirects }) => redirects !== undefined
    );
    if (redirected !== undefined) {
      return mirrorError(
        `Its route ${redirected.method} ${redirected.host}${truncate(redirected.path)} follows a redirect to ${redirected.redirects?.join(", ") ?? ""}: a connector held to a spec calls that API and no other.`
      );
    }
  }
  const { tools, problems } = mirrorToolsOf(shapes.data, made.data);
  return [...problems, ...checkMirror(tools, spec)].map(mirrorDiagnostic);
};

/**
 * A connector's tools held to the mirror rule (mirror.ts): `declared`, the
 * shapes its isolate answered (`DeclaredShapes`), and `manifest`, the
 * manifest it makes, both untrusted and checked here first; and where it
 * declares the spec its tools were generated from, that spec, of `size`
 * bytes read through `read` (null: none given), which must be the one it
 * records. Without a spec, its tools are held to the naming rule alone.
 * Held to a spec, it is held to be consistent with that spec: where the
 * spec comes from is its caller's to decide. Its problems are answered as
 * `answered` bounds them.
 */
export const connectorMirrorOf = async (
  declared: unknown,
  manifest: unknown,
  size: number | null,
  read: ChunkRead
): Promise<Diagnostic[]> =>
  answered(await mirrorProblemsOf(declared, manifest, size, read));
