import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PRODUCTS, sync } from './sync-fabric-releases.mjs';

function fixtures(slug) {
  const product = PRODUCTS[slug], version = '1.2.3';
  const url = `https://cdn.turingmirror.com/f/${slug}/${product.setupName(version)}`;
  return {
    'changelog.json': { entries: [{ version }] },
    'plaza.json': { items: [] },
    'updater.json': { version, platforms: { 'windows-x86_64': { url, signature: 'public-signature' } } },
    'index.json': { app: { version, gui: { version, url, sha256: 'a'.repeat(64), size_bytes: 123 } }, runtimes: { cpu: {} } },
  };
}

async function writeFixtures(root, files) {
  for (const [name, data] of Object.entries(files)) await writeFile(join(root, name), JSON.stringify(data));
}

function mockSetup(t, size = '123') {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([String(url), options.method]);
    return new Response(null, { headers: { 'content-length': size } });
  });
  return requests;
}

for (const slug of Object.keys(PRODUCTS)) {
  test(`${slug} reads local metadata and images and copies the full index`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'fabric-local-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const files = fixtures(slug);
    files['plaza.json'].items.push({ image: 'images/notice.png' });
    await mkdir(join(root, 'images'));
    await writeFile(join(root, 'images/notice.png'), Buffer.from('image bytes'));
    await writeFixtures(root, files);
    const requests = mockSetup(t);
    const output = join(root, 'output');
    await sync(slug, { ...PRODUCTS[slug], source: { directory: root } }, '1.2.3', output);
    assert.equal(requests.length, 1);
    assert.equal(requests[0][1], 'HEAD');
    assert.match(requests[0][0], /^https:\/\/cdn.turingmirror.com\/f\//);
    assert.deepEqual(JSON.parse(await readFile(join(output, 'index.json'))), files['index.json']);
    if (PRODUCTS[slug].syncAppJson) {
      const app = JSON.parse(await readFile(join(output, 'app.json')));
      assert.deepEqual(app, { app: files['index.json'].app });
    }
    const plaza = JSON.parse(await readFile(join(output, 'plaza.json')));
    const imageName = new URL(plaza.items[0].image).pathname.split('/').at(-1);
    assert.equal((await readFile(join(output, 'images', imageName))).toString(), 'image bytes');
  });
}

for (const failure of ['version', 'url', 'size']) {
  test(`release validation rejects ${failure} before writing output`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'fabric-invalid-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const files = fixtures('rvc-fabric');
    if (failure === 'version') files['index.json'].app.version = '0.0.1';
    if (failure === 'url') files['updater.json'].platforms['windows-x86_64'].url = 'https://example.test/setup.exe';
    await writeFixtures(root, files);
    mockSetup(t, failure === 'size' ? '124' : '123');
    await assert.rejects(sync('rvc-fabric', { ...PRODUCTS['rvc-fabric'], source: { directory: root } }, '1.2.3', join(root, 'output')));
    await assert.rejects(readFile(join(root, 'output/updater.json')), { code: 'ENOENT' });
  });
}
