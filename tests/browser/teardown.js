import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export default function teardown() {
  const directory = path.resolve(process.env.PUREMP3_E2E_DATA_DIR);
  if (path.dirname(directory) !== path.resolve(tmpdir())
      || !path.basename(directory).startsWith('puremp3-browser-')) {
    throw new Error('Refusing to clean an unexpected test data directory');
  }
  rmSync(directory, { recursive: true, force: true });
}
