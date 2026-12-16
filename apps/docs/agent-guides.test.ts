import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { agentGuides, guidesDir } from "./agent-guides.ts";

// The guides as core's build embeds them for the chat's agent's system
// prompt (apps/core/build-agent-docs.ts): every guide, whole, by its
// title and path, the one to writing a connector apart from those to
// building Apps and workflows, and a list of them all. A guide the agent's copy can't read fails here, in the
// pull request that wrote it, not in core's build.

/** A guide file's Markdown, after its frontmatter. */
const bodyOf = (file: string): string => {
  const page = readFileSync(path.join(guidesDir, file), "utf-8");
  return page.slice(page.indexOf("\n---\n", 3) + "\n---\n".length).trim();
};

describe("the guides the agent reads", () => {
  it("holds every guide, as written, by its path and title, the connectors' apart, and lists them all", () => {
    const guides = agentGuides();
    const files = readdirSync(guidesDir).filter((file) => file.endsWith(".md"));
    const heldBy = (text: string) =>
      files.filter(
        (file) =>
          text.includes(`<doc path="/guides/${file.replace(/\.md$/u, "")}"`) &&
          text.includes(bodyOf(file))
      );

    expect({
      building: heldBy(guides.building),
      connector: heldBy(guides.connector),
      listed: files.filter((file) =>
        guides.list.includes(`- \`/guides/${file.replace(/\.md$/u, "")}\`: `)
      ),
    }).toStrictEqual({
      building: files.filter((file) => file !== "connectors.md"),
      connector: ["connectors.md"],
      listed: files,
    });
  });

  it("puts a guide without a place in the sidebar after those with one", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "guides-"));
    try {
      writeFileSync(
        path.join(dir, "loose.md"),
        "---\ntitle: Loose\ndescription: Has no place.\n---\n\nNo place.\n"
      );
      writeFileSync(
        path.join(dir, "first.md"),
        "---\ntitle: First\ndescription: Comes first.\nsidebar:\n  order: 1\n---\n\nFirst place.\n"
      );

      const { list, building } = agentGuides(dir);

      expect(list).toBe(
        "- `/guides/first`: First. Comes first.\n- `/guides/loose`: Loose. Has no place."
      );
      expect(building).toBe(
        '<doc path="/guides/first" title="First">\nFirst place.\n</doc>\n\n<doc path="/guides/loose" title="Loose">\nNo place.\n</doc>'
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
