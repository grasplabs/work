-- Each person's link code made a link's secret, which alone opened their
-- interview on a staging test company. Every interview opens for the
-- signed-in account now, so nothing makes or reads one any more.
DROP TABLE `link_codes`;