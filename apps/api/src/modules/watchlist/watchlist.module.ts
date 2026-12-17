/**
 * @file watchlist.module.ts
 * @module watchlist
 *
 * Watchlist management for the security supervisor (ADR-026, permission `watchlist.manage`).
 * The gate-side matching stays in VisitorsModule (VisitorsService.watchlistMatch), which reads
 * the same `watchlist` rows; this module only writes them.
 */
import { Module } from '@nestjs/common';
import { WatchlistController } from './watchlist.controller.js';
import { WatchlistService } from './watchlist.service.js';

/** Watchlist CRUD. */
@Module({
  controllers: [WatchlistController],
  providers: [WatchlistService],
})
export class WatchlistModule {}
