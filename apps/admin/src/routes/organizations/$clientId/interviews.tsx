import { TabsLink, TabsNav } from "@grasp-os/ui/components/tabs";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  Link,
  Outlet,
  useMatchRoute,
} from "@tanstack/react-router";

/**
 * The interviews from every side, as the prototype's tabs have them
 * (grasplabs/prototype `components/admin/org-interviews.tsx`), each tab a
 * page of its own under this one: where every team stands, with each
 * team whole behind its name (interviews/index.tsx), everyone by name with
 * their interview's numbers (people.tsx), and Stephen, how he did
 * (stephen.tsx) and how he is set up (setup.tsx). Stephen is part of the
 * interviews: how people rate him and whether they finish is part of how
 * the interviews go.
 */
const styles = stylex.create({
  // Room under the tabs before what each holds.
  page: { display: "flex", flexDirection: "column", gap: space["6"] },
});

const interviewTabs = [
  { to: "/organizations/$clientId/interviews", words: "Teams" },
  { to: "/organizations/$clientId/interviews/people", words: "People" },
  { to: "/organizations/$clientId/interviews/stephen", words: "Stephen" },
  { to: "/organizations/$clientId/interviews/setup", words: "Stephen’s setup" },
] as const;

const Interviews = () => {
  const { clientId } = Route.useParams();
  const matchRoute = useMatchRoute();
  return (
    <div {...stylex.props(styles.page)}>
      <TabsNav aria-label="Interviews" variant="line">
        {interviewTabs.map(({ to, words }) => (
          <TabsLink asChild current={matchRoute({ to }) !== false} key={to}>
            <Link
              activeOptions={{
                exact: to === "/organizations/$clientId/interviews",
              }}
              params={{ clientId }}
              to={to}
            >
              {words}
            </Link>
          </TabsLink>
        ))}
      </TabsNav>
      <Outlet />
    </div>
  );
};

/** An organization's Interviews, its tabs as the pages under it. */
export const Route = createFileRoute("/organizations/$clientId/interviews")({
  component: Interviews,
});
