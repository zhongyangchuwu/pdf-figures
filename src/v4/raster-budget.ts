import type * as Jpeg from 'jpeg-skryba';
import type * as Pdf from 'pdf-lib';
import type { PDFContext, PDFDict, PDFObject, PDFRawStream, PDFRef } from 'pdf-lib';
import { compressImage, downsampleFlate, type AlphaSamples, type ImageSize } from './raster-image.js';
import { INPUT_SIZE } from './preprocess.js';

type PdfLib = typeof Pdf;
const oversizedPixels = 7_000_000;
// A soft mask needs separate color, alpha, compositing and canvas buffers.
// Budget those images against the detector's resolution, not file size.
const targetEdge = 2 * INPUT_SIZE;
const maskedPixels = targetEdge * INPUT_SIZE;
const maxStageBytes = 48 * 1024 * 1024;
const maxSourceSamples = 1_000_000_000;
const text = new TextDecoder('latin1');
const encode = new TextEncoder();

const white = (b: number) => b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32;
const digit = (b: number) => b >= 48 && b <= 57;

function matches(bytes: Uint8Array, offset: number, value: string) {
  for (let i = 0; i < value.length; i++) if (bytes[offset + i] !== value.charCodeAt(i)) return false;
  return true;
}

/** An image stream dictionary is not compressed inside an object stream. Avoid loading the parser for ordinary PDFs. */
function mayHaveOversizedImage(bytes: Uint8Array) {
  for (let i = bytes.indexOf(47); i >= 0; i = bytes.indexOf(47, i + 1)) {
    const key = bytes[i + 1] === 87 ? 'Width' : bytes[i + 1] === 72 ? 'Height' : '';
    if (!key) continue;
    let at = i + 2;
    if (!white(bytes[at])) {
      if (!matches(bytes, i + 1, key)) continue;
      at = i + 1 + key.length;
    }
    while (white(bytes[at])) at++;
    if (bytes[at] === 43) at++;
    let size = 0;
    while (digit(bytes[at])) size = size * 10 + bytes[at++] - 48;
    if (size > targetEdge) return true;
    // An indirect dimension is resolved by the parser, not the hint.
    if (size > 0 && white(bytes[at])) {
      while (white(bytes[at])) at++;
      if (digit(bytes[at])) return true;
    }
  }
  return false;
}

interface CrossRef {
  readonly offset: number;
  readonly active: ReadonlyMap<PDFRef, number>;
  readonly trailer: PDFDict;
  readonly size: number;
}

/** Parse one verified indirect object with pdf-lib rather than copying every stream in the document. */
function objectAt(source: Uint8Array, lib: PdfLib, context: PDFContext, offset: number, ref?: PDFRef) {
  const header = /^(\d+)\s+(\d+)\s+obj\b\s*/u.exec(text.decode(source.subarray(offset, offset + 64)));
  if (!header || (ref && (Number(header[1]) !== ref.objectNumber || Number(header[2]) !== ref.generationNumber))) return;
  return lib.PDFObjectParser.forBytes(source.subarray(offset + header[0].length), context).parseObject();
}

function crossRef(source: Uint8Array, lib: PdfLib, context: PDFContext): CrossRef | undefined {
  if (!matches(source, 0, '%PDF-')) return;
  const tail = text.decode(source.subarray(Math.max(0, source.length - 1024)));
  const end = /\bstartxref\s+([0-9]+)\s+%%EOF\s*$/u.exec(tail);
  if (!end) return;
  const offset = Number(end[1]);
  if (!Number.isSafeInteger(offset) || offset <= 0 || offset >= source.length) return;
  const active = new Map<PDFRef, number>();
  let trailer: PDFDict;
  if (matches(source, offset, 'xref')) {
    if (source.length - offset > 4_000_000) return;
    const body = text.decode(source.subarray(offset + 4));
    const section = /\s*(\d+)\s+(\d+)\s*\r?\n/uy;
    const entry = /(\d{10}) (\d{5}) ([nf])(?: \r?\n|\r\n|\r)/uy;
    let cursor = 0;
    let sectionEnd = 0;
    for (;;) {
      section.lastIndex = cursor;
      const header = section.exec(body);
      if (!header) break;
      entry.lastIndex = section.lastIndex;
      let number = Number(header[1]);
      const count = Number(header[2]);
      if (!Number.isSafeInteger(number) || number < sectionEnd || count < 1 ||
          count > body.length / 20 || number + count > 8_388_607) return;
      sectionEnd = number + count;
      for (let i = 0; i < count; i++, number++) {
        const item = entry.exec(body);
        if (!item) return;
        const position = Number(item[1]);
        if (item[3] === 'n' && position > 0 && position < source.length) {
          active.set(lib.PDFRef.of(number, Number(item[2])), position);
        }
      }
      cursor = entry.lastIndex;
    }
    const keyword = /\s*trailer\s*/uy;
    keyword.lastIndex = cursor;
    if (!keyword.exec(body)) return;
    const parsed = lib.PDFObjectParser.forBytes(source.subarray(offset + 4 + keyword.lastIndex), context).parseObject();
    if (!(parsed instanceof lib.PDFDict)) return;
    trailer = parsed;
  } else {
    if (source.length - offset > 4_000_000) return;
    const stream = objectAt(source, lib, context, offset);
    if (!(stream instanceof lib.PDFRawStream) || stream.getContentsSize() > 128 * 1024 ||
        stream.dict.get(lib.PDFName.of('Type')) !== lib.PDFName.of('XRef') ||
        stream.dict.has(lib.PDFName.of('Prev')) || stream.dict.has(lib.PDFName.of('Encrypt'))) return;
    trailer = stream.dict;
    const size = trailer.get(lib.PDFName.of('Size'));
    const index = trailer.get(lib.PDFName.of('Index'));
    const widths = trailer.get(lib.PDFName.of('W'));
    if (!(size instanceof lib.PDFNumber) || !Number.isSafeInteger(size.asNumber()) || size.asNumber() < 1 ||
        size.asNumber() > 200_000 || !(widths instanceof lib.PDFArray) || widths.size() !== 3 ||
        (index !== undefined && (!(index instanceof lib.PDFArray) || index.size() % 2 !== 0))) return;
    for (let i = 0; i < widths.size(); i++) {
      const width = widths.get(i);
      if (!(width instanceof lib.PDFNumber) || ![0, 1, 2, 3, 4].includes(width.asNumber())) return;
    }
    if (index instanceof lib.PDFArray) {
      let finish = 0;
      for (let i = 0; i < index.size(); i += 2) {
        const start = index.get(i), count = index.get(i + 1);
        if (!(start instanceof lib.PDFNumber) || !(count instanceof lib.PDFNumber) ||
            !Number.isSafeInteger(start.asNumber()) || !Number.isSafeInteger(count.asNumber()) ||
            start.asNumber() < finish || count.asNumber() < 1) return;
        finish = start.asNumber() + count.asNumber();
        if (finish > size.asNumber()) return;
      }
    }
    for (const item of lib.PDFXRefStreamParser.forStream(stream).parseIntoContext()) {
      if (!item.deleted && !item.inObjectStream && item.ref.generationNumber >= 0 && item.ref.generationNumber <= 65_535 &&
          item.offset > 0 && item.offset < source.length) {
        active.set(item.ref, item.offset);
      }
    }
  }
  // Do not guess which version of an object is active in encrypted, hybrid or already updated PDFs.
  if (trailer.has(lib.PDFName.of('Encrypt')) || trailer.has(lib.PDFName.of('Prev')) ||
      trailer.has(lib.PDFName.of('XRefStm')) || !(trailer.get(lib.PDFName.of('Root')) instanceof lib.PDFRef)) return;
  const size = trailer.get(lib.PDFName.of('Size'));
  if (!(size instanceof lib.PDFNumber) || !Number.isSafeInteger(size.asNumber()) ||
      size.asNumber() < 1 || size.asNumber() > 8_388_607) return;
  for (const ref of active.keys()) if (ref.objectNumber >= size.asNumber()) return;
  return { offset, trailer, size: size.asNumber(), active };
}

function imageReader(lib: PdfLib, resolve: (object: PDFObject | undefined) => PDFObject | undefined) {
  const { PDFName, PDFArray, PDFDict, PDFNumber, PDFRawStream } = lib;
  const name = PDFName.of;
  const get = (dict: PDFDict, key: string, alias?: string) => resolve(dict.get(name(key)) ?? (alias ? dict.get(name(alias)) : undefined));
  function number(value: PDFObject | undefined, fallback: number) {
    return value === undefined ? fallback : value instanceof PDFNumber ? value.asNumber() : NaN;
  }
  function only(value: PDFObject | undefined) {
    return value instanceof PDFArray && value.size() === 1 ? resolve(value.get(0)) : value;
  }
  function channels(space: PDFObject | undefined) {
    if (space === name('DeviceGray') || space === name('G')) return 1;
    if (space === name('DeviceRGB') || space === name('RGB')) return 3;
    if (space === name('DeviceCMYK') || space === name('CMYK')) return 4;
    if (space instanceof PDFArray) {
      const kind = resolve(space.get(0));
      if (kind === name('CalGray')) return 1;
      if (kind === name('CalRGB') || kind === name('Lab')) return 3;
      if (kind === name('ICCBased')) {
        const profile = resolve(space.get(1));
        if (profile instanceof PDFRawStream) return number(get(profile.dict, 'N'), 0);
      }
    }
    return 0;
  }
  function image(stream: PDFRawStream) {
    const { dict } = stream;
    if (get(dict, 'Subtype') !== name('Image') || number(get(dict, 'BitsPerComponent', 'BPC'), 0) !== 8 ||
        get(dict, 'ImageMask', 'IM') === lib.PDFBool.True || get(dict, 'Mask') !== undefined ||
        number(get(dict, 'SMaskInData'), 0) !== 0 || get(dict, 'F') !== undefined) return;
    const width = number(get(dict, 'Width', 'W'), 0), height = number(get(dict, 'Height', 'H'), 0);
    const count = channels(get(dict, 'ColorSpace', 'CS'));
    if (!Number.isInteger(width) || width < 1 || width > 65535 ||
        !Number.isInteger(height) || height < 1 || height > 65535 || ![1, 3, 4].includes(count)) return;
    const filter = only(get(dict, 'Filter'));
    const isJpeg = filter === name('DCTDecode') || filter === name('DCT');
    if (!isJpeg && filter !== name('FlateDecode') && filter !== name('Fl')) return;
    const rawParams = only(get(dict, 'DecodeParms', 'DP'));
    const params = rawParams === lib.PDFNull ? undefined : rawParams;
    if (params !== undefined && !(params instanceof PDFDict)) return;
    let predictor = 1, colorTransform: boolean | undefined;
    if (params) {
      if (isJpeg) {
        const transform = number(get(params, 'ColorTransform'), -1);
        if (transform !== -1 && transform !== 0 && transform !== 1) return;
        if (transform !== -1) colorTransform = transform === 1;
      } else {
        predictor = number(get(params, 'Predictor'), 1);
        if (![1, 2, 10, 11, 12, 13, 14, 15].includes(predictor)) return;
        if (predictor !== 1 && (number(get(params, 'Columns'), 1) !== width ||
            number(get(params, 'Colors'), 1) !== count || number(get(params, 'BitsPerComponent'), 8) !== 8)) return;
      }
    }
    const bytes = stream.getContents() as Uint8Array<ArrayBuffer>;
    return { width, height, channels: count, bytes, predictor, isJpeg, colorTransform };
  }
  function mask(dict: PDFDict): (AlphaSamples & { stream: PDFRawStream }) | null | undefined {
    const stream = get(dict, 'SMask');
    if (stream === undefined || stream === name('None')) return null;
    if (!(stream instanceof PDFRawStream) || get(stream.dict, 'Matte') !== undefined ||
        get(stream.dict, 'ColorSpace', 'CS') !== name('DeviceGray') || get(stream.dict, 'SMask') !== undefined) return;
    const samples = image(stream);
    if (!samples || samples.isJpeg) return;
    const decode = get(stream.dict, 'Decode', 'D');
    if (decode === undefined) return { stream, image: samples, inverted: false };
    if (!(decode instanceof PDFArray) || decode.size() !== 2) return;
    const a = number(resolve(decode.get(0)), NaN), b = number(resolve(decode.get(1)), NaN);
    if ((a !== 0 || b !== 1) && (a !== 1 || b !== 0)) return;
    return { stream, image: samples, inverted: a === 1 };
  }
  return { image, mask };
}

function resizedStream(lib: PdfLib, base: PDFRawStream, size: ImageSize, data: Uint8Array) {
  const dict = base.dict.clone();
  for (const key of ['W', 'H', 'F', 'DP', 'DecodeParms']) dict.delete(lib.PDFName.of(key));
  dict.set(lib.PDFName.of('Width'), lib.PDFNumber.of(size.width));
  dict.set(lib.PDFName.of('Height'), lib.PDFNumber.of(size.height));
  dict.set(lib.PDFName.of('Filter'), lib.PDFName.of('FlateDecode'));
  return lib.PDFRawStream.of(dict, data);
}

function appendImages(
  source: Uint8Array, lib: PdfLib, xref: CrossRef, objects: readonly [PDFRef, PDFRawStream][],
) {
  let offset = source.length + 1;
  let table = 'xref\n';
  const heads: Uint8Array[] = [];
  const endObject = encode.encode('\nendobj\n');
  for (const [ref, stream] of objects) {
    const head = encode.encode(`${ref.objectNumber} ${ref.generationNumber} obj\n`);
    heads.push(head);
    table += `${ref.objectNumber} 1\n${String(offset).padStart(10, '0')} ${String(ref.generationNumber).padStart(5, '0')} n \n`;
    offset += head.length + stream.sizeInBytes() + endObject.length;
  }
  if (offset > 9_999_999_999) return source;
  const trailer = lib.PDFDict.withContext(xref.trailer.context);
  for (const key of ['Root', 'Info', 'ID']) {
    const name = lib.PDFName.of(key);
    const value = xref.trailer.get(name);
    if (value) trailer.set(name, value);
  }
  trailer.set(lib.PDFName.of('Prev'), lib.PDFNumber.of(xref.offset));
  trailer.set(lib.PDFName.of('Size'), lib.PDFNumber.of(Math.max(xref.size, objects.at(-1)![0].objectNumber + 1)));
  const tail = encode.encode(`${table}trailer\n${trailer.toString()}\nstartxref\n${offset}\n%%EOF\n`);
  const data = new Uint8Array(offset + tail.length);
  data.set(source);
  data[source.length] = 10;
  let cursor = source.length + 1;
  for (let i = 0; i < objects.length; i++) {
    const head = heads[i];
    data.set(head, cursor);
    cursor += head.length;
    cursor += objects[i][1].copyBytesInto(data, cursor);
    data.set(endObject, cursor);
    cursor += endObject.length;
  }
  data.set(tail, cursor);
  return data;
}

/** Optimize an owned rendering copy only; no changes to page content, transforms, or untouched image dictionaries. */
export async function prepareRasterPdf(source: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  if (!mayHaveOversizedImage(source)) return source;
  // Ordinary PDFs never need to download or initialize the preparation dependencies.
  const lib = await import('pdf-lib');
  signal?.throwIfAborted();
  const context = lib.PDFContext.create();
  let xref: CrossRef | undefined;
  try {
    xref = crossRef(source, lib, context);
  } catch {
    // Parsing failures are PDF.js's to report or recover from as on the unprepared path.
    signal?.throwIfAborted();
    return source;
  }
  signal?.throwIfAborted();
  if (!xref) return source;
  const parsed = new Map<PDFRef, PDFObject>();
  const resolve = (value: PDFObject | undefined): PDFObject | undefined => {
    if (!(value instanceof lib.PDFRef)) return value;
    const known = parsed.get(value);
    if (known) return known;
    const offset = xref.active.get(value);
    if (!offset) return value;
    try {
      const object = objectAt(source, lib, context, offset, value);
      if (object) {
        parsed.set(value, object);
        return object;
      }
    } catch { /* Keep unresolved references to unsupported or malformed objects. */ }
    parsed.set(value, value);
    return value;
  };
  const streams: [PDFRef, PDFRawStream][] = [];
  const masks = new Set<PDFRef>();
  for (const [ref, offset] of xref.active) {
    // Only stream dictionaries with a literal image subtype are candidates; other resources are never read.
    const head = text.decode(source.subarray(offset, offset + 1024));
    if (!/\/Subtype[\x00\t\n\f\r ]*\/Image\b/u.test(head)) continue;
    const stream = resolve(ref);
    if (!(stream instanceof lib.PDFRawStream) || stream.dict.get(lib.PDFName.of('Subtype')) !== lib.PDFName.of('Image')) continue;
    streams.push([ref, stream]);
    for (const key of ['Mask', 'SMask']) {
      const mask = stream.dict.get(lib.PDFName.of(key));
      if (mask instanceof lib.PDFRef) masks.add(mask);
    }
  }
  const read = imageReader(lib, resolve);
  const candidates = [];
  for (const [ref, stream] of streams) {
    if (masks.has(ref)) continue;
    const image = read.image(stream);
    if (!image || Math.max(image.width, image.height) <= targetEdge) continue;
    const pixels = image.width * image.height;
    if (pixels > oversizedPixels || (pixels > maskedPixels && stream.dict.has(lib.PDFName.of('SMask'))))
      candidates.push({ ref, stream, image });
  }
  candidates.sort((a, b) => b.image.width * b.image.height - a.image.width * a.image.height);
  const replacements: [PDFRef, PDFRawStream][] = [];
  let next = xref.size, inputSamples = 0, outputSamples = 0;
  for (const { ref, stream, image } of candidates) {
    signal?.throwIfAborted();
    const mask = read.mask(stream.dict);
    if (mask === undefined || (image.isJpeg && image.channels === 4)) continue;
    const longest = Math.max(image.width, image.height);
    const scale = image.isJpeg ? Math.min(8, 2 ** Math.ceil(Math.log2(longest / targetEdge))) : longest / targetEdge;
    const size = { width: Math.ceil(image.width / scale), height: Math.ceil(image.height / scale) };
    const maskSize = mask && { width: Math.min(size.width, mask.image.width), height: Math.min(size.height, mask.image.height) };
    const inCount = image.width * image.height * image.channels + (mask ? mask.image.width * mask.image.height : 0);
    const outCount = size.width * size.height * image.channels + (maskSize ? maskSize.width * maskSize.height : 0);
    if (inputSamples + inCount > maxSourceSamples || outputSamples + outCount > maxStageBytes) continue;
    inputSamples += inCount;
    let jpeg: typeof Jpeg | undefined;
    // The standalone browser decoder is only loaded for affected JPEGs.
    if (image.isJpeg) jpeg = await import('jpeg-skryba');
    signal?.throwIfAborted();
    try {
      let bytes: Uint8Array<ArrayBuffer>, alpha: Uint8Array<ArrayBuffer> | undefined;
      if (jpeg) {
        const frame = jpeg.readJpegFrame(image.bytes);
        // A single baseline scan has bounded MCU-row storage. Progressive scans keep full coefficients.
        if (!frame || frame.marker !== 0xc0 || frame.precision !== 8 || frame.width !== image.width ||
            frame.height !== image.height || frame.components !== image.channels) continue;
        const decode = image.channels === 1 ? jpeg.decodeJpeg : jpeg.decodeJpegToRgb;
        bytes = decode(image.bytes, { ...size, colorTransform: image.colorTransform,
          maxResolutionInMP: 200, maxMemoryUsageInMB: 650 }).data as Uint8Array<ArrayBuffer>;
      } else {
        const aligned = mask && mask.image.width === image.width && mask.image.height === image.height;
        const reduced = await downsampleFlate(image, size, aligned ? mask : undefined, signal);
        ({ bytes, opacity: alpha } = reduced);
      }
      const resized = resizedStream(lib, stream, size, await compressImage(bytes, signal));
      if (mask && maskSize) {
        alpha ??= (await downsampleFlate(mask.image, maskSize, undefined, signal)).bytes;
        const replacement = resizedStream(lib, mask.stream, maskSize, await compressImage(alpha, signal));
        const maskRef = lib.PDFRef.of(next++, 0);
        resized.dict.set(lib.PDFName.of('SMask'), maskRef);
        replacements.push([maskRef, replacement]);
      }
      replacements.push([ref, resized]);
      outputSamples += outCount;
    } catch {
      // Leave all channels and mask references of an unsupported/corrupt image together in the original PDF.
      signal?.throwIfAborted();
    }
  }
  replacements.sort(([a], [b]) => a.objectNumber - b.objectNumber);
  return replacements.length ? appendImages(source, lib, xref, replacements) : source;
}
