import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { defaultSuggestionSettings, suggestionsApi, type IndexStatus, type SuggestionStatistics, type SuggestionSettings } from '../suggestions';
import type { VaultSettings } from '../templates';

const percent = (value: number | null) => (value === null ? '—' : `${Math.round(value * 100)}%`);

/** Settings → Suggested links. Vault-wide options are saved in the vault's settings file. */
export function SuggestionSettingsPanel({ settings, onChange, onNotice }: { settings: VaultSettings; onChange: (next: VaultSettings) => void; onNotice: (message: string) => void }) {
    const options: SuggestionSettings = { ...defaultSuggestionSettings, ...(settings.suggestions || {}) };
    const [status, setStatus] = useState<(IndexStatus & { statistics: SuggestionStatistics }) | null>(null);
    const [heading, setHeading] = useState(settings.relatedHeading || '');
    const [busy, setBusy] = useState(false);
    const refresh = () => suggestionsApi.status().then(setStatus).catch(() => setStatus(null));
    useEffect(() => { void refresh(); }, []);
    const semantic = status?.semantic || null;
    const working = semantic && ['downloading', 'indexing', 'loading', 'starting'].includes(semantic.state);
    useEffect(() => { if (!working && status?.state !== 'building') return; const timer = setTimeout(() => void refresh(), 1500); return () => clearTimeout(timer); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
    const semanticAction = async (action: 'enable' | 'disable' | 'remove') => {
        setBusy(true);
        try { await suggestionsApi.semantic(action); onChange({ ...settings, suggestions: { ...options, semantic: action === 'enable' } }); await refresh(); }
        catch (error) { onNotice((error as Error).message); }
        finally { setBusy(false); }
    };
    const update = (next: Partial<VaultSettings>) => onChange({ ...settings, ...next });
    const toggle = (key: keyof SuggestionSettings, label: string, help?: string, disabled = false) => <label className="settings-row" title={help}>{label}<input type="checkbox" aria-label={label} checked={options[key]} disabled={disabled} onChange={(event) => update({ suggestions: { ...options, [key]: event.target.checked } })}/></label>;
    const limited = status?.ceiling === 'mentions', off = status?.ceiling === 'off';
    const stats = status?.statistics;
    return <details className="settings-detail suggestion-settings">
        <summary>{t("Suggested links")}</summary>
        {off && <p className="muted small">{t("Suggestions are turned off on this server (NOTESPRIG_SUGGESTIONS=off).")}</p>}
        {limited && <p className="muted small">{t("This server limits suggestions to unlinked mentions (NOTESPRIG_SUGGESTIONS=mentions).")}</p>}
        {toggle('mentions', t("Unlinked mentions"), t("Titles of other notes written without a link."), off)}
        {toggle('similar', t("Similar notes"), t("Notes that share distinctive words with the note you are viewing."), off || limited)}
        {toggle('plurals', t("Match singular and plural forms"), t("For example, “gatilho mental” also finds “Gatilhos mentais”."), off)}
        {toggle('dailyTargets', t("Suggest daily notes"), t("Daily notes can always receive suggestions; this also suggests them as targets."), off)}
        <label className="settings-field">{t("Note language")}<select aria-label={t("Note language")} value={settings.contentLanguage || 'en'} onChange={(event) => update({ contentLanguage: event.target.value })}><option value="en">English</option><option value="pt-BR">Português (Brasil)</option></select></label>
        <label className="settings-field">{t("Heading for added links")}<input aria-label={t("Heading for added links")} placeholder={String(settings.contentLanguage || '').startsWith('pt') ? '## Relacionadas' : '## Related'} value={heading} onChange={(event) => setHeading(event.target.value)} onBlur={() => update({ relatedHeading: heading.trim() ? (heading.trim().startsWith('#') ? heading.trim() : `## ${heading.trim()}`) : undefined })}/></label>
        {status && <p className="muted small" role="status">{status.state === 'building' ? t("Finding related notes… {v0}/{v1}", { v0: status.done, v1: status.total }) : t("{v0} notes indexed.", { v0: status.notes })}{status.reason ? ` ${status.reason}` : ''}</p>}
        {stats && <dl className="suggestion-stats">
            <dt>{t("Bridges accepted")}</dt><dd>{percent(stats.groups.bridges.acceptance)} <small>({stats.groups.bridges.linked}/{stats.groups.bridges.shown})</small></dd>
            <dt>{t("Mentions accepted")}</dt><dd>{percent(stats.groups.mentions.acceptance)} <small>({stats.groups.mentions.linked}/{stats.groups.mentions.shown})</small></dd>
            <dt>{t("Nearby accepted")}</dt><dd>{percent(stats.groups.nearby.acceptance)} <small>({stats.groups.nearby.linked}/{stats.groups.nearby.shown})</small></dd>
            <dt>{t("New notes linked within a week")}</dt><dd>{percent(stats.linkedWithinWeek)}</dd>
            <dt>{t("Median time to first link")}</dt><dd>{stats.medianTimeToFirstLinkHours === null ? '—' : t("{v0} h", { v0: stats.medianTimeToFirstLinkHours })}</dd>
        </dl>}
        <fieldset className="semantic-settings" disabled={off || limited}>
            <legend>{t("Meaning-based suggestions (optional)")}</legend>
            <p className="muted small">{t("Adds a small local model that finds related notes even when they use different words. It downloads {v0} MB once and uses about 500–650 MB of memory while indexing; 2 GB of server memory is recommended. Note text never leaves this server.", { v0: semantic?.downloadMB ?? 151 })}</p>
            {semantic?.enabled && <p className="muted small" role="status">{semantic.state === 'downloading' && semantic.download ? t("Downloading the model… {v0}%", { v0: Math.round(semantic.download.received / Math.max(1, semantic.download.total) * 100) }) : semantic.state === 'indexing' ? t("Finding related notes… {v0}/{v1}", { v0: semantic.done ?? 0, v1: semantic.total ?? 0 }) : semantic.state === 'ready' ? t("Active: {v0} notes understood by meaning.", { v0: semantic.notes ?? 0 }) : semantic.state === 'paused' ? t("Paused: {v0}", { v0: semantic.reason }) : semantic.state === 'error' ? t("Unavailable: {v0}", { v0: semantic.reason }) : t("Starting…")}</p>}
            <div className="settings-actions">
                {!semantic?.enabled ? <button className="quiet-button" disabled={busy || !semantic} onClick={() => void semanticAction('enable')}>{t("Enable meaning-based suggestions")}</button> : <>
                    <button className="quiet-button" disabled={busy} onClick={() => void semanticAction('disable')}>{t("Turn off")}</button>
                    <button className="quiet-button" disabled={busy} onClick={() => void semanticAction('remove')}>{t("Turn off and remove the model")}</button>
                </>}
            </div>
        </fieldset>
        <div className="settings-actions">
            <button className="quiet-button" disabled={!stats?.dismissed && !stats?.muted} onClick={() => void suggestionsApi.reset().then(() => { onNotice(t("Dismissed and muted suggestions were reset.")); return suggestionsApi.status().then(setStatus); }).catch((error: Error) => onNotice(error.message))}>{t("Reset dismissed suggestions")}</button>
            <button className="quiet-button" disabled={off} onClick={() => void suggestionsApi.rebuild().then(() => onNotice(t("Rebuilding suggestions in the background."))).catch((error: Error) => onNotice(error.message))}>{t("Rebuild index")}</button>
        </div>
        <p className="muted small">{t("Suggestions are computed on this server from your notes. No note text is sent anywhere, and nothing changes until you click Link.")}</p>
    </details>;
}
