# <img src="public/icons/yein-128.png" width="44" height="44" align="middle" alt=""> 页引 · 按用途找网页

[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-C8F24F)](LICENSE)

「上回那个抠图的网站，叫什么来着？」在页引里搜 **抠图**，就能从书签和打开的标签页里找到 `danielgatis/rembg`。按下回车，回到刚才用过的那一页。

[![搜「抠图」，选中显示「移除图片背景」的 rembg，回车切回原标签](.github/assets/readme/usage-flow.gif)](https://github.com/zxbdzh/yein/releases/download/v2.0.0/Yein-30s-v1.mp4 "下载 30 秒宣传片")

**[下载 30 秒宣传片 · 1080p · 中文字幕](https://github.com/zxbdzh/yein/releases/download/v2.0.0/Yein-30s-v1.mp4)**

**忘了名字，记得用途就好。** 页引在本机搜索，装好就能用，无需账号或 AI 密钥。动图使用的是示例标签页。

[下载 v2.0.0](https://github.com/zxbdzh/yein/releases/tag/v2.0.0) · [安装](#安装) · [找网页](#找网页) · [收藏和补用途](#收藏和补用途) · [可选设置](#可选设置) · [隐私](#隐私) · [开发](#开发) · [English](README.en.md)

## 安装

**页引正在申请上架 Microsoft Edge 加载项商店。** 现在可以先从 GitHub 安装，Edge 和 Chrome 共用一个安装包。

1. 下载 [yein-2.0.0-chromium.zip](https://github.com/zxbdzh/yein/releases/download/v2.0.0/yein-2.0.0-chromium.zip)，解压到准备长期保留的文件夹。
2. 在 Edge 地址栏输入 `edge://extensions`，或在 Chrome 输入 `chrome://extensions`，开启开发者模式。
3. 点「加载解压缩的扩展」或「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的文件夹。把页引固定到工具栏，点青柠绿图标就能搜索。

<details>
<summary>从 0.1.x 升级，怎样保留原来的数据？</summary>

先备份旧版扩展文件夹，记下扩展 ID，**不要先卸载**。停用旧版，用新包的内容替换原路径下的扩展文件。在同一浏览器、同一份个人资料中重新加载并启用，确认扩展 ID 没变。换路径加载可能生成新的 ID，导致页引读不到原来的本机数据。

2.0 保留浏览器里的书签，不再运行旧版的自动整理任务。需要回退时，沿用相同路径和个人资料，换回备份的文件。旧版任务可能恢复运行。参见 [0.1.9 说明](https://github.com/zxbdzh/yein/blob/v0.1.9/README.md) 和 [2.0 更新说明](docs/releases/2.0.0.md)。

</details>

## 找网页

打开 [rembg](https://github.com/danielgatis/rembg)，切到另一个标签页，点页引，输入「抠图」。选中标有「已打开」的 rembg，按回车就回到了原标签。网页关了但留有书签时，回车会重新打开它。

| 还记得什么 | 可以怎么搜 |
| --- | --- |
| 要做的事 | 搜「图片压缩」找 Squoosh，搜「文字识别」找 Tesseract |
| 中文标题 | 标题里有「抠图工具」，输 `koutu` 或 `ktgj` 也能找到 |
| 大概哪天用过 | 授权浏览历史后，按「今天」「昨天」或「更早」筛选 |
| 自己写过的用途 | 搜「春招海报」，找回当时存下的配色 |

没找到时，点「换个说法搜」，页引会在本机用相关词再找一遍。点「撤销换词」可回到原结果。没收藏又关掉的网页，需要有可用的本机浏览历史才可能找到。

<details>
<summary>用键盘找网页，或修改快捷键</summary>

| 按键 | 操作 |
| --- | --- |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>空格</kbd> | 唤起搜索 |
| <kbd>↑</kbd> / <kbd>↓</kbd> | 选择网页 |
| <kbd>→</kbd> / <kbd>←</kbd> | 展开或收起这条结果的线索 |
| <kbd>Enter</kbd> | 切回已有标签，或重新打开网页 |
| <kbd>Ctrl</kbd> + <kbd>Enter</kbd> | 在新标签打开 |
| <kbd>Esc</kbd> | 清空搜索词 |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>H</kbd> | 收藏当前网页 |

Mac 上用 <kbd>⌘</kbd> 替代 <kbd>Ctrl</kbd>。浏览器可能没分配建议的组合键，请以页引里显示的按键为准。去 `edge://extensions/shortcuts` 或 `chrome://extensions/shortcuts` 可以查看和修改。

</details>

## 收藏和补用途

比如你在 [Coolors](https://coolors.co/151816-497157-c8f24f-f8f5e6-fd8962) 看中一套配色，打算用来做春招海报。点 **「收藏此页」** 就存好了书签。再点「补用途」，写下 **春招海报**，点「保存」。下次即使忘了网站叫什么，也能搜这四个字找回来。

![在 Coolors 书签上写下「春招海报」，关掉标签，再搜同一句话重新打开原来的五色配色页](.github/assets/readme/usage-purpose.gif)

- **已经收藏过**，打开原网页，清空搜索框，点「已收藏」就能补写或修改用途，不会重复收藏。浏览器的星标和 `Ctrl+D` 照常使用。
- **想顺手存个链接**，在网页或链接上点右键，选「收藏此页」或「收藏此链接」。如果网页不允许显示提示，点工具栏图标继续。
- **想换个目录**，可以看看页引根据已有书签给出的本机建议。只有点「移到」才会移动。没有合适的目录时，书签留在原处。

## 可选设置

从搜索框右侧的「…」打开「设置」。浏览历史、本机简述和 AI 都可以按需开启。

<details>
<summary>找回没收藏、已经关掉的网页</summary>

开启「也搜浏览历史」，按浏览器提示授权。页引只搜索能确认来自这台设备的访问记录。收回授权后，只来自历史的结果和线索会消失。

如果还想按页面简介搜索，可单独开启「本机简述」，需要历史和网站访问权限。普通网页在前台停留满 10 秒后，页引才会保存主标题和短简介，最多保留 30 天。可以排除指定网站，关闭功能或收回权限会清除简述。

</details>

<details>
<summary>用自己的 AI 服务补搜，或商量书签放在哪儿</summary>

在「模型」里填写兼容 OpenAI 的接口地址、模型名称和服务商要求的密钥。可以点「读取模型」选取名称，点「测试连接」检查配置。点「保存配置」，按浏览器提示授权。服务商可能收费。

- 想多试几种说法，可以点 **「用模型补搜」**。每次确认后，页引只把当前搜索词发给模型，再用模型建议的词在本机搜索。
- 想让模型推荐目录，单独勾选 **「收藏时让 AI 推荐目录」** 并保存。用页引收藏或点「已收藏」时，页引会请模型从已有目录中挑选。点「聊一聊」可以追问「为什么放这里」，也可以告诉它「这套配色是给春招用的」。最后由你决定是否点「移到」。

开启推荐后，首次请求会发送网页标题、域名、候选目录路径、必要时的页面简介和正文开头最多 2,000 字。追问会带上问题和最近六轮对话，不再重发正文。右键收藏未打开的链接时，不访问目标页，也不发送来源页的标题、简介或正文。

</details>

## 隐私

默认只搜书签和普通窗口的标签页。手写用途存在本机，删除对应书签或更换网址时会清除，清理浏览历史不会删掉用途。页引不会把手写用途、浏览历史或截图交给模型。模型密钥保存在本机，未额外加密。

[隐私政策](docs/privacy.md) · [反馈问题](https://github.com/zxbdzh/yein/issues)

## 开发

使用 Node.js 22 和 pnpm 10.15.0。在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm build
```

在 Chromium 115 或更高版本中加载 `.output/chrome-mv3`。日常开发用 `pnpm dev`，生成压缩包用 `pnpm zip`。

用 `pnpm typecheck` 和 `pnpm lint` 检查代码，`pnpm test` 运行单元和集成测试。安装好 Playwright 的 Chromium 后，用 `pnpm test:e2e` 验证搜索、切换标签和收藏。

[术语表](GLOSSARY.md) · [本地搜索与模型边界](docs/adr/0001-local-search-and-query-only-expansion.md) · [早期设计记录](docs/design/2026-12-18-siftmark-2.0.md)

## 许可

页引采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)。除第 2 条列出的 Anthropic 等主体外，使用者可按协议复制、修改、分发和商用。再分发时须保留版权声明、许可声明和第 2 条限制。

第三方代码、字体和素材保留各自的许可，见 [第三方声明](THIRD_PARTY_NOTICES.md)。演示中的 [rembg](https://github.com/danielgatis/rembg) 和 [Coolors](https://coolors.co/151816-497157-c8f24f-f8f5e6-fd8962) 标识归各自权利人所有。
