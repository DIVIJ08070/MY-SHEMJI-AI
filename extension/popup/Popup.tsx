// extension/popup/Popup.tsx
// The Momo extension action popup (SPEC §10b, DESIGN §5.12/§5.13). Fixed 360px page, single
// scrolling column: Header + proxy-status → Master switches → Quota meter → Character gallery →
// Settings → Actions → Proxy status → Footer (DESIGN §3.3 order). Every control persists via the
// T5 §5 messages (through api.ts) and reflects live state; the two T5 seams (proxy `/health`,
// editable quota limit) are handled in api.ts without touching the shared contract.
import { useEffect, useState } from 'preact/hooks';
import type { Settings, RemovalRule } from '@shared/messages';
import type { Size, MascotCount, RoamIntensity, PersonaTone, ReducedMotion } from '@shared/storage';
import * as api from './api';
import {
  Card,
  ControlRow,
  CharacterCard,
  QuotaMeter,
  SectionLabel,
  Segmented,
  Skeleton,
  StatusRow,
  Stepper,
  Toggle,
} from './components';
import {
  AlertIcon,
  CheckIcon,
  GaugeIcon,
  GearIcon,
  GridIcon,
  LockIcon,
  MomoMark,
  PlugIcon,
  RestoreIcon,
  XCircleIcon,
} from './icons';

const SIZE_OPTS = [
  { value: 'S' as Size, label: 'S' },
  { value: 'M' as Size, label: 'M' },
  { value: 'L' as Size, label: 'L' },
];
const COUNT_OPTS = [
  { value: 1 as MascotCount, label: '1' },
  { value: 2 as MascotCount, label: '2' },
  { value: 3 as MascotCount, label: '3' },
];
const INTENSITY_OPTS = [
  { value: 'calm' as RoamIntensity, label: 'Calm' },
  { value: 'normal' as RoamIntensity, label: 'Normal' },
  { value: 'chaotic' as RoamIntensity, label: 'Chaotic' },
];
const TONE_OPTS = [
  { value: 'playful' as PersonaTone, label: 'Playful' },
  { value: 'dry' as PersonaTone, label: 'Dry' },
  { value: 'cheerful' as PersonaTone, label: 'Cheerful' },
];
const MOTION_OPTS = [
  { value: 'auto' as ReducedMotion, label: 'Auto' },
  { value: 'on' as ReducedMotion, label: 'On' },
  { value: 'off' as ReducedMotion, label: 'Off' },
];

const STATUS_ICON = { connected: CheckIcon, 'no-ai': AlertIcon, offline: XCircleIcon } as const;

export function Popup() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [settings, setSettings] = useState<Settings | null>(null);
  const [quota, setQuota] = useState<api.QuotaView | null>(null);
  const [gallery, setGallery] = useState<api.GalleryChar[]>([]);
  const [tab, setTab] = useState<api.ActiveTabInfo | null>(null);
  const [siteEnabled, setSiteEnabled] = useState<boolean | null>(null);
  const [removals, setRemovals] = useState<RemovalRule[]>([]);

  const [proxy, setProxy] = useState<{ status: api.ProxyStatus; checking: boolean }>({
    status: 'offline',
    checking: true,
  });
  const [portDraft, setPortDraft] = useState('');
  const [prefersReduced, setPrefersReduced] = useState(false);

  // ── initial load ──────────────────────────────────────────────────────────
  async function init() {
    setLoading(true);
    setLoadError(null);
    try {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      setPrefersReduced(mq.matches);

      const [s, q, g, t] = await Promise.all([
        api.getSettings(),
        api.getQuota(),
        api.loadGallery(),
        api.getActiveTab(),
      ]);
      setSettings(s);
      setQuota(q);
      setGallery(g);
      setTab(t);
      setPortDraft(String(s.proxyPort));

      if (t.injectable && t.origin) {
        const [enabled, rules] = await Promise.all([
          api.getSiteState(t.origin),
          api.getRemovals(t.origin),
        ]);
        setSiteEnabled(enabled);
        setRemovals(rules);
      }
      setLoading(false);
      void refreshHealth(s.proxyPort);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not load settings.');
      setLoading(false);
    }
  }

  useEffect(() => {
    void init();
  }, []);

  // Poll /health every 5s while the popup is open (seam 1 — direct fetch).
  useEffect(() => {
    if (loading || loadError || !settings) return;
    const id = setInterval(() => void refreshHealth(settings.proxyPort), 5000);
    return () => clearInterval(id);
  }, [loading, loadError, settings]);

  // Reflect the effective reduced-motion state onto the root for CSS (§8).
  const reducedMotion =
    !!settings && (settings.reducedMotion === 'on' || (settings.reducedMotion === 'auto' && prefersReduced));
  useEffect(() => {
    document.documentElement.classList.toggle('reduced-motion', reducedMotion);
  }, [reducedMotion]);

  async function refreshHealth(port: number) {
    setProxy((p) => ({ ...p, checking: true }));
    const res = await api.checkProxyStatus(port);
    setProxy({ status: res.status, checking: false });
  }

  // ── control handlers (each persists via api → T5) ──────────────────────────
  async function saveSettings(patch: Partial<Settings>) {
    try {
      const next = await api.patchSettings(patch);
      setSettings(next);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not save.');
    }
  }

  async function onToggleSite(next: boolean) {
    if (!tab?.origin) return;
    try {
      const enabled = await api.setSiteState(tab.origin, next);
      setSiteEnabled(enabled);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not update this site.');
    }
  }

  async function onSelectCharacter(id: string) {
    if (!settings || settings.characterId === id) return;
    try {
      await api.setCharacter(id);
      setSettings({ ...settings, characterId: id });
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not switch character.');
    }
  }

  async function onCommitLimit(next: number) {
    try {
      setQuota(await api.setQuotaLimit(next));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not save the limit.');
    }
  }

  async function onRestoreAll() {
    if (!tab?.origin) return;
    try {
      await api.restoreAll(tab.origin, tab.id);
      setRemovals([]);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not restore.');
    }
  }

  async function onUnpin(selector: string) {
    if (!tab?.origin) return;
    try {
      setRemovals(await api.removeRemoval(tab.origin, selector));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not unpin.');
    }
  }

  function commitPort() {
    const n = Math.floor(Number(portDraft));
    if (!settings || !Number.isFinite(n) || n < 1 || n > 65535) {
      setPortDraft(String(settings?.proxyPort ?? ''));
      return;
    }
    if (n !== settings.proxyPort) void saveSettings({ proxyPort: n });
    void refreshHealth(n);
  }

  // ── render ──────────────────────────────────────────────────────────────────
  const StatusIcon = STATUS_ICON[proxy.status];

  return (
    <>
      <header class="momo-header">
        <div class="momo-brand">
          <MomoMark size={24} />
          <span class="t-display">Momo</span>
          <span class="ver t-caption tertiary">v0.1.0</span>
        </div>
        <span class="spacer" />
        <StatusRow status={proxy.status} checking={proxy.checking} Icon={StatusIcon} />
      </header>

      {loading ? (
        <Skeleton />
      ) : loadError && !settings ? (
        <div class="momo-column">
          <Card>
            <div class="inline-error">
              <XCircleIcon size={20} />
              <span class="grow t-body-strong">{loadError}</span>
            </div>
            <button type="button" class="btn btn-secondary full" onClick={() => void init()}>
              <RestoreIcon size={18} /> Retry
            </button>
          </Card>
        </div>
      ) : settings ? (
        <Body
          settings={settings}
          quota={quota}
          gallery={gallery}
          tab={tab}
          siteEnabled={siteEnabled}
          removals={removals}
          proxy={proxy}
          portDraft={portDraft}
          reducedMotion={reducedMotion}
          onGlobal={(v) => void saveSettings({ globalEnabled: v })}
          onSite={onToggleSite}
          onPrivacy={(v) => void saveSettings({ privacyMode: v })}
          onSize={(v) => void saveSettings({ size: v })}
          onCount={(v) => void saveSettings({ count: v })}
          onIntensity={(v) => void saveSettings({ roamIntensity: v })}
          onSounds={(v) => void saveSettings({ sounds: v })}
          onTone={(v) => void saveSettings({ personaTone: v })}
          onMotion={(v) => void saveSettings({ reducedMotion: v })}
          onPageText={(v) =>
            void saveSettings({ dataControls: { ...settings.dataControls, allowPageText: v } })
          }
          onSelection={(v) =>
            void saveSettings({ dataControls: { ...settings.dataControls, allowSelection: v } })
          }
          onSelectCharacter={onSelectCharacter}
          onCommitLimit={onCommitLimit}
          onRestoreAll={onRestoreAll}
          onUnpin={onUnpin}
          onPortInput={setPortDraft}
          onPortCommit={commitPort}
          onTestProxy={() => void refreshHealth(settings.proxyPort)}
        />
      ) : null}
    </>
  );
}

// ── Body (rendered once settings are loaded) ─────────────────────────────────
interface BodyProps {
  settings: Settings;
  quota: api.QuotaView | null;
  gallery: api.GalleryChar[];
  tab: api.ActiveTabInfo | null;
  siteEnabled: boolean | null;
  removals: RemovalRule[];
  proxy: { status: api.ProxyStatus; checking: boolean };
  portDraft: string;
  reducedMotion: boolean;
  onGlobal: (v: boolean) => void;
  onSite: (v: boolean) => void;
  onPrivacy: (v: boolean) => void;
  onSize: (v: Size) => void;
  onCount: (v: MascotCount) => void;
  onIntensity: (v: RoamIntensity) => void;
  onSounds: (v: boolean) => void;
  onTone: (v: PersonaTone) => void;
  onMotion: (v: ReducedMotion) => void;
  onPageText: (v: boolean) => void;
  onSelection: (v: boolean) => void;
  onSelectCharacter: (id: string) => void;
  onCommitLimit: (n: number) => void;
  onRestoreAll: () => void;
  onUnpin: (selector: string) => void;
  onPortInput: (v: string) => void;
  onPortCommit: () => void;
  onTestProxy: () => void;
}

function Body(p: BodyProps) {
  const { settings, tab, quota } = p;
  const globalOn = settings.globalEnabled;
  const siteToggleDisabled = !globalOn || !tab?.injectable;
  const dim = globalOn ? '' : ' dimmed';

  return (
    <>
      <div class="momo-column">
        {/* ── Master switches (§5.13.2) ── */}
        <Card>
          <ControlRow label="Momo" helper={globalOn ? 'On everywhere' : 'Off everywhere'}>
            <span class="switch-state t-caption">{globalOn ? 'On' : 'Off'}</span>
            <Toggle checked={globalOn} onChange={p.onGlobal} ariaLabel="Momo global on/off" />
          </ControlRow>

          <hr class="divider" />

          <ControlRow
            label="This site"
            helper={
              !tab?.injectable
                ? "Momo doesn't run on this page"
                : !globalOn
                  ? 'Turn Momo on first'
                  : api.hostLabel(tab?.origin)
            }
            disabled={siteToggleDisabled}
          >
            <span class="switch-state t-caption">
              {siteToggleDisabled ? '—' : p.siteEnabled ? 'On' : 'Off'}
            </span>
            <Toggle
              checked={!!p.siteEnabled && !!tab?.injectable}
              onChange={p.onSite}
              disabled={siteToggleDisabled}
              ariaLabel="Enable Momo on this site"
            />
          </ControlRow>

          <hr class="divider" />

          {/* Privacy (§5.13.2 — prominent, warning inset when on) */}
          <div class={settings.privacyMode ? 'privacy-on' : ''}>
            <div class="row between">
              <div class="row grow" style={{ gap: '8px' }}>
                <span class="icon-lead">
                  <LockIcon size={20} />
                </span>
                <div class="stack grow">
                  <span class="t-body-strong">Privacy mode</span>
                  <span class="t-caption muted">
                    {settings.privacyMode
                      ? 'AI off — Momo still roams offline.'
                      : 'Kill all AI/network. Momo keeps roaming.'}
                  </span>
                </div>
              </div>
              <span class="switch-state t-caption">{settings.privacyMode ? 'On' : 'Off'}</span>
              <Toggle
                checked={settings.privacyMode}
                onChange={p.onPrivacy}
                ariaLabel="Privacy mode"
              />
            </div>
          </div>
        </Card>

        {/* ── Quota meter (§5.13.3) ── */}
        <Card className={dim.trim()}>
          <div class="row between">
            <span class="t-label">
              <GaugeIcon size={16} /> AI messages — {quota ? `${quota.used} / ${quota.limit}` : '—'}
            </span>
          </div>
          {quota ? (
            <QuotaMeter used={quota.used} limit={quota.limit} remaining={quota.remaining} />
          ) : (
            <div class="skel skel-line" />
          )}
          <div class="row between">
            <span class="t-caption muted">
              {quota ? `Resets at ${api.formatResetTime(quota.resetsAt)}` : ''}
            </span>
            <div class="row" style={{ gap: '8px' }}>
              <span class="t-caption muted">Daily limit</span>
              <Stepper
                value={quota?.limit ?? 30}
                min={api.QUOTA_LIMIT_MIN}
                max={api.QUOTA_LIMIT_MAX}
                onCommit={p.onCommitLimit}
                disabled={!quota}
              />
            </div>
          </div>
        </Card>

        {/* ── Character gallery (§5.13.4) ── */}
        <Card className={dim.trim()}>
          <SectionLabel>
            <GridIcon size={14} /> Character
          </SectionLabel>
          {p.gallery.length === 0 ? (
            <span class="empty-note t-caption">No characters available.</span>
          ) : (
            <div class="gallery" role="radiogroup" aria-label="Choose a character">
              {p.gallery.map((c) => (
                <CharacterCard
                  key={c.id}
                  char={c}
                  selected={settings.characterId === c.id}
                  reducedMotion={p.reducedMotion}
                  onSelect={() => p.onSelectCharacter(c.id)}
                />
              ))}
            </div>
          )}
        </Card>

        {/* ── Settings (§5.13.5) ── */}
        <Card className={dim.trim()}>
          <SectionLabel>
            <GearIcon size={14} /> Settings
          </SectionLabel>
          <Segmented label="Size" value={settings.size} options={SIZE_OPTS} onChange={p.onSize} />
          <Segmented label="Count" value={settings.count} options={COUNT_OPTS} onChange={p.onCount} />
          <Segmented
            label="Roam intensity"
            value={settings.roamIntensity}
            options={INTENSITY_OPTS}
            onChange={p.onIntensity}
          />
          <Segmented
            label="Persona tone"
            value={settings.personaTone}
            options={TONE_OPTS}
            onChange={p.onTone}
          />
          <Segmented
            label="Reduced motion"
            value={settings.reducedMotion}
            options={MOTION_OPTS}
            onChange={p.onMotion}
          />
          <hr class="divider" />
          <ControlRow label="Sounds" helper="Play mascot sounds">
            <span class="switch-state t-caption">{settings.sounds ? 'On' : 'Off'}</span>
            <Toggle checked={settings.sounds} onChange={p.onSounds} ariaLabel="Sounds" />
          </ControlRow>
          <hr class="divider" />
          <SectionLabel>Data controls</SectionLabel>
          <span class="t-caption muted">Controls what leaves your browser when you use AI.</span>
          <ControlRow label="Send page text to AI">
            <span class="switch-state t-caption">
              {settings.dataControls.allowPageText ? 'On' : 'Off'}
            </span>
            <Toggle
              checked={settings.dataControls.allowPageText}
              onChange={p.onPageText}
              ariaLabel="Send page text to AI"
            />
          </ControlRow>
          <ControlRow label="Send selected text">
            <span class="switch-state t-caption">
              {settings.dataControls.allowSelection ? 'On' : 'Off'}
            </span>
            <Toggle
              checked={settings.dataControls.allowSelection}
              onChange={p.onSelection}
              ariaLabel="Send selected text"
            />
          </ControlRow>
        </Card>

        {/* ── Actions: restore-all + manage removals (§5.13.6) ── */}
        <Card className={dim.trim()}>
          <SectionLabel>
            <RestoreIcon size={14} /> Removed items
          </SectionLabel>
          <button
            type="button"
            class="btn btn-secondary full"
            disabled={removalCount(p) === 0}
            onClick={p.onRestoreAll}
          >
            <RestoreIcon size={18} /> Restore all
          </button>
          {!tab?.injectable ? (
            <span class="empty-note t-caption">Removed items appear on http/https pages.</span>
          ) : p.removals.length === 0 ? (
            <span class="empty-note t-caption">No pinned removals on this site.</span>
          ) : (
            <div class="removal-list">
              {p.removals.map((r) => (
                <div class="removal-row" key={r.selector}>
                  <span class="sel t-mono truncate" title={r.selector}>
                    {r.label || r.selector}
                  </span>
                  <button type="button" class="btn btn-ghost" onClick={() => p.onUnpin(r.selector)}>
                    Unpin
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* ── Proxy status (§5.13.7) ── */}
        <Card>
          <div class="row between">
            <span class="t-label">
              <PlugIcon size={16} /> Local proxy
            </span>
            <StatusRow
              status={p.proxy.status}
              checking={p.proxy.checking}
              Icon={STATUS_ICON[p.proxy.status]}
            />
          </div>
          <div class="row between">
            <label class="t-caption muted" for="momo-port">
              Port
            </label>
            <div class="row" style={{ gap: '8px' }}>
              <input
                id="momo-port"
                type="number"
                inputMode="numeric"
                class="t-mono stepper"
                style={{ width: '72px', height: '32px', textAlign: 'center', padding: '0 8px' }}
                min={1}
                max={65535}
                value={p.portDraft}
                onInput={(e) => p.onPortInput((e.target as HTMLInputElement).value)}
                onBlur={p.onPortCommit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
              />
              <button
                type="button"
                class="btn btn-secondary"
                style={{ minHeight: '32px', padding: '0 12px' }}
                disabled={p.proxy.checking}
                onClick={p.onTestProxy}
              >
                {p.proxy.checking ? <span class="spinner" /> : 'Test'}
              </button>
            </div>
          </div>
          <span class="t-caption muted">Momo talks only to your local proxy on 127.0.0.1.</span>
        </Card>
      </div>

      {/* ── Footer (§5.13.8) ── */}
      <footer class="momo-footer t-caption">
        <span>No accounts, no cloud. Page text is sent only when you ask.</span>
        <span>
          <span class="tertiary">README in the project root</span>
          {' · '}
          <a href="mailto:takedown@momo.local?subject=Report%20a%20character">Report a character</a>
        </span>
      </footer>
    </>
  );
}

/** Restore-all is enabled when there are persistent removal rules this popup can observe. */
function removalCount(p: BodyProps): number {
  return p.removals.length;
}
