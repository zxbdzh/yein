<div align="center">

<img src="assets/icons/siftmark-128.png" alt="Siftmark" width="96" height="96" />

# Siftmark

[English](README.en.md)

**2.0 · 页引：收藏后可和 AI 商量放在哪个目录，点「移到」才会移动。**

</div>

点扩展图标或用浏览器已分配的快捷键打开搜索。输入「抠图」试试。用上下键选中网页，按 `→` 展开线索，按 `←` 收起，回车回到原标签或新开网页。建议快捷键为 `Ctrl+Shift+空格`，实际按键以弹窗显示为准。

- 在弹窗点「收藏此页」，或右键收藏网页、链接。收藏当前页的默认快捷键是 `Ctrl+Shift+H`，可在 `edge://extensions/shortcuts`（Chrome 为 `chrome://extensions/shortcuts`）查看和改键。
- 书签立即存入浏览器。点「补用途」写下「给商品图换白底」，下次可以直接搜这句话。默认只在本机推荐目录，忽略提示就保留原位置。
- 在设置中填好模型，勾选「收藏时让 AI 推荐目录」并点「保存配置」。已有补搜配置也要单独勾选。收藏后点「聊一聊」，可以问「为什么放这里」，或说「我想找的是远控工具，别按论坛分」。确认后点「移到」。只推荐已有目录，不新建，不批量整理。
- 快捷键和右键操作使用当前页的临时访问权显示提示。若网页禁止显示提示，点扩展图标继续。浏览器星标和 `Ctrl+D` 照常使用。网页已收藏时，打开原网页，在插件弹窗点「已收藏」可补用途。若已开启 AI 推荐，此时还会重新询问模型，不会重复建书签。
- 默认搜索原生书签和普通标签。手写用途只保存在本机，随书签删除或网址更换而清除。清理历史或过期简述不会清除手写用途。
- 「也搜浏览历史」只加入能确认来自本机的访问。设置中可另开网页简述，前台停留满 10 秒才提取短文字，最多保留 30 天。
- 「换个说法搜」在本机执行。确认模型补搜时才会把当前搜索词发给模型。开启收藏推荐后，从插件收藏还会发送网页标题、域名、候选目录路径、必要时的页面简介和网页正文开头 2000 字（仅首次推荐）。主动提问会发送问题及近期对话，不再重发正文。右键存链接时不抓取目标页，不发送来源页的标题或简介。手写用途、浏览历史和截图不参与分类。模型配置和简述独立保存在本机，未额外加密。完整说明见[隐私政策](docs/privacy.md)。

## 本地试用

使用 Node.js 22 和 pnpm 10.15.0，运行 `pnpm install --frozen-lockfile`、`pnpm build`。在 Chromium 115 及以上版本的扩展管理页开启开发者模式，加载已解压的 `.output/chrome-mv3`。运行 `pnpm zip` 可生成分发包。

新路径加载的扩展可能获得不同的扩展 ID，无法直接读取原来的扩展数据。验证升级或回退需沿用同一扩展 ID 和浏览器资料，不要先卸载旧版。2.0 不执行旧版整理任务。回退后旧版可恢复其原有行为。

[设计与发布验收](docs/design/2026-12-18-siftmark-2.0.md) · [本地搜索与模型边界](docs/adr/0001-local-search-and-query-only-expansion.md)

<details>
<summary>旧版 0.1.x 说明和截图，仅供回退参考</summary>

---

## 它解决什么

浏览器原生书签流程太慢：手动选文件夹、起标题、之后再也找不到。Siftmark 把收藏变成一条 Agent 管线——你照常 `Ctrl+D`，AI 出整理方案，本地执行器落地，你只需要审批或忽略。

- 原生 `Ctrl+D` / 浏览器星标是主入口；`Ctrl+Shift+S` 与右键收藏复用同一条 Agent 管线
- 书签始终先写入 Chromium：安全方案自动归类，风险方案移入待整理箱并弹出网页审批浮层
- **模型只生成结构化方案**，移动、改名、新建目录、重复合并、撤销全部由本地确定性执行器完成
- 可选睡眠回顾：空闲时从已解决结果中提炼弱偏好，只影响未来建议，不直接动书签
- Popup 只显示待处理队列与最近结果；Side Panel 承载收藏 Agent 的持续对话与方案调整

## 截图

> 界面预览：设计阶段配色方案（A / B / C）。

<table>
  <tr>
    <td width="33%" align="center"><img src="design/previews/siftmark-palette-a.png" alt="配色方案 A" /><sub><b>方案 A</b></sub></td>
    <td width="33%" align="center"><img src="design/previews/siftmark-palette-b.png" alt="配色方案 B" /><sub><b>方案 B</b></sub></td>
    <td width="33%" align="center"><img src="design/previews/siftmark-palette-c.png" alt="配色方案 C" /><sub><b>方案 C</b></sub></td>
  </tr>
</table>

## 功能

- 🗂 **管理器** — 虚拟化文件夹树与书签列表、详情编辑、本地/语义搜索、审核、草稿、通知、统计
- 🤖 **收藏 Agent** — 结构化方案 + 本地执行器；风险操作必须经你审批
- 📏 **本地规则** — 按域名、URL、标题、来源文件夹移动、加标签、跳过 AI 或送入待整理箱
- 🧹 **特殊文件夹** — 归档、回收站、待整理箱通过原生书签 ID 绑定；删除绑定文件夹即暂停相关流程
- 💾 **备份恢复** — Siftmark JSON/ZIP、浏览器 Bookmark HTML、MarkAI JSON 导入，含密钥的加密 `.siftmark-backup`；分级重置永不删除原生书签

## 安装

当前版本 `0.1.4`，提供开发者模式构建，不提交 Chrome Web Store 或 Edge Add-ons。

要求 Node.js 22 + pnpm 10：

```powershell
git clone https://github.com/zxbdzh/Siftmark.git
cd Siftmark
corepack enable
pnpm install --frozen-lockfile
pnpm build
```

- **Chrome**：`chrome://extensions` → 启用开发者模式 → 加载已解压的扩展程序 → 选择 `.output/chrome-mv3`
- **Edge**：`edge://extensions` → 启用开发人员模式 → 加载解压缩的扩展 → 选择同一目录

首次打开设置页会进入五步引导，每一步均可跳过；未配置模型时原生书签仍会立即保存。

### 权限说明

生产构建请求：`bookmarks` / `storage` / `tabs` / `scripting` + `<all_urls>` / `contextMenus` / `alarms` / `idle` / `sidePanel`；`notifications` 可选。API Key 以原值保存在 `chrome.storage.local`，模型请求直连你配置的服务商。详见 [权限与隐私](docs/privacy-and-permissions.md)。

## 开发

```powershell
pnpm dev            # 开发
pnpm typecheck      # 类型检查
pnpm lint           # ESLint
pnpm test           # vitest
pnpm test:e2e       # Playwright（本地确定性夹具，无需真实 API Key）
pnpm zip            # 打包发布产物
```

开发约定、测试结构和新增模型预置方法见 [开发指南](docs/development.md) 与 [模型协议](docs/model-protocols.md)。

## 文档

- [用户指南](docs/user-guide.md) · [开发指南](docs/development.md) · [架构说明](docs/architecture.md)
- [收藏 Agent 设计](docs/design/2026-08-11-capture-agent.md) · [模型协议](docs/model-protocols.md)
- [备份与恢复](docs/backup-and-restore.md) · [权限与隐私](docs/privacy-and-permissions.md)
- [外部 AI / MCP 安装与使用](docs/mcp.md)：可选 Windows 本机组件，按目录授权的收藏检索与单条管理
- [正文知识库](docs/knowledge.md)：可选正文保存、分块引用与本机向量检索
- [性能基线](docs/testing/performance-baseline.md) · [Chrome 人工验收](docs/testing/manual-chrome.md) · [Edge 人工验收](docs/testing/manual-edge.md)

</details>

## 许可

本仓库未授予 Siftmark 源码的开源许可证。第三方代码、字体和素材保留各自许可证，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
