-- The admin's place keeps only the screens the setup still has: `pulse`
-- left it in #2669 and `listening`, `review` and `open` after #3438. The
-- rest stay finished, in their order. A place that isn't JSON with a list
-- of what was finished is left as it is.
UPDATE `onboarding` SET `place` = json_set(`place`, '$.done', json((SELECT json_group_array(`value` ORDER BY `key`) FROM json_each(`onboarding`.`place`, '$.done') WHERE `value` NOT IN ('pulse', 'listening', 'review', 'open')))) WHERE `place` IS NOT NULL AND json_valid(`place`) AND json_type(`place`, '$.done') = 'array' AND EXISTS (SELECT 1 FROM json_each(`onboarding`.`place`, '$.done') WHERE `value` IN ('pulse', 'listening', 'review', 'open'));--> statement-breakpoint
-- Choices kept while the setup still asked about Pulse lose its answer.
UPDATE `onboarding` SET `choices` = json_remove(`choices`, '$.pulse') WHERE `choices` IS NOT NULL AND json_valid(`choices`) AND json_type(`choices`) = 'object' AND json_type(`choices`, '$.pulse') IS NOT NULL;
