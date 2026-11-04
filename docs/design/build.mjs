// Builds the three pages that open with no neighbouring files, from src/. Run from anywhere: node docs/design/build.mjs
// The app's file preview opens a page as a data: URL, so a relative <script src> or <iframe src> would come up empty.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = (name) => readFileSync(resolve(here, 'src', name), 'utf8');

export function build() {
  const shared = source('mock-shared.js');
  const inline = (name) => {
    const html = source(name);
    const tag = '<script src="mock-shared.js"></script>';
    if (!html.includes(tag)) throw new Error(`${name} does not load mock-shared.js`);
    // A replacer function, because the shared code contains $ sequences that String.replace would interpret.
    return html.replace(tag, () => `<script>\n${shared}</script>`);
  };
  const pages = { a: inline('option-a.html'), b: inline('option-b.html') };
  // Escape < so the embedded pages cannot close the script tag that carries them.
  const embedded = JSON.stringify(pages).replace(/</g, '\\u003c');
  const index = source('index.html').replace('/*PAGES*/', () => embedded);
  return { 'option-a.html': pages.a, 'option-b.html': pages.b, 'index.html': index };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, text] of Object.entries(build())) {
    writeFileSync(resolve(here, name), text);
    console.log(`${name}: ${Math.round(text.length / 1024)} KB`);
  }
}
