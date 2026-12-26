export const INPUT_SIZE = 640;
const planeSize = INPUT_SIZE * INPUT_SIZE;
const inverse255 = Math.fround(1 / 255);
const precision = 22;
const rounding = 1 << (precision - 1);

interface Kernel {
  first: number;
  weights: Int32Array;
}

function cubic(distance: number): number {
  const x = Math.abs(distance);
  if (x < 1) return ((1.5 * x - 2.5) * x) * x + 1;
  if (x < 2) return -0.5 * (((x - 5) * x + 8) * x - 4);
  return 0;
}

function kernels(length: number): Kernel[] {
  const scale = length / INPUT_SIZE;
  const invFilterScale = 1 / Math.max(1, scale);
  const support = 2 * Math.max(1, scale);
  const scratch = new Float64Array(Math.ceil(support) * 2 + 1);
  return Array.from({ length: INPUT_SIZE }, (_, i) => {
    const center = (i + 0.5) * scale;
    const first = Math.max(0, Math.trunc(center - support + 0.5));
    const end = Math.min(length, Math.trunc(center + support + 0.5));
    let sum = 0;
    for (let j = first; j < end; j++) {
      const weight = cubic((j - center + 0.5) * invFilterScale);
      scratch[j - first] = weight;
      sum += weight;
    }
    const weights = new Int32Array(end - first);
    for (let j = 0; j < weights.length; j++) {
      const weight = (scratch[j] / sum) * (1 << precision);
      weights[j] = Math.trunc(weight + (weight < 0 ? -0.5 : 0.5));
    }
    return { first, weights };
  });
}

function quantize(sum: number): number {
  return Math.max(0, Math.min(255, sum >> precision));
}

/** Resize opaque Canvas RGBA with the reference's separable, byte-rounded bicubic filter. */
export function preprocessRgba(
  pixels: Uint8ClampedArray, width: number, height: number, target: Float32Array,
): void {
  if (target.length !== 3 * planeSize) throw new RangeError('Incorrect vision input buffer size');
  if (width < 1 || height < 1 || pixels.length !== 4 * width * height) {
    throw new RangeError('Incorrect vision raster size');
  }
  const horizontal = width === INPUT_SIZE ? null : kernels(width);
  const vertical = height === INPUT_SIZE ? null : kernels(height);
  let source: Uint8Array | Uint8ClampedArray = pixels;
  let stride = 4;

  if (horizontal) {
    // Each axis quantizes separately. Only retain intermediate RGB when both axes change.
    const intermediate = vertical ? new Uint8Array(INPUT_SIZE * height * 3) : null;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < INPUT_SIZE; x++) {
        const { first, weights } = horizontal[x];
        const out = y * INPUT_SIZE + x;
        let r = rounding, g = rounding, b = rounding;
        for (let j = 0, index = 4 * (y * width + first); j < weights.length; j++, index += 4) {
          const w = weights[j];
          r += w * pixels[index];
          g += w * pixels[index + 1];
          b += w * pixels[index + 2];
        }
        if (intermediate) {
          intermediate[3 * out] = quantize(r);
          intermediate[3 * out + 1] = quantize(g);
          intermediate[3 * out + 2] = quantize(b);
        } else {
          target[out] = quantize(r) * inverse255;
          target[planeSize + out] = quantize(g) * inverse255;
          target[2 * planeSize + out] = quantize(b) * inverse255;
        }
      }
    }
    if (!intermediate) return;
    source = intermediate;
    stride = 3;
  }

  if (vertical) {
    const rowBytes = INPUT_SIZE * stride;
    for (let y = 0; y < INPUT_SIZE; y++) {
      const { first, weights } = vertical[y];
      for (let x = 0, out = y * INPUT_SIZE; x < INPUT_SIZE; x++, out++) {
        let r = rounding, g = rounding, b = rounding;
        for (let j = 0, index = first * rowBytes + x * stride; j < weights.length; j++, index += rowBytes) {
          const w = weights[j];
          r += w * source[index];
          g += w * source[index + 1];
          b += w * source[index + 2];
        }
        target[out] = quantize(r) * inverse255;
        target[planeSize + out] = quantize(g) * inverse255;
        target[2 * planeSize + out] = quantize(b) * inverse255;
      }
    }
    return;
  }

  for (let i = 0, j = 0; i < planeSize; i++, j += 4) {
    target[i] = pixels[j] * inverse255;
    target[planeSize + i] = pixels[j + 1] * inverse255;
    target[2 * planeSize + i] = pixels[j + 2] * inverse255;
  }
}
