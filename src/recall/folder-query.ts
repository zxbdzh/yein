export interface FolderQuery {
  title: string;
  domain: string;
  description?: string;
  folders: string[];
  turns: { question: string; answer: string; folder: string | null }[];
  question: string;
}

export interface FolderAdvice {
  /** 仅限本次候选列表的下标，无法推荐时为 null。 */
  index: number | null;
  reply: string;
}
