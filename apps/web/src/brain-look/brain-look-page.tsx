import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Icon, SearchIcon, XIcon } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import { PillTabs } from "../frame/pill-tabs.tsx";
import { arrival } from "../home/collapsible-section.tsx";
import { homeStyles } from "../home/home-styles.ts";
import { skills, sources as connected, topics } from "./fixtures.ts";
import type { Source, Topic } from "./fixtures.ts";
import { LandscapeView } from "./landscape.tsx";
import type { Leave } from "./leave.ts";
import { isQuestion, topicOf } from "./reading.ts";
import type { Place, View } from "./reading.ts";
import { SearchTray } from "./search-tray.tsx";
import { SkillList, SkillTray } from "./skills-view.tsx";
import { SourceList, SourceTray } from "./sources-view.tsx";
import { TopicList } from "./topic-list.tsx";
import { TopicTray } from "./topic-tray.tsx";

// `/brain-look`, a preview for this branch alone: the Brain as one calm
// page with made-up content. One search, four views, and in each a list
// beside the contrast tray `/home-look` draws its cards as; the landscape
// is the same topics as a land. The Brain itself (brain/) is untouched. In
// English alone.

/** The list beside the tray, where both have their room (a container query takes no var()). */
const beside = "@container (width >= 56rem)";

const styles = stylex.create({
  // The title, the search and the views stay while what is under them scrolls.
  chrome: {
    containerType: "inline-size",
    flexShrink: 0,
    marginBlockStart: size.appShellBar,
    paddingInline: space["6"],
    paddingBlockEnd: space["2"],
  },
  // The page's own columns, so the search begins where the tray does.
  bar: {
    boxSizing: "content-box",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(0, 25rem) minmax(0, 1fr)",
    },
    alignItems: "center",
    maxWidth: { default: size.containerDefault, [beside]: "71rem" },
    marginInline: "auto",
    paddingBlockStart: space["5"],
    paddingBlockEnd: space["3"],
    paddingInline: {
      default: 0,
      "@container (width >= 42rem)": space["6"],
      [beside]: space["8"],
    },
    columnGap: space["12"],
    rowGap: space["4"],
  },
  tools: {
    display: "flex",
    flexWrap: {
      default: "wrap",
      "@container (width >= 42rem)": "nowrap",
    },
    alignItems: "center",
    columnGap: space["4"],
    rowGap: space["3"],
    minWidth: 0,
  },
  search: {
    flexGrow: 1,
    flexBasis: {
      default: "100%",
      "@container (width >= 42rem)": "0",
    },
    minWidth: 0,
  },
  views: { flexShrink: 0, minWidth: 0, maxWidth: "100%" },
  // The pane under the bar, which has Home's room over it already.
  pane: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingBlockEnd: size.appShellPageRoomBelow,
    paddingInline: space["6"],
  },
  frame: {
    containerType: "inline-size",
    width: "100%",
    paddingBlockStart: space["2"],
  },
  // The list at a width its rows fill, so the tray gets the rest.
  page: {
    boxSizing: "content-box",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(0, 25rem) minmax(0, 1fr)",
    },
    alignItems: "start",
    maxWidth: { default: size.containerDefault, [beside]: "71rem" },
    marginInline: "auto",
    paddingInline: {
      default: 0,
      "@container (width >= 42rem)": space["6"],
      [beside]: space["8"],
    },
    columnGap: space["12"],
    rowGap: space["8"],
  },
  left: {
    minWidth: 0,
    position: { default: "static", [beside]: "sticky" },
    top: space["2"],
  },
  stage: { minWidth: 0, scrollMarginBlockStart: space["2"] },
  // The landscape takes all there is, to the page's edges.
  land: {
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
  },
});

const tabs: { value: View; label: string }[] = [
  { value: "knowledge", label: "Knowledge" },
  { value: "sources", label: "Sources" },
  { value: "skills", label: "Skills" },
  { value: "landscape", label: "Landscape" },
];

/** One search over everything: typing filters what is shown, Enter or a question finds. */
const SearchBar = ({
  query,
  onQuery,
  onFind,
}: {
  query: string;
  onQuery: (query: string) => void;
  onFind: () => void;
}) => (
  <search {...stylex.props(styles.search)}>
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onFind();
      }}
    >
      <InputGroup>
        <InputGroupAddon>
          <Icon icon={SearchIcon} />
        </InputGroupAddon>
        <InputGroupInput
          aria-label="Search the Brain"
          autoComplete="off"
          enterKeyHint="search"
          onKeyDown={(event) => {
            if (event.key === "Escape" && query !== "") {
              event.preventDefault();
              onQuery("");
            }
          }}
          onValueChange={onQuery}
          placeholder="Search or ask anything"
          type="search"
          value={query}
        />
        <InputGroupClear aria-label="Clear the search" />
      </InputGroup>
    </form>
  </search>
);

/** The list and the tray beside each other, or one under the other. */
const Columns = ({
  list,
  tray,
  trayKey,
  found,
}: {
  list: ReactNode;
  tray: ReactNode;
  /** What the tray holds: another comes in anew. */
  trayKey: string;
  /** What the person last went to, which comes into view where it is under the list. */
  found: object | undefined;
}) => {
  const pane = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  useLayoutEffect(() => {
    const room = pane.current;
    const own = stage.current;
    if (found === undefined || room === null || own === null) {
      return;
    }
    room.scrollBy({
      top:
        own.getBoundingClientRect().top - room.getBoundingClientRect().top - 8,
      behavior: still ? "auto" : "smooth",
    });
  }, [found, still]);
  return (
    <div ref={pane} {...stylex.props(styles.pane)}>
      <div {...stylex.props(styles.frame)}>
        <div {...stylex.props(styles.page)}>
          <div {...stylex.props(styles.left)}>{list}</div>
          <div
            key={trayKey}
            ref={stage}
            {...stylex.props(styles.stage, arrival.rise)}
          >
            {tray}
          </div>
        </div>
      </div>
    </div>
  );
};

/** What every view is given. */
interface ViewProps {
  place: Place;
  /** What its list is filtered to. */
  filter: string;
  /** What the search found, which the tray shows instead of its own. */
  results: ReactNode;
  found: object | undefined;
  leave: Leave;
  /** The files brought in on this visit: nothing here is stored. */
  imported: readonly Source[];
  onImport: (files: readonly Source[]) => void;
  /** To another thing, which comes into view. */
  go: (place: Place) => void;
  /** The same thing, shown otherwise. */
  onGo: (place: Place) => void;
}

const Knowledge = ({
  place,
  filter,
  results,
  found,
  leave,
  go,
  onGo,
}: ViewProps) => {
  const topic = topicOf(place.item ?? "company") ?? topics[0];
  return (
    <Columns
      found={found}
      list={
        <TopicList
          onChoose={(item) => {
            go({ view: "knowledge", item });
          }}
          onHome={() => {
            leave.home();
          }}
          query={filter}
          selected={results === null ? topic?.id : undefined}
        />
      }
      tray={
        results ??
        (topic === undefined ? null : (
          <TopicTray
            fact={place.fact}
            leave={leave}
            onFact={(fact) => {
              onGo({ view: "knowledge", item: topic.id, fact });
            }}
            onSource={(item) => {
              go({ view: "sources", item });
            }}
            topic={topic}
          />
        ))
      }
      trayKey={results === null ? (topic?.id ?? "") : "search"}
    />
  );
};

const Sources = ({
  place,
  filter,
  results,
  found,
  leave,
  go,
  imported,
  onImport,
}: ViewProps) => {
  const all = [...imported, ...connected];
  const source = all.find(({ id }) => id === place.item) ?? all[0];
  return (
    <Columns
      found={found}
      list={
        <SourceList
          onChoose={(item) => {
            go({ view: "sources", item });
          }}
          onImport={(files) => {
            onImport(files);
            const [first] = files;
            if (first !== undefined) {
              go({ view: "sources", item: first.id });
            }
          }}
          query={filter}
          selected={results === null ? source?.id : undefined}
          sources={all}
        />
      }
      tray={
        results ??
        (source === undefined ? null : (
          <SourceTray
            leave={leave}
            onFact={({ id, topic }) => {
              go({ view: "knowledge", item: topic, fact: id });
            }}
            source={source}
          />
        ))
      }
      trayKey={results === null ? (source?.id ?? "") : "search"}
    />
  );
};

const Skills = ({ place, filter, results, found, leave, go }: ViewProps) => {
  const skill = skills.find(({ id }) => id === place.item) ?? skills[0];
  return (
    <Columns
      found={found}
      list={
        <SkillList
          onChoose={(item) => {
            go({ view: "skills", item });
          }}
          query={filter}
          selected={results === null ? skill?.id : undefined}
        />
      }
      tray={
        results ??
        (skill === undefined ? null : <SkillTray leave={leave} skill={skill} />)
      }
      trayKey={results === null ? (skill?.id ?? "") : "search"}
    />
  );
};

/** A topic beside the landscape: its own tray, with the ways out of it. */
const DockedTopic = ({
  topic,
  fact,
  leave,
  go,
  onGo,
}: Pick<ViewProps, "leave" | "go" | "onGo"> & {
  topic: Topic;
  fact: string | undefined;
}) => (
  <TopicTray
    end={
      <Button
        aria-label={`Close ${topic.name}`}
        onClick={() => {
          onGo({ view: "landscape" });
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    }
    fact={fact}
    foot={
      <Button
        onClick={() => {
          go({ view: "knowledge", item: topic.id });
        }}
        size="sm"
        variant="outline"
      >
        Open in Knowledge
      </Button>
    }
    leave={leave}
    onFact={(next) => {
      onGo({ view: "landscape", item: topic.id, fact: next });
    }}
    onSource={(item) => {
      go({ view: "sources", item });
    }}
    topic={topic}
  />
);

const Land = ({ place, filter, results, leave, go, onGo }: ViewProps) => {
  const topic = topicOf(place.item ?? "");
  const open =
    topic === undefined ? null : (
      <DockedTopic
        fact={place.fact}
        go={go}
        leave={leave}
        onGo={onGo}
        topic={topic}
      />
    );
  const tray = results ?? open;
  // Wherever focus is, as the land keeps none while it is turned by hand.
  const close = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented && tray !== null) {
      onGo({ view: "landscape" });
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <div {...stylex.props(styles.land)}>
      <LandscapeView
        onChoose={(item) => {
          onGo({ view: "landscape", item });
        }}
        picked={results === null ? topic?.id : undefined}
        query={filter}
      >
        {tray === null ? null : (
          <div
            key={results === null ? topic?.id : "search"}
            {...stylex.props(arrival.rise)}
          >
            {tray}
          </div>
        )}
      </LandscapeView>
    </div>
  );
};

const shown: Record<View, (props: ViewProps) => ReactNode> = {
  knowledge: Knowledge,
  sources: Sources,
  skills: Skills,
  landscape: Land,
};

export const BrainLookPage = ({
  place,
  onGo,
  leave,
}: {
  /** The view, what is open in it and the fact opened there. */
  place: Place;
  onGo: (place: Place) => void;
  leave: Leave;
}) => {
  const [query, setQuery] = useState("");
  /** Asked for with Enter: what is found shows in the tray. */
  const [finding, setFinding] = useState(false);
  const [found, setFound] = useState<object>();
  const [imported, setImported] = useState<readonly Source[]>([]);
  const question = isQuestion(query);
  const type = (next: string) => {
    setQuery(next);
    setFinding(false);
  };
  const go = (next: Place) => {
    type("");
    setFound({});
    onGo(next);
  };
  const results =
    query.trim() !== "" && (finding || question) ? (
      <SearchTray
        onAsk={(asked) => {
          leave.ask(asked);
        }}
        onGo={go}
        query={query}
      />
    ) : null;
  const Shown = shown[place.view];
  return (
    <div {...stylex.props(homeStyles.screen)}>
      <div {...stylex.props(styles.chrome)}>
        <div {...stylex.props(styles.bar)}>
          <Heading level={1} size="lg">
            Brain
          </Heading>
          <div {...stylex.props(styles.tools)}>
            <SearchBar
              onFind={() => {
                setFinding(true);
              }}
              onQuery={type}
              query={query}
            />
            <PillTabs
              label="Views of the Brain"
              onChange={(view) => {
                type("");
                setFound(undefined);
                onGo({ view });
              }}
              style={styles.views}
              tabs={tabs}
              value={place.view}
            />
          </div>
        </div>
      </div>
      <Shown
        // A question filters nothing: its words are not a name.
        filter={question ? "" : query}
        found={found}
        go={go}
        imported={imported}
        leave={leave}
        onImport={(files) => {
          setImported([...files, ...imported]);
        }}
        onGo={(next) => {
          type("");
          onGo(next);
        }}
        place={place}
        results={results}
      />
    </div>
  );
};
