export const folderNameLimit = 64;
export function validFolderName(name: unknown): name is string {
  return typeof name === 'string' && !!name.trim() && name.length <= folderNameLimit
    && !/[/\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) && !/^\.{1,2}$/u.test(name.trim());
}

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
  ai?: {
    status: 'off' | 'ready' | 'blocked'; session?: string; reply?: string;
    proposal?: { id: string; parent: string; name: string };
  };
}

export type BookmarkRef = Pick<SavedBookmark, 'id' | 'url' | 'parentId'>;
export type SaveChange = { purpose: string } | { moveTo: string; path: string } | { moveTo: string; session: string }
  | { ask: string; session: string } | { create: { proposal: string; name: string }; session: string };
export const questionLimit = 300;
/** 首次推荐附带网页正文节选的上限，只发给用户自己配置的模型。 */
export const contentLimit = 2000;
export const purposeLimit = 160;
