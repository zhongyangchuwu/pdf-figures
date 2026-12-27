import { join } from 'node:path';
import { repo } from '../detection-v3/custody.mjs';
import { memoryCommand } from '../detection-v42/memory.mjs';

// Keep the sampling process free of the packaging / TypeScript libraries.
await memoryCommand({ buildRoot: join(repo, 'build/v43'), engineVersion: '4.3.0' });
