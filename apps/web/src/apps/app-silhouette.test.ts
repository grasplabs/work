import { describe, expect, it } from "vite-plus/test";

import { silhouetteOf, silhouettes } from "./app-silhouette.tsx";

/** `count` Apps called `name`, each with an id of its own. */
const appsCalled = (name: string, count: number) =>
  Array.from({ length: count }, (_, n) => ({ id: `app-${String(n)}`, name }));

/** The pages `apps` are drawn as, each once. */
const pagesOf = (apps: { id: string; name: string }[]) =>
  [...new Set(apps.map(silhouetteOf))].toSorted();

describe("the page an App without a picture shows", () => {
  it("is the same for an App on every visit", () => {
    const app = { id: "app-7", name: "Blockworld" };

    expect(silhouetteOf({ ...app })).toBe(silhouetteOf(app));
  });

  it("spreads Apps whose names say nothing over every page of the set", () => {
    expect(pagesOf(appsCalled("Blockworld", 200))).toStrictEqual(
      [...silhouettes].toSorted()
    );
  });

  it("draws an App whose name says its kind as a page of that kind, not every one the same", () => {
    expect({
      invoices: pagesOf(appsCalled("Client Invoices", 40)),
      dashboard: pagesOf(appsCalled("Dashboard", 40)),
      calendar: pagesOf(appsCalled("Holiday calendar", 40)),
      form: pagesOf(appsCalled("Expense request form", 40)),
    }).toStrictEqual({
      invoices: ["list", "table"],
      dashboard: ["columns", "line"],
      calendar: ["calendar", "timeline"],
      form: ["document", "form"],
    });
  });

  it("goes by the kind of page a name says over what the App is about", () => {
    expect({
      finance: pagesOf(appsCalled("Finance Dashboard", 40)),
      invoices: pagesOf(appsCalled("Invoice overview", 40)),
      sales: pagesOf(appsCalled("Sales Pipeline", 40)),
    }).toStrictEqual({
      finance: ["columns", "line"],
      invoices: ["columns", "line"],
      sales: ["board", "list"],
    });
  });

  it("reads the kind in each of the product's languages, in any case, with or without accents, in a compound too", () => {
    expect(
      [
        "Facturen",
        "Rechnungen",
        "Facturas",
        "FACTURES",
        "Übersicht Umsatz",
        "Klantenoverzicht",
        "Verlofkalender",
        "Aanvraag verlof",
        "Formulaire de congés",
        "Planificación de turnos",
      ].map((name) => pagesOf(appsCalled(name, 40)))
    ).toStrictEqual([
      ["list", "table"],
      ["list", "table"],
      ["list", "table"],
      ["list", "table"],
      ["columns", "line"],
      ["columns", "line"],
      ["calendar", "timeline"],
      ["document", "form"],
      ["document", "form"],
      ["calendar", "timeline"],
    ]);
  });
});
