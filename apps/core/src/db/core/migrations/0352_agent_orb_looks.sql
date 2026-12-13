-- Every agent is drawn as the Orb, and an agent's `face` keeps its look as
-- `orb-<palette>` (packages/shared/src/agents.ts). The figures the Orb
-- replaced kept `figure-<shape>-<palette>`, a shape without a hyphen and
-- one of the same nine palettes: each keeps its palette, its shape dropped.
-- The company's first agent's look is fixed, the Orb's own evergreen. Any
-- other face named no colour (a figure's name alone, drawn in a colour
-- taken from the agent's name): it stays as it was, and the agent's page
-- asks for its colours again.
UPDATE `agents`
SET `face` = CASE
  WHEN `id` = 'organization' THEN 'orb-evergreen'
  ELSE 'orb-' || substr(`face`, 8 + instr(substr(`face`, 8), '-'))
END
WHERE `id` = 'organization'
  OR (
    `face` LIKE 'figure-%-%'
    AND substr(`face`, 8 + instr(substr(`face`, 8), '-')) IN (
      'evergreen', 'meadow', 'ember', 'amber', 'ocean', 'moon', 'dusk', 'sage', 'clay'
    )
  );
