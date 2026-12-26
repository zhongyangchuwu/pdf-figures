import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { engineVersion, modelSha256 } from './detector.js';
import type { PaperVisualIndexV1 } from './paper-index.js';

export const sha256 = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

/** A complete index is the unit of reuse: text on the last page can refer to the first. */
export class IndexCache {
  private readonly directory: string;

  constructor(root: string) {
    this.directory = join(root, engineVersion, modelSha256);
  }

  private path(hash: string): string {
    if (!/^[a-f0-9]{64}$/u.test(hash)) throw new Error('Invalid PDF hash');
    return join(this.directory, `${hash}.json`);
  }

  async read(hash: string): Promise<PaperVisualIndexV1 | undefined> {
    let data;
    try {
      data = JSON.parse(await readFile(this.path(hash), 'utf8'));
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const index = data?.index;
    if (index?.schemaVersion === '1.0' && index.engineVersion === engineVersion && index.docHash === hash &&
        Array.isArray(index.pages) && Array.isArray(index.items) && sha256(JSON.stringify(index)) === data.sha256)
      return index;
  }

  async write(index: PaperVisualIndexV1): Promise<void> {
    const path = this.path(index.docHash);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const tmp = `${path}.${randomUUID()}.tmp`;
    const json = JSON.stringify(index);
    try {
      await writeFile(tmp, `{"sha256":"${sha256(json)}","index":${json}}`, { flag: 'wx', mode: 0o600 });
      await rename(tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
  }
}
