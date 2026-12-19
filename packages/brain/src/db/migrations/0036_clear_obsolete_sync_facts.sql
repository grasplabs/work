UPDATE `current_versions`
SET `about` = NULL, `about_kind` = NULL, `about_at` = NULL
WHERE `about_kind` IN ('mail', 'event');
