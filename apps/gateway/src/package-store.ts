import {
  exactVersionSchema,
  integritySchema,
  npmRegistryOrigin,
  packageNameSchema,
} from "@grasp-os/shared/dependencies";
import { log } from "@grasp-os/shared/log";
import { npmTarballPath } from "@grasp-os/shared/packages";
import { WorkerEntrypoint } from "cloudflare:workers";

// The package builder's one way out of its container (builder.ts): npm
// tarballs by their name, version and integrity, from the `PACKAGES`
// bucket, a missing one fetched from the npm registry. Public package
// files, the same for every organization, so the bucket holds nothing of
// anyone's. Only a `GET` of a tarball's own path, naming a SHA-512
// integrity, is served, and only what is kept under that name, version
// and integrity: a tarball kept for one package is never served for
// another. A fetched one is passed on to the builder as it arrives and
// streamed into the bucket at the same pace, never held whole (the gateway
// also carries connect and mail), so a tarball of any size passes: a
// failed answer (502) unless the registry says its length, which R2 needs
// to take it as a stream, and kept only if R2 finds its SHA-512 is the
// integrity's, which R2 checks as it stores.

/** What the package store binds. */
interface PackageStoreEnv {
  PACKAGES: R2Bucket;
}

/** The host the builder's container fetches packages from, routed here (builder-instance.ts). */
export const packagesHost = "packages.internal";

/** `bytes` in hex. */
const hexOf = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** The bytes base64 `text` holds. */
const bytesOf = (text: string): Uint8Array =>
  Uint8Array.from(atob(text), (char) => char.codePointAt(0) ?? 0);

/** The package and version a tarball path names, if it is one, as the builder asks for it. */
const tarballOf = (
  pathname: string
): { name: string; version: string } | undefined => {
  const at = pathname.indexOf("/-/");
  const name = packageNameSchema.safeParse(pathname.slice(1, at));
  const file = pathname.slice(at + "/-/".length);
  const base = `${name.data?.split("/").at(-1) ?? ""}-`;
  const version = exactVersionSchema.safeParse(
    file.startsWith(base) && file.endsWith(".tgz")
      ? file.slice(base.length, -".tgz".length)
      : ""
  );
  return at > 0 &&
    name.success &&
    version.success &&
    npmTarballPath(name.data, version.data) === pathname
    ? { name: name.data, version: version.data }
    : undefined;
};

export class PackageStore extends WorkerEntrypoint<PackageStoreEnv> {
  /** An npm tarball the container asks for by path, checked against the integrity it names. */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const integrity = integritySchema.safeParse(
      request.headers.get("x-integrity")
    );
    const tarball = tarballOf(url.pathname);
    if (
      request.method !== "GET" ||
      url.hostname !== packagesHost ||
      tarball === undefined ||
      !integrity.success
    ) {
      return new Response(null, { status: 403 });
    }
    const sha512 = hexOf(bytesOf(integrity.data.slice("sha512-".length)));
    const key = `npm/${tarball.name}/${tarball.version}/${sha512}`;
    const kept = await this.env.PACKAGES.get(key);
    if (kept !== null) {
      return new Response(kept.body);
    }
    const fetched = await fetch(`${npmRegistryOrigin}${url.pathname}`, {
      redirect: "manual",
    });
    const length = Number(fetched.headers.get("content-length"));
    if (!fetched.ok || fetched.body === null) {
      await fetched.body?.cancel();
      return new Response(null, {
        status: fetched.status === 404 ? 404 : 502,
      });
    }
    const who = { package: `${tarball.name}@${tarball.version}` };
    // No stated length is the registry's answer failing: try again.
    if (!Number.isSafeInteger(length) || length <= 0) {
      await fetched.body.cancel();
      log.warn("gateway.package_refused", { ...who, why: "no length" });
      return new Response(null, { status: 502 });
    }
    // Passed on to the builder as it arrives, each part written to the
    // bucket first, so both move at the pace of the slower and nothing
    // waits whole: the builder's progress rule sees the bytes from the
    // first. The builder checks the integrity of what it gets before it
    // unpacks a byte; R2 keeps the object only if its own SHA-512 check
    // matches. A put that fails ends the builder's copy with an error
    // (the builder may ask again); one the builder stops reading leaves
    // the put short, so nothing is kept.
    const { readable, writable } = new FixedLengthStream(length);
    const toBucket = writable.getWriter();
    const { promise: failed, reject: putFailed } =
      Promise.withResolvers<never>();
    const putting = async (): Promise<void> => {
      try {
        await this.env.PACKAGES.put(key, readable, { sha512 });
      } catch (error) {
        // R2's own SHA-512 check failing is its error code 10037, which its
        // binding gives only at the end of the message.
        log.warn("gateway.package_refused", {
          ...who,
          why: String(error).endsWith("(10037)") ? "integrity" : "store",
        });
        putFailed(error);
      }
    };
    const ignored = async (): Promise<void> => {
      try {
        await failed;
      } catch {
        // Answered through the stream below, if anyone still reads it.
      }
    };
    void ignored();
    this.ctx.waitUntil(putting());
    const source = fetched.body.getReader();
    /** The registry and the bucket both stopped, with `reason`. */
    const stopped = async (reason: unknown): Promise<void> => {
      await source.cancel(reason);
      try {
        await toBucket.abort(reason);
      } catch {
        // Ended already.
      }
    };
    const passed = new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          try {
            const next = await source.read();
            if (next.done) {
              await Promise.race([toBucket.close(), failed]);
              controller.close();
              return;
            }
            const part: unknown = next.value;
            if (part instanceof Uint8Array) {
              await Promise.race([toBucket.write(part), failed]);
              controller.enqueue(part);
            }
          } catch (error) {
            await stopped(error);
            throw error;
          }
        },
        // The builder stopped reading: the put is left short, nothing kept.
        cancel: async (reason) => {
          await stopped(reason);
        },
      },
      { highWaterMark: 0 }
    );
    return new Response(passed, {
      headers: { "content-length": String(length) },
    });
  }
}
