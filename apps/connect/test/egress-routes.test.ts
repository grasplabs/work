import { describe, expect, it } from "vite-plus/test";

import { routeFor } from "../src/egress.ts";

// Which declared route a request of a content or details read goes by
// (egress.ts `routeFor`): the read action's routes and the sync's own,
// `{item}` bound to the items read, beside the read's own routes, bound
// jointly. The ways it can fail first: a route that names no `{item}`
// refused because no row names an item, a route that names one let
// through with no item read, and the place's value for `{item}` silently
// replaced by an item's.

const host = "api.example.test";

const drive = { method: "GET" as const, host, path: "/drives/{drive}" };
const file = {
  method: "GET" as const,
  host,
  path: "/drives/{drive}/items/{item}",
};

const place = { drive: "d1" };

/** The path of the route a GET of `path` goes by in a read of `rows`, if any. */
const routeOf = (
  path: string,
  rows: Record<string, string>[],
  values: Record<string, string> = place
) =>
  routeFor(
    { routes: [drive, file], values, joint: { routes: [], rows } },
    "GET",
    host,
    new URL(`https://${host}${path}`)
  )?.path;

describe("a content or details read's other routes", () => {
  it("bind {item} only where they name it, and reach no item where none was read", () => {
    expect({
      place: routeOf("/drives/d1", [{ item: "i1" }]),
      read: routeOf("/drives/d1/items/i1", [{ item: "i1" }]),
      unread: routeOf("/drives/d1/items/i2", [{ item: "i1" }]),
      placeWithoutItems: routeOf("/drives/d1", [{ doc: "x" }]),
      fileWithoutItems: routeOf("/drives/d1/items/i1", [{ doc: "x" }]),
    }).toStrictEqual({
      place: "/drives/{drive}",
      read: "/drives/{drive}/items/{item}",
      unread: undefined,
      placeWithoutItems: "/drives/{drive}",
      fileWithoutItems: undefined,
    });
  });

  it("match nothing where the call's values bind {item} beside the items read", () => {
    const clash = { drive: "d1", item: "i1" };
    expect({
      place: routeOf("/drives/d1", [{ item: "i1" }], clash),
      file: routeOf("/drives/d1/items/i1", [{ item: "i1" }], clash),
      otherFile: routeOf("/drives/d1/items/i2", [{ item: "i2" }], clash),
    }).toStrictEqual({
      place: undefined,
      file: undefined,
      otherFile: undefined,
    });
  });
});
