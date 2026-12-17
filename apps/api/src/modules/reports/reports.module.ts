/**
 * @file reports.module.ts
 * @module reports
 *
 * Dashboard counters, report summary and Excel export.
 */
import { Module } from '@nestjs/common';
import { DashboardController, ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

/** Reports module. */
@Module({ controllers: [DashboardController, ReportsController], providers: [ReportsService] })
export class ReportsModule {}
