export interface SavedBookmark {
  id: string;
  url: string;
  title: string;
  parentId: string;
  folder: string;
  purpose: string;
  created: boolean;
  suggested?: { id: string; path: string };
}

export type BookmarkRef = Pick<SavedBookmark, 'id' | 'url' | 'parentId'>;
export type SaveChange = { purpose: string } | { moveTo: string };
export const purposeLimit = 160;
