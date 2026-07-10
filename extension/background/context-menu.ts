// extension/background/context-menu.ts
// Right-click "Ask Momo about this" (FR-D1 / SPEC §5 §9). Selecting it pushes a PICKER_ACTIVATE
// event (source:"contextMenu") to the clicked tab's content script, which then arms the element
// picker. Registration is idempotent (removeAll → create) so repeated onInstalled/onStartup calls
// never throw a duplicate-id error.

import type { SwPush } from '@shared/messages';

export const CONTEXT_MENU_ID = 'momo-ask-about-this';

/** (Re)create the context-menu item. Safe to call on every SW install/startup. */
export function registerContextMenu(): void {
  chrome.contextMenus.removeAll(() => {
    // read lastError to avoid unchecked-runtime.lastError noise if removeAll had nothing to clear
    void chrome.runtime.lastError;
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: 'Ask Momo about this',
      contexts: ['all'],
    });
  });
}

/** Handle a click on our menu item → arm the picker in that tab. */
export async function handleContextMenuClick(
  info: chrome.contextMenus.OnClickData,
  tab: chrome.tabs.Tab | undefined,
): Promise<void> {
  if (info.menuItemId !== CONTEXT_MENU_ID) return;
  if (tab?.id === undefined) return;
  const push: SwPush = { type: 'PICKER_ACTIVATE', source: 'contextMenu' };
  try {
    await chrome.tabs.sendMessage(tab.id, push);
  } catch {
    /* no content script on this tab (e.g. Momo disabled / restricted page) */
  }
}
