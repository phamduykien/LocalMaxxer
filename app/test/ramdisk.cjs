const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { Downloads, VARIANTS } = require('../dist/main/downloads.js');
const { RamDisk, selectFiles } = require('../dist/main/ramdisk.js');

test('prefer disk, then the smallest sufficient set of whole files', () => {
  const files = [12, 7, 5, 4].map(bytes => ({ name: String(bytes), bytes }));
  assert.deepEqual(selectFiles(files, 0, 30), []);
  assert.deepEqual(selectFiles(files, 9, 10), files.slice(2));
  assert.deepEqual(selectFiles(files, 12, 12), files.slice(0, 1));
  assert.equal(selectFiles(files, 10, 10), null);
  assert.equal(selectFiles(files.slice(0, 1), 1, 11), null);
  const deep = VARIANTS.find(v => v.id === 'ud_iq1_s');
  const required = deep.files.reduce((n, f) => n + f.bytes, deep.spare + 1e9);
  const selected = selectFiles(deep.files, required - 235e9, 50e9 - 16.25 * 2 ** 30);
  assert.equal(selected.length, 1);
  assert.match(selected[0].path, /00004-of-00005/);
});

const linux = process.platform === 'linux' && fs.existsSync('/dev/shm');
function setup(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'lmx-models-'));
  const shm = fs.mkdtempSync('/dev/shm/lmx-test-');
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(shm, { recursive: true, force: true });
  });
  return { root, shm };
}

test('RAM disk honors the toggle, partial files and concurrent reservations', { skip: !linux }, t => {
  const { root, shm } = setup(t);
  const dir = join(root, 'a'), other = join(root, 'b');
  fs.mkdirSync(dir);
  fs.mkdirSync(other);
  const ram = new RamDisk(false, shm, () => 16.25 * 2 ** 30 + 10000);
  const v = { files: [{ path: 'keep', bytes: 6000 }, { path: 'new', bytes: 8000 }] };
  const pending = new Map([['keep', 5999], ['new', 8000]]);
  fs.writeFileSync(join(dir, 'keep.part'), 'x');
  const start = where => ram.prepare(where, v, pending, 1e9 + 6000);
  assert.throws(() => start(dir), /off/);
  const low = new RamDisk(true, shm, () => 16 * 2 ** 30);
  assert.throws(() => low.prepare(dir, v, pending, 1e9 + 6000), /budget/);
  low.prepare(dir, v, pending, 1e9 + 14000);
  assert.deepEqual(low.files(dir, v), []);
  ram.enabled = true;
  start(dir);
  assert.deepEqual(ram.files(dir, v), [{ name: 'new', bytes: 8000 }]);
  assert.equal(fs.readFileSync(join(dir, 'keep.part'), 'utf8'), 'x');
  assert.throws(() => start(other), /budget/);
  ram.release(dir);
  ram.enabled = false;
  start(dir);
  assert.equal(ram.files(dir, v).length, 1);
});

const engine = resolve(process.env.LMX_ENGINE || '../engine/target/release/lmx-engine');
test('Linux engine downloads, verifies, renames and removes a mixed model', {
  skip: !linux || !fs.existsSync(engine), timeout: 20000,
}, async t => {
  const { root, shm } = setup(t);
  const data = [Buffer.alloc(4096, 1), Buffer.alloc(5 * 1024 * 1024 + 19, 2)];
  let attempts = 0;
  const server = createServer((req, res) => {
    const bytes = data[Number(req.url.slice(1))];
    const corrupt = req.url === '/1' && ++attempts === 1;
    res.writeHead(200, { 'Content-Length': bytes.length }).end(corrupt ? Buffer.alloc(bytes.length) : bytes);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const spec = { model: 'test', id: 'mixed', dir: 'mixed', repo: 'test', revision: 'test',
    files: data.map((b, i) => ({ path: i + '.gguf', bytes: b.length,
      sha256: createHash('sha256').update(b).digest('hex'), url: 'http://127.0.0.1:' + server.address().port + '/' + i })) };
  const ram = new RamDisk(true, shm, () => 30 * 2 ** 30);
  const dl = new Downloads(() => root, () => join(root, 'catalog.json'), {
    home: () => join(root, 'jobs'), engine: () => engine, app: () => '', ramDisk: ram,
  });
  dl.register(spec);
  // Simulate a disk with only enough room for the smaller file plus the safety reserve.
  t.mock.method(fs.promises, 'statfs', async () => ({ bavail: 1e9 + data[0].length, bsize: 1 }));
  const complete = new Promise((resolve, reject) => dl.on('state', s => {
    if (s.status === 'done') resolve();
    if (s.status === 'error') reject(new Error(s.error));
  }));
  await dl.start(spec.model, spec.id);
  await complete;
  assert.equal(attempts, 2);
  const folder = dl.folder(spec.model, spec.id);
  const target = fs.readlinkSync(join(folder, '1.gguf'));
  assert.ok(target.startsWith(shm + '/'));
  assert.equal(fs.lstatSync(join(folder, '0.gguf')).isFile(), true);
  assert.deepEqual(fs.readFileSync(target), data[1]);
  assert.equal((await dl.scan(spec)).ramFiles.length, 1);
  await dl.remove(spec.model, spec.id);
  assert.equal(fs.existsSync(target), false);
});
