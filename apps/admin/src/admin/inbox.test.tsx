// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import {
  act,
  answeredSummary,
  gridRow,
  notLinked,
  openAdmin,
  settle,
} from "../../test/app.tsx";

const north = gridRow({ id: "north", name: "North" });
const south = gridRow({ id: "south", name: "South" });

const open = async () =>
  await openAdmin("/inbox", {
    fetchClientGrid: [north, south],
    fetchClientSummaries: [
      answeredSummary({
        client: north,
        needs: [
          { kind: "quiet", count: 3 },
          { kind: "agreement", count: 1 },
        ],
      }),
      answeredSummary({ client: south, needs: [{ kind: "lead", count: 2 }] }),
    ],
  });

const press = async (label: string) => {
  const button = [
    ...document.querySelectorAll<HTMLElement>(
      'main button,[role="menuitemradio"]'
    ),
  ].find(
    (item) =>
      (item.getAttribute("aria-label") ?? item.textContent).trim() === label
  );
  if (!button) {
    throw new Error(`Could not find ${label}`);
  }
  await act(() => {
    button.click();
  });
  await settle();
};

const links = () =>
  Array.from(document.querySelectorAll("main tbody a"), (link) =>
    link.getAttribute("href")
  );

describe("Inbox", () => {
  it("counts grouped items and opens the right organization section without reading each full snapshot", async () => {
    const page = await open();
    expect({
      active: document
        .querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent?.includes("Inbox"),
      count: page.main().includes("6 of 6 items"),
      destinations: links(),
      snapshots: page.calls.filter(({ fn }) =>
        fn.startsWith("fetchClientAdmin")
      ),
    }).toStrictEqual({
      active: true,
      count: true,
      destinations: [
        "/organizations/north/interviews",
        "/organizations/south/interviews",
        "/organizations/north/details?tab=contract",
      ],
      snapshots: [],
    });
    await press("Filter by section: All sections");
    await press("Details");
    expect(links()).toStrictEqual([
      "/organizations/north/details?tab=contract",
    ]);
    const field = document.querySelector<HTMLInputElement>(
      'main input[type="search"]'
    );
    await act(() => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )?.set?.call(field, "south");
      field?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect({
      empty: page.main().includes("No matching items"),
      url: page.router.state.location.href,
    }).toStrictEqual({ empty: true, url: "/inbox" });
    await act(async () => {
      await page.router.navigate({ to: "/" });
    });
    await settle();
    const homeSearch = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search organizations"]'
    )?.value;
    await act(() => {
      page.router.history.back();
    });
    await settle();
    const restored = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search inbox"]'
    );
    expect({
      homeSearch,
      query: restored?.value,
      noResults: page.main().includes("No matching items"),
      path: page.router.state.location.href,
    }).toStrictEqual({
      homeSearch: "",
      query: "south",
      noResults: true,
      path: "/inbox",
    });
    await press("Clear filters");
    expect({
      restored: links().length,
      search: restored?.value,
      focus: document.activeElement === restored,
    }).toStrictEqual({ restored: 3, search: "", focus: true });
  });

  it("opens contract agreements and team follow-up in the sections that handle them", async () => {
    await openAdmin("/inbox", {
      fetchClientGrid: [north],
      fetchClientSummaries: [
        answeredSummary({
          client: north,
          needs: [
            { kind: "agreement", count: 3 },
            { kind: "quiet", count: 2 },
          ],
        }),
      ],
    });
    expect(links()).toStrictEqual([
      "/organizations/north/details?tab=contract",
      "/organizations/north/interviews",
    ]);
  });

  it("distinguishes partial reporting from a clear inbox", async () => {
    const page = await openAdmin("/inbox", {
      fetchClientGrid: [north, south],
      fetchClientSummaries: [
        { client: north, state: "unreachable", billing: notLinked },
        answeredSummary({
          client: south,
          billing: { state: "unread", error: "no_answer" },
        }),
      ],
    });
    expect(
      [
        "Some items may be missing",
        "1 organization couldn’t be reached",
        "overdue invoices may be missing",
        "No items in the available summaries.",
      ].every((word) => page.main().includes(word))
    ).toBeTruthy();
    const clear = await openAdmin("/inbox", {
      fetchClientGrid: [south],
      fetchClientSummaries: [answeredSummary({ client: south })],
    });
    expect(clear.main()).toContain("No items need attention.");
  });
});
