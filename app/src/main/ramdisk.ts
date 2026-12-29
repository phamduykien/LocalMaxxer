import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { VariantSpec } from './downloads';

const GiB = 2 ** 30;
type File = { name: string; bytes: number };

// Model files are indivisible. Prefer the least RAM, then the fewest links.
export function selectFiles(files: File[], shortage: number, budget: number): File[] | null {
  if (shortage <= 0) return [];
  const choices = files.filter(f => f.bytes > 0 && f.bytes <= budget).sort((a, b) => b.bytes - a.bytes);
  const selected: File[] = [];
  let best: File[] | null = null;
  function visit(index: number, sum: number, left: number) {
    if (sum > budget || sum + left < shortage) return;
    if (sum >= shortage) {
      if (!best || sum < budget || selected.length < best.length) {
        best = selected.slice();
        budget = sum;
      }
      return;
    }
    const file = choices[index];
    if (!file) return;
    selected.push(file);
    visit(index + 1, sum + file.bytes, left - file.bytes);
    selected.pop();
    visit(index + 1, sum, left - file.bytes);
  }
  visit(0, 0, choices.reduce((n, f) => n + f.bytes, 0));
  return best;
}

function read(file: string): string {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; }
}

function availableRam(): number {
  let available = Number(/^MemAvailable:\s+(\d+)/m.exec(read('/proc/meminfo'))?.[1] ?? 0) * 1024;
  for (const [base, limit, usage] of [
    ['/sys/fs/cgroup', 'memory.max', 'memory.current'],
    ['/sys/fs/cgroup/memory', 'memory.limit_in_bytes', 'memory.usage_in_bytes'],
  ]) {
    const cap = Number(read(path.join(base, limit)));
    if (!(cap > 0)) continue;
    const used = Number(read(path.join(base, usage)));
    const reclaimable = Number(/^(?:total_)?inactive_file (\d+)/m.exec(read(path.join(base, 'memory.stat')))?.[1] ?? 0);
    available = Math.min(available, cap - used + reclaimable);
  }
  return Math.max(0, available);
}

function stat(file: string) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

export class RamDisk {
  private active = new Map<string, VariantSpec>();

  constructor(public enabled: boolean, private root = '/dev/shm', private memory = availableRam) {}

  private folder(dir: string) {
    const hash = createHash('sha256').update(dir).digest('hex');
    return path.join(this.root, 'localmaxxer-' + process.getuid!() + '-' + hash);
  }

  private linked(dir: string, name: string) {
    const file = path.join(dir, name);
    const target = path.join(this.folder(dir), name);
    return [file, file + '.part'].find(p => stat(p)?.isSymbolicLink() && fs.readlinkSync(p) === target);
  }

  files(dir: string, v: VariantSpec): File[] {
    return v.files.map(f => ({ name: path.basename(f.path), bytes: f.bytes }))
      .filter(f => this.linked(dir, f.name));
  }

  private budget(dir: string) {
    if (!fs.existsSync(this.root)) return 0;
    const shm = fs.statfsSync(this.root);
    if (shm.type !== 0x01021994 || fs.statSync(dir).dev === fs.statSync(this.root).dev) return 0;
    return Math.max(0, Math.min(shm.bavail * shm.bsize, this.memory() - 16 * GiB) - GiB / 4);
  }

  // Account for writes still to come from simultaneous downloads (e.g. a Turbo drafter).
  private reserved() {
    let disk = 0, ram = 0;
    for (const [dir, job] of this.active) {
      disk += job.spare ?? 0;
      for (const f of job.files) {
        const name = path.basename(f.path);
        const file = path.join(dir, name);
        if (fs.existsSync(file)) continue;
        const part = fs.statSync(file + '.part', { throwIfNoEntry: false });
        const left = Math.max(0, f.bytes - (part?.blocks ?? 0) * 512);
        if (this.linked(dir, name)) ram += left;
        else disk += left;
      }
    }
    return { disk, ram };
  }

  // The Rust downloader writes through .part and renames the link after verification.
  // Keep planning and reservation synchronous so concurrent starts cannot claim the same space.
  prepare(dir: string, v: VariantSpec, remaining: Map<string, number>, free: number) {
    const reserved = this.reserved();
    const spare = v.spare ?? 0;
    const candidates: File[] = [];
    let disk = spare + 1e9, ram = 0;
    for (const f of v.files) {
      const name = path.basename(f.path);
      const left = remaining.get(name) ?? 0;
      if (!left) continue;
      const file = path.join(dir, name);
      let link = this.linked(dir, name);
      if (link && !fs.existsSync(link) && (link === file || !stat(this.folder(dir)))) {
        // A persistent models folder may outlive the tmpfs mount.
        fs.unlinkSync(link);
        link = undefined;
      }
      if (link === file + '.part') {
        ram += left;
      } else {
        disk += left;
        if (left === f.bytes && !stat(file) && !stat(file + '.part')) candidates.push({ name, bytes: f.bytes });
      }
    }
    const shortage = disk + reserved.disk - free;
    if (ram || shortage > 0) {
      const budget = Math.max(0, this.budget(dir) - reserved.ram);
      if (ram > budget) throw new Error('Not enough free RAM or /dev/shm space to resume this download.');
      const picked = selectFiles(this.enabled ? candidates : [], shortage, budget - ram);
      if (!picked) {
        const gb = (n: number) => (n / 1e9).toFixed(2);
        throw new Error(`Need ${gb(shortage)} GB more disk space. ` + (this.enabled
          ? `No combination of new files fits the ${gb(budget - ram)} GB RAM disk budget.`
          : 'Automatic RAM disk is off in Settings → Storage.'));
      }
      if (picked.length) this.link(dir, picked);
    }
    this.reserve(dir, v);
  }

  private link(dir: string, files: File[]) {
    const folder = this.folder(dir);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(folder);
    if (!st.isDirectory() || st.uid !== process.getuid!() || (st.mode & 0o077)) {
      throw new Error('The RAM disk directory must be private.');
    }
    const created: string[] = [];
    try {
      for (const { name } of files) {
        const target = path.join(folder, name);
        if (stat(target)) throw new Error(`RAM disk file already exists: ${name}`);
        const part = path.join(dir, name + '.part');
        fs.symlinkSync(target, part);
        created.push(part);
      }
    } catch (error) {
      for (const p of created) fs.unlinkSync(p);
      throw error;
    }
  }

  reserve(dir: string, v: VariantSpec) {
    this.active.set(dir, v);
  }

  release(dir: string) {
    this.active.delete(dir);
  }

  remove(dir: string, v: VariantSpec) {
    const folder = this.folder(dir);
    const st = stat(folder);
    if (!st?.isDirectory() || st.uid !== process.getuid!() || (st.mode & 0o077)) return;
    for (const f of this.files(dir, v)) fs.rmSync(path.join(folder, f.name), { force: true });
    if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
  }
}
