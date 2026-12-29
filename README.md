<h1 align="center">
  <img src="public/icons/yein-128.png" width="40" align="top" alt=""> 页引
</h1>

<p align="center">
  <a href="https://github.com/zxbdzh/yein/releases/tag/v2.0.1"><img src="https://img.shields.io/badge/v2.0.1-34483B" align="absmiddle" alt="Release v2.0.1"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-C8F24F" align="absmiddle" alt="License: MITNC-1.0"></a>
  <a href="https://github.com/zxbdzh/yein/releases/tag/v2.0.1"><img src="https://img.shields.io/github/downloads/zxbdzh/yein/v2.0.1/yein-2.0.1-chromium.zip?label=ZIP&amp;color=34483B&amp;displayAssetName=false" align="absmiddle" alt="v2.0.1 安装包下载次数"></a>
  <a href="https://github.com/zxbdzh/yein/stargazers"><img src="https://img.shields.io/github/stars/zxbdzh/yein?style=flat&amp;label=Star&amp;color=C8F24F" align="absmiddle" alt="GitHub Stars"></a>
  <br>
  <a href="README.en.md">English</a>
</p>

<h3 align="center">忘了名字，记得用途就好。</h3>

<p align="center">
  用中文搜书签和打开的标签页。记不住 <strong>rembg</strong>？搜「抠图」就行。<br>
  支持 Edge 和 Chrome。搜索在本机完成，无需账号或 AI 密钥。
</p>

<p align="center">
  <strong><a href="#安装">安装指南</a></strong> ·
  <a href="#功能演示">功能演示</a> ·
  <a href="https://github.com/zxbdzh/yein/releases/download/v2.0.0/Yein-30s-v1.mp4">下载&nbsp;30&nbsp;秒宣传片</a>
</p>

<p align="center" id="功能演示">
  <a href="https://github.com/zxbdzh/yein/releases/download/v2.0.0/Yein-30s-v1.mp4" title="下载 30 秒宣传片 · 1080p · 中文字幕"><img src=".github/assets/readme/usage-flow.gif" width="800" alt="在示例标签页中搜「抠图」，选中显示「移除图片背景」的 rembg，按回车切回原标签。点击下载 30 秒宣传片。"></a>
</p>

## 找网页

**页引帮你找回见过的网页，不搜全网。** 记得名字可以直接搜 rembg；只记得它能做什么，搜「抠图」也行。

**标签页还开着？** 打开 [rembg](https://github.com/danielgatis/rembg)，切到另一个标签页。在页引里搜「抠图」，选中标有「已打开」的结果，按 <kbd>Enter</kbd> 回到原标签。

**标签页关了？** 如果存过书签，按回车就能重新打开。没收藏的话，可以[开启历史搜索](#可选设置)，看看本机有没有访问记录。

### 功能速览

| 你记得的线索 | 试试这样找 |
| --- | --- |
| 还开着的页面里有个关键词 | 搜关键词，选中「已打开」的结果，按回车切回原标签 |
| 网页能做什么 | 搜「图片压缩」找 Squoosh，搜「文字识别」找 Tesseract |
| 中文标题的读音 | 输 `koutu` 或首字母 `ktgj`，找标题里有「抠图工具」的网页 |
| 当时为什么收藏 | 搜「春招海报」，找回[为海报挑的配色](#收藏和补用途) |
| 大概哪天看过 | 授权读取历史后，按「今天」「昨天」或「更早」筛选 |

没找到？点「换个说法搜」，页引会在本机用相关词再搜一遍。点「撤销换词」可以回到原结果。

<details>
<summary>键盘操作与快捷键设置</summary>

| 按键 | 操作 |
| --- | --- |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>空格</kbd> | 唤起搜索 |
| <kbd>↑</kbd> / <kbd>↓</kbd> | 选择网页 |
| <kbd>→</kbd> / <kbd>←</kbd> | 展开或收起这条结果的线索 |
| <kbd>Enter</kbd> | 切回已有标签，或重新打开网页 |
| <kbd>Ctrl</kbd> + <kbd>Enter</kbd> | 在新标签打开 |
| <kbd>Esc</kbd> | 清空搜索词 |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>H</kbd> | 收藏当前网页 |

Mac 上用 <kbd>⌘</kbd> 替代 <kbd>Ctrl</kbd>。如果浏览器没有分配建议的快捷键，以页引显示的按键为准。可前往 `edge://extensions/shortcuts` 或 `chrome://extensions/shortcuts` 查看和修改。

</details>

## 收藏和补用途

**收藏时写下用途，下次就能按项目找。**

在 [Coolors](https://coolors.co/151816-497157-c8f24f-f8f5e6-fd8962) 挑好配色，点「收藏此页」存为书签。再点「补用途」，写下 **春招海报**，点「保存」。关掉标签页，再搜这四个字，就能打开同一套配色。

<p align="center">
  <img src=".github/assets/readme/usage-purpose.gif" width="800" alt="给 Coolors 书签补上「春招海报」，关闭标签后按用途重新打开原来的五色配色页">
</p>

<details>
<summary>修改已有书签的用途、右键收藏或更换目录</summary>

- **补写或修改用途。** 打开原网页，清空搜索框，点「已收藏」。页引不会重复收藏，浏览器的星标和 <kbd>Ctrl</kbd> + <kbd>D</kbd> 也照常可用。
- **收藏链接。** 右键点网页或链接，选「收藏此页」或「收藏此链接」。如果网页不允许显示提示，点工具栏图标继续。
- **更换目录。** 页引根据已有书签在本机推荐目录。点「移到」才会移入推荐目录，没点就留在原处。

</details>

## 安装

需要 Chromium 115 或更高版本。请用普通窗口，页引不在隐私窗口中运行。

**[下载页引 v2.0.1（ZIP）](https://github.com/zxbdzh/yein/releases/download/v2.0.1/yein-2.0.1-chromium.zip)**　Edge 和 Chrome 共用一个安装包。页引正在申请上架 Edge 加载项商店。

1. **解压安装包。** 选一个固定的文件夹，安装后不要移动或删除它。
2. **开启开发者模式。** Edge 用户打开 `edge://extensions`，Chrome 用户打开 `chrome://extensions`。
3. **加载扩展。** 点「加载解压缩的扩展」或「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的文件夹。

把页引固定到工具栏。点青柠绿图标，或按 <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>空格</kbd>，试试[搜「抠图」](#找网页)。

<details>
<summary>从 0.1.x 升级或回退：请先备份，不要卸载</summary>

1. 备份旧版扩展文件夹，记下扩展 ID，**停用但不要卸载**旧版。
2. 用新版文件替换原路径下的文件。在同一浏览器、同一份个人资料中重新加载并启用扩展。
3. 确认扩展 ID 没变。换路径加载可能生成新的 ID，导致页引读不到原来的本机数据。

2.0 保留浏览器书签，不再运行旧版的自动整理任务。要回退，请在同一份个人资料中把备份文件恢复到原路径。旧版任务可能恢复运行。

[0.1.9 使用说明](https://github.com/zxbdzh/yein/blob/v0.1.9/README.md) · [2.0 更新说明](docs/releases/2.0.0.md)

</details>

## 可选设置

在搜索框右侧点「…」→「设置」。**默认只搜书签和普通窗口的标签页。** 需要时再开启浏览历史、本机简述或 AI。

<details>
<summary>找回已经关掉、也没收藏的网页</summary>

开启「也搜浏览历史」，按浏览器提示授权。页引只搜索能确认来自这台设备的访问记录。收回授权后，只来自历史的结果和线索会消失。

要按页面简介搜索，可以再开启「本机简述」。这需要历史和网站访问权限。符合条件的网页在前台停留满 10 秒后，页引才会在本机保存主标题和短简介，最多保留 30 天。你可以排除指定网站。关闭功能或收回权限会清除简述。

</details>

<details>
<summary>用自己的 AI 服务补搜，或请它推荐收藏目录</summary>

在「模型」里填写兼容 OpenAI 的接口地址、模型名称和服务商要求的密钥。点「读取模型」可选择模型，点「测试连接」可验证配置。点「保存配置」，按浏览器提示授权。服务商可能收费。

**补搜**　每次点「用模型补搜」并确认后，页引只把当前搜索词发给模型，再用建议的词在本机搜索。

**推荐目录**　另行勾选「收藏时让 AI 推荐目录」并保存。用页引收藏或点「已收藏」时，模型会从现有目录中挑选。点「聊一聊」可以追问原因或纠正用途。没有合适的目录时，可以说「在设计与创作下新建一个 UI 动效目录」。核对父目录、修改名称后，点「新建并移入」才会创建一级目录并移动书签。

首次推荐会发送网页标题、域名、候选目录路径、必要时的页面简介和正文开头最多 2,000 字。追问会带上问题和最近六轮对话，不再重发正文。右键收藏未打开的链接时，页引不访问目标页，也不发送来源页的标题、简介或正文。

</details>

## 常见问题

<details>
<summary>需要 AI 吗？为什么有的用途搜不到？</summary>

不需要。页引找的是已有网页，不会替你搜索整个互联网。先选「全部时间」，确认网页还开着、已收藏，或在获准搜索的本机历史里。试试标题或域名，找到后给书签[补个用途](#收藏和补用途)，下次就能用自己的说法找。

</details>

<details>
<summary>快捷键没反应，或搜索框没有浮在网页上？</summary>

先点工具栏里的页引图标。没分配按键时，清空搜索框，点底部「设置快捷键」。浏览器设置页等受限页面不允许嵌入搜索框，页引可能改用弹窗或新标签页。

</details>

<details>
<summary>为什么要书签权限？会自动改目录或读取全部历史吗？</summary>

页引直接搜索浏览器里的书签，也用这项权限保存网页，不用导入。搜索不会重排目录；点「移到」或「新建并移入」才会移动书签。历史搜索默认关闭，想找没收藏的旧网页时再[单独授权](#可选设置)。

</details>

<details>
<summary>换设备能看到手写用途吗？升级怎么保留数据？</summary>

浏览器可以同步书签，但不会带上页引的本机用途。手动升级时先备份，保留原浏览器个人资料、扩展目录和扩展 ID，不要卸载。详见[安装与升级](#安装)。

</details>

## 隐私

无需注册，没有遥测或使用分析。搜索在本机完成。可选的模型服务会收到哪些内容，见[可选设置](#可选设置)。

- **手写用途留在本机。** 清理浏览历史不会删掉用途。删除对应书签或更改网址时，用途会一起清除。
- **模型不会收到手写用途、浏览历史或截图。** 模型密钥保存在本机，未额外加密。

[隐私政策](docs/privacy.md)

## 反馈与贡献

先看看[已有问题](https://github.com/zxbdzh/yein/issues)和[版本记录](https://github.com/zxbdzh/yein/releases)。提交前请隐去私人网址、账号和密钥。

- **[反馈问题](https://github.com/zxbdzh/yein/issues/new?template=bug_report.yml)**：哪个词没搜到你想找的网页？给一个公开网址，附上搜索词、实际结果和浏览器版本。
- **[提出建议](https://github.com/zxbdzh/yein/issues/new?template=feature_request.yml)**：说说你当时想做什么，哪一步不顺手。
- **[贡献指南](CONTRIBUTING.md)**：从改一句文案、补一个搜索用例开始。指南里有源码位置、验证方法和提 PR 的步骤。

## 开发

<details>
<summary>从源码构建、运行测试和打包</summary>

使用 Node.js 22 和 pnpm 10.15.0。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm build
```

在 Chromium 115 或更高版本中加载 `.output/chrome-mv3`。日常开发用 `pnpm dev`，生成压缩包用 `pnpm zip`。

用 `pnpm typecheck` 和 `pnpm lint` 检查代码，`pnpm test` 运行单元和集成测试。安装好 Playwright 的 Chromium 后，用 `pnpm test:e2e` 验证搜索、切换标签和收藏。

</details>

[术语表](GLOSSARY.md) · [本地搜索与模型边界](docs/adr/0001-local-search-and-query-only-expansion.md) · [早期设计记录](docs/design/2026-12-18-siftmark-2.0.md)

## 致谢与许可

感谢 [Dexie](https://dexie.org/) 提供本地存储工具，感谢 [Lucide](https://lucide.dev/) 提供界面图标。

页引采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)。除第 2 条列出的 Anthropic 等主体外，使用者可按协议复制、修改、分发和商用。再分发时须保留版权声明、许可声明和第 2 条限制。

第三方代码、字体和素材保留各自的许可，见 [第三方声明](THIRD_PARTY_NOTICES.md)。演示中的 [rembg](https://github.com/danielgatis/rembg) 和 [Coolors](https://coolors.co/151816-497157-c8f24f-f8f5e6-fd8962) 标识归各自权利人所有。

<p align="center">
  如果页引帮你找回了那个网页，欢迎在 <a href="https://github.com/zxbdzh/yein"><strong>GitHub 上点个 Star</strong></a>。
</p>
