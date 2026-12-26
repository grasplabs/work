// Threat model: someone asks for one icon over and over. A page chooses its icon's address and its bytes, so it may
// name a private or metadata host, redirect there, answer with a script in an
// SVG, unpack to gigabytes or never stop sending. A person signed in may ask for an address no
// search named, or pass another grant off as one. And the site asked must not
// learn who reads.
import {
  signWebGrant,
  signWebIcon,
  webIconUrlMaxLength,
} from "@grasp-os/shared/capability";
import { webIconTokenSchema } from "@grasp-os/shared/web-sources";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { forgetWebIcons } from "../src/web-search/icon.ts";
import { connectWith } from "./connect.ts";

const icon = "https://www.example.com/favicon.ico";
/** A PNG's signature and the header chunk that gives its size. */
const pngOf = (width: number, height = width) => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  bytes.set(new TextEncoder().encode("IHDR"), 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
};
/** A bitmap's header as an ICO holds one, its height counted twice. */
const bitmapOf = (width: number, height = width) => {
  const view = new DataView(new ArrayBuffer(40));
  view.setUint32(0, 40, true);
  view.setInt32(4, width, true);
  view.setInt32(8, height * 2, true);
  return new Uint8Array(view.buffer);
};
/** An ICO of `images`, whose directory says each is 16 by 16. */
const icoOf = (...images: Uint8Array[]) => {
  const head = 6 + 16 * images.length;
  const total = images.reduce((sum, { length }) => sum + length, head);
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  view.setUint16(2, 1, true);
  view.setUint16(4, images.length, true);
  let at = head;
  for (const [index, image] of images.entries()) {
    const entry = 6 + 16 * index;
    bytes.set([16, 16], entry);
    view.setUint32(entry + 8, image.length, true);
    view.setUint32(entry + 12, at, true);
    bytes.set(image, at);
    at += image.length;
  }
  return bytes;
};
const gif = new Uint8Array([
  ...new TextEncoder().encode("GIF89a"),
  16,
  0,
  16,
  0,
  0,
  0,
  0,
]);
const png = pngOf(32);
const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text), (char) => char.codePointAt(0) ?? 0);
/** A PNG that says, before its picture, that it has frames: an acTL chunk. */
const animated = new Uint8Array([
  ...pngOf(1024),
  ...fromBase64("AAAACGFjVEwAAAAAAAAAAAAAAAA="),
]);
/** A lossless WebP of 16 by 16. */
const webp = fromBase64("UklGRhYAAABXRUJQVlA4TAoAAAAvD8ADAAAAAAAA");
const cloudflare = { RUNTIME_PROFILE: "cloudflare" };
const signed = async (url: string) =>
  await signWebIcon(env.CAPABILITY_SIGNING_KEY, url);
const answering = (answer: () => Response) =>
  vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => await Promise.resolve(answer()));

describe("the icon of a page a search found", () => {
  afterEach(() => {
    forgetWebIcons();
    vi.restoreAllMocks();
  });

  it("is fetched at the signed address alone, with nothing of the person's and no redirect followed", async () => {
    const http = answering(() => new Response(png));
    const found = await connectWith(cloudflare).webIcon(await signed(icon));
    expect(found).toStrictEqual({ contentType: "image/png", bytes: png });
    expect(http).toHaveBeenCalledOnce();
    const [asked, init] = http.mock.calls[0] ?? [];
    expect(asked).toStrictEqual(new URL(icon));
    expect({ headers: init?.headers, redirect: init?.redirect }).toStrictEqual({
      headers: { accept: "image/*" },
      redirect: "manual",
    });
  });

  it("is asked for once, however often and however many at a time want it, also where there is none", async () => {
    const connect = connectWith(cloudflare);
    const { promise: held, resolve: answer } =
      Promise.withResolvers<Response>();
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(async () => await held)
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const first = await signed(icon);
    const loading = connect.webIcon(first);
    await vi.waitFor(() => {
      expect(http).toHaveBeenCalledOnce();
    });
    const meanwhile = await connect.webIcon(first);
    answer(new Response(png));
    const found = [await loading, await connect.webIcon(first)];
    const none = await signed("https://none.example.com/favicon.ico");
    const missing = [await connect.webIcon(none), await connect.webIcon(none)];
    const kept = { contentType: "image/png", bytes: png };
    expect({ meanwhile, found, missing }).toStrictEqual({
      meanwhile: null,
      found: [kept, kept],
      missing: [null, null],
    });
    expect(http).toHaveBeenCalledTimes(2);
  });

  it("keeps that a site has none while larger icons push each other out", async () => {
    const connect = connectWith(cloudflare);
    const large = new Uint8Array(128 * 1024);
    large.set(png);
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async (asked) =>
          await Promise.resolve(
            asked instanceof URL && asked.hostname === "none.example.com"
              ? new Response(null, { status: 404 })
              : new Response(large)
          )
      );
    const none = await signed("https://none.example.com/favicon.ico");
    await connect.webIcon(none);
    for (let site = 0; site < 34; site += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, so the oldest goes first
      await connect.webIcon(
        // oxlint-disable-next-line no-await-in-loop -- the same
        await signed(`https://site-${site}.example.com/favicon.ico`)
      );
    }
    await connect.webIcon(none);
    expect(http).toHaveBeenCalledTimes(35);
  });

  it("has a token its source may hold, however much of its address is escaped", async () => {
    const start = "https://www.example.com/?";
    const address = start + "\\".repeat(webIconUrlMaxLength - start.length);
    const token = await signed(address);
    expect(webIconTokenSchema.safeParse(token).success).toBeTruthy();
    await expect(signed(`${address}x`)).rejects.toThrow(Error);
  });

  it("is never asked for at an address core didn't sign, with another key's or another grant's token, or off Cloudflare", async () => {
    const http = answering(() => new Response(png));
    const connect = connectWith(cloudflare);
    const token = await signed(icon);
    const [payload = "", mac = ""] = token.split(".");
    const other = await signed("https://other.example.com/favicon.ico");
    const [otherPayload = ""] = other.split(".");
    const tokens = [
      "",
      icon,
      payload,
      `${otherPayload}.${mac}`,
      await signWebIcon("another-key-of-enough-characters-to-sign", icon),
      await signWebGrant(env.CAPABILITY_SIGNING_KEY, {
        actor: "alice",
        agentId: "organization",
        workspace: "person:alice",
        chat: "chat-one",
        policyRevision: "standard",
        queries: ["weather"],
      }),
    ];
    const answers = await Promise.all(
      tokens.map(async (each) => await connect.webIcon(each))
    );
    expect(answers).toStrictEqual(tokens.map(() => null));
    await expect(
      connectWith({ RUNTIME_PROFILE: "workerd" }).webIcon(token)
    ).resolves.toBeNull();
    expect(http).not.toHaveBeenCalled();
  });

  it("is never asked for at a private, metadata or literal address, another scheme or port, or with credentials, though signed", async () => {
    const http = answering(() => new Response(png));
    const connect = connectWith(cloudflare);
    const withLogin = new URL(icon);
    withLogin.username = "someone";
    const addresses = [
      "http://www.example.com/favicon.ico",
      "https://www.example.com:8443/favicon.ico",
      withLogin.href,
      "https://localhost/favicon.ico",
      "https://wiki.internal/favicon.ico",
      "https://10.0.0.1/favicon.ico",
      "https://2130706433/favicon.ico",
      "https://8.8.8.8/favicon.ico",
      "https://[::1]/favicon.ico",
      "https://169.254.169.254/latest/meta-data",
      "https://metadata.google.internal/",
      "https://any.metadata.goog/favicon.ico",
      "https://acme.joingrasp.app/favicon.ico",
      "https://app-acme.graspusercontent.com/favicon.ico",
      "data:image/png;base64,iVBORw0KGgo=",
    ];
    const answers = await Promise.all(
      addresses.map(async (url) => await connect.webIcon(await signed(url)))
    );
    expect(answers).toStrictEqual(addresses.map(() => null));
    expect(http).not.toHaveBeenCalled();
  });

  it("is drawn only if every image in it is small, whatever its directory says", async () => {
    const connect = connectWith(cloudflare);
    const token = await signed(icon);
    const typeOf = async (bytes: Uint8Array<ArrayBuffer>) => {
      const http = answering(() => new Response(bytes));
      const found = await connect.webIcon(token);
      http.mockRestore();
      forgetWebIcons();
      return found?.contentType;
    };
    const cutShort = icoOf(png);
    new DataView(cutShort.buffer).setUint32(14, 5000, true);
    const hidden = icoOf(animated);
    new DataView(hidden.buffer).setUint32(14, 33, true);
    const intoDirectory = icoOf(png);
    new DataView(intoDirectory.buffer).setUint32(18, 0, true);
    const types: string[] = [];
    for (const bytes of [
      pngOf(1024),
      icoOf(pngOf(256), bitmapOf(16)),
      pngOf(16_384),
      pngOf(16, 1025),
      pngOf(0),
      icoOf(bitmapOf(16), pngOf(16_384)),
      icoOf(bitmapOf(16_384)),
      icoOf(),
      icoOf(gif),
      icoOf(animated),
      hidden,
      icoOf(...Array.from({ length: 33 }, () => bitmapOf(16))),
      cutShort,
      intoDirectory,
      animated,
      gif,
      webp,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one site's answer at a time
      types.push((await typeOf(bytes)) ?? "none");
    }
    expect(types).toStrictEqual([
      "image/png",
      "image/x-icon",
      ...Array.from({ length: 15 }, () => "none"),
    ]);
  });

  it("is none where the site redirects, fails, or sends an SVG, a page, too much, or nothing", async () => {
    const connect = connectWith(cloudflare);
    const token = await signed(icon);
    const answers: (() => Response)[] = [
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://169.254.169.254/" },
        }),
      () => new Response(png, { status: 404 }),
      () =>
        new Response("<svg xmlns='http://www.w3.org/2000/svg'/>", {
          headers: { "content-type": "image/png" },
        }),
      () =>
        new Response("<!doctype html><script>alert(1)</script>", {
          headers: { "content-type": "image/png" },
        }),
      () => new Response(new Uint8Array([...png, ...new Uint8Array(131_072)])),
      () => new Response(null),
    ];
    for (const answer of answers) {
      const http = answering(answer);
      // oxlint-disable-next-line no-await-in-loop -- one site's answer at a time
      await expect(connect.webIcon(token)).resolves.toBeNull();
      expect(http).toHaveBeenCalledOnce();
      http.mockRestore();
      forgetWebIcons();
    }
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    await expect(connect.webIcon(token)).resolves.toBeNull();
  });
});
