import { fileURLToPath } from 'node:url';

const entry = import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');

function directory(name: string): string {
  // PDF.js's Node binary data factory reads filesystem paths, not file URLs.
  return fileURLToPath(new URL(`../../${name}/`, entry)).replace(/[\\/]$/u, '') + '/';
}

export const pdfAssets = {
  cMapUrl: directory('cmaps'),
  cMapPacked: true,
  standardFontDataUrl: directory('standard_fonts'),
  wasmUrl: directory('wasm'),
  disableFontFace: true,
};
