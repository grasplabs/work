-- Every agent is drawn as the Orb, and an agent's `face` keeps its look as
-- `orb-<palette>` (packages/shared/src/agents.ts); after this, every row
-- holds one. The figures the Orb replaced kept `figure-<shape>-<palette>`,
-- a shape without a hyphen and one of the same nine palettes: each keeps
-- its palette, its shape dropped. The company's first agent is given the
-- Orb's own evergreen, as Grasp ships it. Any other face never named a colour (a
-- figure's name alone, drawn in a colour taken from the agent's name): it
-- is given one of the palettes a new agent can be given (neither evergreen
-- nor moon) from the last two characters of its ID, so they spread over
-- the colours and each keeps its own.
UPDATE `agents`
SET `face` = CASE
  WHEN `id` = 'organization' THEN 'orb-evergreen'
  WHEN `face` LIKE 'figure-%-%'
    AND substr(`face`, 8 + instr(substr(`face`, 8), '-')) IN (
      'evergreen', 'meadow', 'ember', 'amber', 'ocean', 'moon', 'dusk', 'sage', 'clay'
    )
    THEN 'orb-' || substr(`face`, 8 + instr(substr(`face`, 8), '-'))
  ELSE 'orb-' || CASE (
      coalesce(unicode(substr(`id`, -1)), 0) + coalesce(unicode(substr(`id`, -2, 1)), 0)
    ) % 7
    WHEN 0 THEN 'meadow'
    WHEN 1 THEN 'ember'
    WHEN 2 THEN 'amber'
    WHEN 3 THEN 'ocean'
    WHEN 4 THEN 'dusk'
    WHEN 5 THEN 'sage'
    ELSE 'clay'
  END
END
WHERE `id` = 'organization'
  OR coalesce(`face`, '') NOT IN (
    'orb-evergreen', 'orb-meadow', 'orb-ember', 'orb-amber', 'orb-ocean',
    'orb-moon', 'orb-dusk', 'orb-sage', 'orb-clay'
  );
