/**
 * @file prisma.module.ts
 * @module common/prisma
 *
 * Global module exporting the one PrismaService instance (so all feature modules share a
 * single connection pool) and the TenantPrismaService wrapper built on it.
 */
import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service.js';
import { TenantPrismaService } from './tenant-prisma.service.js';

/** Provides {@link PrismaService} and {@link TenantPrismaService} application-wide. */
@Global()
@Module({
  providers: [PrismaService, TenantPrismaService],
  exports: [PrismaService, TenantPrismaService],
})
export class PrismaModule {}
