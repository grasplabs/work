-- A SharePoint host's token for a shared connection's places: nothing has
-- asked for, read or written one since a shared connection's audience
-- reads its picked places (#2498, GRA-2207, 26.11.684).
-- contract: drop table connection_tenant_tokens: release 26.11.684 removed the last use
DROP TABLE `connection_tenant_tokens`;