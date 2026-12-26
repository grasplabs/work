/**
 * upload-release.ts run as CI runs it, against a stand-in for GitHub's
 * OIDC token service, which gives the job a token for the audience it
 * asks (a string naming that audience here: what the token holds is the
 * deployer's to check, apps/deployer/test/release-proof.test.ts), and a
 * stand-in for R2's S3 API
 * (the outside system) that stores objects in memory and, as R2 does,
 * honours `If-None-Match: *` and `If-Match` on an object's ETag (its
 * bytes' MD5, as for a single-part PUT), checks `x-amz-checksum-sha256` on
 * a PUT and reports it on a HEAD with checksum mode on. It can fail a request as a
 * network does: drop the connection unanswered, or answer 500, before or
 * after doing what was asked.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { buffer, text } from "node:stream/consumers";

import {
  commitKey,
  modelBlobKey,
  moduleKey,
  proofAudience,
  proofKey,
} from "@grasp-os/shared/release";
import {
  compareReleaseIds,
  releaseMonthPrefix,
} from "@grasp-os/shared/release-id";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { builds, fixtureModelFiles, info } from "./fixture-release.ts";
import { generateManifest, writeRelease } from "./manifest-lib.ts";

/** Runs a script in Node, resolving with its stdout; failing with its stderr. */
const run = async (args: string[], env: NodeJS.ProcessEnv): Promise<string> => {
  const child = spawn("node", args, { env });
  const closed = once(child, "close");
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
  ]);
  await closed;
  if (child.exitCode !== 0) {
    throw new Error(stderr);
  }
  return stdout;
};
const SCRIPT = path.join(import.meta.dirname, "upload-release.ts");

/** How a run ended: "ok", or what it said on its way out. */
const outcomeOf = async (running: Promise<unknown>): Promise<string> => {
  try {
    await running;
    return "ok";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};
const BUCKET = "grasp-releases-staging";
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_PRECONDITION_FAILED = 412;

const fixture = await builds();
const manifest = generateManifest(info, fixture);
const published = `releases/${manifest.releaseId}/manifest.json`;

const HTTP_BAD_REQUEST = 400;
const HTTP_SERVER_ERROR = 500;

/** What the tests read of a published manifest. */
const storedManifest = z.object({ releaseId: z.string(), commit: z.string() });

const sha256Base64 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("base64");

/** An object's ETag as R2 gives one for a single-part PUT: its bytes' MD5, quoted. */
const etagOf = (bytes: Uint8Array): string =>
  `"${createHash("md5").update(bytes).digest("hex")}"`;

/**
 * How the stand-in fails one request for a key instead of answering it:
 * `drop` closes the connection unanswered, as a reset does; `500` answers
 * 500; `cut` sends the answer's headers and half its body, then closes
 * the connection (`after` implied). `after` does what was asked first (a
 * PUT stores), so only the answer is lost. `meanwhile` runs before the
 * failure: another writer. `method`, when set, is the only method it
 * meets; it waits for that one.
 */
interface Fault {
  answer: "drop" | "500" | "cut";
  method?: string;
  after?: boolean;
  meanwhile?: () => void;
}

/**
 * Objects by key, the SHA-256 each was stored with (if any), every PUT that
 * stored one, in order, and objects another writer stores (without a
 * checksum) right after answering a HEAD for their key with "not found".
 */
interface Bucket {
  objects: Map<string, Buffer>;
  checksums: Map<string, string>;
  puts: string[];
  writtenAfterHead: Map<string, Buffer>;
  /** Objects another writer stores right after the next listing is answered. */
  writtenAfterList: Map<string, Buffer>;
  /** Keys whose next PUT is refused, as R2 failing a write for good (a 5xx is retried). */
  failingPuts: Set<string>;
  /** The failures each key's next requests meet, in turn, whatever their method. */
  faults: Map<string, Fault[]>;
  /** Every request answered or failed, as `<method> <key>`, a listing as `LIST <prefix>`. */
  requests: string[];
}

const emptyBucket = (): Bucket => ({
  objects: new Map(),
  checksums: new Map(),
  puts: [],
  writtenAfterHead: new Map(),
  writtenAfterList: new Map(),
  failingPuts: new Set(),
  faults: new Map(),
  requests: [],
});

/**
 * A bucket holding the fixture model's files, as upload-model-files.ts
 * leaves them: each at its content address, stored with its SHA-256.
 */
const bucketWithModel = (): Bucket => {
  const bucket = emptyBucket();
  for (const { sha256, file } of fixtureModelFiles) {
    const bytes = readFileSync(file);
    bucket.objects.set(modelBlobKey(sha256), bytes);
    bucket.checksums.set(modelBlobKey(sha256), sha256Base64(bytes));
  }
  return bucket;
};

/** Most keys or prefixes in one page of a listing, as R2 answers. */
const LISTING_PAGE = 1000;

/**
 * A page of a ListObjectsV2 by `/` of the keys under `prefix`: the one
 * after `token` (where the previous page stopped), or the first.
 */
const listing = (
  bucket: Bucket,
  prefix: string,
  token: string | null
): string => {
  const ids = [
    ...new Set(
      [...bucket.objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(0, key.indexOf("/", "releases/".length) + 1))
        .filter((key) => key.length > 0)
    ),
  ];
  const from = Number(token ?? "0");
  const next = from + LISTING_PAGE < ids.length ? from + LISTING_PAGE : null;
  return `<ListBucketResult><IsTruncated>${String(next !== null)}</IsTruncated>${
    next === null
      ? ""
      : `<NextContinuationToken>${next}</NextContinuationToken>`
  }${ids
    .slice(from, from + LISTING_PAGE)
    .map((id) => `<CommonPrefixes><Prefix>${id}</Prefix></CommonPrefixes>`)
    .join("")}</ListBucketResult>`;
};

/** Answers a ListObjectsV2 of the bucket, if `request` is one. */
const answeredListing = (
  bucket: Bucket,
  request: IncomingMessage,
  response: ServerResponse
): boolean => {
  const url = request.url ?? "";
  if (
    !url.startsWith(`/${BUCKET}?`) ||
    request.method !== "GET" ||
    request.headers.authorization === undefined
  ) {
    return false;
  }
  const query = new URLSearchParams(url.slice(url.indexOf("?") + 1));
  bucket.requests.push(`LIST ${query.get("prefix") ?? ""}`);
  response
    .writeHead(HTTP_OK)
    .end(
      listing(
        bucket,
        query.get("prefix") ?? "",
        query.get("continuation-token")
      )
    );
  for (const [key, bytes] of bucket.writtenAfterList) {
    bucket.objects.set(key, bytes);
  }
  bucket.writtenAfterList.clear();
  return true;
};

/**
 * A HEAD's headers, as R2 answers one: the object's length, and the
 * SHA-256 it was stored with when checksum mode asks.
 */
const headHeaders = (
  bucket: Bucket,
  key: string,
  request: IncomingMessage,
  stored: Buffer | undefined
): Record<string, string | number> => {
  const checksum = bucket.checksums.get(key);
  return {
    ...(stored === undefined
      ? {}
      : { "content-length": stored.byteLength, etag: etagOf(stored) }),
    ...(checksum !== undefined &&
    request.headers["x-amz-checksum-mode"] === "ENABLED"
      ? { "x-amz-checksum-sha256": checksum }
      : {}),
  };
};

/** An answer the stand-in sends, unless a fault loses it. */
interface Answer {
  status: number;
  headers?: Record<string, string | number>;
  body?: Buffer;
}

/** Does what `request` asks of `key`, as R2 does: its answer. */
const serveObject = async (
  bucket: Bucket,
  key: string,
  request: IncomingMessage
): Promise<Answer> => {
  const stored = bucket.objects.get(key);
  if (request.method === "HEAD") {
    const other = bucket.writtenAfterHead.get(key);
    if (other !== undefined && stored === undefined) {
      bucket.objects.set(key, other);
    }
    return {
      status: stored === undefined ? HTTP_NOT_FOUND : HTTP_OK,
      headers: headHeaders(bucket, key, request, stored),
    };
  }
  if (request.method === "GET") {
    return stored === undefined
      ? { status: HTTP_NOT_FOUND }
      : { status: HTTP_OK, headers: { etag: etagOf(stored) }, body: stored };
  }
  const body = await buffer(request);
  if (bucket.failingPuts.delete(key)) {
    return { status: HTTP_BAD_REQUEST };
  }
  const ifMatch = request.headers["if-match"];
  if (
    (request.headers["if-none-match"] === "*" && stored !== undefined) ||
    (ifMatch !== undefined &&
      (stored === undefined || ifMatch !== etagOf(stored)))
  ) {
    return { status: HTTP_PRECONDITION_FAILED };
  }
  const checksum = request.headers["x-amz-checksum-sha256"];
  if (typeof checksum === "string" && checksum !== sha256Base64(body)) {
    return { status: HTTP_BAD_REQUEST };
  }
  bucket.objects.set(key, body);
  if (typeof checksum === "string") {
    bucket.checksums.set(key, checksum);
  }
  bucket.puts.push(key);
  return { status: HTTP_OK, headers: { etag: etagOf(body) } };
};

/** Sends `answer`, or fails it as `fault` says. */
const send = (
  response: ServerResponse,
  answer: Answer | undefined,
  fault: Fault | undefined
): void => {
  if (fault?.answer === "drop") {
    response.socket?.destroy();
  } else if (fault?.answer === "500") {
    response.writeHead(HTTP_SERVER_ERROR).end();
  } else if (fault?.answer === "cut" && answer?.body !== undefined) {
    const { body } = answer;
    response.writeHead(answer.status, {
      ...answer.headers,
      "content-length": body.byteLength,
    });
    response.write(body.subarray(0, body.byteLength / 2), () => {
      response.socket?.destroy();
    });
  } else if (answer !== undefined) {
    response.writeHead(answer.status, answer.headers).end(answer.body);
  }
};

/** What GitHub's token service gives a job that asks for `audience`. */
const tokenFor = (audience: string): string => `token for ${audience}`;

/** The bearer GitHub hands a job with `id-token: write`, to ask with. */
const REQUEST_TOKEN = "test-request-token";

/** Where the stand-in serves GitHub's token service. */
const TOKEN_PATH = "/_github/token";

/** Answers a job's request for an OIDC token, if `request` is one. */
const answeredToken = (
  request: IncomingMessage,
  response: ServerResponse
): boolean => {
  const url = new URL(request.url ?? "", "http://stand-in");
  if (url.pathname !== TOKEN_PATH) {
    return false;
  }
  const audience = url.searchParams.get("audience");
  if (
    request.headers.authorization !== `bearer ${REQUEST_TOKEN}` ||
    url.searchParams.get("api-version") !== "2.0" ||
    audience === null
  ) {
    response.writeHead(HTTP_BAD_REQUEST).end();
    return true;
  }
  response
    .writeHead(HTTP_OK, { "content-type": "application/json" })
    .end(JSON.stringify({ count: 1, value: tokenFor(audience) }));
  return true;
};

const handle = async (
  bucket: Bucket,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> => {
  const prefix = `/${BUCKET}/`;
  const url = request.url ?? "";
  if (answeredToken(request, response)) {
    return;
  }
  if (answeredListing(bucket, request, response)) {
    return;
  }
  const key = url.startsWith(prefix) ? url.slice(prefix.length) : undefined;
  if (key === undefined || request.headers.authorization === undefined) {
    response.writeHead(HTTP_NOT_FOUND).end();
    return;
  }
  bucket.requests.push(`${request.method ?? ""} ${key}`);
  const [next] = bucket.faults.get(key) ?? [];
  const fault =
    next?.method === undefined || next.method === request.method
      ? bucket.faults.get(key)?.shift()
      : undefined;
  fault?.meanwhile?.();
  const served =
    fault === undefined || fault.after === true || fault.answer === "cut";
  if (!served) {
    await buffer(request);
  }
  const answer = served ? await serveObject(bucket, key, request) : undefined;
  send(response, answer, fault);
};

/**
 * A published manifest of release `id` for `commit`, from another build
 * than the tests' own: the fixture's blobs, built at another time.
 */
const manifestOf = (id: string, commit: string): Buffer =>
  Buffer.from(
    JSON.stringify(
      generateManifest(
        {
          ...info,
          releaseId: id,
          commit,
          createdAt: "2026-02-02T00:00:00.000Z",
        },
        fixture
      )
    )
  );

/** The requests among `requests` that aren't a listing's page. */
const beyondListing = (requests: string[]): number =>
  requests.filter((request) => !request.startsWith("LIST ")).length;

const firstModelFile = (): { name: string; r2Key: string } => {
  const [file] = manifest.modelFiles;
  if (file === undefined) {
    throw new Error("expected a model file");
  }
  return file;
};

/** The commit a release directory `buildOf` made was built from. */
const commitOf = (built: string): string =>
  storedManifest.parse(
    JSON.parse(readFileSync(path.join(built, "manifest.json"), "utf-8"))
  ).commit;

describe("publishing a release", () => {
  let dir = "";
  let server: Server | undefined;
  let bucket = emptyBucket();
  let endpoint = "";
  /** Release directories `buildOf` made, removed after each test. */
  const builtDirs: string[] = [];

  /** Serves `stored` as the stand-in's bucket, in place of any served before. */
  const serve = async (stored: Bucket): Promise<void> => {
    if (server) {
      server.close();
      await once(server, "close");
    }
    bucket = stored;
    server = createServer((request, response) => {
      void handle(stored, request, response);
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("no port for the stand-in");
    }
    endpoint = `http://127.0.0.1:${address.port}`;
  };

  /** SHA-256 (hex) of the release directory's manifest. */
  const manifestSha256 = (): string =>
    createHash("sha256")
      .update(readFileSync(path.join(dir, "manifest.json")))
      .digest("hex");

  /** What the directory carries as CI's proof, as Promote release's download fetched it. */
  const CARRIED_PROOF = "ci proof from staging";

  /** Puts CI's proof of the directory's manifest in it, as Promote release's download does. */
  const carryProof = (): void => {
    const file = path.join(dir, proofKey(manifestSha256(), "ci"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, CARRIED_PROOF);
  };

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "grasp-os-upload-test-"));
    writeRelease(dir, manifest, fixture);
    carryProof();
    await serve(bucketWithModel());
  });

  afterEach(async () => {
    server?.close();
    if (server) {
      await once(server, "close");
      server = undefined;
    }
    rmSync(dir, { force: true, recursive: true });
    for (const built of builtDirs.splice(0)) {
      rmSync(built, { force: true, recursive: true });
    }
  });

  /** What the script runs with in a job: the bucket, and GitHub's token service unless `oidc` is false. */
  const jobEnv = ({ oidc = true } = {}): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH,
    R2_ENDPOINT: endpoint,
    R2_BUCKET: BUCKET,
    R2_ACCESS_KEY_ID: "test-key-id",
    R2_SECRET_ACCESS_KEY: "test-secret",
    ...(oidc
      ? {
          ACTIONS_ID_TOKEN_REQUEST_URL: `${endpoint}${TOKEN_PATH}?api-version=2.0`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN,
        }
      : {}),
  });

  const upload = async (...flags: string[]): Promise<string> =>
    await run([SCRIPT, "--release", dir, ...flags], jobEnv());

  it("uploads every blob, then CI's proof and its own, then the manifest last", async () => {
    await upload();
    const sha256 = manifestSha256();
    const referenced = [
      ...Object.values(manifest.workers).flatMap((worker) => [
        ...worker.modules.map((module) => module.r2Key),
        ...worker.d1Databases.flatMap((database) =>
          database.migrations.map((migration) => migration.r2Key)
        ),
      ]),
      ...Object.values(manifest.assets).map((asset) => asset.r2Key),
    ];
    expect(bucket.puts.slice(-3)).toStrictEqual([
      proofKey(sha256, "ci"),
      proofKey(sha256, "promotion"),
      published,
    ]);
    expect(bucket.puts.slice(0, -3).toSorted()).toStrictEqual(
      [...new Set(referenced)].toSorted()
    );
    expect({
      ci: bucket.objects.get(proofKey(sha256, "ci"))?.toString(),
      promotion: bucket.objects.get(proofKey(sha256, "promotion"))?.toString(),
    }).toStrictEqual({
      ci: CARRIED_PROOF,
      promotion: tokenFor(proofAudience(sha256)),
    });
  });

  it("publishes nothing, and puts no proof, when it carries no proof of CI's or can't ask GitHub for its own", async () => {
    rmSync(path.join(dir, "proofs"), { force: true, recursive: true });
    const unproven = await outcomeOf(upload());
    carryProof();
    const noToken = await outcomeOf(
      run([SCRIPT, "--release", dir], jobEnv({ oidc: false }))
    );

    expect({
      unproven: unproven.includes("carries no proof that CI published it"),
      noToken: noToken.includes("needs `permissions: id-token: write`"),
      published: bucket.objects.has(published),
      proofs: bucket.puts.filter((key) => key.startsWith("proofs/")),
    }).toStrictEqual({
      unproven: true,
      noToken: true,
      published: false,
      proofs: [],
    });
  });

  it("skips blobs R2 has, and never replaces a published manifest", async () => {
    await upload();
    const first = bucket.objects.get(published);
    bucket.puts.length = 0;
    writeFileSync(
      path.join(dir, "manifest.json"),
      `${JSON.stringify({ ...manifest, createdAt: "2026-02-02T00:00:00.000Z" })}\n`
    );
    carryProof();
    const stdout = await upload();
    // Only the other manifest's proofs, which vouch for nothing published.
    expect(bucket.puts).toStrictEqual([
      proofKey(manifestSha256(), "ci"),
      proofKey(manifestSha256(), "promotion"),
    ]);
    expect(bucket.objects.get(published)).toStrictEqual(first);
    expect(stdout).toContain("0 uploaded");
  });

  const coreModule = (): { key: string; bytes: Buffer } => {
    const module = manifest.workers.core?.modules[0];
    if (module === undefined) {
      throw new Error("expected a core module");
    }
    return {
      key: module.r2Key,
      bytes: readFileSync(path.join(dir, module.r2Key)),
    };
  };

  it("keeps a matching blob another writer stores between its HEAD and its PUT", async () => {
    const { key, bytes } = coreModule();
    bucket.writtenAfterHead.set(key, bytes);
    const stdout = await upload();
    expect(bucket.puts).not.toContain(key);
    expect(bucket.puts.at(-1)).toBe(published);
    expect(stdout).toContain(`Published ${published}`);
  });

  it("publishes nothing when another writer stores other bytes between its HEAD and its PUT", async () => {
    const { key } = coreModule();
    bucket.writtenAfterHead.set(key, Buffer.from("other bytes"));
    await expect(upload()).rejects.toThrow(/isn't the release's bytes/u);
    expect(bucket.objects.has(published)).toBeFalsy();
  });

  it("publishes nothing when R2 already holds other bytes at a blob's key", async () => {
    const { key } = coreModule();
    const other = Buffer.from("other bytes");
    bucket.objects.set(key, other);
    bucket.checksums.set(key, sha256Base64(other));
    await expect(upload()).rejects.toThrow(/isn't the release's bytes/u);
    expect(bucket.objects.has(published)).toBeFalsy();
  });

  it("publishes nothing when a model file the release names isn't in the bucket", async () => {
    bucket.objects.delete(firstModelFile().r2Key);
    await expect(upload()).rejects.toThrow(
      /is missing: put it there with release:model-files; nothing published/u
    );
    expect(bucket.puts).toStrictEqual([]);
  });

  it("publishes nothing when the bucket holds other bytes at a model file's key", async () => {
    const { r2Key } = firstModelFile();
    // Other bytes of the same size: the hash gives them away.
    const other = Buffer.alloc(bucket.objects.get(r2Key)?.byteLength ?? 0, 7);
    bucket.objects.set(r2Key, other);
    bucket.checksums.set(r2Key, sha256Base64(other));
    await expect(upload()).rejects.toThrow(
      /doesn't match its hash.*nothing published/u
    );
    expect(bucket.puts).toStrictEqual([]);
  });

  it("publishes nothing when a model file is in the bucket with its bytes but without its SHA-256, which the import asks for", async () => {
    const { r2Key } = firstModelFile();
    bucket.checksums.delete(r2Key);
    await expect(upload()).rejects.toThrow(
      /was stored without its SHA-256: put it there with release:model-files; nothing published/u
    );
    expect(bucket.puts).toStrictEqual([]);
  });

  it("puts a carried model file found without its SHA-256 again with it, then publishes", async () => {
    const { r2Key } = firstModelFile();
    bucket.checksums.delete(r2Key);
    mkdirSync(path.join(dir, "blobs/models"), { recursive: true });
    for (const { sha256, file } of fixtureModelFiles) {
      writeFileSync(path.join(dir, modelBlobKey(sha256)), readFileSync(file));
    }
    await upload();
    expect(bucket.puts.filter((key) => key === r2Key)).toHaveLength(1);
    expect(bucket.checksums.has(r2Key)).toBeTruthy();
    expect(bucket.puts.at(-1)).toBe(published);
  });

  it("uploads the model files a release directory carries, checked by hash, to a bucket without them", async () => {
    await serve(emptyBucket());
    mkdirSync(path.join(dir, "blobs/models"), { recursive: true });
    for (const { sha256, file } of fixtureModelFiles) {
      writeFileSync(path.join(dir, modelBlobKey(sha256)), readFileSync(file));
    }
    await upload();
    expect(bucket.puts).toStrictEqual(
      expect.arrayContaining(manifest.modelFiles.map(({ r2Key }) => r2Key))
    );
    expect(bucket.puts.at(-1)).toBe(published);
  });

  it("puts a model file again, with its hash, that another writer stores without one between its HEAD and its PUT", async () => {
    await serve(emptyBucket());
    mkdirSync(path.join(dir, "blobs/models"), { recursive: true });
    for (const { sha256, file } of fixtureModelFiles) {
      writeFileSync(path.join(dir, modelBlobKey(sha256)), readFileSync(file));
    }
    const { r2Key } = firstModelFile();
    bucket.writtenAfterHead.set(r2Key, readFileSync(path.join(dir, r2Key)));
    await upload();
    expect(bucket.checksums.has(r2Key)).toBeTruthy();
    expect(bucket.puts.at(-1)).toBe(published);
  });

  it("uploads nothing from a release directory whose model file isn't the release's", async () => {
    await serve(emptyBucket());
    mkdirSync(path.join(dir, "blobs/models"), { recursive: true });
    writeFileSync(path.join(dir, firstModelFile().r2Key), "other weights");
    await expect(upload()).rejects.toThrow(/doesn't match its hash/u);
    expect(bucket.puts).toStrictEqual([]);
  });

  it("publishes a release that names no model files to a bucket without any", async () => {
    await serve(emptyBucket());
    writeRelease(
      dir,
      generateManifest({ ...info, modelFiles: [] }, fixture),
      fixture
    );
    carryProof();
    await upload();
    expect(bucket.puts.at(-1)).toBe(published);
  });

  it("uploads only the blobs the manifest references", async () => {
    const stray = "blobs/modules/stray";
    mkdirSync(path.dirname(path.join(dir, stray)), { recursive: true });
    writeFileSync(path.join(dir, stray), "not in the manifest");
    await upload();
    expect(bucket.puts).not.toContain(stray);
  });

  it("keeps the id it has without --assign-id, as Promote release publishes it", async () => {
    await upload();
    expect(bucket.objects.get(published)).toStrictEqual(
      readFileSync(path.join(dir, "manifest.json"))
    );
  });

  /** A built release of `commit` in a directory of its own, under a build's id. */
  const buildOf = (commit: string): string => {
    const built = mkdtempSync(path.join(tmpdir(), "grasp-os-upload-test-"));
    const local = generateManifest(
      { ...info, releaseId: "dev-build", commit },
      fixture
    );
    writeRelease(built, local, fixture);
    builtDirs.push(built);
    return built;
  };

  /** Publishes as CI does, `head` being the newest commit staging was given: the build's own unless said. */
  const publish = async (
    built: string,
    head = commitOf(built)
  ): Promise<string> =>
    await run(
      [SCRIPT, "--release", built, "--assign-id", "--head", head],
      jobEnv()
    );

  /** The ids published, oldest first, each with its manifest's id and commit. */
  const publishedReleases = (): {
    id: string;
    manifestId: unknown;
    commit: unknown;
  }[] =>
    [...bucket.objects.keys()]
      .filter((key) => key.endsWith("/manifest.json"))
      .map((key) => key.slice("releases/".length, -"/manifest.json".length))
      .toSorted(compareReleaseIds)
      .map((id) => {
        const stored = storedManifest.parse(
          JSON.parse(
            bucket.objects.get(`releases/${id}/manifest.json`)?.toString() ?? ""
          )
        );
        return { id, manifestId: stored.releaseId, commit: stored.commit };
      });

  it("puts GitHub's proof for exactly the manifest it publishes, before it", async () => {
    await publish(buildOf("5".repeat(40)));
    const [release] = publishedReleases();
    const key = `releases/${release?.id ?? ""}/manifest.json`;
    const sha256 = createHash("sha256")
      .update(bucket.objects.get(key) ?? "")
      .digest("hex");

    expect({
      proof: bucket.objects.get(proofKey(sha256, "ci"))?.toString(),
      before:
        bucket.puts.indexOf(proofKey(sha256, "ci")) < bucket.puts.indexOf(key),
      promotion: bucket.objects.has(proofKey(sha256, "promotion")),
    }).toStrictEqual({
      proof: tokenFor(proofAudience(sha256)),
      before: true,
      promotion: false,
    });
  });

  it("publishes nothing when GitHub offers the job no token", async () => {
    const outcome = await outcomeOf(
      run(
        [
          SCRIPT,
          "--release",
          buildOf("5".repeat(40)),
          "--assign-id",
          "--head",
          "5".repeat(40),
        ],
        jobEnv({ oidc: false })
      )
    );

    expect({
      refused: outcome.includes("needs `permissions: id-token: write`"),
      releases: publishedReleases(),
    }).toStrictEqual({ refused: true, releases: [] });
  });

  it("publishes under the month's next id, YY.MM.N, the next commit under the one after", async () => {
    const month = releaseMonthPrefix(new Date());
    await publish(buildOf("1".repeat(40)));
    await publish(buildOf("2".repeat(40)));

    expect(publishedReleases()).toStrictEqual([
      {
        id: `${month}1`,
        manifestId: `${month}1`,
        commit: "1".repeat(40),
      },
      {
        id: `${month}2`,
        manifestId: `${month}2`,
        commit: "2".repeat(40),
      },
    ]);
    expect(bucket.objects.get(commitKey("2".repeat(40)))?.toString()).toBe(
      `${month}2\n`
    );
  });

  it("takes the next id when another publish claims one between its listing and its write", async () => {
    const month = releaseMonthPrefix(new Date());
    const others = Buffer.from(
      JSON.stringify({ releaseId: `${month}1`, commit: "f".repeat(40) })
    );
    bucket.writtenAfterList.set(`releases/${month}1/manifest.json`, others);
    await publish(buildOf("1".repeat(40)));

    expect(
      bucket.objects.get(`releases/${month}1/manifest.json`)
    ).toStrictEqual(others);
    expect(bucket.objects.get(commitKey("1".repeat(40)))?.toString()).toBe(
      `${month}2\n`
    );
  });

  it("never gives publishes running at once the same id", async () => {
    const commits = ["3", "4", "5"].map((digit) => digit.repeat(40));
    const dirs = commits.map(buildOf);
    await Promise.all(dirs.map(async (built) => await publish(built)));

    const releases = publishedReleases();
    expect(new Set(releases.map(({ id }) => id)).size).toBe(commits.length);
    expect(
      releases
        .map(({ commit }) => String(commit))
        .toSorted((a, b) => a.localeCompare(b))
    ).toStrictEqual(commits);
    expect(
      releases.every(({ id, manifestId }) => manifestId === id)
    ).toBeTruthy();
  });

  it("publishes a commit once, however often its publish runs", async () => {
    await publish(buildOf("6".repeat(40)));
    const stdout = await publish(buildOf("6".repeat(40)));

    expect(publishedReleases()).toHaveLength(1);
    expect(stdout).not.toContain("Published");
  });

  it("publishes a commit once when its earlier publish stopped after naming its id, before its manifest", async () => {
    const month = releaseMonthPrefix(new Date());
    const commit = "7".repeat(40);
    bucket.failingPuts.add(`releases/${month}1/manifest.json`);
    const stopped = await outcomeOf(publish(buildOf(commit)));
    const rerun = await publish(buildOf(commit));

    expect({
      stopped: stopped.includes(`PUT releases/${month}1/manifest.json: 400`),
      releases: publishedReleases().map(({ id }) => id),
      marker: bucket.objects.get(commitKey(commit))?.toString(),
      published: rerun.includes(`Published releases/${month}1/manifest.json`),
    }).toStrictEqual({
      stopped: true,
      releases: [`${month}1`],
      marker: `${month}1\n`,
      published: true,
    });
  });

  it("publishes nothing again for a commit whose earlier publish stored its manifest but never heard back", async () => {
    const month = releaseMonthPrefix(new Date());
    const commit = "8".repeat(40);
    const claim = `releases/${month}1/manifest.json`;
    bucket.faults.set(
      claim,
      Array.from({ length: 5 }, () => ({ answer: "drop", after: true }))
    );
    const stopped = await outcomeOf(publish(buildOf(commit)));
    const rerun = await publish(buildOf(commit));

    expect({
      stopped: stopped.includes(`PUT ${claim}`) && stopped.includes("5 tries"),
      releases: publishedReleases().map(
        ({ id, commit: stored }) => `${id} ${String(stored)}`
      ),
      published: rerun.includes("Published"),
    }).toStrictEqual({
      stopped: true,
      releases: [`${month}1 ${commit}`],
      published: false,
    });
  });

  it.each(["drop", "500"] as const)(
    "takes a manifest it stored for its own when the answer is lost (%s), not for a failure or another id",
    async (answer) => {
      const month = releaseMonthPrefix(new Date());
      const commit = "9".repeat(40);
      const claim = `releases/${month}1/manifest.json`;
      bucket.faults.set(claim, [{ answer, after: true }]);
      const stdout = await publish(buildOf(commit));

      expect({
        releases: publishedReleases().map(({ id }) => id),
        marker: bucket.objects.get(commitKey(commit))?.toString(),
        published: stdout.includes(`Published ${claim}`),
      }).toStrictEqual({
        releases: [`${month}1`],
        marker: `${month}1\n`,
        published: true,
      });
    }
  );

  it("takes a manifest of its commit from another build, found at the id it claims, for its release", async () => {
    const month = releaseMonthPrefix(new Date());
    const commit = "e".repeat(40);
    const earlier = manifestOf(`${month}1`, commit);
    bucket.writtenAfterList.set(`releases/${month}1/manifest.json`, earlier);
    const stdout = await publish(buildOf(commit));

    expect({
      releases: publishedReleases().map(({ id }) => id),
      stored: bucket.objects.get(`releases/${month}1/manifest.json`),
      marker: bucket.objects.get(commitKey(commit))?.toString(),
      published: stdout.includes(`release ${month}1`),
    }).toStrictEqual({
      releases: [`${month}1`],
      stored: earlier,
      marker: `${month}1\n`,
      published: true,
    });
  });

  it("publishes nothing once staging was given a newer commit", async () => {
    const stdout = await publish(buildOf("2".repeat(40)), "3".repeat(40));

    expect({
      notice: stdout.includes(`staging was given ${"3".repeat(40)}`),
      puts: bucket.puts,
      releases: publishedReleases(),
    }).toStrictEqual({ notice: true, puts: [], releases: [] });
  });

  it("publishes under a new id when another commit took the id its marker named before the re-run", async () => {
    const month = releaseMonthPrefix(new Date());
    const commit = "4".repeat(40);
    const claim = `releases/${month}1/manifest.json`;
    bucket.failingPuts.add(claim);
    await outcomeOf(publish(buildOf(commit)));
    bucket.objects.set(claim, manifestOf(`${month}1`, "f".repeat(40)));
    await publish(buildOf(commit));

    expect({
      releases: publishedReleases().map(
        ({ id, commit: stored }) => `${id} ${String(stored)}`
      ),
      marker: bucket.objects.get(commitKey(commit))?.toString(),
    }).toStrictEqual({
      releases: [`${month}1 ${"f".repeat(40)}`, `${month}2 ${commit}`],
      marker: `${month}2\n`,
    });
  });

  it("goes on to its claim when its marker write took but the answer was lost", async () => {
    const month = releaseMonthPrefix(new Date());
    const commit = "5".repeat(40);
    bucket.faults.set(commitKey(commit), [
      { answer: "drop", method: "PUT", after: true },
    ]);
    const stdout = await publish(buildOf(commit));

    expect({
      releases: publishedReleases().map(({ id }) => id),
      marker: bucket.objects.get(commitKey(commit))?.toString(),
      published: stdout.includes(`release ${month}1`),
    }).toStrictEqual({
      releases: [`${month}1`],
      marker: `${month}1\n`,
      published: true,
    });
  });

  /**
   * Has another run of `commit` write its marker, naming `id`, and, when
   * `withManifest`, its manifest, right before this run's first marker
   * write reaches the bucket.
   */
  const interleaveTwin = (
    commit: string,
    id: string,
    withManifest: boolean
  ): void => {
    bucket.faults.set(commitKey(commit), [
      {
        answer: "drop",
        method: "PUT",
        after: true,
        meanwhile: () => {
          bucket.objects.set(commitKey(commit), Buffer.from(`${id}\n`));
          if (withManifest) {
            bucket.objects.set(
              `releases/${id}/manifest.json`,
              manifestOf(id, commit)
            );
          }
        },
      },
    ]);
  };

  it("publishes a commit once when another run of it names the same id and claims it first", async () => {
    const month = releaseMonthPrefix(new Date());
    const commit = "6".repeat(40);
    interleaveTwin(commit, `${month}1`, true);
    await publish(buildOf(commit));

    expect(publishedReleases().map(({ id }) => id)).toStrictEqual([
      `${month}1`,
    ]);
  });

  it("stops as published when another run of its commit published it under another id meanwhile", async () => {
    const month = releaseMonthPrefix(new Date());
    const commit = "7".repeat(40);
    interleaveTwin(commit, `${month}5`, true);
    const stdout = await publish(buildOf(commit));

    expect({
      releases: publishedReleases().map(({ id }) => id),
      said: stdout.includes("Published"),
    }).toStrictEqual({ releases: [`${month}5`], said: false });
  });

  it("publishes nothing while another run of its commit holds the marker for an id it hasn't claimed yet", async () => {
    const month = releaseMonthPrefix(new Date());
    const commit = "8".repeat(40);
    interleaveTwin(commit, `${month}5`, false);
    const outcome = await outcomeOf(publish(buildOf(commit)));

    expect({
      refused: outcome.includes("another publish of"),
      releases: publishedReleases(),
    }).toStrictEqual({ refused: true, releases: [] });
  });

  it("leaves another publish's manifest as it is when a retried claim finds the id taken, and takes the next", async () => {
    const month = releaseMonthPrefix(new Date());
    const claim = `releases/${month}1/manifest.json`;
    const others = Buffer.from(
      JSON.stringify({ releaseId: `${month}1`, commit: "f".repeat(40) })
    );
    bucket.faults.set(claim, [
      {
        answer: "drop",
        meanwhile: () => {
          bucket.objects.set(claim, others);
          bucket.checksums.set(claim, sha256Base64(others));
        },
      },
    ]);
    await publish(buildOf("a".repeat(40)));

    expect({
      first: bucket.objects.get(claim),
      marker: bucket.objects.get(commitKey("a".repeat(40)))?.toString(),
      releases: publishedReleases().map(
        ({ id, commit }) => `${id} ${String(commit)}`
      ),
    }).toStrictEqual({
      first: others,
      marker: `${month}2\n`,
      releases: [`${month}1 ${"f".repeat(40)}`, `${month}2 ${"a".repeat(40)}`],
    });
  });

  it("sends a request again when the network drops it or R2 answers 500, then publishes", async () => {
    const { key } = coreModule();
    const marker = commitKey("b".repeat(40));
    bucket.faults.set(key, [{ answer: "drop" }, { answer: "500" }]);
    bucket.faults.set(marker, [{ answer: "drop" }]);
    const stdout = await publish(buildOf("b".repeat(40)));

    expect({
      published: stdout.includes("Published"),
      blobStored: bucket.objects.has(key),
      faultsLeft: [...bucket.faults.values()].flat().length,
    }).toStrictEqual({ published: true, blobStored: true, faultsLeft: 0 });
  });

  it("reads an answer again when the connection drops halfway through its body", async () => {
    const month = releaseMonthPrefix(new Date());
    const commit = "1".repeat(40);
    await publish(buildOf(commit));
    bucket.faults.set(`releases/${month}1/manifest.json`, [
      { answer: "cut" },
      { answer: "cut" },
    ]);
    const rerun = await publish(buildOf(commit));

    expect({
      releases: publishedReleases().map(({ id }) => id),
      publishedAgain: rerun.includes("Published"),
      faultsLeft: [...bucket.faults.values()].flat().length,
    }).toStrictEqual({
      releases: [`${month}1`],
      publishedAgain: false,
      faultsLeft: 0,
    });
  });

  it("gives up on a request after 5 tries, publishing nothing", async () => {
    const { key } = coreModule();
    bucket.faults.set(
      key,
      Array.from({ length: 5 }, () => ({ answer: "drop" }))
    );
    const outcome = await outcomeOf(publish(buildOf("c".repeat(40))));

    expect({
      failed: outcome.includes(`HEAD ${key}`) && outcome.includes("5 tries"),
      tries: bucket.requests.filter((request) => request === `HEAD ${key}`)
        .length,
      releases: publishedReleases(),
    }).toStrictEqual({ failed: true, tries: 5, releases: [] });
  });

  it("asks the same of the bucket however many releases it holds, but a listing page per 1,000 of the month's: none of their manifests is read", async () => {
    const now = new Date();
    const month = releaseMonthPrefix(now);
    const before = releaseMonthPrefix(
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    );
    const commit = "d".repeat(40);
    await publish(buildOf(commit));
    const alone = [...bucket.requests];

    const history = bucketWithModel();
    for (const [prefix, count] of [
      [month, 3000],
      [before, 2000],
    ] as const) {
      for (let n = 1; n <= count; n += 1) {
        history.objects.set(
          `releases/${prefix}${n}/manifest.json`,
          Buffer.from(JSON.stringify({ commit: String(n).padStart(40, "0") }))
        );
      }
    }
    await serve(history);
    await publish(buildOf(commit));

    // Past one listing page per 1,000 of the month's releases, nothing
    // more is asked; the month before's are never listed.
    expect({
      requests: beyondListing(bucket.requests),
      listings: bucket.requests.filter((request) => request.startsWith("LIST "))
        .length,
      id: bucket.objects.get(commitKey(commit))?.toString(),
    }).toStrictEqual({
      requests: beyondListing(alone),
      listings: 3,
      id: `${month}3001\n`,
    });
  });

  it("uploads nothing on a dry run", async () => {
    const stdout = await upload("--dry-run");
    expect(bucket.puts).toStrictEqual([]);
    expect(stdout).toContain(published);
  });

  it("uploads nothing from a release that doesn't verify", async () => {
    const module = manifest.workers.core?.modules[0];
    if (module === undefined) {
      throw new Error("expected a core module");
    }
    writeFileSync(path.join(dir, moduleKey(module.sha256)), "tampered");
    await expect(upload()).rejects.toThrow(/doesn't match its hash/u);
    expect(bucket.puts).toStrictEqual([]);
  });
});
