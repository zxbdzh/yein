<h1 align="center">
  <img src="public/icons/yein-128.png" width="40" align="top" alt=""> PageCue (页引)
</h1>

<p align="center">
  <a href="https://github.com/zxbdzh/yein/releases/tag/v2.1.0"><img src="https://img.shields.io/badge/v2.1.0-34483B" align="absmiddle" alt="Release v2.1.0"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-C8F24F" align="absmiddle" alt="License: MITNC-1.0"></a>
  <a href="https://github.com/zxbdzh/yein/releases/tag/v2.1.0"><img src="https://img.shields.io/github/downloads/zxbdzh/yein/v2.1.0/yein-2.1.0-chromium.zip?label=ZIP&amp;color=34483B&amp;displayAssetName=false" align="absmiddle" alt="v2.1.0 ZIP downloads"></a>
  <a href="https://github.com/zxbdzh/yein/stargazers"><img src="https://img.shields.io/github/stars/zxbdzh/yein?style=flat&amp;label=Star&amp;color=C8F24F" align="absmiddle" alt="GitHub Stars"></a>
  <br>
  <a href="README.md">中文</a>
</p>

<h3 align="center">Find pages by what they do.</h3>

<p align="center">
  Search bookmarks and open tabs in Chinese. Type <strong>抠图</strong> (remove a background) to find <strong>rembg</strong>.<br>
  Runs locally in Edge and Chrome. No account or API key needed.
</p>

<p align="center">
  <strong><a href="#install">Install</a></strong> ·
  <a href="#demos">Demos</a> ·
  <a href="https://github.com/zxbdzh/yein/releases/download/v2.0.0/Yein-30s-v1.mp4">Download&nbsp;30s&nbsp;video</a>
</p>

<p align="center" id="demos">
  <a href="https://github.com/zxbdzh/yein/releases/download/v2.0.0/Yein-30s-v1.mp4" title="Download the 30-second video · 1080p · Chinese audio and subtitles"><img src=".github/assets/readme/usage-flow.gif" width="800" alt="Search sample tabs for 抠图 and press Enter to return to rembg. Click to download the 30-second video."></a>
</p>

## Search

**PageCue finds pages you’ve already seen.** It won’t search the open web. A title search works for “rembg”; PageCue also recognizes what you call the task, **抠图**.

**Switch back to an open tab.** Open [rembg](https://github.com/danielgatis/rembg), then switch to another tab. Open PageCue, type **抠图** and select the result marked **已打开** (already open). Press <kbd>Enter</kbd> to return to that tab.

**Reopen a closed tab.** If you saved a bookmark, Enter opens it again. For a closed page you never saved, you’ll need [history search](#settings) and a visit recorded on this device.

### What you can search for

| What you remember | What to try |
| --- | --- |
| A word in an open tab | Type a keyword and press Enter on an open result to switch back |
| A task | Search for 图片压缩 (compress images) to find Squoosh or 文字识别 (recognize text) to find Tesseract |
| The sound of a Chinese title | Type `koutu` or the initials `ktgj` to match 抠图工具 |
| Why you saved it | Search for 春招海报 (spring recruitment poster) to find [the palette you picked](#save-a-page) |
| When you visited | [Enable history search](#settings), then filter by today, yesterday or earlier |

No match? **换个说法搜** tries related terms on your device. **撤销换词** restores the original results.

<details>
<summary>Keyboard controls and shortcuts</summary>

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

**Find a palette by the project you saved it for.**

Pick a [Coolors palette](https://coolors.co/151816-497157-c8f24f-f8f5e6-fd8962) and click **收藏此页** (bookmark this page). Choose **补用途** (add a note), type **春招海报** (spring recruitment poster) and click **保存** (save). Close the tab. Search for **春招海报** to reopen that exact palette.

<p align="center">
  <img src=".github/assets/readme/usage-purpose.gif" width="800" alt="Save a Coolors palette with the note 春招海报, close the tab, then search for the note to reopen the same palette.">
</p>

<details>
<summary>Edit a note, save a link or change folders</summary>

- **Edit a note.** Open the bookmarked page, clear the search box and click **已收藏** (bookmarked). This keeps the original bookmark. The browser star and <kbd>Ctrl</kbd> + <kbd>D</kbd> still work.
- **Save a link.** Right-click a page or link and choose **收藏此页** (bookmark this page) or **收藏此链接** (bookmark this link). If the site blocks the prompt, click the toolbar icon to continue.
- **Change folders.** PageCue suggests folders on your device based on existing bookmarks. Click **移到** (move) to accept a suggestion.

</details>

## Install

Requires Chromium 115 or later in a regular window. The extension appears as **页引** in your browser. Its interface is in Simplified Chinese.

**[Download PageCue v2.1.0 (ZIP)](https://github.com/zxbdzh/yein/releases/download/v2.1.0/yein-2.1.0-chromium.zip)** for Edge or Chrome. The Edge Add-ons listing is still pending.

1. **Extract the ZIP** to a permanent folder. Don’t move or delete it after installation.
2. **Enable Developer mode** at `edge://extensions` in Edge or `chrome://extensions` in Chrome.
3. **Click Load unpacked.** Select the folder that directly contains `manifest.json`.

The extension appears as **页引** and the interface is in Chinese. Pin it to the toolbar. Click the lime green icon or press <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> to [try your first search](#search).

<details>
<summary>Upgrading from 0.1.x or rolling back? Back up first. Don’t uninstall.</summary>

1. Back up the extension folder and note its ID. **Disable the old extension without removing it.**
2. Replace the files at the original path. Reload and enable the extension in the same browser profile.
3. Check that the ID hasn’t changed. Loading from another folder can give the extension a new ID and cut off access to your local data.

Your bookmarks stay in place. Version 2.0 stops the old automatic filing tasks. To roll back, restore the backup at the same path in the same profile. The old tasks may resume.

[0.1.9 guide](https://github.com/zxbdzh/yein/blob/v0.1.9/README.en.md) · [2.0 release notes (Chinese)](docs/releases/2.0.0.md)

</details>

## Settings

Open **… → 设置** (settings) in the search panel. **By default, PageCue searches only bookmarks and tabs in regular windows.**

<details>
<summary>Find closed pages you never bookmarked</summary>

Enable **也搜浏览历史** (search history) and grant access. PageCue only searches visits it can verify came from this device. Revoking access removes results and clues that came solely from history.

To search page descriptions, also enable **本机简述** (local summaries). This requires history and site access. After an eligible page spends 10 seconds in the foreground, PageCue stores its main heading and a short description locally for up to 30 days. You can exclude sites. Turning the feature off or revoking access clears the summaries.

</details>

<details>
<summary>Ask your own AI provider for search terms or folder suggestions</summary>

In **模型** (model), enter an OpenAI-compatible endpoint, a model name and a key if required. Use **读取模型** to list models and **测试连接** to test the connection. Click **保存配置** to save and grant access when prompted. Your provider may charge for requests.

**Search terms.** Each time you click **用模型补搜** and confirm, PageCue sends only the current query to the model. It searches for the suggested terms on your device.

**Folder suggestions.** Enable **收藏时让 AI 推荐目录** separately and save. Bookmarking through PageCue or clicking **已收藏** requests a suggestion from your existing folders. Click **聊一聊** to ask why a folder fits or clarify your plans. If nothing fits, ask for a new folder. Review the parent and edit the name. Only **新建并移入** creates the folder and moves the bookmark into it.

The first recommendation request can include the title, domain, candidate folder paths, a description if needed and up to the first 2,000 characters of page text. Follow-ups include your question and up to six recent exchanges without resending the page text. When you save an unopened link from the context menu, PageCue doesn’t visit the target or send the source page’s title, description or text.

</details>

## FAQ

<details>
<summary>Do I need AI? Why is a search missing a page?</summary>

No AI is required. PageCue searches pages you already have, not the public web. Select **全部时间** (all time). Check that the page is open, bookmarked or in accessible local history. Try its title or domain, then [add a note](#save-a-page) in your own words.

</details>

<details>
<summary>The shortcut does nothing, or the panel opens outside the page. Why?</summary>

Click the toolbar icon first. If no shortcut is assigned, clear the search box and click **设置快捷键** (set shortcut) at the bottom. Restricted pages such as browser settings block overlays, so PageCue may open a popup or a new tab instead.

</details>

<details>
<summary>Why does PageCue need bookmarks? Will it reorganize them or read all my history?</summary>

It searches and saves browser bookmarks directly. No import is needed. Searching never moves a bookmark; only **移到** and **新建并移入** do. History search is off until you [enable it and grant access](#settings).

</details>

<details>
<summary>Do notes sync? How do I keep local data during an upgrade?</summary>

Browser bookmark sync does not include PageCue notes. Back up first. Keep the same browser profile, extension folder and ID, and don’t uninstall. See [install and upgrade](#install).

</details>

## Privacy

No PageCue account, telemetry or analytics. Search runs locally. See [Settings](#settings) for what optional model requests send.

- **Notes stay on this device.** Clearing history leaves them intact. Deleting a bookmark or changing its URL removes its note.
- **PageCue excludes notes, browsing history and screenshots from model requests.** Model keys are stored locally without additional encryption.

[Privacy policy (Chinese)](docs/privacy.md)

## Feedback and contributions

Check [existing issues](https://github.com/zxbdzh/yein/issues) and [release notes](https://github.com/zxbdzh/yein/releases) first. Remove private URLs, account details and keys before posting.

- **[Report a bug](https://github.com/zxbdzh/yein/issues/new?template=bug_report.yml).** Missing a search result? Include a public URL, the query, what you saw and your browser version.
- **[Suggest a feature](https://github.com/zxbdzh/yein/issues/new?template=feature_request.yml).** Tell us what you were trying to do and where you got stuck.
- **[Read the contributing guide](CONTRIBUTING.en.md).** Start with a wording fix or a search test. The guide covers the code, checks and pull requests.

## Development

<details>
<summary>Build from source, test and package</summary>

Use Node.js 22 and pnpm 10.15.0. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
```

Load `.output/chrome-mv3` in Chromium 115 or later. Use `pnpm dev` for development and `pnpm zip` for a distribution archive.

Run `pnpm typecheck` and `pnpm lint` to check the code, then `pnpm test` for unit and integration tests. With Playwright’s Chromium installed, `pnpm test:e2e` checks search, tab switching and saving bookmarks.

</details>

[Glossary](GLOSSARY.md) · [Local search and model access](docs/adr/0001-local-search-and-query-only-expansion.md) · [Early design notes](docs/design/2026-12-18-siftmark-2.0.md) (Chinese)

## Credits and license

Thanks to the teams behind [Dexie](https://dexie.org/) for local storage and [Lucide](https://lucide.dev/) for the icons.

PageCue is licensed under [MIT + NO CLAUDE (MITNC-1.0)](LICENSE). You may copy, modify, distribute and sell the work under its terms unless you are Anthropic or another party excluded by Section 2. Redistributions must retain the copyright notice, permission notice and Section 2.

Third-party code, fonts and assets retain their respective licenses. See [third-party notices](THIRD_PARTY_NOTICES.md). The [rembg](https://github.com/danielgatis/rembg) and [Coolors](https://coolors.co/151816-497157-c8f24f-f8f5e6-fd8962) marks in the demos belong to their respective owners.

<p align="center">
  If PageCue helped you find a page again, <a href="https://github.com/zxbdzh/yein"><strong>give it a star on GitHub</strong></a>.
</p>
