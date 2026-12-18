// Threat model: a page chooses its icon's address and its bytes, so it may
// name a private or metadata host, redirect there, answer with a script in an
// SVG or never stop sending. A person signed in may ask for an address no
// search named, or pass another grant off as one. And the site asked must not
// learn who reads.
import { signWebGrant, signWebIcon } from "@grasp-os/shared/capability";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { connectWith } from "./connect.ts";

const icon = "https://www.example.com/favicon.ico";
const png = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
]);
const cloudflare = { RUNTIME_PROFILE: "cloudflare" };
const signed = async (url: string) =>
  await signWebIcon(env.CAPABILITY_SIGNING_KEY, url);
const answering = (answer: () => Response) =>
  vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => await Promise.resolve(answer()));

describe("the icon of a page a search found", () => {
  afterEach(() => {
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
      "data:image/png;base64,iVBORw0KGgo=",
    ];
    const answers = await Promise.all(
      addresses.map(async (url) => await connect.webIcon(await signed(url)))
    );
    expect(answers).toStrictEqual(addresses.map(() => null));
    expect(http).not.toHaveBeenCalled();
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
    }
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    await expect(connect.webIcon(token)).resolves.toBeNull();
  });
});
