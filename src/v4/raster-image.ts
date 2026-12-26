export interface ImageSamples {
  readonly width: number;
  readonly height: number;
  readonly channels: number;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly predictor: number;
}

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

function chunks(bytes: Uint8Array<ArrayBuffer>, signal?: AbortSignal) {
  let pos = 0;
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      signal?.throwIfAborted();
      if (pos === bytes.length) { controller.close(); return; }
      const next = Math.min(bytes.length, pos + 16_384);
      controller.enqueue(bytes.subarray(pos, next));
      pos = next;
    },
  });
}

export async function compressImage(bytes: Uint8Array<ArrayBuffer>, signal?: AbortSignal) {
  const compressed = chunks(bytes, signal).pipeThrough(new CompressionStream('deflate'));
  const data = new Uint8Array(await new Response(compressed).arrayBuffer());
  signal?.throwIfAborted();
  return data;
}

function paeth(a: number, b: number, c: number) {
  const da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}

/** One current and one previous scanline, independent of inflated image size. */
class Rows {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly stride: number;
  private readonly tagged: boolean;
  private chunk?: Uint8Array;
  private pos = 0;
  private row: Uint8Array;
  private prior: Uint8Array;

  private readonly image: ImageSamples;
  private readonly signal?: AbortSignal;

  constructor(image: ImageSamples, signal?: AbortSignal) {
    this.image = image;
    this.signal = signal;
    this.reader = chunks(image.bytes, signal).pipeThrough(new DecompressionStream('deflate')).getReader();
    this.stride = image.width * image.channels;
    this.tagged = image.predictor >= 10;
    this.row = new Uint8Array(this.stride + +this.tagged);
    this.prior = new Uint8Array(this.stride + +this.tagged);
  }

  async next() {
    this.signal?.throwIfAborted();
    const row = this.prior;
    this.prior = this.row;
    this.row = row;
    for (let i = 0; i < row.length;) {
      if (!this.chunk || this.pos === this.chunk.length) {
        this.chunk = (await this.reader.read()).value;
        this.pos = 0;
        if (!this.chunk) throw new Error('Truncated PDF image data');
      }
      const n = Math.min(row.length - i, this.chunk.length - this.pos);
      row.set(this.chunk.subarray(this.pos, this.pos + n), i);
      this.pos += n;
      i += n;
    }
    const step = this.image.channels;
    if (!this.tagged) {
      if (this.image.predictor === 2) {
        for (let i = step; i < row.length; i++) row[i] += row[i - step];
      }
      return row;
    }
    const filter = row[0];
    if (filter > 4) throw new Error('Invalid PDF image row predictor');
    if (filter === 1) {
      for (let i = 1 + step; i < row.length; i++) row[i] += row[i - step];
    } else if (filter === 2) {
      for (let i = 1; i < row.length; i++) row[i] += this.prior[i];
    } else if (filter === 3 || filter === 4) {
      for (let i = 1; i < row.length; i++) {
        const left = i > step ? row[i - step] : 0;
        const above = this.prior[i];
        row[i] += filter === 3 ? (left + above) >> 1 : paeth(left, above, i > step ? this.prior[i - step] : 0);
      }
    }
    return row.subarray(1);
  }

  async end() {
    // Demand EOF so a bad checksum or a mismatched sample count is not silently repaired.
    if ((this.chunk && this.chunk.length !== this.pos) || !(await this.reader.read()).done) {
      throw new Error('Excess PDF image data');
    }
  }

  async close() {
    try { await this.reader.cancel(); } catch { /* The read already reported the failure. */ }
    finally { this.reader.releaseLock(); }
  }
}

export interface AlphaSamples {
  readonly image: ImageSamples;
  readonly inverted: boolean;
}

/** Partition into box-filter bins. If an aligned mask is present, average color in premultiplied space. */
export async function downsampleFlate(
  image: ImageSamples, size: ImageSize, alpha?: AlphaSamples, signal?: AbortSignal,
) {
  const { width, height } = size;
  const { channels } = image;
  const output = new Uint8Array(width * height * channels);
  const opacity = alpha ? new Uint8Array(width * height) : undefined;
  const sum = new Float64Array(width * channels);
  const weights = opacity ? new Float64Array(width) : undefined;
  const edges = Int32Array.from({ length: width + 1 }, (_, x) => Math.floor(x * image.width / width));
  const rows = new Rows(image, signal);
  const maskRows = alpha && new Rows(alpha.image, signal);
  try {
    let top = 0;
    for (let y = 0; y < height; y++) {
      sum.fill(0);
      weights?.fill(0);
      const bottom = Math.floor((y + 1) * image.height / height);
      for (let iy = top; iy < bottom; iy++) {
        const row = await rows.next();
        const mask = maskRows && await maskRows.next();
        for (let x = 0; x < width; x++) {
          const base = x * channels;
          const left = edges[x], right = edges[x + 1];
          if (mask && alpha && weights) {
            for (let ix = left; ix < right; ix++) {
              const weight = alpha.inverted ? 255 - mask[ix] : mask[ix];
              weights[x] += weight;
              const i = ix * channels;
              for (let c = 0; c < channels; c++) sum[base + c] += weight * row[i + c];
            }
          } else {
            for (let ix = left * channels; ix < right * channels; ix += channels) {
              for (let c = 0; c < channels; c++) sum[base + c] += row[ix + c];
            }
          }
        }
      }
      for (let x = 0; x < width; x++) {
        const count = (bottom - top) * (edges[x + 1] - edges[x]);
        const pixel = y * width + x;
        if (opacity && weights && alpha) {
          const mean = Math.round(weights[x] / count);
          opacity[pixel] = alpha.inverted ? 255 - mean : mean;
        }
        const divisor = weights ? weights[x] : count;
        for (let c = 0; c < channels; c++) {
          output[pixel * channels + c] = divisor ? Math.round(sum[x * channels + c] / divisor) : 0;
        }
      }
      top = bottom;
    }
    await rows.end();
    await maskRows?.end();
    return { bytes: output, opacity };
  } finally {
    await rows.close();
    await maskRows?.close();
  }
}
