import { describe, expect, it } from "vite-plus/test";

import type { Folder } from "./contract.ts";
import { synthetic500k as library } from "./synthetic-500k.ts";

const countFolder = async (folder: Folder) => {
  let seen = 0;
  let previous = "";
  const visit = async (cursor: string | null): Promise<void> => {
    const page = await library.children("company", folder.id, cursor);
    if (
      page.items.length >= 100 ||
      page.items.length === 0 ||
      page.total !== folder.count
    ) {
      throw new Error("Invalid page");
    }
    for (const item of page.items) {
      if (
        item.kind !== "item" ||
        item.audience === "Only you" ||
        (previous !== "" && item.updatedAt >= previous)
      ) {
        throw new Error("Invalid document sequence");
      }
      previous = item.updatedAt;
      seen += 1;
    }

    if (page.nextCursor !== null) {
      await visit(page.nextCursor);
    }
  };
  await visit(null);
  return seen;
};
describe("The reader's library", () => {
  it("walks every company document once in bounded, newest-first pages", async () => {
    const roots = await library.roots("company");
    const totals = await Promise.all(
      roots.map(async (root) => {
        const folders = await library.children("company", root.id);
        const counts = await Promise.all(
          folders.items.map(async (folder) => {
            if (folder.kind !== "folder") {
              throw new Error("Missing folder");
            }
            return await countFolder(folder);
          })
        );
        return counts.reduce((sum, n) => sum + n, 0);
      })
    );
    expect(totals).toStrictEqual(roots.map((r) => r.count));
    expect(totals.reduce((sum, n) => sum + n, 0)).toBe(500_000);
    await expect(library.search("company", "")).resolves.toMatchObject({
      total: 500_000,
    });
  });

  it("selects one store before resolving paths, evidence, searches or terrain", async () => {
    const privateItems = await library.search("personal", "mentoring");
    const [journal] = privateItems.items;
    if (!journal) {
      throw new Error("Missing journal");
    }
    await expect(library.read("personal", journal.ref)).resolves.toMatchObject({
      kind: "written",
      audience: "Only you",
    });
    await expect(library.path("personal", journal.ref)).resolves.toStrictEqual(
      journal.path
    );
    await expect(library.search("company", "mentoring")).resolves.toMatchObject(
      { total: 0 }
    );
    await expect(
      library.search("personal", "brightwater")
    ).resolves.toMatchObject({ total: 0 });
  });

  it("refuses private references and forged store selectors", async () => {
    const journal = { ref: { kind: "document", id: "notes/0" } } as const;
    await expect(library.path("company", journal.ref)).rejects.toThrow(
      "unavailable"
    );
    await expect(library.read("company", journal.ref)).rejects.toThrow(
      "unavailable"
    );
    await expect(
      library.read("company", {
        kind: "entity",
        store: "own",
        id: "brightwater/0",
      })
    ).rejects.toThrow("unavailable");
    await expect(library.children("company", "notes")).rejects.toThrow(
      "unavailable"
    );
  });

  it("aggregates only the selected store at every depth", async () => {
    await expect(library.terrain("company", "private", 1)).rejects.toThrow(
      "unavailable"
    );
    await expect(library.terrain("company", "uploads", 2)).rejects.toThrow(
      "unavailable"
    );
    const island = await library.terrain("company", null, 0);
    expect(island.peaks.map((p) => p.title)).toStrictEqual([
      "Company",
      "Teams",
      "Customers",
      "Projects",
      "Playbooks",
      "Sources",
    ]);
    expect(island.peaks.reduce((sum, p) => sum + p.count, 0)).toBe(500_000);
    await expect(
      library.terrain("personal", null, 0, island.revision)
    ).rejects.toThrow("unavailable");
  });

  it("ranks title prefixes before related terms and binds cursors to their query", async () => {
    const result = await library.search("company", "Brightwater");
    expect(result.items[0]).toMatchObject({
      title: "Brightwater",
      match: "prefix",
    });
    expect(result.items[1]).toMatchObject({
      match: "prefix",
      title: "Brightwater renewal terms",
    });
    expect(result.items[2]).toMatchObject({ match: "semantic" });
    const next = await library.search(
      "company",
      "Brightwater",
      "all",
      result.nextCursor
    );
    expect(next.items[0]).not.toStrictEqual(result.items.at(-1));
    await expect(
      library.search("personal", "Brightwater", "all", result.nextCursor)
    ).rejects.toThrow("unavailable");
  });

  it("matches related terms and round trips numbered titles", async () => {
    const related = await library.search("company", "billing", "semantic");
    expect(related.items.some((h) => h.title === "Brightwater")).toBeTruthy();
    const named = await library.children("company", "gmail", null, "name");
    const item = named.items.at(-1);
    expect(item?.kind).toBe("item");
    const exact = await library.search("company", item?.title ?? "", "prefix");
    expect(exact.total).toBe(1);
    expect(exact.items[0]).toMatchObject(item ?? {});
  });

  it("preserves alternative claims and resolves each quote to the immutable source version", async () => {
    const page = await library.read("company", {
      kind: "entity",
      store: "shared",
      id: "brightwater/0",
    });
    if (page.kind !== "living") {
      throw new Error("Expected a living page");
    }
    const [dispute] = page.disagreements;
    expect(dispute?.review).toStrictEqual({
      label: "Review in Home",
      href: "/inbox",
    });
    expect(dispute?.alternatives[1].evidence).toStrictEqual({
      kind: "writer",
      badge: "Said by Noor de Wit",
    });
    const evidence = dispute?.alternatives[0].evidence;
    if (evidence?.kind !== "citation") {
      throw new Error("Missing source");
    }
    const source = await library.read("company", evidence.ref);
    if (source.kind !== "source") {
      throw new Error("Expected a source");
    }
    expect(
      source.versions.find((v) => v.version === evidence.version)?.text
    ).toBe(evidence.quote);
    expect(source.versions).toHaveLength(2);
  });

  it("drills from an aggregate to a versioned playbook with both consumers", async () => {
    const folders = await library.terrain("company", "playbooks", 1);
    const docs = await library.terrain(
      "company",
      "quotes",
      2,
      folders.revision
    );
    const ref = docs.peaks[0]?.ref;
    if (!ref) {
      throw new Error("Missing skill");
    }
    const path = await library.path("company", ref);
    expect(path.map((f) => f.id)).toStrictEqual(["playbooks", "quotes"]);
    const book = await library.read("company", ref);
    if (book.kind !== "playbook") {
      throw new Error("Expected a playbook");
    }
    expect(book.versions[0]?.text).toContain("Quote Follow-Up");
    expect(book.usedBy.map((link) => link.kind)).toStrictEqual([
      "teammate",
      "workflow",
    ]);
  });
});
