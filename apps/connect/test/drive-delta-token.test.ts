import { tokenOf } from "@grasp-os/connector-microsoft-365/drive-delta";
import { describe, expect, it } from "vite-plus/test";

// The delta token of a link Graph hands back (drive-delta.ts `tokenOf`),
// read as the native sync reads it (onedrive-sync.ts), never more: a link
// read wrong either fails every page of a drive or reads a token Graph
// never gave. Each form the delta page's examples write, the native
// sync's own forms, and the malformed ones that must fail.

const base = "https://graph.microsoft.com/v1.0/drives/b!sales-docs/root";

/** What `tokenOf` makes of `link`: its token, or how it failed. */
const read = (link: string): string => {
  try {
    return tokenOf(link);
  } catch (error) {
    return `failed: ${error instanceof Error ? error.message : "?"}`;
  }
};

const noToken = "failed: Graph's delta link has no token";
const unreadable = "failed: Graph's delta link can't be read";

describe("a delta link's token", () => {
  it("is read from each form Graph writes, and from none that isn't Graph's or holds none", () => {
    const links: Record<string, string> = {
      // The path's last segment calls the delta function.
      [`${base}/delta(token='t1')`]: "t1",
      [`${base}/delta(token=t1)`]: "t1",
      [`${base}/microsoft.graph.delta(token='t1')`]: "t1",
      [`${base}/microsoft.graph.delta(token=t1)`]: "t1",
      [`${base}/delta(token=%27t1%27)`]: "t1",
      // A query parameter written as a call, alone or among others.
      [`${base}/delta?(token='t1')`]: "t1",
      [`${base}/delta?(token=t1)`]: "t1",
      [`${base}/delta?(token='t1')&$select=id&$top=100`]: "t1",
      [`${base}/delta?$top=100&(token='t1')`]: "t1",
      // Never across a `)`: the next parameter is no part of the token.
      [`${base}/delta?(token='a')&(x='b')`]: "a",
      // `?token=`.
      [`${base}/delta?token=t1`]: "t1",
      [`${base}/delta?$select=id&token=t1`]: "t1",
      // Tokens holding `=`, `%`, `+`, and an encoded quote.
      [`${base}/delta(token='YT0x=')`]: "YT0x=",
      [`${base}/delta?(token='a%3Db')`]: "a=b",
      [`${base}/delta(token='a%25b')`]: "a%b",
      [`${base}/delta(token='a+b')`]: "a+b",
      [`${base}/delta?token=a%2Bb`]: "a+b",
      [`${base}/delta(token='t%27x')`]: "t'x",
      [`${base}/delta?(token='t%27x')`]: "t'x",
      // Quotes around nothing, in each form.
      [`${base}/delta(token='')`]: noToken,
      [`${base}/delta(token=%27%27)`]: noToken,
      [`${base}/delta?(token='')`]: noToken,
      [`${base}/delta?(token=%27%27)`]: noToken,
      [`${base}/delta(token=)`]: noToken,
      [`${base}/delta?token=`]: noToken,
      // A quote on one side, or alone.
      [`${base}/delta(token='t1)`]: noToken,
      [`${base}/delta(token=t1')`]: noToken,
      [`${base}/delta?(token='t1)`]: noToken,
      [`${base}/delta(token=')`]: noToken,
      // A quote inside a bare token, or one inside a quoted one.
      [`${base}/delta(token=a'b)`]: noToken,
      [`${base}/delta(token='a'b')`]: noToken,
      // A bare `%`, which no percent-decoding takes.
      [`${base}/delta?(token='t%zz')`]: unreadable,
      // No token at all.
      [`${base}/delta`]: noToken,
      [`${base}/children(token='t1')`]: noToken,
      // Not Graph's, or not over HTTPS.
      "https://graph.example.com/v1.0/drives/x/root/delta(token='t1')": noToken,
      "http://graph.microsoft.com/v1.0/drives/x/root/delta(token='t1')":
        noToken,
      "not a link": unreadable,
    };
    expect(
      Object.fromEntries(Object.keys(links).map((link) => [link, read(link)]))
    ).toStrictEqual(links);
  });
});
