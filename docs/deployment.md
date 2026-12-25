# Deployment

This guide describes a single-vault deployment with Docker Compose and an HTTPS reverse proxy. Replace `notes.example.com` with your own hostname. Docker Engine, Compose, and a configured domain are required. Node.js 22.12+ is needed on the machine used to generate credentials and run host backup tools.

## Prepare the application

Place the repository in `/opt/notesprig` (Compose file, backup tools, and documentation), then prepare the persistent volume and start the service:

```sh
sudo git clone https://github.com/AndrehFull/NoteSprig.git /opt/notesprig
sudo chown -R "$USER" /opt/notesprig && cd /opt/notesprig
cp .env.example .env && chmod 600 .env
mkdir -p data/vault
sudo chown -R 1000:1000 data
sudo chmod -R u+rwX,go-rwx data
docker compose pull
docker compose up -d
docker compose logs --tail=20 notesprig
```

## Create the password

No credentials need to be generated in advance. On first start, the log shows a one-time setup code:

```text
First-time setup: open NoteSprig in your browser and enter the setup code ABCD-EFGH-JKMN to create the password.
```

Open the app through its HTTPS address, enter the code, and choose a password of at least 12 characters. The code proves that you control the server, so a visitor who reaches the public address first cannot claim the instance. It works once and is not printed again after setup.

NoteSprig stores a scrypt hash of the password and a generated session secret in `data/notesprig-auth.json` (permission 600); the password itself is never stored. Change the password later in **Settings → Password**, which signs out other devices. Signing in requires HTTPS because session cookies are `Secure`.

**Forgot the password?** Stop the app, delete `data/notesprig-auth.json`, and start it again: every session ends and a new setup code appears in the log. Notes and vaults are not affected.

**Managed deployments** can still provide credentials through `.env` instead: `NOTESPRIG_PASSWORD_HASH` from `npm run set-password` (keep the single quotes around `scrypt$...`) and a `SESSION_SECRET` of at least 32 characters (`openssl rand -hex 32`). When set, they take precedence and the password cannot be changed in the app. Example placeholder values are treated as unset.

Compose pulls the prebuilt image `ghcr.io/andrehfull/notesprig` for amd64 or arm64. Each image is built by GitHub Actions only after the full test suite passes for that commit and carries a signed build provenance attestation (`gh attestation verify oci://ghcr.io/andrehfull/notesprig:<version> --repo AndrehFull/NoteSprig`). Set `NOTESPRIG_VERSION` in `.env` to pin a release such as `0.1.0`; `latest` follows stable releases and `edge` follows the main branch. To build from the checkout instead, use `docker compose up -d --build` (the web build needs about 2 GB of memory).

The image runs as UID 1000 with a read-only root filesystem, dropped capabilities, and a persistent `./data:/data` bind mount. Compose binds port 4317 to host localhost. Run one application instance per vault.

## Configuration reference

| Variable | Purpose |
| --- | --- |
| `HOST` | Listen address; defaults to localhost outside the image |
| `PORT` | HTTP port; defaults to 4317 |
| `NOTESPRIG_VAULT` | Vault directory; `/data/vault` inside the image |
| `NOTESPRIG_DEV_PASSWORD` | Local development password only |
| `NOTESPRIG_PASSWORD_HASH` | Optional production scrypt password hash; without it the password is created in the browser |
| `NOTESPRIG_AUTH_FILE` | Generated credential file; defaults to `notesprig-auth.json` beside the default vault (`/data` in Docker) |
| `SESSION_SECRET` | Optional session secret, at least 32 characters; generated and stored automatically when unset |
| `TRUST_PROXY` | Set to `1` only behind a trusted proxy; configured in Compose |
| `NOTESPRIG_VAULTS_DIR` | Folder for additional vaults; defaults to `vaults` beside the default vault (`/data/vaults` in Docker) |
| `NOTESPRIG_BACKUP_PASSWORD` | Backup tool password for unattended execution |
| `NOTESPRIG_SUGGESTIONS` | Ceiling for suggested links: `on` (default), `mentions` (unlinked mentions only) or `off`. The interface chooses within this ceiling |
| `NOTESPRIG_MODELS_DIR` | Folder for the optional embedding model; defaults to `models` beside the default vault (`/data/models` in Docker). Must not be inside a vault |
| `NOTESPRIG_UPDATE_CHECK` | Set to `off` to stop the daily check for new releases (it reads the public tag list on GitHub; no vault data is sent) |
| `NOTESPRIG_UPDATER_URL`, `NOTESPRIG_UPDATER_TOKEN` | Enable one-click updates through the optional updater; set by `compose.updater.yaml` |
| `NOTESPRIG_SNAPSHOT_DIR` | Where one-click updates save a copy of the vaults first; defaults to `backups` beside the default vault (`/data/backups` in Docker) |
| `NOTESPRIG_SEMANTIC_MAX_MB` | Memory limit for the optional embedding process (default 900). The process is stopped and paused after repeated overruns |

Compose reads `.env`. Direct Node commands use environment variables exported by your shell. Keep `.env` and production credentials out of version control.

## Suggested links requirements

Unlinked mentions and similar notes (the default) run inside the API process. They need no download and add little memory: a lexical index of about the size of your note text, which is stored in each vault's `.notesprig/index`. A full rebuild of 1,000 notes takes a few seconds on one CPU core.

Meaning-based suggestions are optional, and each vault owner turns them on in **Settings → Suggested links**. When enabled, the server does the following:

- It downloads an approximately 150 MB model once from Hugging Face. The model is pinned to a commit and every file is verified with SHA-256. This is the only outbound request suggestions make.
- It runs inference in a separate low-priority process that uses about 500–650 MB of memory while indexing. That process stops after five idle minutes.

| Server | Recommendation |
| --- | --- |
| 1 GB RAM | Mentions and similar notes only (`NOTESPRIG_SUGGESTIONS=on`, meaning-based suggestions left off) |
| 2 GB RAM or more | Meaning-based suggestions can be enabled |
| amd64, arm64 | Supported. 32-bit systems are not |

Indexing speed with the optional model is about 0.3–0.5 s per note on one core. It is the only slow step on large vaults; after that, only changed notes are processed. The app refuses to enable the model when less than 1 GB of memory is free (container limits are respected).

For air-gapped hosts, fetch the model where internet is available and copy the folder into `NOTESPRIG_MODELS_DIR`. Copied files are verified at startup:

```bash
docker compose run --rm notesprig node server/models-fetch.mjs
```

## HTTPS and Cloudflare

Choose one route:

- **Cloudflare Tunnel on the host:** forward the hostname to `http://127.0.0.1:4317`. Store tunnel credentials outside the repository. If the tunnel runs in another container, use a private shared Docker network and `http://notesprig:4317`; container localhost is not host localhost.
- **Cloudflare DNS with Caddy:** configure [Caddyfile.example](../Caddyfile.example) for your hostname and run Caddy on the host. Point DNS at the VPS, expose proxy ports 80/443, and use Cloudflare **Full (strict)** TLS. Caddy forwards to `127.0.0.1:4317`.

Configure a **Bypass cache** rule for the entire app hostname. APIs, sessions, and private notes must not be cached at the edge. Browser offline caching is separate. Cloudflare Access can provide an additional login/MFA layer; the app has no built-in TOTP.

Production cookies use `HttpOnly`, `Secure`, and `SameSite=Strict`. `TRUST_PROXY=1` assumes requests can reach the app only through a trusted route.

After connecting through HTTPS, verify login, note editing, attachments, history, and access from another device. Install the PWA using your browser's installation action. The first visit requires a connection.

## Encrypted backups

A full backup includes notes, attachments, `.notesprig/`, and `.trash/`. The suggestion index in `.notesprig/index` is roughly as large as your note text. Add `--exclude-derived` to `backup.mjs create` to skip it, and it is rebuilt automatically after a restore. Archives use AES-256-GCM with a key derived by scrypt. Store the password separately; a lost password cannot be recovered.

Install GNU tar and Node.js 22.12+ on the backup host. Pause writes for a consistent snapshot:

```sh
cd /opt/notesprig
docker pause notesprig
node scripts/backup.mjs create --vault data/vault --output backups/first.obak
docker unpause notesprig
```

The tool prompts for a backup password of at least 16 characters. If the manual command fails, unpause the container. Save backups outside the vault. ZIP export is a portability copy and excludes hidden history, settings, and trash.

### Automated host backups

The wrapper pauses the container, creates a backup, resumes it on success or failure, and optionally uploads using a preconfigured rclone remote. It requires Docker, Node, and tar on the host.

```sh
sudo install -d -m 700 /etc/notesprig /opt/notesprig/backups
sudo install -m 600 /dev/null /etc/notesprig/backup.env
```

Edit `/etc/notesprig/backup.env` with a unique password:

```ini
NOTESPRIG_PROJECT_DIR=/opt/notesprig
NOTESPRIG_BACKUP_PASSWORD=replace-with-a-long-unique-backup-password
# Optional, after configuring an off-host rclone remote:
# NOTESPRIG_BACKUP_REMOTE=remote:notesprig
# RCLONE_CONFIG=/etc/notesprig/rclone.conf
```

Install and test the service before enabling its timer:

```sh
sudo install -m 644 deploy/systemd/notesprig-backup.service /etc/systemd/system/
sudo install -m 644 deploy/systemd/notesprig-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start notesprig-backup.service
sudo journalctl -u notesprig-backup.service -n 30
sudo systemctl enable --now notesprig-backup.timer
```

The timer runs daily at 03:15 in `America/Sao_Paulo`, with a short randomized delay. Change the timer for a different schedule. The service uses `ProtectHome=true`; keep rclone configuration under `/etc/notesprig/` with permission 600 and set `RCLONE_CONFIG` when needed.

The wrapper backs up the default vault (`data/vault`) and every additional vault in `data/vaults/` in the same pause, one archive per vault (`notesprig-vault-<folder>-<time>.obak`), and uploads each archive when a remote is configured.

Keep a copy off the VPS and periodically test restoration. Set retention according to available storage; the wrapper does not delete old archives.

## Restore and verify

Restore to a separate empty directory first:

```sh
node scripts/backup.mjs restore --input backups/first.obak --vault /opt/notesprig-restored/vault
```

Restoration verifies authentication before extraction, rejects unsafe paths and links, and refuses an occupied destination. An incorrect password leaves the destination unchanged.

Inspect the restored notes, attachments, and hidden metadata. To switch to that copy, stop the app, update its bind mount, and assign UID 1000 ownership. Keep the previous directory until you have verified access through the browser.

An additional vault restores the same way. Stop the app, restore the archive to a new folder under `data/vaults/`, assign UID 1000 ownership, and start the app; the vault keeps its name. Do not run a restored copy beside its original: two folders with the same vault identity are refused at startup.

Vaults removed in the app are moved, not erased, to `data/vaults/.removed/<folder>-<time>`. Backups skip that folder. To undo a removal, stop the app, move the folder back into `data/vaults/` under any name, and start the app; the vault returns with its name and identity. Delete folders from `.removed/` yourself when you no longer need them.

## Updates

NoteSprig checks for new releases once a day and shows **Update available** in the title bar. Settings shows the current version and a **Check for updates** button. The notice links to what changed and shows the commands below. The check can be turned off with `NOTESPRIG_UPDATE_CHECK=off`.

### One-click updates (optional)

With the optional updater, **Update now** updates from the interface. Before updating, NoteSprig saves a compressed copy of the vaults in `data/backups` (the last three are kept); the container then restarts with the new image, and the page reloads by itself.

```sh
cd /opt/notesprig
git pull
grep -q '^NOTESPRIG_UPDATER_TOKEN=' .env || echo "NOTESPRIG_UPDATER_TOKEN=$(openssl rand -hex 32)" >> .env
sed -i '/^COMPOSE_FILE=/d' .env
echo "COMPOSE_FILE=compose.yaml$([ -f compose.override.yaml ] && echo :compose.override.yaml):compose.updater.yaml" >> .env
docker compose pull
docker compose up -d
```

`COMPOSE_FILE` records the files in `.env`, so plain `docker compose` commands keep using all of them. Keep `compose.override.yaml` in that list if you have one (for example a Cloudflare Tunnel service): Compose loads it automatically only when no files are named, so leaving it out would drop that service. Do not run `--remove-orphans` while a service is missing from the list. `docker compose up -d` alone does not download a newer `latest` image; always run `docker compose pull` first.

The updater ([Watchtower](https://github.com/nicholas-fedor/watchtower)) controls Docker on the host, which is equivalent to root access. It publishes no port, is reachable only by NoteSprig on the internal Compose network with the token, and only updates containers labelled for it. One-click updates follow the `latest` image tag. To pin a version again, remove `compose.updater.yaml` from `COMPOSE_FILE` and set `NOTESPRIG_VERSION`.

The pre-update copy is not encrypted and stays on the same server. Keep using encrypted backups stored elsewhere.

### Manual updates

Create a backup and verify its restoration before updating. Then update the checkout (for the backup tools and Compose file), set `NOTESPRIG_VERSION` to the new release in `.env`, and pull the image:

```sh
cd /opt/notesprig
git pull
docker compose pull
docker compose up -d
docker compose ps
```

To roll back, set `NOTESPRIG_VERSION` to the previous release and run `docker compose pull && docker compose up -d`. Data formats are only migrated forward, so restore the backup taken before the update if a newer version already changed vault metadata.

Data remains in the bind mount. The interface cache updates through the service worker; synchronize edits and reload or reopen tabs if an older version remains active. See [migration](migration.md) for compatibility with earlier development installations.

## Troubleshooting

**`docker compose pull` answers `denied` for ghcr.io.** The image is public; a stale `docker login ghcr.io` on the server makes the registry refuse it. Run `docker logout ghcr.io` and pull again.


- **Port 4317 is busy:** stop another API process or adjust the host-side Compose binding and proxy target.
- **Permission errors:** verify the mounted data directory is writable by UID 1000.
- **Login fails in production:** use the HTTPS address (cookies are `Secure`). With `.env` credentials, check the complete quoted password hash and session secret. To reset a forgotten password, see [Create the password](#create-the-password).
- **No setup code in the log:** a password already exists in `data/notesprig-auth.json` or `.env`; sign in, or reset as described above.
- **PWA cannot install or reload offline:** use localhost or HTTPS and open the compiled app online first. Vite does not enable the service worker.
- **Container is unhealthy:** inspect `docker compose logs --tail=100 notesprig`; redact secrets and note content before sharing logs.
