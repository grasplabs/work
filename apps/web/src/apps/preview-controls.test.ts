import { describe, expect, it } from "vite-plus/test";

import {
  pageFinder,
  pageName,
  pagesOf,
  pathOfRoute,
} from "./preview-controls.tsx";

describe("an App's pages, from its route files", () => {
  it("names each page by the path its file serves", () => {
    expect(
      [
        "src/routes/index.tsx",
        "src/routes/orders.tsx",
        "src/routes/orders/index.tsx",
        "src/routes/orders/archive.tsx",
        "src/routes/settings.billing.tsx",
        "src/routes/_layout/team.tsx",
        "src/routes/(admin)/audit.tsx",
        "src/routes/posts_.edit.tsx",
      ].map(pathOfRoute)
    ).toStrictEqual([
      "/",
      "/orders",
      "/orders",
      "/orders/archive",
      "/settings/billing",
      "/team",
      "/audit",
      "/posts/edit",
    ]);
  });

  it("keeps a page with a parameter as its pattern, and finds it by a path it serves", () => {
    const pages = [
      "src/routes/index.tsx",
      "src/routes/orders.tsx",
      "src/routes/orders/$orderId.tsx",
      "src/routes/orders.$orderId.edit.tsx",
      "src/routes/files/$.tsx",
    ].map((file) => pathOfRoute(file) ?? "");

    expect({
      pages,
      at: [
        "/",
        "/orders",
        "/orders/12",
        "/orders/12/edit",
        "/files/a/b.pdf",
        "/files",
        "/nowhere",
      ].map(pageFinder(pages)),
    }).toStrictEqual({
      pages: [
        "/",
        "/orders",
        "/orders/$orderId",
        "/orders/$orderId/edit",
        "/files/$",
      ],
      at: [
        "/",
        "/orders",
        "/orders/$orderId",
        "/orders/$orderId/edit",
        "/files/$",
        // The rest may be nothing, as the App's router has it.
        "/files/$",
        undefined,
      ],
    });
  });

  it("finds the page of an address as the App's router ranks its routes", () => {
    const pages = pagesOf([
      "src/routes/index.tsx",
      "src/routes/orders.tsx",
      "src/routes/orders/new.tsx",
      "src/routes/orders/$orderId.tsx",
      "src/routes/files/$.tsx",
      "src/routes/{-$lang}/about.tsx",
      "src/routes/café.tsx",
    ]);

    expect(
      [
        // Its search and hash are no part of where it is.
        "/orders?tab=open#top",
        // Nor a slash at its end.
        "/orders/",
        // A route of its own before a parameter, a parameter before the rest.
        "/orders/new",
        "/orders/12",
        "/files/a/b.pdf",
        // An optional parameter, given or not.
        "/about",
        "/nl/about",
        // An address as the browser writes it.
        "/caf%C3%A9",
        "/orders/12/more",
      ].map(pageFinder(pages))
    ).toStrictEqual([
      "/orders",
      "/orders",
      "/orders/new",
      "/orders/$orderId",
      "/files/$",
      "/{-$lang}/about",
      "/{-$lang}/about",
      "/café",
      undefined,
    ]);
  });

  it("finds a page of its own before a sibling that takes the rest or an optional value", () => {
    expect({
      splat: pageFinder(["/", "/files", "/files/$"])("/files"),
      splatRest: pageFinder(["/", "/files", "/files/$"])("/files/a"),
      optional: pageFinder(["/", "/{-$lang}/about", "/about"])("/about"),
      optionalGiven: pageFinder(["/", "/{-$lang}/about", "/about"])(
        "/nl/about"
      ),
    }).toStrictEqual({
      splat: "/files",
      splatRest: "/files/$",
      optional: "/about",
      optionalGiven: "/{-$lang}/about",
    });
  });

  it("names a page in words, from its last segment that is no parameter", () => {
    expect(
      [
        "/",
        "/orders",
        "/settings/billing-history",
        "/orders/$orderId",
        "/team_members",
        "/caf%C3%A9",
        "/$slug",
      ].map(pageName)
    ).toStrictEqual([
      undefined,
      "Orders",
      "Billing history",
      "Orders",
      "Team members",
      "Café",
      undefined,
    ]);
  });

  it("leaves out what is no page: layouts, excluded files and other files", () => {
    expect(
      [
        "src/routes/__root.tsx",
        "src/routes/_layout.tsx",
        "src/routes/-parts.tsx",
        "src/routes/orders/-row.tsx",
        "server/orders.ts",
        "src/routes/notes.md",
      ].map(pathOfRoute)
    ).toStrictEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("lists each page once, the first route first", () => {
    expect(
      pagesOf([
        "src/routes/orders/index.tsx",
        "src/routes/orders.tsx",
        "src/routes/about.tsx",
        "src/routes/index.tsx",
        "grasp.config.ts",
      ])
    ).toStrictEqual(["/", "/about", "/orders"]);
  });
});
