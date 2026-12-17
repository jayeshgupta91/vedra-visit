/**
 * @file health.controller.spec.ts
 * @module health
 *
 * Tests the health probe through a real Nest testing module (proving that DI, and therefore
 * decorator metadata, works under Vitest) with the database client stubbed: 200/ok when
 * `SELECT 1` succeeds, 503/error when it fails.
 */
import { Test } from '@nestjs/testing';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

async function createController(queryRaw: () => Promise<unknown>): Promise<HealthController> {
  const moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [HealthService, { provide: PrismaService, useValue: { $queryRaw: queryRaw } }],
  }).compile();
  return moduleRef.get(HealthController);
}

function fakeResponse(): Response & { status: ReturnType<typeof vi.fn> } {
  const res = { status: vi.fn() };
  res.status.mockReturnValue(res);
  return res as unknown as Response & { status: ReturnType<typeof vi.fn> };
}

describe('HealthController', () => {
  it('reports ok when the database answers', async () => {
    const controller = await createController(() => Promise.resolve([{ '?column?': 1 }]));
    const res = fakeResponse();
    await expect(controller.get(res)).resolves.toEqual({ status: 'ok', db: 'ok' });
    expect(res.status).not.toHaveBeenCalled();
  });

  it('reports error with HTTP 503 when the database fails', async () => {
    const controller = await createController(() =>
      Promise.reject(new Error('connection refused')),
    );
    const res = fakeResponse();
    await expect(controller.get(res)).resolves.toEqual({ status: 'error', db: 'error' });
    expect(res.status).toHaveBeenCalledWith(503);
  });
});
