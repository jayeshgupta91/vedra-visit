/**
 * @file apps/web/scripts/generate-icons.mjs
 *
 * Generates the placeholder PWA icons (public/icons/*) from an inline SVG with `sharp`
 * (installed for the API's image processing). Run `npm run icons -w @entrygate/web` after
 * changing the artwork or brand colour. The output PNGs are committed, so the normal build
 * does not need sharp.
 *
 * TODO(step-7): per-tenant icons come from branding config (logo upload), not from this script.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const OUT = fileURLToPath(new URL('../public/icons/', import.meta.url));
const BRAND = '#1d4ed8';

/** A "VV" monogram (Vedra Visit) on a brand-coloured tile; `scale` shrinks the glyph for maskable safe zone. */
function svg({ rounded, scale }) {
  const radius = rounded ? 96 : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="${radius}" fill="${BRAND}"/>
  <g transform="translate(256 256) scale(${scale}) translate(-256 -256)" fill="none" stroke="#fff" stroke-width="36" stroke-linecap="round" stroke-linejoin="round">
    <path d="M222 170L312 350L402 170" stroke="#fbbf24"/>
    <path d="M110 170L200 350L290 170"/>
  </g>
</svg>`;
}

await mkdir(OUT, { recursive: true });

/** Writes one PNG of the given pixel size. */
async function png(name, size, opts) {
  const buffer = await sharp(Buffer.from(svg(opts)))
    .resize(size, size)
    .png()
    .toBuffer();
  await writeFile(`${OUT}${name}`, buffer);
  console.log(`wrote ${name} (${size}px)`);
}

await png('icon-192.png', 192, { rounded: true, scale: 1 });
await png('icon-512.png', 512, { rounded: true, scale: 1 });
// Maskable icons are cropped to a circle/squircle by the OS: full-bleed colour, glyph in the
// central 60% "safe zone".
await png('icon-maskable-512.png', 512, { rounded: false, scale: 0.6 });
await png('apple-touch-icon.png', 180, { rounded: false, scale: 0.8 });
await writeFile(`${OUT}icon.svg`, svg({ rounded: true, scale: 1 }));
console.log('wrote icon.svg');
