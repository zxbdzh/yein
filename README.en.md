<div align="center">

<img src="assets/icons/yein-128.png" alt="PageCue" width="96" height="96" />

# PageCue

[中文](README.md)

**2.0 · Discuss a folder suggestion with AI. Only a click moves your bookmark.**

</div>

Click the extension icon or use the shortcut assigned by the browser to open search. Type a keyword to try it. Use the arrow keys to select a page, press `→` to expand its clues and `←` to collapse them, then press Enter to switch to the tab or open the page. The suggested shortcut is `Ctrl+Shift+Space`; the search box shows the actual key.

Save the current page from the search box, or save a page or a link from the context menu. The default shortcut for saving the current page is `Ctrl+Shift+H`; check or change it at `edge://extensions/shortcuts`. The bookmark is saved to the browser immediately. Add a short purpose, such as "给商品图换白底", and you can search for that sentence later. By default the folder is suggested locally; ignoring the suggestion leaves the bookmark in place.

Folder suggestions use local data by default. To get AI suggestions, enable them separately in model settings and save. Ask why a folder fits or explain what you plan to use the page for. To revisit an existing bookmark, open its page and click the saved indicator in the popup. This requests a fresh suggestion when AI is enabled and keeps the original bookmark. Only a click on the suggested destination moves it.

When enabled, saving through the extension sends the page title, domain, candidate folder paths, the page description when needed, and the first 2,000 characters of the page body (first suggestion only). Follow-ups include your question and recent turns and do not resend the body. Saving a link from the context menu does not open the target page and sends no title or description from the source page. Purpose notes, browsing history and screenshots are never sent. See the [privacy policy](docs/privacy.md) (Chinese).

The shortcut and context menu use temporary access to show a prompt on the current page. If the site blocks it, open the extension to continue. You can also add a purpose to a page saved via the browser star or `Ctrl+D`. Purpose notes stay on this device until cleared or the bookmark is deleted or its URL changes. Clearing history leaves them intact.

History is optional and only confirmed local visits qualify. Separately enabled page summaries require 10 seconds in the foreground and expire within 30 days. The alternative-wording search runs locally; only a confirmed model search sends the current query to your configured endpoint. Model settings and summaries are stored separately on this device without additional encryption.

## Try it locally

With Node.js 22 and pnpm 10.15.0, run `pnpm install --frozen-lockfile` and `pnpm build`. In a Chromium 115+ browser, enable developer mode and load `.output/chrome-mv3` as an unpacked extension. Use `pnpm zip` for a distribution archive.

Keep the same profile and extension ID when testing upgrades or rollbacks. Loading a different path can change the ID. Uninstalling removes local data. Version 2.0 leaves previous tasks dormant. Older builds may resume them on rollback.

[Design and acceptance criteria (Chinese)](docs/design/2026-12-18-siftmark-2.0.md) · [Local search and model boundary (Chinese)](docs/adr/0001-local-search-and-query-only-expansion.md)

<details>
<summary>Archived 0.1.x documentation for rollback</summary>

---

## The problem

Native bookmarking is too slow: pick a folder, invent a title, never find it again. Siftmark turns capture into an agent pipeline — you press `Ctrl+D` as usual, the AI proposes an organization plan, a local executor applies it, and you only approve or ignore.

- Native `Ctrl+D` / the browser star is the main entry; `Ctrl+Shift+S` and context-menu capture share the same agent pipeline
- Bookmarks are always written to Chromium first: safe proposals file automatically, risky ones go to a configurable inbox with a web approval overlay
- **The model only produces structured proposals** — moves, renames, folder creation, duplicate merging and undo are performed by a local deterministic executor
- Optional sleep review: mines weak preferences from resolved results while idle, only influencing future suggestions
- The Popup shows the pending queue and recent results; the Side Panel hosts the capture agent's ongoing conversation

## Features

- 🗂 **Manager** — virtualized folder tree and bookmark list, detail editing, local/semantic search, review, drafts, notifications, stats
- 🤖 **Capture agent** — structured proposals + local executor; risky operations always require your approval
- 📏 **Local rules** — move, tag, skip AI, or inbox items by domain, URL, title or source folder
- 🧹 **Special folders** — archive, trash and inbox bound by native bookmark IDs; deleting a bound folder pauses its pipeline
- 💾 **Backup & restore** — Siftmark JSON/ZIP, browser Bookmark HTML, MarkAI JSON import, encrypted `.siftmark-backup` (key included); tiered reset never deletes native bookmarks

## Install

Current version `0.1.4`, developer-mode build only — not submitted to the Chrome Web Store or Edge Add-ons.

Requires Node.js 22 + pnpm 10:

```powershell
git clone https://github.com/zxbdzh/yein.git
cd yein
corepack enable
pnpm install --frozen-lockfile
pnpm build
```

- **Chrome**: `chrome://extensions` → enable Developer mode → Load unpacked → select `.output/chrome-mv3`
- **Edge**: `edge://extensions` → enable Developer mode → Load unpacked → select the same directory

The first-run wizard has five steps, each skippable; native bookmarks save immediately even without a configured model.

### Permissions

Production builds request: `bookmarks` / `storage` / `tabs` / `scripting` + `<all_urls>` / `contextMenus` / `alarms` / `idle` / `sidePanel`; `notifications` is optional. API keys are stored in `chrome.storage.local`; model requests go directly to your configured provider. See [privacy & permissions](docs/privacy-and-permissions.md).

## Development

```powershell
pnpm dev
pnpm typecheck
pnpm lint
pnpm test           # vitest
pnpm test:e2e       # Playwright (local deterministic fixtures, no real API key)
pnpm zip
```

See the [development guide](docs/development.md) and [model protocols](docs/model-protocols.md).

## Docs

- [User guide](docs/user-guide.md) · [Development guide](docs/development.md) · [Architecture](docs/architecture.md)
- [Capture agent design](docs/design/2026-08-11-capture-agent.md) · [Model protocols](docs/model-protocols.md)
- [Backup & restore](docs/backup-and-restore.md) · [Privacy & permissions](docs/privacy-and-permissions.md)
- [External AI / MCP setup](docs/mcp.md) (Chinese): optional Windows component for folder-scoped retrieval and separately authorized bookmark writes
- [Body knowledge base](docs/knowledge.md) (Chinese): opt-in snapshots, source citations and persistent local vector retrieval

</details>

## License

No open-source license is granted for the PageCue source code. Third-party code, fonts and assets keep their own licenses — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
