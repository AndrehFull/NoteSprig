// Update notice and optional one-click updates.
// The check reads the public tag list of the NoteSprig repository; no vault data is sent.
// One-click updates are available only when an updater (Watchtower) is configured with
// NOTESPRIG_UPDATER_URL and NOTESPRIG_UPDATER_TOKEN (see compose.updater.yaml).
import { spawn } from 'node:child_process';
import { readFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

const CHECK_INTERVAL = 12 * 3_600_000;
const SNAPSHOTS_KEPT = 3;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

export function parseVersion(value) { const match = String(value).match(/^v?(\d+)\.(\d+)\.(\d+)$/); return match ? match.slice(1).map(Number) : null; }
export function newer(a, b) { const x = parseVersion(a), y = parseVersion(b); if (!x || !y) return false; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; }

export class UpdateService {
  constructor({ defaultVault, vaultsDir, fetchImpl = fetch, env = process.env } = {}) {
    this.env = env; this.fetch = fetchImpl;
    this.repository = env.NOTESPRIG_UPDATE_REPOSITORY || 'AndrehFull/NoteSprig';
    this.disabled = ['off', 'false', '0'].includes(String(env.NOTESPRIG_UPDATE_CHECK || '').toLowerCase());
    this.vaults = [defaultVault, vaultsDir].filter(Boolean).map((value) => path.resolve(value));
    this.snapshots = path.resolve(env.NOTESPRIG_SNAPSHOT_DIR || path.join(path.dirname(path.resolve(defaultVault || '.')), 'backups'));
    this.latest = null; this.checkedAt = 0; this.error = ''; this.updating = null;
  }
  async current() {
    if (!this.version) this.version = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8')).version;
    return this.version;
  }
  get oneClick() { return Boolean(this.env.NOTESPRIG_UPDATER_URL && this.env.NOTESPRIG_UPDATER_TOKEN); }

  /** Latest vX.Y.Z tag of the public repository, cached for 12 hours. */
  async check(force = false) {
    if (this.disabled) return;
    if (!force && Date.now() - this.checkedAt < CHECK_INTERVAL) return;
    this.checkedAt = Date.now();
    try {
      const response = await this.fetch(`https://api.github.com/repos/${this.repository}/tags?per_page=100`, { headers: { 'User-Agent': 'NoteSprig', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
      const tags = (await response.json()).map((tag) => tag.name).filter((name) => parseVersion(name));
      this.latest = tags.reduce((best, name) => (!best || newer(name, best) ? name : best), null)?.replace(/^v/, '') || null;
      this.error = '';
    } catch (error) { this.error = `Could not check for updates: ${error.message}`; }
  }
  async status() {
    await this.check();
    const current = await this.current();
    return {
      current, latest: this.latest, available: Boolean(this.latest && newer(this.latest, current)),
      notesUrl: this.latest ? `https://github.com/${this.repository}/blob/v${this.latest}/CHANGELOG.md` : null,
      oneClick: this.oneClick, disabled: this.disabled, checkedAt: this.checkedAt || null, error: this.error, updating: this.updating,
    };
  }

  /** Compressed copy of every vault folder, taken right before an update (the last three are kept). */
  async snapshot(label) {
    await mkdir(this.snapshots, { recursive: true, mode: 0o700 });
    const file = path.join(this.snapshots, `pre-update-${label}-${new Date().toISOString().replace(/[:.]/g, '-')}.tar.gz`);
    const sources = [];
    for (const folder of this.vaults) { try { if ((await stat(folder)).isDirectory()) sources.push(folder); } catch { /* Missing vaults folder. */ } }
    await new Promise((resolve, reject) => {
      const tar = spawn('tar', ['-czf', file, '--exclude=*/.notesprig/index', ...sources.flatMap((folder) => ['-C', path.dirname(folder), path.basename(folder)])], { stdio: ['ignore', 'ignore', 'pipe'] });
      let errors = ''; tar.stderr.on('data', (chunk) => { errors += chunk; });
      tar.on('error', reject);
      tar.on('close', (code) => (code === 0 ? resolve() : reject(new Error(errors.trim() || `tar exited with ${code}`))));
    });
    const old = (await readdir(this.snapshots)).filter((name) => name.startsWith('pre-update-') && name.endsWith('.tar.gz')).sort().reverse();
    for (const name of old.slice(SNAPSHOTS_KEPT)) await rm(path.join(this.snapshots, name), { force: true });
    return file;
  }

  /** Save a snapshot, then ask the updater to pull the new image and restart this container. */
  async apply() {
    if (!this.oneClick) throw fail('One-click updates are not set up on this server.', 409);
    const status = await this.status();
    if (!status.available) throw fail('NoteSprig is already up to date.', 409);
    if (this.updating) return this.updating;
    const snapshot = await this.snapshot(status.current);
    const url = new URL('/v1/update?async=true', this.env.NOTESPRIG_UPDATER_URL);
    const response = await this.fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${this.env.NOTESPRIG_UPDATER_TOKEN}` }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw fail(`The updater refused the request (${response.status}).`, 502);
    this.updating = { from: status.current, to: status.latest, snapshot: path.basename(snapshot), startedAt: Date.now() };
    return this.updating;
  }
}
