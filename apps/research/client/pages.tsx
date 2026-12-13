import type {
  ResearchCatalog,
  ResearchContent,
} from "@grasp-os/shared/interview-lab";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  CardDescription,
  CardLink,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Link } from "@grasp-os/ui/components/link";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { ErrorText } from "../../web/src/error-text.tsx";
import { Info } from "./info.tsx";
import { InterviewExperiment } from "./interview.tsx";
import { useLoaded } from "./loaded.ts";
import { follow } from "./router.ts";
import { kindsIn, ordered, pathOf } from "./routes.ts";
import type { ContentKind, Route } from "./routes.ts";
import {
  Back,
  Body,
  Hero,
  Meta,
  PageLink,
  PageTitle,
  Section,
  Site,
  siteName,
} from "./site.tsx";
import { loadCatalog } from "./transport.ts";
import { kindWords } from "./words.ts";

// The portal's pages: the list of everything published, a page for each
// piece of it, and the interview experiment's own page. What they list is
// the Worker's catalog, read once per visit.

const styles = stylex.create({
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.md]: "repeat(2, minmax(0, 1fr))",
    },
    gap: space["4"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  item: { display: "flex" },
  card: { flexGrow: 1 },
  // The card's words, one under the other.
  words: { display: "flex", flexDirection: "column", gap: space["2"] },
  article: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["6"],
  },
  centre: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["4"],
    paddingBlock: space["16"],
    textAlign: "center",
  },
});

const Card = ({ content }: { content: ResearchContent }) => {
  const { t } = useLingui();
  return (
    <li {...stylex.props(styles.item)}>
      <CardLink asChild padding="lg" style={styles.card}>
        <a href={pathOf(content)} onClick={follow}>
          <div {...stylex.props(styles.words)}>
            <Meta content={content}>
              {content.featured ? (
                <Badge variant="info">{t`Featured`}</Badge>
              ) : null}
            </Meta>
            <CardTitle>{content.title}</CardTitle>
            <CardDescription>{content.description}</CardDescription>
          </div>
        </a>
      </CardLink>
    </li>
  );
};

const all = "all";

const Home = ({ catalog }: { catalog: ResearchCatalog }) => {
  const { t, i18n } = useLingui();
  const [kind, setKind] = useState<ContentKind | null>(null);
  const kinds = kindsIn(catalog.content);
  const shown = ordered(catalog.content).filter(
    (content) => kind === null || content.kind === kind
  );
  return (
    <>
      <Hero>
        <Text size="sm" weight="medium" color="muted">
          {siteName}
        </Text>
        <PageTitle size="xl">{t`Open research from Grasp`}</PageTitle>
        <Text size="lg">
          {t`Experiments you can take part in, and what we learn from them.`}
        </Text>
      </Hero>
      <Section title={t`Research`}>
        {kinds.length > 1 ? (
          <ToggleGroup
            aria-label={t`Show`}
            size="sm"
            value={[kind ?? all]}
            onValueChange={([value]) => {
              // Pressing the one shown again keeps it.
              if (value !== undefined) {
                setKind(kinds.find((each) => each === value) ?? null);
              }
            }}
          >
            <ToggleGroupItem value={all}>{t`All`}</ToggleGroupItem>
            {kinds.map((each) => (
              <ToggleGroupItem key={each} value={each}>
                {i18n._(kindWords[each].all)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ) : null}
        {shown.length === 0 ? (
          <Text>{t`Nothing is published yet. Check back soon.`}</Text>
        ) : (
          <ul {...stylex.props(styles.grid)}>
            {shown.map((content) => (
              <Card key={pathOf(content)} content={content} />
            ))}
          </ul>
        )}
      </Section>
    </>
  );
};

const ContentPage = ({ content }: { content: ResearchContent }) => {
  const { t } = useLingui();
  const host = content.url === "" ? "" : new URL(content.url).host;
  return (
    <article {...stylex.props(styles.article)}>
      <Back />
      <Meta content={content} />
      <PageTitle>{content.title}</PageTitle>
      <Text size="lg">{content.description}</Text>
      <Body body={content.body} />
      {host === "" ? null : (
        <Link href={content.url} variant="plain" external>
          {t`Open it on ${host}`}
        </Link>
      )}
    </article>
  );
};

const Missing = () => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.centre)}>
      <PageTitle>{t`This page doesn’t exist`}</PageTitle>
      <Text>{t`It may have moved, or isn’t published anymore.`}</Text>
      <PageLink to="/">{t`See all research`}</PageLink>
    </div>
  );
};

const Catalogued = ({
  route,
  catalog,
}: {
  route: Exclude<Route, { page: "info" }>;
  catalog: ResearchCatalog;
}) => {
  if (route.page === "home") {
    return <Home catalog={catalog} />;
  }
  const content =
    route.page === "content"
      ? catalog.content.find(
          (each) => each.kind === route.kind && each.slug === route.slug
        )
      : undefined;
  if (content === undefined) {
    return <Missing />;
  }
  if (content.kind === "experiment" && content.slug === "interview") {
    return <InterviewExperiment content={content} catalog={catalog} />;
  }
  return <ContentPage content={content} />;
};

/** The pages that list the catalog, read once on arrival. */
const Listed = ({
  route,
  again,
}: {
  route: Exclude<Route, { page: "info" }>;
  again: () => void;
}) => {
  const { t } = useLingui();
  const catalog = useLoaded(loadCatalog);
  if (catalog === undefined) {
    return (
      <div {...stylex.props(styles.centre)}>
        <Spinner size="lg" aria-label={t`Loading`} />
      </div>
    );
  }
  if (catalog === "failed") {
    return (
      <div {...stylex.props(styles.centre)}>
        <ErrorText>{t`Grasp Research couldn’t load. Check your connection and try again.`}</ErrorText>
        <Button variant="outline" onClick={again}>
          {t`Try again`}
        </Button>
      </div>
    );
  }
  return <Catalogued route={route} catalog={catalog} />;
};

export const Portal = ({ route }: { route: Route }) => {
  const [attempt, setAttempt] = useState(0);
  return (
    <Site>
      {route.page === "info" ? (
        <Info name={route.name} />
      ) : (
        <Listed
          key={attempt}
          route={route}
          again={() => {
            setAttempt((previous) => previous + 1);
          }}
        />
      )}
    </Site>
  );
};
