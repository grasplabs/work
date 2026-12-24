import { describe, expect, it } from "vite-plus/test";

import { noteMarkdown } from "./brain-markdown.ts";
import { buildBrain } from "./brain.ts";
import type { Note } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The prototype's tests of the Markdown export, on the brain's test
// company: the same assertions, with dates as the app writes them.

describe(noteMarkdown, () => {
  const ws = testWorkspace();
  const brain = buildBrain(ws);
  const note = (id: string): Note => {
    const found = brain.notes.find((candidate) => candidate.id === id);
    if (!found) {
      throw new Error(`No note ${id}`);
    }
    return found;
  };
  const options = {
    baseUrl: "https://grasp.example",
    exportedOn: "2026-09-24",
  };

  it("starts with what the note is, then its points with links back into Grasp", () => {
    const text = noteMarkdown(note("goal-numbers"), options);
    expect(
      text.startsWith(
        '---\nid: "goal-numbers"\nkind: "Goal"\nfolder: "1 Vision / Goals"\n'
      )
    ).toBeTruthy();
    expect(text).toContain("exported: 2026-09-24");
    expect(text).toContain(
      "# The board sees this week’s numbers by 9:00 on Monday"
    );
    expect(text).toContain(
      "- **Before:** The board sees this week’s numbers on Monday morning"
    );
    expect(text).toContain(
      "[Monthly check-in with the board, Sep 23, 2026](https://grasp.example/brain/src-board-checkin)"
    );
  });

  it("keeps the full history, and links a quote to where it was said in its source", () => {
    const team = note("team-service");
    const text = noteMarkdown(team, options);
    const events = text
      .split("\n")
      .filter((line) => /^- \*\*\w{3} \d{1,2}, \d{4}\*\*/u.test(line));
    expect(events).toHaveLength(team.timeline.length);
    expect(events[0]).toContain("Desk research: website, vacancies and news");
    expect(text).toContain("Size changed to 15");
    // A team's history never says who talked or when; the work it does quotes what was said.
    expect(noteMarkdown(note("cand-email"), options)).toContain(
      "  - [“About 600 emails a week land in one shared inbox, and every one is routed by hand”](https://grasp.example/brain/src-service#st-inbox)"
    );
  });

  it("never quotes a team’s claim, and says it is how the team works, with no count of people", () => {
    const claimId = "onb-st-0123456789abcdef0123456789abcdef";
    const team = note("team-service");
    const [first] = team.timeline;
    if (!first) {
      throw new Error("No event");
    }
    const claim: Note = {
      ...team,
      id: claimId,
      kind: "statement",
      title: "Tickets come in through Zendesk",
      timeline: [
        {
          ...first,
          quotes: [
            {
              statementId: claimId,
              sourceId: "onb-src-ops",
              text: "Tickets come in through Zendesk",
              own: true,
            },
            {
              statementId: "st-inbox",
              sourceId: "src-service",
              text: "Every email is routed by hand",
              own: false,
            },
          ],
        },
      ],
    };
    const text = noteMarkdown(claim, options);
    expect(text).toContain(
      "# Tickets come in through Zendesk\n\n*How the team works, as its people told it*\n"
    );
    expect(text).toContain(
      `  - [Tickets come in through Zendesk](https://grasp.example/brain/onb-src-ops#${claimId}) (How the team works, as its people told it)`
    );
    expect(text).toContain(
      "  - [“Every email is routed by hand”](https://grasp.example/brain/src-service#st-inbox)"
    );
    expect(text).not.toContain("“Tickets come in through Zendesk”");
  });

  it("includes an interview’s article, and workflows link to the Workflows page", () => {
    const text = noteMarkdown(note("src-compliance"), options);
    expect(text).toContain("## Article\n\nComplaints are registered by hand");
    expect(noteMarkdown(note("cand-email"), options)).toContain(
      "(https://grasp.example/workflows/email-triage)"
    );
  });

  it("keeps a crafted name a name: no image, link or heading it could make reaches the file", () => {
    const crafted =
      "![](https://tracker.example/pixel.png) [click](https://evil.example)\n# Heading";
    const renamed = buildBrain({
      ...ws,
      tools: ws.tools.map((tool) =>
        tool.id === "tool-outlook" ? { ...tool, name: crafted } : tool
      ),
    });
    const exported = (id: string) => {
      const found = renamed.notes.find((candidate) => candidate.id === id);
      if (!found) {
        throw new Error(`No note ${id}`);
      }
      return noteMarkdown(found, options);
    };
    const texts = [exported("tool-outlook"), exported("team-service")];
    const shown =
      "\\!\\[\\](https://tracker.example/pixel.png) \\[click\\](https://evil.example) \\# Heading";
    expect({
      images: texts.some((text) => text.includes("![](")),
      links: texts.some((text) => text.includes("[click](")),
      headings: texts.some((text) => text.includes("\n# Heading")),
      title: texts[0]?.includes(`\n# ${shown}\n`),
      linked: texts[1]?.includes(shown),
    }).toStrictEqual({
      images: false,
      links: false,
      headings: false,
      title: true,
      linked: true,
    });
  });

  it("keeps an id from ending a link, and a tag from ending the list", () => {
    const tagged = {
      ...note("tool-outlook"),
      id: "src.lead-team_x",
      tags: ["tool", "a, b: c"],
      points: [
        {
          label: "Seen in",
          refs: [{ label: "A source", to: "src)part(" }],
        },
      ],
    };
    expect({
      link: noteMarkdown(tagged, options)
        .split("\n")
        .find((line) => line.includes("A source")),
      tags: noteMarkdown(tagged, options)
        .split("\n")
        .find((line) => line.startsWith("tags: ")),
      id: noteMarkdown(tagged, options)
        .split("\n")
        .find((line) => line.startsWith("id: ")),
    }).toStrictEqual({
      link: "- **Seen in:** [A source](https://grasp.example/brain/src%29part%28)",
      tags: 'tags: ["tool", "a, b: c"]',
      id: 'id: "src.lead-team_x"',
    });
  });
});
