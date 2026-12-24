# Contributing to PageCue (页引)

[Back to the README](README.en.md) · [中文](CONTRIBUTING.md)

You don’t need to write code to help. Tell us which words you’d use to find a page and what you expected to see.

## Report a problem or suggest a feature

Search [Issues](https://github.com/zxbdzh/yein/issues) first. Add new details to an existing thread or [open an issue](https://github.com/zxbdzh/yein/issues/new/choose).

- **Bug reports:** Include your extension and browser versions, steps to reproduce, and expected and actual results. For search issues, tell us whether the page was open, bookmarked or only in your history.
- **Feature requests:** Describe what you were trying to do, how you do it today and what gets in the way. One concrete example helps.

> Example: I bookmarked Squoosh and closed its tab. Searching for “Squoosh” finds it, but “压缩照片” (compress photos) returns no results. I expected both searches to find the same bookmark.

**Issues and pull requests are public.** Use public pages and sample bookmarks. Hide private URLs, tabs and account details in screenshots and recordings. Never attach keys, cookies, real browsing history or bookmark exports.

## Change docs or code

If you don’t have write access, fork the repository first. Branch from `main` and focus on one problem at a time. If a change affects permissions, stored data or default behavior, consider opening an issue to discuss the impact first.

| What to change | Where to start |
| --- | --- |
| Overview or installation | Keep the [Chinese](README.md) and [English](README.en.md) READMEs in sync |
| Search and ranking | [Search logic](src/recall/search.ts), [built-in terms](src/recall/purposes.ts) and [search tests](tests/recall/search.test.ts) |
| Bookmarks and notes | [Saving](src/recall/quick-save.ts) and [reading](src/recall/bookmarks.ts) bookmarks and notes |
| Search panel or settings | [Search panel](v2/entrypoints/popup/App.tsx) and [settings page](v2/entrypoints/options/App.tsx) |

### Check your changes

For docs, preview both languages and check the links. For code, use Node.js 22 and pnpm 10.15.0. From the repository root, run:

```sh
pnpm install --frozen-lockfile
pnpm build
```

Load `.output/chrome-mv3` in a separate browser profile to protect your everyday bookmarks. Use `pnpm dev` for development.

- **Code checks:** Run `pnpm typecheck` and `pnpm lint`.
- **Behavior changes:** Add a test that reproduces the problem and run the affected tests. For search, try `pnpm test tests/recall/search.test.ts`.
- **Browser interactions:** Install Chromium once with `pnpm exec playwright install chromium`, then run `pnpm test:e2e` to check search, tab switching and bookmarking.

## Open a pull request

[Open a PR](https://github.com/zxbdzh/yein/compare) against `main`. Explain the problem, what changes for users, how you verified it and anything you couldn’t test. Link the relevant issue and include redacted before-and-after screenshots for UI changes. Leave out build artifacts and unrelated formatting.

Check that you have the right to share your changes and read [MITNC-1.0](LICENSE). For third-party code, fonts or other assets, include the source and license in [third-party notices](THIRD_PARTY_NOTICES.md).
