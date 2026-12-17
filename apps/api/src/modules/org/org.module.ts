/**
 * @file org.module.ts
 * @module org
 *
 * Organisation lookups (hosts, gates) for the gate screens.
 */
import { Module } from '@nestjs/common';
import { OrgController } from './org.controller.js';
import { OrgService } from './org.service.js';

/** Org lookups module. */
@Module({ controllers: [OrgController], providers: [OrgService] })
export class OrgModule {}
