import { isAdmin } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { NotLoadedState } from "../frame/page-states.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { InstructionFileEditor } from "../settings/instruction-file.tsx";
import {
  SettingsError,
  SettingsGroup,
  SettingsStack,
} from "../settings/section.tsx";

// Settings → Instructions: what every chat starts with (core's
// instruction-files.ts). Everyone writes their own, which only their own
// chats have; an admin also writes the company's instructions and its
// lasting facts, which every chat has. Core refuses anyone else.

const companyInstructions = { scope: "company", name: "instructions" } as const;
const companyFacts = { scope: "company", name: "facts" } as const;

const Instructions = () => {
  const { t } = useLingui();
  const { own, company } = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  return (
    <>
      <SettingsGroup
        description={t`What your own chats with Grasp start with. Only you read them.`}
        title={t`Your instructions`}
      >
        {own.state === "ready" ? (
          <InstructionFileEditor
            file={{ scope: "person", personId: identity.userId }}
            label={t`Your instructions`}
            labelHidden
            saved={own.data}
          />
        ) : (
          <NotLoadedState heading="h3" page={own} />
        )}
      </SettingsGroup>
      {company === undefined ? null : (
        <SettingsGroup
          description={t`What every chat in the company starts with. Only admins change them.`}
          title={t`Company instructions`}
        >
          {company.state === "ready" ? (
            <SettingsStack>
              <InstructionFileEditor
                file={companyInstructions}
                label={t`Company instructions`}
                labelHidden
                saved={company.data.instructions}
              />
              <InstructionFileEditor
                file={companyFacts}
                label={t`Lasting facts`}
                saved={company.data.facts}
              />
            </SettingsStack>
          ) : (
            <NotLoadedState heading="h3" page={company} />
          )}
        </SettingsGroup>
      )}
    </>
  );
};

const InstructionsPending = () => (
  <PageSkeletonSettings help={false} sections={[1, 2]} />
);

export const Route = createFileRoute("/_shell/settings/instructions")({
  pendingComponent: InstructionsPending,
  errorComponent: SettingsError,
  component: Instructions,
  loader: async ({ context: { core, identity }, preload }) => {
    // The company's are for admins only: nobody else is asked.
    const [own, company] = await Promise.all([
      loadFromCore(
        core,
        async (session) =>
          await session.instructions.read({
            scope: "person",
            personId: identity.userId,
          }),
        undefined,
        preload
      ),
      isAdmin(identity.role)
        ? loadFromCore(
            core,
            async (session) => {
              const [instructions, facts] = await Promise.all([
                session.instructions.read(companyInstructions),
                session.instructions.read(companyFacts),
              ]);
              return { instructions, facts };
            },
            undefined,
            preload
          )
        : undefined,
    ]);
    return { own, company };
  },
});
