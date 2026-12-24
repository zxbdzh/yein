# <img src="public/icons/yein-128.png" width="44" height="44" align="middle" alt=""> PageCue (页引) · Find pages by what they do

[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-C8F24F)](LICENSE)

What was that site for removing backgrounds? Type **抠图** (remove a background) in PageCue and look for `danielgatis/rembg` among your bookmarks and open tabs. Press Enter to jump back to the tab you were using.

[![Search for 抠图, select rembg with the hint 移除图片背景 (remove an image background), then press Enter to switch to the open tab](.github/assets/readme/usage-flow.gif)](https://github.com/zxbdzh/yein/releases/download/v2.0.0/Yein-30s-v1.mp4 "Download the 30-second video")

**[Download the 30-second video · 1080p · Chinese audio and subtitles](https://github.com/zxbdzh/yein/releases/download/v2.0.0/Yein-30s-v1.mp4)**

**Remember the task, even if you forget the name.** Search runs on your device. No account or API key is required. The demo uses sample tabs. The extension appears as **页引** in your browser and its interface is in Chinese.

[Download v2.0.0](https://github.com/zxbdzh/yein/releases/tag/v2.0.0) · [Install](#install) · [Search](#search) · [Save a page](#save-a-page) · [Settings](#settings) · [Privacy](#privacy) · [Development](#development) · [中文](README.md)

## Install

**The Microsoft Edge Add-ons listing is pending.** For now, use the same GitHub package for Edge and Chrome.

1. Download [yein-2.0.0-chromium.zip](https://github.com/zxbdzh/yein/releases/download/v2.0.0/yein-2.0.0-chromium.zip) and extract it to a folder you plan to keep.
2. Open `edge://extensions` in Edge or `chrome://extensions` in Chrome and enable **Developer mode**.
3. Click **Load unpacked** and select the folder that directly contains `manifest.json`. Pin the extension and click the lime green icon to search.

<details>
<summary>Upgrading an unpacked copy from 0.1.x</summary>

Back up the old extension folder and note its extension ID. **Keep the existing installation.** Disable it, replace the files at the original path, then reload and enable the extension in the same browser profile. Check that the ID is unchanged. A different path can give the extension a new ID and cut off access to its previous local data.

Your browser bookmarks stay in place. Version 2.0 stops the old automatic filing tasks. To roll back, restore the previous files at the same path in the same profile. The old tasks may resume. See the [0.1.9 guide](https://github.com/zxbdzh/yein/blob/v0.1.9/README.en.md) and [2.0 release notes](docs/releases/2.0.0.md) (Chinese).

</details>

## Search

To try the first demo, open [rembg](https://github.com/danielgatis/rembg), switch to another tab, then search for **抠图** in 页引. Press Enter on the result marked **已打开** (already open). If the page is bookmarked and its tab has closed, Enter opens it again.

| What you remember | What to try |
| --- | --- |
| A task | Search for 图片压缩 (compress images) to find Squoosh or 文字识别 (recognize text) to find Tesseract |
| A Chinese title | Type `koutu` or the initials `ktgj` to find 抠图工具 |
| When you used it | With history access, filter by today, yesterday or earlier |
| A note you wrote | Search for 春招海报 (spring recruitment poster) to recover the palette you saved |

Try **换个说法搜** to include related terms locally. **撤销换词** restores the original results. A closed page with no bookmark needs an available local history entry to appear.

<details>
<summary>Keyboard controls and changing shortcuts</summary>

| Key | Action |
| --- | --- |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> | Open search |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Select a result |
| <kbd>→</kbd> / <kbd>←</kbd> | Show or hide details |
| <kbd>Enter</kbd> | Switch to the tab or open the page |
| <kbd>Ctrl</kbd> + <kbd>Enter</kbd> | Open in a new tab |
| <kbd>Esc</kbd> | Clear the query |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>H</kbd> | Bookmark the current page |

On Mac, use <kbd>⌘</kbd> in place of <kbd>Ctrl</kbd>. The browser may assign different shortcuts or leave them unassigned. Check the search panel or edit them at `edge://extensions/shortcuts` or `chrome://extensions/shortcuts`.

</details>

## Save a page

Found a [Coolors palette](https://coolors.co/151816-497157-c8f24f-f8f5e6-fd8962) for a recruitment poster? Click **收藏此页** to bookmark it immediately. Choose **补用途**, type **春招海报** and click **保存**. You can now find it by that phrase even if the site’s name slips your mind.

![Save a Coolors palette with the note 春招海报, close the tab, then search for the note and reopen the same palette](.github/assets/readme/usage-purpose.gif)

- **Already bookmarked?** Open the page, clear the query and click **已收藏** to add or edit a note. This keeps the original bookmark. The browser star and `Ctrl+D` still work.
- **Saving a link?** Right-click a page or link and choose **收藏此页** or **收藏此链接**. If the site blocks the prompt, click the toolbar icon to continue.
- **Choosing a folder?** Local suggestions use your existing bookmarks. The bookmark stays put until you click **移到** (move).

## Settings

Open **… → 设置** from the search panel. History, page summaries and AI features are optional.

<details>
<summary>Find closed pages you never bookmarked</summary>

Enable **也搜浏览历史** and grant access. Only visits confirmed to be local to this device qualify. Revoking access removes history-only results and clues.

You can also turn on **本机简述**. This requires history and site access. After an eligible page spends 10 seconds in the foreground, the extension stores its main heading and short description locally for up to 30 days. You can exclude sites. Turning the feature off or revoking access clears the summaries.

</details>

<details>
<summary>Ask your own AI provider for search terms or a folder suggestion</summary>

In **模型**, enter an OpenAI-compatible endpoint, model name and key if required. You can load models with **读取模型** and test the connection with **测试连接**. Click **保存配置** and grant access when prompted. Your provider may charge for requests.

- **用模型补搜** sends the current query after you confirm each time. The extension searches for the suggested terms on your device.
- To get folder suggestions, enable **收藏时让 AI 推荐目录** separately and save. Saving through 页引 or clicking **已收藏** now requests a suggestion. Click **聊一聊** to ask why a folder fits or explain your plans. Only existing folders are suggested. Click **移到** to move the bookmark.

The first recommendation request can include the title, domain, candidate folder paths, a description if needed and up to the first 2,000 characters of page text. Follow-ups include your question and up to six recent exchanges without resending the page text. Saving an unopened link via the context menu leaves the target unopened and excludes the source page’s title, description and text.

</details>

## Privacy

By default, search covers bookmarks and ordinary tabs. Notes stay on this device until cleared, the bookmark is deleted or its URL changes. Clearing history leaves notes intact. Notes, history and screenshots are excluded from model requests. Model keys are stored locally without additional encryption.

[Privacy policy (Chinese)](docs/privacy.md) · [Report an issue](https://github.com/zxbdzh/yein/issues)

## Development

Use Node.js 22 and pnpm 10.15.0. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
```

Load `.output/chrome-mv3` in Chromium 115 or later. Use `pnpm dev` for development and `pnpm zip` for a distribution archive.

Run `pnpm typecheck` and `pnpm lint` to check the code, then `pnpm test` for unit and integration tests. With Playwright’s Chromium installed, `pnpm test:e2e` checks search, tab switching and saving bookmarks.

[Glossary](GLOSSARY.md) · [Local search and model access](docs/adr/0001-local-search-and-query-only-expansion.md) · [Early design notes](docs/design/2026-12-18-siftmark-2.0.md) (Chinese)

## License

PageCue is licensed under [MIT + NO CLAUDE (MITNC-1.0)](LICENSE). You may copy, modify, distribute and sell the work under its terms unless you are Anthropic or another party excluded by Section 2. Redistributions must retain the copyright notice, permission notice and Section 2.

Third-party code, fonts and assets retain their respective licenses. See [third-party notices](THIRD_PARTY_NOTICES.md). The [rembg](https://github.com/danielgatis/rembg) and [Coolors](https://coolors.co/151816-497157-c8f24f-f8f5e6-fd8962) marks in the demos belong to their respective owners.
