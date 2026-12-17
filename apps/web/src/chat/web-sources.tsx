import type { ChatMessage } from "@grasp-os/shared/chat";
import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import type { MarkdownRoot } from "@grasp-os/ui/components/markdown";
import { MessageAfter } from "@grasp-os/ui/components/message";
import {
  Source,
  SourceIcon,
  Sources,
  SourcesContent,
  SourcesTrigger,
} from "@grasp-os/ui/components/sources";
import { GlobeIcon, Icon } from "@grasp-os/ui/lib/icons";

type Result = Extract<ChatMessage, { role: "result" }>;
type Answer = Extract<ChatMessage, { role: "assistant" }>;

// Read links as the answer renders them, excluding code, images and unused
// definitions. Only exact destinations returned for this answer can open directly.
const citations = (body: string) => {
  const tree = parseMarkdown(body);
  const definitions = new Map<string, string>();
  const links: (() => string | undefined)[] = [];
  const visit = (node: MarkdownRoot | MarkdownRoot["children"][number]) => {
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
    }
    if (node.type === "link") {
      links.push(() => node.url);
    }
    if (node.type === "linkReference") {
      links.push(() => definitions.get(node.identifier));
    }
    if ("children" in node) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };
  visit(tree);
  return new Set(links.map((link) => link()));
};

export const WebSources = ({
  body,
  replies,
  results,
}: {
  body: string;
  replies: readonly Answer[];
  results: ReadonlyMap<string, Result>;
}) => {
  const verified = new Map(
    replies.flatMap((reply) =>
      reply.tools.flatMap(({ tool, callId }) => {
        const result = results.get(callId);
        return tool === "webSearch" && result?.failed === false
          ? (result.webSources ?? []).map((page) => [page.url, page] as const)
          : [];
      })
    )
  );
  if (!verified.size) {
    return null;
  }
  const cited = [...citations(body)].flatMap((url) =>
    url === undefined ? [] : (verified.get(url) ?? [])
  );
  if (!cited.length) {
    return null;
  }
  return (
    <MessageAfter>
      <Sources>
        <SourcesTrigger count={cited.length}>
          <SourceIcon>
            <Icon icon={GlobeIcon} />
          </SourceIcon>
        </SourcesTrigger>
        <SourcesContent>
          {cited.map(({ url, title, host }) => (
            <Source key={url} title={title || host} href={url}>
              <SourceIcon>
                <Icon icon={GlobeIcon} />
              </SourceIcon>
            </Source>
          ))}
        </SourcesContent>
      </Sources>
    </MessageAfter>
  );
};
