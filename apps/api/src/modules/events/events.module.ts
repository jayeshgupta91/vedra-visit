/**
 * @file events.module.ts
 * @module events
 *
 * Server-sent events (ADR-032): the global {@link EventsHub} other modules publish to (visits,
 * config) and the ticket + stream routes. Global so publishers need no import.
 */
import { Global, Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { EventsController } from './events.controller.js';
import { EventsHub } from './events-hub.service.js';
import { SseTicketStore } from './sse-tickets.js';

/** SSE hub module. */
@Global()
@Module({
  imports: [UsersModule],
  controllers: [EventsController],
  providers: [EventsHub, { provide: SseTicketStore, useFactory: () => new SseTicketStore() }],
  exports: [EventsHub],
})
export class EventsModule {}
