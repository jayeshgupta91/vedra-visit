/**
 * @file prisma/seed-photos.ts
 * @module api/prisma
 *
 * Demo-track seed photos (docs/DEMO_PLAN.md scene 5 and 6), called by seed-visits.ts. Gives the
 * repeat visitor Rahul Sharma and the three "inside now" visitors a stored photo, so the
 * "we already have his photo" card and the photo thumbnails in lists work on a fresh database
 * (the e2e demo-story scene 5 depends on it).
 *
 * The images are neutral avatars, not pictures of people: a coloured square with the person's
 * initials, rendered from SVG by sharp into a 640 × 640 JPEG at quality 70 with no metadata
 * (the same format files/image.ts stores for a real upload).
 *
 * Each photo is stored exactly like a real `VISITOR_PHOTO` upload: bytes under
 * `UPLOAD_DIR/<tenantId>/<yyyy>/<mm>/<fileId>.jpg`, a `files` row with mime, size and SHA-256,
 * and `visitors.photo_file_id` (+ `visits.photo_file_id` of that person's seeded visits).
 *
 * IDEMPOTENT: the file id is a UUID v5 of tenant + mobile. A re-run reuses the row and its path
 * and only rewrites the bytes when the file is missing on disk. A visitor who got a real photo
 * at runtime (e.g. during a rehearsal) keeps it.
 *
 * UPLOAD_DIR: read from the environment like the API does (root .env, loaded by
 * prisma.config.ts). A relative value is resolved against apps/api, the working directory of
 * the API process (`npm start -w @entrygate/api`) and of this seed.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { v5 as uuidv5 } from 'uuid';
import type { PrismaClient } from '../src/generated/prisma/client.js';

/** Same namespace as seed-visits.ts (any fixed UUID; never change it). */
const SEED_NAMESPACE = '6f1c2b0e-5d3a-4c8e-9b7a-2e4f6a8c0d12';
/** Stored photo size and quality (files/image.ts PHOTO_MAX_PX / PHOTO_QUALITY). */
const PHOTO_PX = 640;
const PHOTO_QUALITY = 70;
/** Calm, high-contrast backgrounds for white initials (WCAG AA for large text). */
const COLOURS = ['#3f6e8c', '#6b5b95', '#2e7d5b', '#8c5a3f', '#4a5a8c'] as const;

/** A person who gets a seeded photo. */
export interface SeedPhotoPerson {
  visitorId: string;
  mobile: string;
  fullName: string;
  /** Seeded visits of the person that should show the photo too. */
  visitIds: readonly string[];
}

/** @returns Up to two upper-case initials of a name, e.g. `Rahul Sharma` → `RS`. */
function initials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts.at(-1)] : [parts[0]];
  return letters
    .map((p) => (p ?? '').charAt(0).toUpperCase())
    .join('')
    .replace(/[^A-Z]/g, '');
}

/**
 * Renders the avatar JPEG of a person.
 *
 * @param fullName - Name for the initials.
 * @param colour   - Background colour.
 * @returns JPEG bytes without metadata (sharp drops EXIF unless asked to keep it).
 */
export async function renderAvatar(fullName: string, colour: string): Promise<Buffer> {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${PHOTO_PX}" height="${PHOTO_PX}">` +
    `<rect width="${PHOTO_PX}" height="${PHOTO_PX}" fill="${colour}"/>` +
    `<text x="50%" y="50%" dy=".35em" text-anchor="middle" fill="#ffffff" ` +
    `font-family="Arial, Helvetica, sans-serif" font-size="260" font-weight="600">` +
    `${initials(fullName)}</text></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: PHOTO_QUALITY, mozjpeg: true }).toBuffer();
}

/** @returns The absolute upload root, as the API resolves it. */
function uploadRoot(): string {
  const dir = process.env.UPLOAD_DIR ?? './var/uploads';
  return path.resolve(import.meta.dirname, '..', dir);
}

/**
 * Stores (or reuses) a photo for each person and links it to the visitor and their visits.
 *
 * @param prisma   - Owner client of the seed.
 * @param tenantId - Demo tenant.
 * @param people   - Visitors to give a photo.
 * @returns How many visitors now show a seeded photo.
 */
export async function seedVisitorPhotos(
  prisma: PrismaClient,
  tenantId: string,
  people: readonly SeedPhotoPerson[],
): Promise<number> {
  const root = uploadRoot();
  let linked = 0;
  for (const [i, person] of people.entries()) {
    const fileId = uuidv5(`${tenantId}:photo:${person.mobile}`, SEED_NAMESPACE);
    const visitor = await prisma.visitor.findUnique({
      where: { id: person.visitorId },
      select: { photoFileId: true, photoFile: { select: { purgedAt: true } } },
    });
    // A real photo taken at runtime wins over the seeded avatar.
    if (visitor?.photoFileId && visitor.photoFileId !== fileId && !visitor.photoFile?.purgedAt) {
      continue;
    }

    const existing = await prisma.storedFile.findUnique({ where: { id: fileId } });
    const now = new Date();
    const relative =
      existing?.path ??
      path.posix.join(
        tenantId,
        String(now.getUTCFullYear()),
        String(now.getUTCMonth() + 1).padStart(2, '0'),
        `${fileId}.jpg`,
      );
    const absolute = path.join(root, relative);
    if (!existing || existing.purgedAt || !existsSync(absolute)) {
      const jpeg = await renderAvatar(person.fullName, COLOURS[i % COLOURS.length] as string);
      await mkdir(path.dirname(absolute), { recursive: true });
      await writeFile(absolute, jpeg);
      const meta = {
        kind: 'VISITOR_PHOTO',
        path: relative,
        mime: 'image/jpeg',
        sizeBytes: jpeg.length,
        sha256: createHash('sha256').update(jpeg).digest('hex'),
        purgedAt: null,
      };
      await prisma.storedFile.upsert({
        where: { id: fileId },
        update: meta,
        create: { id: fileId, tenantId, createdBy: null, ...meta },
      });
    }

    await prisma.visitor.update({ where: { id: person.visitorId }, data: { photoFileId: fileId } });
    if (person.visitIds.length > 0) {
      await prisma.visit.updateMany({
        where: { tenantId, id: { in: [...person.visitIds] } },
        data: { photoFileId: fileId },
      });
    }
    linked++;
  }
  return linked;
}
