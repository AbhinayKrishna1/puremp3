import { access, copyFile, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const cloudflare = process.argv.includes('--cloudflare');
const unknownArgs = process.argv.slice(2).filter((arg) => arg !== '--cloudflare');
const packages = [
  { name: '@ffmpeg/ffmpeg', version: '0.12.15', directory: 'ffmpeg', required: ['index.js', 'worker.js'] },
  { name: '@ffmpeg/core', version: '0.12.10', directory: 'ffmpeg-core',
    required: ['ffmpeg-core.js', 'ffmpeg-core.wasm'] },
];

try {
  if (unknownArgs.length) throw new Error(`Unknown arguments: ${unknownArgs.join(', ')}`);
  for (const pkg of packages) {
    const source = path.join(root, 'node_modules', pkg.name);
    const metadata = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8'));
    if (metadata.version !== pkg.version) {
      throw new Error(`Expected ${pkg.name}@${pkg.version}; found ${metadata.version}`);
    }
    pkg.source = path.join(source, 'dist/esm');
    pkg.license = metadata.license;
    for (const name of pkg.required) await access(path.join(pkg.source, name));
  }
  for (const pkg of packages) {
    const target = path.join(root, 'public/vendor', pkg.directory);
    await mkdir(target, { recursive: true });
    for (const name of await readdir(pkg.source)) {
      if (name.endsWith('.js') || name.endsWith('.wasm')) {
        if (cloudflare && pkg.name === '@ffmpeg/core' && name === 'ffmpeg-core.wasm') continue;
        await copyFile(path.join(pkg.source, name), path.join(target, name));
      }
    }
    if (pkg.name === '@ffmpeg/core') {
      if (cloudflare) {
        // Remove only the generated asset from a previous local build.
        try {
          await unlink(path.join(target, 'ffmpeg-core.wasm'));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      const location = cloudflare
        ? `'https://cdn.jsdelivr.net/npm/@ffmpeg/core@${pkg.version}/dist/esm/ffmpeg-core.wasm'`
        : "new URL('./ffmpeg-core.wasm', import.meta.url).href";
      await writeFile(path.join(target, 'wasm-url.js'), `export const wasmURL = ${location};\n`);
    }
    await writeFile(path.join(target, 'NOTICE.txt'),
      `${pkg.name}@${pkg.version}\nLicense: ${pkg.license}\n`
      + 'Upstream source and build instructions: https://github.com/ffmpegwasm/ffmpeg.wasm\n'
      + 'License information: https://ffmpegwasm.netlify.app/docs/faq/#what-is-the-license-of-ffmpegwasm\n'
      + 'Review upstream license and corresponding-source obligations before redistribution.\n');
    console.log(`Prepared ${pkg.name}@${pkg.version} in public/vendor/${pkg.directory}`);
  }
  if (cloudflare) console.log('Cloudflare build: the WASM binary will load from pinned jsDelivr.');
} catch (error) {
  console.error(`Could not prepare browser FFmpeg: ${error.message}\nRun npm ci, then npm run prepare:ffmpeg.`);
  process.exitCode = 1;
}
