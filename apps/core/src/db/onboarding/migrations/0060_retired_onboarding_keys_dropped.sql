-- The admin's place keeps only the screens the setup still has: `pulse`
-- left it in #2669 and `listening`, `review` and `open` after #3438. The
-- rest stay finished, in their order. A place that isn't JSON with a list
-- of only screens' names is left as it is, byte for byte: a `null` or
-- `true` in it is neither dropped nor turned into `1`. Each JSON function
-- reads a column only through `CASE WHEN json_valid(...)`, so none reads
-- malformed JSON whatever order SQLite checks the conditions in.
UPDATE `onboarding` SET `place` = json_set(`place`, '$.done', json((SELECT json_group_array(`value` ORDER BY `key`) FROM json_each(CASE WHEN json_valid(`onboarding`.`place`) THEN `onboarding`.`place` END, '$.done') WHERE `value` NOT IN ('pulse', 'listening', 'review', 'open')))) WHERE `place` IS NOT NULL AND json_valid(`place`) AND json_type(CASE WHEN json_valid(`place`) THEN `place` END, '$.done') = 'array' AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(`onboarding`.`place`) THEN `onboarding`.`place` END, '$.done') WHERE `type` <> 'text') AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(`onboarding`.`place`) THEN `onboarding`.`place` END, '$.done') WHERE `value` IN ('pulse', 'listening', 'review', 'open'));--> statement-breakpoint
-- Choices kept while the setup still asked about Pulse lose its answer.
UPDATE `onboarding` SET `choices` = json_remove(`choices`, '$.pulse') WHERE `choices` IS NOT NULL AND json_valid(`choices`) AND json_type(CASE WHEN json_valid(`choices`) THEN `choices` END) = 'object' AND json_type(CASE WHEN json_valid(`choices`) THEN `choices` END, '$.pulse') IS NOT NULL;
