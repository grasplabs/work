-- A flow kept before it said how the company's Grasp opens opens as it
-- did then: once its admin finishes the last screen.
UPDATE `onboarding` SET `flow` = json_set(`flow`, '$.opens', 'finished') WHERE `flow` IS NOT NULL AND json_valid(`flow`) AND json_type(`flow`, '$.opens') IS NULL;
