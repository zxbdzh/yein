export interface FolderQuery {
  title: string;
  domain: string;
  description?: string;
  /** 网页正文节选，只在首次推荐时发送，用来判断实际用途。 */
  content?: string;
  folders: string[];
  turns: { question: string; answer: string; folder: string | null }[];
  question: string;
}

export interface FolderAdvice {
  /** 选中的目录完整路径（必在本次候选列表里），无法推荐时为 null。 */
  folder: string | null;
  reply: string;
}
