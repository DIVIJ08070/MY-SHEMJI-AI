// extension/background/sites.ts
// Per-site enablement resolution (SPEC §11 "Site resolution"):
//   effective-enabled(origin) = momo:sites[origin] if an explicit override exists,
//                               else settings.globalEnabled.
// Privacy mode (settings.privacyMode) is orthogonal: it disables ALL AI/network everywhere but
// leaves the mascot roaming — so it is NOT part of the roam-enable resolution here; the AI stream
// path checks it separately before any fetch.

import type { Settings, SitesMap } from '@shared/storage';
import { getSettings, getSites, setSiteOverride } from './store';

/** Pure resolver — override wins over the global default (unit-friendly, no storage). */
export function effectiveEnabled(settings: Settings, sites: SitesMap, origin: string): boolean {
  const override = sites[origin];
  if (override === 'allow') return true;
  if (override === 'block') return false;
  return settings.globalEnabled;
}

/** Is Momo enabled (roaming) on this origin, given stored global + per-site state? */
export async function isSiteEnabled(origin: string): Promise<boolean> {
  return effectiveEnabled(await getSettings(), await getSites(), origin);
}

/** Set an explicit per-site override (used by the popup toggle + the toggle-momo command). */
export async function setSiteEnabled(origin: string, enabled: boolean): Promise<void> {
  await setSiteOverride(origin, enabled ? 'allow' : 'block');
}

/** Privacy mode kills all AI/network egress (mascot still roams). */
export async function isPrivacyMode(): Promise<boolean> {
  return (await getSettings()).privacyMode;
}
