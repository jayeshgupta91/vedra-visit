/**
 * @file apps/web/scripts/generate-icons.mjs
 *
 * Generates the PWA icons and favicon (public/icons/*) from an inline SVG with `sharp`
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
/** Navy tile of the Vedra Tech app icon (brand kit `vedra-app-icon.svg`). */
const TILE = '#0c1322';

/**
 * The Vedra Tech mark (double "V", cyan-to-blue gradient) on a navy tile, the same artwork as the
 * brand kit's app icon, so the installed app and browser tab carry the company brand.
 * `scale` shrinks the mark for the maskable safe zone.
 */
function svg({ rounded, scale }) {
  const radius = rounded ? 112 : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="52" y1="96" x2="460" y2="384"><stop offset="0" stop-color="#22d8ff"/><stop offset="0.5" stop-color="#0ea5e9"/><stop offset="1" stop-color="#2563eb"/></linearGradient></defs>
  <rect width="512" height="512" rx="${radius}" fill="${TILE}"/>
  <g transform="translate(256 256) scale(${0.76 * scale}) translate(-256 -240)" fill="none" stroke="url(#g)" stroke-linejoin="round">
    <path d="M52 96 L256 384 L460 96" stroke-width="64"/>
    <path d="M168 96 L256 232 L344 96" stroke-width="44"/>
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
await png('icon-maskable-512.png', 512, { rounded: false, scale: 0.75 });
await png('apple-touch-icon.png', 180, { rounded: false, scale: 0.8 });
await writeFile(`${OUT}icon.svg`, svg({ rounded: true, scale: 1 }));
console.log('wrote icon.svg');
