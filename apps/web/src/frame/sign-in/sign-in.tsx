import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { alertVars } from "@grasp-os/ui/components/alert.stylex";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card, CardContent } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link } from "@grasp-os/ui/components/link";
import { Separator } from "@grasp-os/ui/components/separator";
import { Icon, MailIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode, RefObject } from "react";

import { GraspLogo } from "../../connections/brand-logos.ts";
import {
  lastUsedKey,
  noLastUsed,
  readLastUsed,
  watchLastUsed,
  writeLastUsed,
} from "./last-used.ts";

// Sign in: one calm page. Grasp's mark and the title in the middle, one
// card under them with a button for each way in, and, where a guest can
// use one, an emailed code after an "or". Why someone is back stands
// across the very top, as a banner; the language sits in the top corner,
// and the terms at the foot. Nothing moves: a chosen way says it is opening while the page
// leaves for its identity provider, and the others are out of use. The way
// used last time in this browser comes first, tagged "Last used".

/** Grasp staff's own way in, as core names it. */
export const staffProviderId = "grasp-staff";

/** The website's terms and privacy policy, which signing in agrees to. */
const termsUrl = "https://joingrasp.com/terms-of-service";
const privacyUrl = "https://joingrasp.com/privacy-policy";

/** An identity provider the organisation has set up: its key, its name and its own mark. */
export interface SignInProvider {
  /** Its key, kept as "Last used" ("microsoft"). */
  id: string;
  /** Its name, as the button says it ("Microsoft"). */
  name: string;
  /** Its own mark, in its colours. */
  icon: IconData;
}

/** Why someone is back, said in the banner across the top. */
export interface SignInNotice {
  /** Said plainly (no fault of the person's), or as a refusal. */
  plain: boolean;
  words: string;
}

// The column the title and the card stand in: a form's width.
const COLUMN = "26rem";

const styles = stylex.create({
  page: {
    display: "grid",
    gridTemplateRows: "auto auto 1fr auto",
    width: "100%",
    minHeight: "100dvh",
    color: colors.foreground,
    backgroundColor: colors.background,
    // A soft mint light from the top, standing still.
    backgroundImage: `radial-gradient(60rem 28rem at 50% -6rem, color-mix(in oklab, ${colors.mint} 22%, transparent), transparent 70%)`,
  },
  // The banner runs edge to edge, its square ends meeting the window's.
  band: { [alertVars.bannerCorner]: "0px" },
  top: {
    display: "flex",
    justifyContent: "flex-end",
    paddingInline: space[4],
    paddingBlock: space[3],
  },
  middle: {
    display: "grid",
    alignContent: "center",
    justifyItems: "center",
    gap: space[6],
    width: "100%",
    maxWidth: COLUMN,
    marginInline: "auto",
    paddingInline: space[4],
    paddingBlock: space[10],
    boxSizing: "border-box",
    textAlign: "center",
  },
  head: { display: "grid", justifyItems: "center", gap: space[4] },
  // The mark over the title: 32px, as the column's one picture.
  mark: { display: "flex", [iconVars.size]: "2rem" },
  card: { width: "100%" },
  ways: { display: "grid", gap: space[3] },
  way: { position: "relative", display: "grid" },
  // "Last used" on the top edge of its button, at the end.
  tag: {
    position: "absolute",
    top: 0,
    insetInlineEnd: space[3],
    display: "flex",
    transform: "translateY(-50%)",
    pointerEvents: "none",
  },
  or: {
    display: "flex",
    alignItems: "center",
    gap: space[3],
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  line: { flexGrow: 1, flexShrink: 1, flexBasis: 0, alignSelf: "center" },
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: space[4],
    paddingBlock: space[6],
  },
});

/** What this browser kept as "Last used", followed while the page stands. */
const useKeptLastUsed = () =>
  useSyncExternalStore(
    watchLastUsed,
    () => readLastUsed(lastUsedKey),
    noLastUsed
  );

interface Way extends SignInProvider {
  /** What its button says ("Continue with Microsoft"). */
  words: string;
}

interface WaysProps {
  ways: readonly Way[];
  last: string;
  leaving: string | undefined;
  choose: (id: string) => void;
  /** The first way's button, to put focus on. */
  first: RefObject<HTMLButtonElement | null>;
}

/** The ways in, each a button to its provider; the one used last time first, tagged. */
const SignInWays = ({ ways, last, leaving, choose, first }: WaysProps) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.ways)}>
      {ways.map((way, index) => {
        const provider = way.name;
        return (
          <div data-way={way.id} key={way.id} {...stylex.props(styles.way)}>
            <Button
              disabled={leaving !== undefined && leaving !== way.id}
              errorText={t`Did not open`}
              loadingText={t`Opening ${provider}`}
              onClick={() => {
                choose(way.id);
              }}
              ref={index === 0 ? first : undefined}
              size="lg"
              status={leaving === way.id ? "loading" : "idle"}
              successText={t`Opened`}
              // Never a second line: in a box narrower than a phone the
              // words end in an ellipsis.
              truncate
              variant="outline"
            >
              <Icon icon={way.icon} />
              {way.words}
            </Button>
            {way.id === last ? (
              <span {...stylex.props(styles.tag)}>
                <Badge size="sm" variant="success">
                  {t`Last used`}
                </Badge>
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

/** Every prop the sign-in page takes. */
export interface SignInProps {
  /** The providers the organisation has set up, in their order. "Last used" comes first. */
  providers: readonly SignInProvider[];
  /** Where a guest signs in with an emailed code; none where Grasp sends no email. */
  codeHref?: string | undefined;
  /** Why someone is back, said in the banner across the top. */
  notice?: SignInNotice | undefined;
  /** The way being left for: it works, the others are out of use. */
  leaving?: string | undefined;
  /** A way in was chosen, by its key. */
  onChoose: (id: string) => void;
  /** The language, in the top corner. */
  language: ReactNode;
  /** Keep the way chosen as this browser's "Last used"; not staff's, which no company page offers. */
  remember?: boolean;
  /**
   * Drawn again after a sign-in that did not start: focus goes to the first
   * way in, just after the banner saying so, not to the page's body.
   */
  again?: boolean;
}

/** The sign-in page: the title, the ways in on one card, and why someone is back. */
export const SignIn = ({
  providers,
  codeHref,
  notice,
  leaving: leavingGiven,
  onChoose,
  language,
  remember = true,
  again = false,
}: SignInProps) => {
  const { t } = useLingui();
  const titleId = useId();
  const kept = useKeptLastUsed();
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (again) {
      first.current?.focus();
    }
  }, [again]);
  // The way pressed: it says it is opening while the page leaves.
  const [pressed, setPressed] = useState<string>();
  const leaving = pressed ?? leavingGiven;
  // A kept provider that is no longer offered is no "Last used".
  const last = providers.some((provider) => provider.id === kept) ? kept : "";
  const ways: Way[] = providers
    .map((given) => {
      const provider = given.name;
      // Staff's own way says whose it is in every language, not as a name.
      return {
        ...given,
        words:
          given.id === staffProviderId
            ? t`Continue with Grasp staff`
            : t`Continue with ${provider}`,
      };
    })
    .toSorted((a, b) => Number(b.id === last) - Number(a.id === last));
  const choose = (id: string) => {
    if (leaving !== undefined) {
      return;
    }
    setPressed(id);
    if (remember) {
      writeLastUsed(lastUsedKey, id);
    }
    onChoose(id);
  };
  // The page's main landmark (no frame around it gives one), named by its title.
  return (
    <main aria-labelledby={titleId} {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.band)}>
        {notice === undefined ? null : (
          <Alert
            appearance="banner"
            live={notice.plain ? "polite" : "assertive"}
            variant={notice.plain ? "info" : "warning"}
          >
            <AlertDescription>{notice.words}</AlertDescription>
          </Alert>
        )}
      </div>
      <div {...stylex.props(styles.top)}>{language}</div>
      <div {...stylex.props(styles.middle)}>
        <div {...stylex.props(styles.head)}>
          <span {...stylex.props(styles.mark)}>
            <Icon icon={GraspLogo} />
          </span>
          <Heading id={titleId} level={1} size="lg">
            {t`Log in to Grasp`}
          </Heading>
        </div>
        {ways.length === 0 && codeHref === undefined ? null : (
          <Card style={styles.card}>
            <CardContent>
              <div {...stylex.props(styles.ways)}>
                {ways.length === 0 ? null : (
                  <SignInWays
                    choose={choose}
                    first={first}
                    last={last}
                    leaving={leaving}
                    ways={ways}
                  />
                )}
                {codeHref === undefined ? null : (
                  <>
                    {ways.length === 0 ? null : (
                      <div {...stylex.props(styles.or)}>
                        <Separator decorative style={styles.line} />
                        <span>{t`or`}</span>
                        <Separator decorative style={styles.line} />
                      </div>
                    )}
                    <Button asChild size="lg" variant="outline">
                      <a href={codeHref}>
                        <Icon icon={MailIcon} />
                        {t`Invited as a guest? Use a code`}
                      </a>
                    </Button>
                  </>
                )}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
      <div {...stylex.props(styles.foot)}>
        <Link external href={termsUrl}>{t`Terms`}</Link>
        <Link external href={privacyUrl}>{t`Privacy`}</Link>
      </div>
    </main>
  );
};
