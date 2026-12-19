# Security policy

NoteSprig is an early-stage, single-vault application. Security fixes target the current development version; there is no supported long-term release branch or independent security audit.

## Reporting a vulnerability

Use **Security → Advisories → Report a vulnerability** on this repository when private vulnerability reporting is enabled. Include affected versions or commits, reproduction steps with synthetic data, the expected security boundary, and the potential impact.

If that option is unavailable, open an issue asking the maintainer to enable a private reporting channel, without publishing exploit details or sensitive data. Do not submit credentials, session cookies, personal notes, or server access.

No guaranteed response time or bug bounty is offered.

## Deployment boundaries

- Use a unique production password of at least 12 characters. Keep the first-run setup code private until setup is complete. The development password is for local development only.
- Terminate HTTPS at a trusted proxy. Expose the app port only to that proxy. `TRUST_PROXY=1` trusts forwarded headers and must not be used behind an untrusted route.
- Treat filesystem and Docker access as access to the vault. Notes are readable files on the server; the app does not provide end-to-end encryption for live data.
- Offline notes and drafts remain in that browser's storage. Logging out clears the private app cache; clearing browser storage removes pending local drafts.
- Use one app instance per vault. Separate user accounts, per-note permissions, and coordinated collaborative editing are not implemented.
- External links, embedded media, and web views may contact external services when opened. AI provider integration is not implemented.
- Suggested links are computed on the server. The derived index in each vault's `.notesprig/index` contains word statistics, and optional embedding vectors, derived from note content. It is written with 0600 permissions, removed for trashed notes, included in full backups, and skipped with `--exclude-derived`. Treat it like the notes themselves.
- Once a day the server reads the public tag list of the NoteSprig repository on GitHub to show an update notice (no vault data is sent; disable with `NOTESPRIG_UPDATE_CHECK=off`). The optional one-click updater in `compose.updater.yaml` has access to the Docker socket, which is equivalent to root on the host; it is not published on any port and accepts requests only with its token.
- When the owner enables meaning-based suggestions, the server downloads the model listed in `server/suggestions/models.json` from Hugging Face over HTTPS, with a generic user agent and redirects limited to the hosts listed there. The files are pinned to a commit and verified with SHA-256, and are loaded only from the local models folder. No note text is sent anywhere. Inference runs in a separate process with a memory limit.

See [deployment](docs/deployment.md) for operational guidance and [third-party notices](THIRD_PARTY_NOTICES.md) for dependency information.
