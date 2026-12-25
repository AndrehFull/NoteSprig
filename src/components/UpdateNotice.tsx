import { useCallback, useEffect, useState } from 'react';
import { ArrowUpCircle, X } from 'lucide-react';
import { request } from '../api';
import { t } from '../i18n';
import { Modal } from './NoteTools';

export type UpdateStatus = { current: string; latest: string | null; available: boolean; notesUrl: string | null; oneClick: boolean; disabled: boolean; checkedAt: number | null; error: string; updating: { from: string; to: string; snapshot: string } | null };
const DISMISS_KEY = 'notesprig.update.dismissed';
export const updateApi = {
    status: () => request<UpdateStatus>('/api/update'),
    check: () => request<UpdateStatus>('/api/update/check', { method: 'POST', body: '{}' }),
    apply: () => request<{ from: string; to: string; snapshot: string }>('/api/update/apply', { method: 'POST', body: '{}' }),
};

const COMMANDS = 'cd /opt/notesprig\ndocker compose pull\ndocker compose up -d';
const ENABLE_COMMANDS = "cd /opt/notesprig\ngit pull\ngrep -q '^NOTESPRIG_UPDATER_TOKEN=' .env || echo \"NOTESPRIG_UPDATER_TOKEN=$(openssl rand -hex 32)\" >> .env\nsed -i '/^COMPOSE_FILE=/d' .env\necho \"COMPOSE_FILE=compose.yaml$([ -f compose.override.yaml ] && echo :compose.override.yaml):compose.updater.yaml\" >> .env\ndocker compose pull\ndocker compose up -d";

/** In-app guide for turning on one-click updates (shown when the updater is not set up). */
export function EnableOneClickGuide() {
    const [copied, setCopied] = useState(false);
    return <details className="settings-detail one-click-guide">
        <summary>{t("Enable one-click updates")}</summary>
        <p className="muted small">{t("Optional. Run these commands once on your server (where NoteSprig is installed, after a backup). They add a small updater container; afterwards, Update now appears here and in the update notice.")}</p>
        <pre className="update-commands">{ENABLE_COMMANDS}</pre>
        <button className="quiet-button" onClick={() => void navigator.clipboard?.writeText(ENABLE_COMMANDS).then(() => setCopied(true))}>{copied ? t("Copied") : t("Copy commands")}</button>
        <p className="muted small">{t("The commands keep any compose.override.yaml (such as a tunnel) and record the files in .env, so plain docker compose keeps using all of them. If pulling says denied, run docker logout ghcr.io and try again. The updater can control Docker on the server, which is equivalent to root access; it is reachable only by NoteSprig with the generated token and only updates NoteSprig. Without it, updates stay manual and the notice shows the commands.")}</p>
    </details>;
}

/** Pill in the title bar when a newer release exists, and the dialog to update. */
export function UpdateNotice() {
    const [status, setStatus] = useState<UpdateStatus | null>(null);
    const [open, setOpen] = useState(false);
    const [dismissed, setDismissed] = useState(() => { try { return localStorage.getItem(DISMISS_KEY) || ''; } catch { return ''; } });
    const refresh = useCallback(() => updateApi.status().then(setStatus).catch(() => undefined), []);
    useEffect(() => { void refresh(); const timer = setInterval(() => void refresh(), 6 * 3_600_000); return () => clearInterval(timer); }, [refresh]);
    if (!status?.available || !status.latest || dismissed === status.latest) return null;
    return <>
        <button className="update-pill" onClick={() => setOpen(true)} title={t("NoteSprig {v0} is available", { v0: status.latest })}><ArrowUpCircle size={12}/>{t("Update available")}</button>
        {open && <UpdateDialog status={status} onClose={() => setOpen(false)} onLater={() => { try { localStorage.setItem(DISMISS_KEY, status.latest!); } catch { /* Shown again next session. */ } setDismissed(status.latest!); setOpen(false); }}/>}
    </>;
}

export function UpdateDialog({ status, onClose, onLater }: { status: UpdateStatus; onClose: () => void; onLater?: () => void }) {
    const [phase, setPhase] = useState<'idle' | 'starting' | 'waiting' | 'failed'>('idle');
    const [error, setError] = useState('');
    const [target, setTarget] = useState('');
    // While the container restarts requests fail; keep asking until the new version answers, then reload.
    useEffect(() => {
        if (phase !== 'waiting') return;
        const started = Date.now();
        const timer = setInterval(async () => {
            if (Date.now() - started > 5 * 60_000) { clearInterval(timer); setPhase('failed'); setError(t("The update is taking longer than expected. Check the server, or update with the commands below.")); return; }
            try { const next = await updateApi.status(); if (next.current === target) { clearInterval(timer); window.location.reload(); } } catch { /* Restarting. */ }
        }, 3000);
        return () => clearInterval(timer);
    }, [phase, target]);
    async function apply() {
        setPhase('starting'); setError('');
        try { const result = await updateApi.apply(); setTarget(result.to); setPhase('waiting'); }
        catch (reason) { setPhase('failed'); setError((reason as Error).message); }
    }
    const busy = phase === 'starting' || phase === 'waiting';
    return <Modal onClose={busy ? () => {} : onClose}>
        <div className="modal-heading"><div><span className="eyebrow">{t("Update")}</span><h2>{t("NoteSprig {v0} is available", { v0: status.latest || '' })}</h2></div>{!busy && <button className="icon-button" aria-label={t("Close")} onClick={onClose}><X size={18}/></button>}</div>
        <p className="muted">{t("You are using version {v0}.", { v0: status.current })} {status.notesUrl && <a href={status.notesUrl} target="_blank" rel="noreferrer">{t("What's new")}</a>}</p>
        {phase === 'waiting' ? <div className="update-progress" role="status"><span className="spinner"/><p>{t("Updating to {v0}… The app restarts and this page reloads by itself, usually within a minute.", { v0: target })}</p></div>
            : status.oneClick ? <>
                <p>{t("Update now downloads the new version and restarts NoteSprig. A copy of your vaults is saved first in the backups folder (the last three are kept). Unsaved edits stay in this browser and sync after the restart.")}</p>
                {error && <p className="form-error">{error}</p>}
                <div className="modal-actions">{onLater && <button className="quiet-button" disabled={busy} onClick={onLater}>{t("Remind me later")}</button>}<button className="primary-button" disabled={busy} onClick={() => void apply()}>{phase === 'starting' ? t("Saving a copy…") : t("Update now")}</button></div>
            </> : <>
                <p>{t("Run these commands on your server (after a backup):")}</p>
                <pre className="update-commands">{COMMANDS}</pre>
                <p className="muted small">{t("To update with one click next time, see Settings → Enable one-click updates.")}</p>
                <div className="modal-actions">{onLater && <button className="quiet-button" onClick={onLater}>{t("Remind me later")}</button>}<button className="primary-button" onClick={() => void navigator.clipboard?.writeText(COMMANDS)}>{t("Copy commands")}</button></div>
            </>}
        {phase === 'failed' && !status.oneClick && error && <p className="form-error">{error}</p>}
        {phase === 'failed' && status.oneClick && <pre className="update-commands">{COMMANDS}</pre>}
    </Modal>;
}

/** Settings row: current version and a manual check. */
export function UpdateSettingsRow({ onNotice }: { onNotice: (message: string) => void }) {
    const [status, setStatus] = useState<UpdateStatus | null>(null);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    useEffect(() => { void updateApi.status().then(setStatus).catch(() => undefined); }, []);
    async function check() {
        setBusy(true);
        try { const next = await updateApi.check(); setStatus(next); if (next.error) onNotice(next.error); else if (next.available) setOpen(true); else onNotice(t("NoteSprig is up to date ({v0}).", { v0: next.current })); }
        catch (error) { onNotice((error as Error).message); }
        finally { setBusy(false); }
    }
    return <><div className="settings-row"><span>{t("Version")} <strong>{status?.current ?? '…'}</strong>{status?.available && <> · <button className="text-action" onClick={() => setOpen(true)}>{t("{v0} available", { v0: status.latest || '' })}</button></>}</span>
        {status?.disabled ? <span className="muted small">{t("Update checks are off on this server.")}</span> : <button className="quiet-button" disabled={busy} onClick={() => void check()}>{busy ? t("Checking…") : t("Check for updates")}</button>}
        {open && status && <UpdateDialog status={status} onClose={() => setOpen(false)}/>}
    </div>{status && !status.oneClick && !status.disabled && <EnableOneClickGuide/>}</>;
}
