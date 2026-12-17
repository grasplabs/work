import { Button } from "@grasp-os/ui/components/button";
import { ButtonGroup } from "@grasp-os/ui/components/button-group";

import {
  showWelcome,
  useWelcomeDirection,
  welcomeDirections,
} from "./welcome-direction.ts";

/**
 * A press between the welcome's directions, beside the jump menu on a local
 * stack (dev-jump.tsx): a number each, and the name of the one shown. In a
 * developer's English, not in the catalogs, as that menu's words are.
 */
export const WelcomeSwitch = () => {
  const shown = useWelcomeDirection();
  return (
    <ButtonGroup aria-label="Welcome direction (local only)">
      {welcomeDirections.map(({ id, name }) => (
        <Button
          aria-label={`${id} ${name}`}
          aria-pressed={shown === id}
          key={id}
          onClick={() => {
            showWelcome(id);
          }}
          size="xs"
          tooltip={shown === id ? false : name}
          variant="ghost"
        >
          {shown === id ? `${id} ${name}` : id}
        </Button>
      ))}
    </ButtonGroup>
  );
};
