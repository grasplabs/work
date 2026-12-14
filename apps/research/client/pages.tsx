import { Button } from "@grasp-os/ui/components/button";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { ErrorText } from "../../web/src/error-text.tsx";
import { Info } from "./info.tsx";
import { Interviews } from "./interview.tsx";
import { useLoaded } from "./loaded.ts";
import { interviewPath } from "./routes.ts";
import type { Route } from "./routes.ts";
import { PageLink, PageTitle, Site } from "./site.tsx";
import { loadCatalog } from "./transport.ts";

// The site's public pages: the interview's sign-up, which reads the
// Worker's catalog once per visit, and the pages about the research. An
// invitation's own page opens as a visit of its own (main.tsx); no link
// here leads to one.

const styles = stylex.create({
  centre: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["4"],
    paddingBlock: space["16"],
    textAlign: "center",
  },
});

const Missing = () => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.centre)}>
      <PageTitle>{t`This page doesn’t exist`}</PageTitle>
      <Text>{t`Check the address, or sign up for an interview.`}</Text>
      <PageLink to={interviewPath}>{t`Take part in an interview`}</PageLink>
    </div>
  );
};

/** The catalog, read once on arrival; to read it again, `again` gives a new key. */
const Loaded = ({ again }: { again: () => void }) => {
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
  return <Interviews catalog={catalog} />;
};

const SignUp = () => {
  const [attempt, setAttempt] = useState(0);
  return (
    <Loaded
      key={attempt}
      again={() => {
        setAttempt((previous) => previous + 1);
      }}
    />
  );
};

const Page = ({ route }: { route: Route }) => {
  if (route.page === "info") {
    return <Info name={route.name} />;
  }
  return route.page === "interviews" ? <SignUp /> : <Missing />;
};

export const Pages = ({ route }: { route: Route }) => (
  <Site>
    <Page route={route} />
  </Site>
);
