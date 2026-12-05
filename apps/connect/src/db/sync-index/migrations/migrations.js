import journal from './meta/_journal.json';
import m0000 from './0000_sync_index.sql';
import m0001 from './0001_sync_index_listing_bounds.sql';

  export default {
    journal,
    migrations: {
      m0000,
m0001
    }
  }
  