import { describe, expect, it } from "vite-plus/test";

import { pageFinder, pageName } from "./preview-controls.tsx";

// The pages are a build's, as its route tree names them (the compiler's
// route-tree.test.ts says which).
describe("an App's pages, by their paths", () => {
  it("finds a page with a parameter by a path it serves", () => {
    expect(
      [
        "/",
        "/orders",
        "/orders/12",
        "/orders/12/edit",
        "/files/a/b.pdf",
        "/files",
        "/nowhere",
      ].map(
        pageFinder([
          "/",
          "/files/$",
          "/orders",
          "/orders/$orderId",
          "/orders/$orderId/edit",
        ])
      )
    ).toStrictEqual([
      "/",
      "/orders",
      "/orders/$orderId",
      "/orders/$orderId/edit",
      "/files/$",
      // The rest may be nothing, as the App's router has it.
      "/files/$",
      undefined,
    ]);
  });

  it("finds the page of an address as the App's router ranks its routes", () => {
    const pages = [
      "/",
      "/café",
      "/files/$",
      "/orders",
      "/orders/$orderId",
      "/orders/new",
      "/{-$lang}/about",
    ];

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
});
