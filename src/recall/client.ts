import { liveQuery } from 'dexie';
import { watchLibrary } from './library';
import { SAVE_CURRENT_PAGE_COMMAND } from '../platform/chrome/commands';
import { modelConfigured } from './settings';
import { getSummaries } from './summaries';
import type { Library, PopupState } from './types';

export { openPage } from './library';
export { expandLocal, search } from './search';
export { expandModel, getSettings, saveModel, saveSummary, setHistory } from './settings';
export { clearSummaries } from './summaries';

export async function openSettings(): Promise<void> {
  await chrome.runtime.openOptionsPage();
}

export async function openShortcuts(): Promise<void> {
  await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
}

export function watchPopup(emit: (state: PopupState) => void): () => void {
  let library: Library | undefined;
  let shortcut = '';
  let saveShortcut = '';
  let configured = false;
  let summaries: Record<string, string> = {};
  let summarySubscription: { unsubscribe(): void } | undefined;

  function publish() {
    if (!library) return;
    // 每次都从最新来源重建，避免把失去授权的内容留在同网址的书签上。
    const pages = library.pages.map(page => {
      const description = page.history && library?.historyEnabled && summaries[page.url];
      return description ? { ...page, description } : page;
    });
    emit({ ...library, pages, shortcut, saveShortcut, modelConfigured: configured });
  }

  const stop = watchLibrary(next => {
    const changed = library?.historyEnabled !== next.historyEnabled;
    library = next;
    if (changed) {
      summarySubscription?.unsubscribe();
      summaries = {};
      if (next.historyEnabled) {
        summarySubscription = liveQuery(getSummaries).subscribe({
          next(values) {
            summaries = values;
            publish();
          },
          error() {
            summaries = {};
            publish();
          }
        });
      }
    }
    publish();
  });

  void chrome.commands.getAll().then(commands => {
    shortcut = commands.find(command => command.name === '_execute_action')?.shortcut || '';
    saveShortcut = commands.find(command => command.name === SAVE_CURRENT_PAGE_COMMAND)?.shortcut || '';
    publish();
  }).catch(() => { /* 未能确认按键时显示设置入口。 */ });
  const modelSubscription = liveQuery(modelConfigured).subscribe({
    next(enabled) {
      configured = enabled;
      publish();
    },
    error() {
      configured = false;
      publish();
    }
  });
  return () => {
    library = undefined;
    summarySubscription?.unsubscribe();
    modelSubscription.unsubscribe();
    stop();
  };
}
