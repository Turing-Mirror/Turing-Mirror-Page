import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PRODUCTS = {
  'rvc-fabric': {
    source: { directory: fileURLToPath(new URL('../../RVC-Fabric-Releases/', import.meta.url)) },
    setupName: version => `RVC-Fabric-Setup-${version}.exe`,
    syncAppJson: true,
    syncIndexJson: true,
  },
  'gpt-sovits-fabric': {
    source: { directory: fileURLToPath(new URL('../../GPT-SoVITS-Fabric-Releases/', import.meta.url)) },
    setupName: version => `GPT-SoVITS-Fabric-Setup-${version}.exe`,
    syncIndexJson: true,
  },
};

async function get(url, method = 'GET') {
  return fetch(url, {
    method,
    headers: { 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(30_000),
  });
}

function localPath(directory, name) {
  const path = resolve(directory, name);
  const rel = relative(directory, path);
  if (rel === '..' || rel.startsWith('..' + sep) || resolve(path) === resolve(directory)) {
    throw new Error(`Invalid local release file: ${name}`);
  }
  return path;
}

async function readSource(source, name) {
  return readFile(localPath(source.directory, name));
}

async function readJson(source, name) {
  const text = (await readSource(source, name)).toString('utf8').replace(/^\uFEFF/, '');
  return { text, data: JSON.parse(text) };
}

function setupUrl(slug, product, version, actual) {
  const filename = encodeURIComponent(product.setupName(version));
  const target = `https://cdn.turingmirror.com/f/${slug}/${filename}`;
  if (actual !== target) {
    throw new Error('The installer URL does not match the versioned Cloudflare Setup.');
  }
  return target;
}

async function readRelease(slug, product, changelog, expectedVersion) {
  const [updater, index] = await Promise.all([
    readJson(product.source, 'updater.json'), readJson(product.source, 'index.json'),
  ]);
  const { version, platforms } = updater.data;
  const windows = platforms?.['windows-x86_64'];
  const app = index.data?.app;
  if (
    !/^\d+\.\d+\.\d+$/.test(version) ||
    (expectedVersion && version !== expectedVersion) ||
    changelog.entries[0]?.version?.replace(/^v/i, '') !== version ||
    !windows?.signature?.trim() ||
    app?.version !== version || app?.gui?.version !== version ||
    !/^[a-f0-9]{64}$/i.test(app.gui.sha256) ||
    !Number.isSafeInteger(app.gui.size_bytes) || app.gui.size_bytes <= 0
  ) {
    throw new Error('The updater, index and changelog must describe the same signed release.');
  }
  windows.url = setupUrl(slug, product, version, windows.url);
  app.gui.url = setupUrl(slug, product, version, app.gui.url);
  const setup = await get(windows.url, 'HEAD');
  const size = Number(setup.headers.get('content-length'));
  if (!setup.ok || size !== app.gui.size_bytes || /text\/html/i.test(setup.headers.get('content-type') ?? '')) {
    throw new Error(`Cloudflare Setup is unavailable or has the wrong size: ${windows.url}`);
  }
  updater.text = JSON.stringify(updater.data, null, 2) + '\n';
  index.text = JSON.stringify(index.data, null, 2) + '\n';
  return { updater, index };
}

export async function sync(slug, product, expectedVersion, output = fileURLToPath(new URL(`../public/releases/${slug}/`, import.meta.url))) {
  const changelog = await readJson(product.source, 'changelog.json');
  if (!Array.isArray(changelog.data.entries)) {
    throw new Error('The changelog has an unexpected format.');
  }
  const { updater, index } = await readRelease(slug, product, changelog.data, expectedVersion);
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'changelog.json'), changelog.text);
  await writeFile(join(output, 'updater.json'), updater.text);
  if (product.syncAppJson) await writeFile(join(output, 'app.json'), JSON.stringify({ app: index.data.app }, null, 2) + '\n');
  if (product.syncIndexJson) await writeFile(join(output, 'index.json'), index.text);
  console.log(`${slug}: ${updater.data.version}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [slug, expectedVersion, ...extra] = process.argv.slice(2);
  if (!Object.hasOwn(PRODUCTS, slug) || extra.length) {
    console.error(`Usage: npm run sync:releases -- ${Object.keys(PRODUCTS).join('|')} [version]`);
    process.exitCode = 1;
  } else {
    try {
      await sync(slug, PRODUCTS[slug], expectedVersion);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
