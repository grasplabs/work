import journal from './meta/_journal.json';
import m0000 from './0000_sync_index.sql';
import m0001 from './0001_sync_index_listing_bounds.sql';
import m0002 from './0002_sync_index_read_lease.sql';
import m0003 from './0003_sync_index_erased_sources.sql';
import m0004 from './0004_sync_index_daily_relist.sql';
import m0005 from './0005_sync_index_part_of.sql';
import m0006 from './0006_sync_index_empty_listing.sql';
import m0007 from './0007_sync_index_listing_cut.sql';

  export default {
    journal,
    migrations: {
      m0000,
m0001,
m0002,
m0003,
m0004,
m0005,
m0006,
m0007
    }
  }
  