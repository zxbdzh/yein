export interface SavedBookmark {
  id: string;
  url: string;
  title: string;
  parentId: string;
  folder: string;
  folderLabel?: string;
  purpose: string;
  created: boolean;
  suggested?: { id: string; path: string; label?: string };
  /** 仅本次收藏可用。后台保留对话上下文，只有用户点选才接受移动。 */
  ai?: { status: 'off' | 'ready' | 'blocked'; session?: string; reply?: string };
}

export type BookmarkRef = Pick<SavedBookmark, 'id' | 'url' | 'parentId'>;
export type SaveChange = { purpose: string } | { moveTo: string; path: string } | { moveTo: string; session: string } | { ask: string; session: string };
export const questionLimit = 300;
export const purposeLimit = 160;
