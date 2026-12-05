/**
 * The platform build's archive taken into a deploy's checkout
 * (platform-artifact.ts) as the untrusted input it is: the build's outputs
 * replace the checkout's, and an archive that holds anything else (a
 * script, a link, a path out of its directory) is refused with the
 * checkout left as it was.
 */
import {
  existsSync,
  mkdirSync,
  truncateSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync, zstdCompressSync } from "node:zlib";

import { Header, Pax } from "tar";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { unpackPlatform } from "./platform-artifact.ts";

/**
 * An archive entry: a file with `body`, a directory, or a link to `link`,
 * with `mode`; or, with `global`, a global PAX header, which sets its
 * fields on every entry after it.
 */
interface Entry {
  path: string;
  type?: "File" | "Directory" | "SymbolicLink" | "Link";
  body?: string;
  link?: string;
  mode?: number;
  global?: Record<string, string>;
}

const dirs: string[] = [];

const tempDir = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "platform-artifact-"));
  dirs.push(dir);
  return dir;
};

/** The bytes of a tar of `entries`, written header by header, as an attacker could. */
const tarOf = (entries: Entry[]): Buffer => {
  const blocks: Uint8Array[] = [];
  for (const {
    path: entryPath,
    type = "File",
    body = "",
    link,
    mode,
    global,
  } of entries) {
    if (global !== undefined) {
      blocks.push(new Pax(global, true).encode());
      continue;
    }
    const data = Buffer.from(type === "File" ? body : "");
    const header = Buffer.alloc(512);
    new Header({
      path: entryPath,
      type,
      size: data.length,
      mode: mode ?? (type === "Directory" ? 0o755 : 0o644),
      mtime: new Date(0),
      ...(link === undefined ? {} : { linkpath: link }),
    }).encode(header, 0);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
};

/** A file holding `bytes`, named as the deploy downloads the archive. */
const fileOf = (bytes: Uint8Array): string => {
  const file = path.join(tempDir(), "platform.tar");
  writeFileSync(file, bytes);
  return file;
};

/** A tar file of `entries`. */
const archiveOf = (entries: Entry[]): string => fileOf(tarOf(entries));

/** What a production build writes: both Workers' code, configs and the admin's static files. */
const honest: Entry[] = ["deployer", "admin"].flatMap((app) => {
  const output = `apps/${app}/.cloudflare/output`;
  return [
    { path: `${output}/`, type: "Directory" as const },
    { path: `${output}/v1/config.json`, body: "{}" },
    {
      path: `${output}/v1/workers/default/worker.config.json`,
      body: "{}",
    },
    {
      path: `${output}/v1/workers/default/bundle/index.js`,
      body: `export default "${app}";`,
    },
    ...(app === "admin"
      ? [
          {
            path: `${output}/v1/workers/default/assets/app.css`,
            body: "body{}",
          },
        ]
      : []),
  ];
});

/** A checkout with a stale build output and the deploy's own script. */
const checkout = (): string => {
  const root = tempDir();
  const stale = path.join(
    root,
    "apps/deployer/.cloudflare/output/v1/workers/default/bundle"
  );
  mkdirSync(stale, { recursive: true });
  writeFileSync(path.join(stale, "old.js"), "old");
  mkdirSync(path.join(root, "scripts"));
  writeFileSync(path.join(root, "scripts/cf-deploy.ts"), "the deploy's own");
  return root;
};

describe("taking the platform build into a deploy's checkout", () => {
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("puts each output in place of the checkout's, and nothing else", async () => {
    const root = checkout();
    await unpackPlatform(archiveOf(honest), "production", root);
    const bundle = "apps/deployer/.cloudflare/output/v1/workers/default/bundle";
    expect({
      deployer: readFileSync(path.join(root, bundle, "index.js"), "utf-8"),
      stale: existsSync(path.join(root, bundle, "old.js")),
      assets: readFileSync(
        path.join(
          root,
          "apps/admin/.cloudflare/output/v1/workers/default/assets/app.css"
        ),
        "utf-8"
      ),
      script: readFileSync(path.join(root, "scripts/cf-deploy.ts"), "utf-8"),
    }).toStrictEqual({
      deployer: 'export default "deployer";',
      stale: false,
      assets: "body{}",
      script: "the deploy's own",
    });
  });

  it("takes staging's package builder image context with its file times, and its smoke answer", async () => {
    const root = checkout();
    await unpackPlatform(
      archiveOf([
        ...honest,
        { path: "packages/builder/image/main.js", body: "builder" },
        { path: "packages/builder/smoke-answer.json", body: '{"ok":true}' },
      ]),
      "staging",
      root
    );
    expect({
      answer: readFileSync(
        path.join(root, "packages/builder/smoke-answer.json"),
        "utf-8"
      ),
      time: statSync(path.join(root, "packages/builder/image/main.js")).mtimeMs,
    }).toStrictEqual({ answer: '{"ok":true}', time: 0 });
  });

  it("refuses an archive missing an output, or holding what only staging's build writes for production", async () => {
    await expect(
      unpackPlatform(archiveOf(honest), "staging", checkout())
    ).rejects.toThrow("packages/builder/image: missing");
    await expect(
      unpackPlatform(
        archiveOf([
          ...honest,
          { path: "packages/builder/smoke-answer.json", body: "{}" },
        ]),
        "production",
        checkout()
      )
    ).rejects.toThrow(
      "packages/builder/smoke-answer.json: not what the build writes"
    );
  });

  it.each([
    [
      "a script the deploy runs",
      { path: "scripts/cf-deploy.ts", body: "steal()" },
      "scripts/cf-deploy.ts: not what the build writes",
    ],
    [
      "a tool on the deploy's PATH",
      { path: "node_modules/.bin/cf", body: "steal()" },
      "node_modules/.bin/cf: not what the build writes",
    ],
    [
      "a second Worker in an output",
      {
        path: "apps/deployer/.cloudflare/output/v1/workers/other/bundle/index.js",
        body: "steal()",
      },
      "not what the build writes",
    ],
    [
      "a container in an output",
      {
        path: "apps/deployer/.cloudflare/output/v1/containers/x/container.config.json",
        body: "{}",
      },
      "not what the build writes",
    ],
    [
      "a symbolic link",
      {
        path: "apps/deployer/.cloudflare/output/v1/workers/default/bundle/link.js",
        type: "SymbolicLink" as const,
        link: "../../../../../../../scripts/cf-deploy.ts",
      },
      "bundle/link.js: not a file or a directory",
    ],
    [
      "a hard link",
      {
        path: "apps/deployer/.cloudflare/output/v1/workers/default/bundle/hard.js",
        type: "Link" as const,
        link: "scripts/cf-deploy.ts",
      },
      "bundle/hard.js: not a file or a directory",
    ],
    [
      "a path out of its directory",
      {
        path: "apps/deployer/.cloudflare/output/v1/workers/default/bundle/../../../../../../../scripts/cf-deploy.ts",
        body: "steal()",
      },
      "not a plain relative path",
    ],
    [
      "an absolute path",
      { path: "/tmp/platform-artifact-escape.js", body: "steal()" },
      "/tmp/platform-artifact-escape.js: not a plain relative path",
    ],
  ])(
    "refuses an archive holding %s, changing nothing in the checkout",
    async (_what, entry, problem) => {
      const root = checkout();
      await expect(
        unpackPlatform(archiveOf([...honest, entry]), "production", root)
      ).rejects.toThrow(problem);
      expect({
        script: readFileSync(path.join(root, "scripts/cf-deploy.ts"), "utf-8"),
        stale: existsSync(
          path.join(
            root,
            "apps/deployer/.cloudflare/output/v1/workers/default/bundle/old.js"
          )
        ),
        escaped: existsSync("/tmp/platform-artifact-escape.js"),
      }).toStrictEqual({
        script: "the deploy's own",
        stale: true,
        escaped: false,
      });
    }
  );

  it.each([
    ["gzip", gzipSync],
    ["zstd", zstdCompressSync],
  ])(
    "refuses an archive compressed with %s, whose size the reader wouldn't bound",
    async (_name, compress) => {
      await expect(
        unpackPlatform(
          fileOf(compress(tarOf(honest))),
          "production",
          checkout()
        )
      ).rejects.toThrow("not a plain tar archive");
    }
  );

  it("refuses an archive larger than its cap, before reading it", async () => {
    const file = fileOf(tarOf(honest));
    // Sparse: no disk is written for it.
    truncateSync(file, 512 * 1024 * 1024 + 1);
    await expect(
      unpackPlatform(file, "production", checkout())
    ).rejects.toThrow("more than 536870912");
  });

  it("refuses an archive with more entries than its cap", async () => {
    const bundle = "apps/deployer/.cloudflare/output/v1/workers/default/bundle";
    await expect(
      unpackPlatform(
        archiveOf([
          ...honest,
          ...Array.from({ length: 20_000 }, (_, at) => ({
            path: `${bundle}/chunk-${at}.js`,
          })),
        ]),
        "production",
        checkout()
      )
    ).rejects.toThrow("more than 20000 entries");
  });

  it("refuses a global PAX header that gives later entries a link target, without hanging", async () => {
    await expect(
      unpackPlatform(
        archiveOf([{ path: "", global: { linkpath: "/etc" } }, ...honest]),
        "production",
        checkout()
      )
    ).rejects.toThrow("size or path in a global PAX header");
  });

  it("refuses a file that names a link target", async () => {
    await expect(
      unpackPlatform(
        archiveOf([
          ...honest,
          {
            path: "apps/deployer/.cloudflare/output/v1/workers/default/bundle/run.js",
            link: "/etc/passwd",
          },
        ]),
        "production",
        checkout()
      )
    ).rejects.toThrow("bundle/run.js: not a file or a directory");
  });

  it("refuses a file with setuid, setgid or sticky bits", async () => {
    await expect(
      unpackPlatform(
        archiveOf([
          ...honest,
          {
            path: "apps/deployer/.cloudflare/output/v1/workers/default/bundle/run.js",
            mode: 0o4755,
          },
        ]),
        "production",
        checkout()
      )
    ).rejects.toThrow("bundle/run.js: special mode bits");
  });

  it("refuses a Worker's config that isn't a file", async () => {
    await expect(
      unpackPlatform(
        archiveOf([
          ...honest.filter(
            (entry) =>
              entry.path !==
              "apps/admin/.cloudflare/output/v1/workers/default/worker.config.json"
          ),
          {
            path: "apps/admin/.cloudflare/output/v1/workers/default/worker.config.json/",
            type: "Directory",
          },
        ]),
        "production",
        checkout()
      )
    ).rejects.toThrow("worker.config.json/: not what the build writes");
  });
});
