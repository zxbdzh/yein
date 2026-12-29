import { isSummaryUrlAllowed } from './capture';
import type { FolderQuery } from './folder-query';
import { modelOrigin, requestFolder } from './model';
import { availableFolders, createAndMove, editSaved, readSaved } from './quick-save';
import { contentLimit, questionLimit, type BookmarkRef, type SaveChange, type SavedBookmark } from './save-types';
import { readModel } from './settings';
import { readSummarySettings } from './summaries';

type Source = Pick<chrome.tabs.Tab, 'id' | 'url' | 'active' | 'incognito' | 'pendingUrl' | 'title'>;
interface Chat {
  session: string;
  source: string;
  ref: BookmarkRef;
  expires: number;
  endpoint: string;
  model: string;
  turns: FolderQuery['turns'];
  suggested?: SavedBookmark['suggested'];
  proposal?: { id: string; parent: { id: string; path: string } };
}

export const chatKey = (tabId: number) => 'folder-chat:' + tabId;
const busy = new Set<string>();
const expired = '收藏或目录已变化，请重新打开收藏';
// 被拦下的原因要写明：这类情况重试也不会通过。
const tabUnavailable = '当前标签页不可用（已切走、还在加载或隐私窗口），这次没有 AI 推荐。';
const urlUnavailable = '这个网址不使用 AI 推荐：属于内网或本地地址、被排除的网站，或网址里带登录、支付等字样。';
const titleUnavailable = '这个页面不使用 AI 推荐：标题里有登录、支付或密码等字样。';
const formUnavailable = '这个页面不使用 AI 推荐：页面上有密码框、验证码框或信用卡输入框。';
const movedUnavailable = '这个页面不使用 AI 推荐：收藏后网页地址变了，请回到原页面重新收藏。';
const needsPermission = '请到设置重新保存模型配置并授权';

async function allowed(url: string) {
  const { excludedDomains } = await readSummarySettings();
  return isSummaryUrlAllowed(url, excludedDomains) && !new URL(url).hostname.includes(':');
}

// 收藏已经落盘。模型未配置、未授权或读取失败时仍可补用途和使用本机推荐。
export async function beginChat(saved: SavedBookmark, tab: Source): Promise<SavedBookmark> {
  const blocked = (reply: string): SavedBookmark => ({ ...saved, ai: { status: 'blocked', reply } });
  try {
    const settings = await readModel();
    if (!settings.classify) return { ...saved, ai: { status: 'off' } };
    if (tab.id === undefined || !tab.active || !tab.url || tab.pendingUrl || tab.incognito) return blocked(tabUnavailable);
    if (!await allowed(saved.url)) return blocked(urlUnavailable);
    if (!await chrome.permissions.contains({ origins: [modelOrigin(settings)] })) return blocked(needsPermission);
    const { id, url, parentId } = saved;
    const session = tab.id + ':' + crypto.randomUUID();
    // 短期会话只在浏览器内存中，后台休眠后仍可追问。不同模型之间不转发对话。
    const chat: Chat = {
      session, source: tab.url, ref: { id, url, parentId }, expires: Date.now() + 30 * 60_000,
      endpoint: settings.endpoint, model: settings.model, turns: []
    };
    await chrome.storage.session.set({ [chatKey(tab.id)]: chat });
    return { ...saved, ai: { status: 'ready', session } };
  } catch {
    return blocked('AI 暂不可用，书签已保留');
  }
}

// 只读当前页自身声明的简介和正文节选：标题能说明用途时不取简介，首次推荐才取正文，不读表单值。
function pageIntro(url: string, includeDescription: boolean, includeContent: boolean) {
  // 论坛等页面常带着没显示出来的登录框，不能因此当成登录页；只有实际渲染出来的敏感输入框才算。
  const sensitive = [...document.querySelectorAll('input[type="password"],[autocomplete="one-time-code"],[autocomplete^="cc-"]')]
    .some(field => field.getClientRects().length > 0 && getComputedStyle(field).visibility !== 'hidden');
  if (document.URL !== url) return 'moved';
  if (sensitive) return 'form';
  const description = includeDescription
    ? document.querySelector<HTMLMetaElement>('meta[name="description"],meta[property="og:description"]')?.content.slice(0, 480) ?? ''
    : '';
  let content = '';
  if (includeContent) {
    // 克隆后去掉脚本、表单控件和样式，只留可见文字，避免把输入框里的值发出去。
    const copy = document.body?.cloneNode(true) as HTMLElement | undefined;
    copy?.querySelectorAll('script,style,noscript,template,form,input,textarea,select,button,svg,iframe').forEach(node => node.remove());
    content = (copy?.innerText ?? '').replace(/\s+/g, ' ').trim();
  }
  return { description, content };
}

function plain(text: string, limit = 240) {
  return text.replace(/(?:\w+:\/\/|www\.)\S+|(?:[\w-]+\.)+[\w-]+[/?#]\S*/giu, '')
    .replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, limit);
}

async function pageFields(tab: Source, url: string, tabId: number, includeContent: boolean) {
  // 右键收藏未打开的链接时，宿主页的标题和简介与目标无关，也不主动访问目标。
  if (tab.url !== url) return { title: '' };
  const title = plain(tab.title ?? '');
  if (/\b(?:log[ -]?in|sign[ -]?in|checkout|payment|banking|billing|password)\b|登录|登陆|支付|收银台|密码/i.test(title)) {
    throw new Error(titleUnavailable);
  }
  const brief = title.length < 18 || /^(?:首页|主页|home|welcome|untitled)\b/iu.test(title);
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId }, func: pageIntro, args: [url, brief, includeContent]
  }).catch(() => []);
  if (frame?.result === 'moved') throw new Error(movedUnavailable);
  if (frame?.result === 'form') throw new Error(formUnavailable);
  const result = frame?.result as { description?: unknown; content?: unknown } | undefined;
  const description = typeof result?.description === 'string' ? plain(result.description) : '';
  const content = includeContent && typeof result?.content === 'string' ? plain(result.content, contentLimit) : '';
  return { title, ...(description ? { description } : {}), ...(content ? { content } : {}) };
}

// 只认本轮用户的请求，不从网页、模型答复或先前回合触发新建。
function requestsFolder(question: string) {
  return !/(?:不(?:要|用|想|能|必)|别|禁止|取消|无需).{0,6}(?:建|创)|\b(?:don't|do not|never)\b/iu.test(question)
    && /新建|创建|建(?:一?个|一下|立|目录|文件夹)|\b(?:create|make|add)\b.*\bfolder\b/iu.test(question);
}

async function candidates(text: string, asParent: boolean) {
  const folders = (await availableFolders(asParent)).filter(f => f.path.length <= 180 && f.path === plain(f.path));
  if (folders.length <= 64) return folders;
  // 大目录树只发送有限候选，用户追问中明确提到的目录放在前面。
  const query = text.toLowerCase();
  const words = [...new Set(query.match(/[a-z0-9]+|\p{Script=Han}/gu))];
  const ranked = folders.map(folder => {
    const name = folder.path.split(' / ').at(-1)!.toLowerCase();
    const score = query.includes(name) ? 1000 : words.filter(word => name.includes(word)).length;
    return { folder, score };
  });
  return ranked.sort((a, b) => b.score - a.score).slice(0, 64).map(item => item.folder);
}

// 等待回复和点击移动之间用户可能撤权，旧窗口不能继续沿用原授权。
async function authorizedModel(chat: Chat) {
  const settings = await readModel();
  if (!settings.classify || settings.endpoint !== chat.endpoint || settings.model !== chat.model
    || !await chrome.permissions.contains({ origins: [modelOrigin(settings)] })) throw new Error(needsPermission);
  if (!await allowed(chat.ref.url)) throw new Error(urlUnavailable);
  return settings;
}
const leaf = (path: string) => path.split(' / ').at(-1)!.toLowerCase();

// 理由点名了别的候选目录、却没提选中的目录，说明按钮和理由对不上，不能给移动按钮。
function agrees(reply: string, chosen: string, folders: string[]): boolean {
  const text = reply.toLowerCase();
  if (text.includes(leaf(chosen))) return true;
  return !folders.some(folder => folder !== chosen && [...leaf(folder)].length >= 3 && text.includes(leaf(folder)));
}

type ChatChange = Extract<SaveChange, { session: string }>;
export async function respondToChat(ref: BookmarkRef, change: ChatChange): Promise<SavedBookmark> {
  const { session } = change;
  if (!session || typeof session !== 'string' || Object.keys(change).length !== 2 || busy.has(session)) {
    throw new Error('请等待当前推荐完成后再试');
  }
  const tabId = Number(session.split(':')[0]);
  const key = chatKey(tabId);
  const load = async (): Promise<Chat> => {
    const chat: Chat | undefined = (await chrome.storage.session.get(key))[key];
    if (!chat || chat.session !== session || chat.expires <= Date.now() || chat.ref.id !== ref.id
      || chat.ref.url !== ref.url || chat.ref.parentId !== ref.parentId) throw new Error(expired);
    return chat;
  };
  busy.add(session);
  try {
    const chat = await load();
    if ('create' in change) {
      const plan = chat.proposal;
      if (!plan || change.create?.proposal !== plan.id) throw new Error('新建方案已失效，请重新提问');
      const tab = await chrome.tabs.get(tabId);
      if (!tab.active || tab.pendingUrl || tab.incognito || tab.url !== chat.source) throw new Error(expired);
      await authorizedModel(chat);
      await load();
      const moved = await createAndMove(ref, plan.parent, change.create.name);
      if ((await chrome.storage.session.get(key))[key]?.session === session) await chrome.storage.session.remove(key);
      return moved;
    }
    if ('moveTo' in change) {
      await authorizedModel(chat);
      if (!chat.suggested || change.moveTo !== chat.suggested.id) throw new Error('请重新选择推荐目录');
      const moved = await editSaved(ref, { moveTo: change.moveTo, path: chat.suggested.path }, chat.suggested);
      await chrome.storage.session.remove(key);
      return moved;
    }
    if (typeof change.ask !== 'string' || change.ask.length > questionLimit) throw new Error('提问过长');
    const question = plain(change.ask, questionLimit);
    if (change.ask.trim() && !question) throw new Error('请用文字说明想怎么分类');
    if (chat.proposal) {
      delete chat.proposal;
      await chrome.storage.session.set({ [key]: chat });
    }
    const [tab, saved] = await Promise.all([chrome.tabs.get(tabId), readSaved(ref)]);
    if (!tab.active || tab.incognito || tab.pendingUrl || tab.url !== chat.source || !await allowed(ref.url)) throw new Error(expired);
    const page = await pageFields(tab, ref.url, tabId, chat.turns.length === 0);
    const creating = requestsFolder(question);
    const folders = await candidates([question, ...chat.turns.map(turn => turn.question), page.title, page.description].join(' '), creating);
    const settings = await authorizedModel(chat);
    await load();
    const paths = folders.map(item => item.path);
    const advice = !folders.length && !creating
      ? { folder: null, reply: '还没有可选的自建目录，书签先留在原处。' }
      : await requestFolder(settings, {
        ...page, domain: new URL(ref.url).hostname, folders: paths, turns: chat.turns, question, creating
      });
    if (!creating && advice.folder && !agrees(advice.reply, advice.folder, paths)) {
      throw new Error('AI 给的目录和理由对不上，已改用本机推荐');
    }
    // 等模型期间可能已切页、关闭提示或改了书签，迟到的答复不得覆盖新会话。
    const latest = await readSaved(ref);
    const choice = advice.folder === null ? undefined : folders.find(item => item.path === advice.folder);
    const ai: NonNullable<SavedBookmark['ai']> = { status: 'ready', session, reply: advice.reply };
    chat.suggested = creating || choice?.id === saved.parentId ? undefined : choice;
    if (creating && advice.name) {
      const parent = choice ?? (await availableFolders(true)).find(item => item.id === saved.parentId);
      if (!parent) throw new Error('请指定一个可写的父目录');
      const id = crypto.randomUUID();
      chat.proposal = { id, parent };
      ai.proposal = { id, parent: parent.path, name: advice.name };
    }
    await authorizedModel(await load());
    chat.turns = [...chat.turns.slice(-5), { question, answer: advice.reply, folder: creating ? null : choice?.path ?? null }];
    await chrome.storage.session.set({ [key]: chat });
    return { ...latest, suggested: chat.suggested, ai };
  } finally {
    busy.delete(session);
  }
}
