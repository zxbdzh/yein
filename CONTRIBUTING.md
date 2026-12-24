# 为页引做贡献

[回到首页](README.md) · [English](CONTRIBUTING.en.md)

不写代码也能帮上忙。比如，告诉我们你会用哪几个字找一个网页，以及你希望搜到什么。

## 反馈问题或提建议

先在 [Issues](https://github.com/zxbdzh/yein/issues) 搜一下。已有相同问题，就补充新的线索；没有的话，[新建一个 Issue](https://github.com/zxbdzh/yein/issues/new/choose)。

- **反馈问题：** 写明页引版本、浏览器及版本、操作步骤、期望结果和实际结果。搜索问题请注明网页当时是已打开、已收藏，还是只在历史里。
- **建议功能：** 说说当时想做什么、现在怎么做、哪一步不方便。给一个具体例子就够了。

> 示例：我收藏了 Squoosh，然后关掉标签页。搜「Squoosh」能找到它，搜「压缩照片」却没有结果。我希望两种搜法都能找到这条书签。

**Issue 和 PR 是公开的。** 请用公开网页和虚构的书签复现。截图或录屏前遮住私人网址、标签页和账号信息，不要上传密钥、Cookie、真实浏览历史或书签导出文件。

## 修改文档或代码

没有写入权限时，先 Fork 仓库。基于 `main` 新建分支，一次解决一个问题。需要改权限、数据存储或默认行为时，建议先开 Issue 讨论影响。

| 想改的地方 | 从这里看 |
| --- | --- |
| 首页或安装说明 | [中文 README](README.md) 和 [英文 README](README.en.md)，两版同步改 |
| 搜索结果和排序 | [搜索逻辑](src/recall/search.ts)、[内置用途词表](src/recall/purposes.ts) 和 [搜索用例](tests/recall/search.test.ts) |
| 收藏和手写用途 | [保存书签和用途](src/recall/quick-save.ts) 和 [读取书签和用途](src/recall/bookmarks.ts) |
| 搜索框或设置页 | [搜索框](v2/entrypoints/popup/App.tsx) 和 [设置页](v2/entrypoints/options/App.tsx) |

### 验证改动

只改文档，预览两种语言的排版并检查链接即可。改代码时，使用 Node.js 22 和 pnpm 10.15.0，在仓库根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm build
```

在单独的浏览器个人资料中加载 `.output/chrome-mv3`，避免影响常用书签。日常开发用 `pnpm dev`。

- **代码检查：** `pnpm typecheck` 和 `pnpm lint`。
- **行为变化：** 补一条能复现问题的用例，运行受影响的测试。例如修改搜索时，运行 `pnpm test tests/recall/search.test.ts`。
- **浏览器交互：** 首次运行前用 `pnpm exec playwright install chromium` 安装测试浏览器，再用 `pnpm test:e2e` 检查搜索、切换标签和收藏。

## 提交 Pull Request

向 `main` [发起 PR](https://github.com/zxbdzh/yein/compare)。写清解决了什么问题、用户会看到什么变化、怎么验证以及哪些没测。关联已有 Issue，界面改动附脱敏前后对比图。不要夹带构建产物或无关格式化。

提交前请确认有权分享改动，阅读 [MITNC-1.0](LICENSE)。新增第三方代码、字体或素材时，请在[第三方声明](THIRD_PARTY_NOTICES.md)中保留来源和许可信息。
