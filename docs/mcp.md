# 外部 AI 连接

Siftmark 通过本机 stdio MCP 服务向 AI 客户端开放收藏检索、可选的单条管理及需用户批准的批量方案。扩展仍然管理原生书签和本地元数据；本机组件只负责通信，不维护第二套收藏树。

当前实现适用于 Windows。已在 Windows 上自动验证宿主、管道、MCP 协议和 Chromium 扩展流程；Edge 的实际安装及桌面 AI 客户端配置仍需在对应环境验收。

## 当前能力

| MCP 工具 | 用途 |
| --- | --- |
| `siftmark_status` | 确认连接的浏览器、客户端名称及当前读写能力 |
| `siftmark_search` | 在授权目录内搜索标题、URL、域名、标签、摘要；笔记需额外授权 |
| `siftmark_get_bookmark` | 按收藏 ID 读取详情 |
| `siftmark_list_folder` | 浏览授权根目录或指定目录的直接子项 |
| `siftmark_get_request` | 查询本客户端写入请求的状态和操作 ID |
| `siftmark_save_bookmark` | 在授权目录中保存一条 HTTP(S) 收藏 |
| `siftmark_create_folder` | 在授权目录下创建子目录 |
| `siftmark_move_bookmark` | 在授权范围内移动收藏 |
| `siftmark_rename_bookmark` | 修改收藏标题，保留 URL |
| `siftmark_set_tags` | 修改收藏标签，保留笔记、摘要及其他元数据 |
| `siftmark_undo_operation` | 撤销本客户端的已记录操作，遇到后续修改会报告冲突 |
| `siftmark_propose_plan` | 提交批量分类方案，不修改收藏 |
| `siftmark_update_plan` | 修订尚未执行的方案，并清除旧批准 |
| `siftmark_get_plan` | 查询本客户端方案和逐项状态 |
| `siftmark_execute_plan` | 登记已批准版本的后台执行任务 |
| `siftmark_cancel_plan` | 取消尚未执行的步骤，保留已完成操作 |
| `siftmark_undo_plan` | 登记反向撤销本批次成功步骤的任务 |
| `siftmark_search_knowledge` | 检索授权正文，返回关键词或混合召回的原文片段与引用 |
| `siftmark_get_knowledge_chunk` | 读取当前仍有效且有权访问的具体原文片段 |

`siftmark_search` 使用收藏元数据索引，结果标记 `contentCoverage: "metadata"`。正文知识库是独立可选能力，默认关闭；其保存、内容授权、引用和向量同步见[正文知识库说明](knowledge.md)。写入能力默认关闭，升级不会为旧客户端自动开启。

## 可选搜索重排

在“常规 → 搜索重排模型”填写完整端点、模型名称和可选 API Key。支持 Cohere v2 Rerank 线协议或兼容的本地端点；不会根据聊天模型协议推断服务是否支持重排。保存设置不产生模型请求。

必须先勾选候选内容授权，再启用重排。MCP 查询还需要单独开启“对 MCP 查询启用重排”。未开启 MCP 重排时，管理页可以使用模型，MCP 保留关键词顺序。

- 发送范围仅为查询及少量候选的标题、标签、摘要，经过现有脱敏和长度限制；候选不包含 URL、目录、笔记或完整正文。
- 默认重排前 30 项候选，可设置为 2–40 项；剩余候选保留原序。请求体不超过 60,000 UTF-8 字节。
- 默认请求超时 3 秒，可配置 500–8,000 毫秒。空白查询、少于两项候选或未授权时不发送请求。
- 失败、超时或无效响应会保留原排序。响应的索引、数量及有限评分通过验证后才采用，不使用服务商返回的候选正文。
- 不自动重试模型请求。分页复用当次排序，不重复调用；同一查询重新发起则视为新搜索，可能产生新的请求。
- 结果中的 `ranking.state` 为 `disabled`、`skipped`、`reranked` 或 `fallback`，`ranking.reason` 说明跳过或降级原因。管理页同步显示状态。
- 模型接口没有提供可复用的 Token 用量数据，本轮不在用量统计中估算消耗或费用。

普通脱敏备份移除重排 API Key；恢复这类配置时重排会回到默认关闭，需重新设置。加密完整配置可以保留密钥。重置模型配置同时移除重排端点、密钥和发送权限。

浏览器必须运行，且对应扩展配置必须开启连接。不同浏览器配置通过独立实例 ID 配对，连接不会自动改用另一个配置。

## 安装与配对

1. 安装 Node.js 22.13 或更高版本，M3 已验收 Windows x64。项目开发环境仍以仓库 `engines` 指定的 Node 22 为准。
2. 在 Siftmark 设置页的“常规 → 外部 AI 连接”下载 Windows MCP 组件包并解压。
3. 在解压目录运行设置页提供的命令。`ExtensionId` 使用当前扩展 ID：

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -ExtensionId <当前扩展ID>
   ```

4. 保存安装程序输出的 `MCP server file` 路径，回到设置页开启“外部 AI 连接”，点击“检查连接”。
5. 填写浏览器名称、客户端名称和 MCP 服务文件路径，选择授权目录。勾选目录会包含其子目录；私人笔记、单条写入和批量执行分别授权，默认均关闭。批量权限以单条写入权限为前提。
6. 创建配对配置，将本次显示的 JSON 填入 AI 客户端。支持 `mcpServers` JSON 格式的客户端可合并相应条目；其他客户端按各自配置格式填写 `command`、`args` 和 `env`。
7. 先让 AI 调用 `siftmark_status`，核对浏览器名称，再查询收藏。

配置默认使用 `command: "node"`。如果桌面客户端找不到 Node，将它改为安装程序显示的 Node 可执行文件绝对路径，并重启客户端。访问凭据通过环境变量提供，不放在命令行参数中。

配对配置只在创建时显示，设置页重载后不会重新展示。遗失配置时撤销该客户端，再创建新配对。不要把配对配置粘贴到公共 Issue 或日志中。

已配对客户端可以在设置页分别允许或关闭单条、批量写入，无需复制新令牌。关闭单条写入同时关闭批量权限，并保留读取；撤销授权则停止全部新请求。关闭权限或连接会使已有批准失效，不会因重新开启而自动恢复。若 MCP 组件工具数少于 19，重新安装与扩展匹配的组件，并重启 AI 客户端。

### 安装影响和恢复

- 安装仅写入当前用户的 `%LOCALAPPDATA%\Siftmark\Bridge\<唯一目录>` 及 Chrome、Edge 的 HKCU Native Messaging 注册值，无需管理员权限。
- 每次安装使用新目录；已有安装的合法扩展来源会保留，新目录中保存旧注册值以便恢复。
- `install.ps1 -PlanOnly -ExtensionId <ID>` 仅显示安装计划，不改变注册表或安装目录。
- `-PrepareOnly` 用于打包验收：复制并编译组件，但不读取或修改浏览器注册值。
- 安装新的组件后，先在设置页关闭连接再重新开启，使浏览器重新启动宿主。
- 在已安装目录运行 `uninstall.ps1`，只撤销仍指向本安装的注册值；存在有效旧安装时恢复旧值。后续安装的注册不会被覆盖。
- 卸载保留文件供检查和回滚。停止连接、关闭正在使用组件的 AI 客户端后，可自行清理不再需要的安装目录。
- 停用连接会停止新的读取和写入；撤销某客户端只影响该客户端。已经交付的数据无法收回，已经发出的浏览器操作也不能因撤权自动撤回。

## 搜索与分页

`siftmark_search` 参数：

```json
{
  "text": "TypeScript",
  "folderId": "可选目录ID",
  "domain": "可选域名",
  "tag": "可选标签",
  "limit": 20
}
```

`text` 允许空字符串，表示列出符合筛选条件的收藏。`limit` 为 1–100，默认 50。结果包含收藏 ID、标题、URL、目录信息、标签、摘要及内容覆盖范围。

分页时原样传回 `nextCursor`，并保持查询条件与 `limit` 不变。游标仅绑定当前客户端和结果状态，有效期五分钟；Worker 重启、结果变化或游标被淘汰后可能失效。重排查询还绑定独立的排序快照，最多保留 20 组；相同查询的后续新搜索不改变旧游标的顺序。收到 `invalid_cursor` 时从第一页重新查询。

`siftmark_list_folder` 省略 `id` 时列出授权根目录；传入目录 ID 时分页列出其直接子项。不会返回授权范围外的上级目录信息。

访问不存在或不在授权范围内的对象统一返回 `not_found`。连接不可用返回 `unavailable`，不会冒充“没有找到收藏”。所有成功或失败结果均有结构化的 `ok` 字段。

## 单条写入与结果确认

所有写工具需要当前客户端的单条写入授权，并必填 UUID 格式的 `requestId`。同一客户端的同一 `requestId` 只能对应一份确定操作和参数：重试返回原结果，不会再次修改收藏；使用不同参数会返回 `conflict`。

保存收藏示例：

```json
{
  "requestId": "11111111-1111-4111-8111-111111111111",
  "parentId": "授权目录ID",
  "title": "待保存资料",
  "url": "https://example.com/article"
}
```

`parentId` 必须是存在且在授权范围内的目录；支持可选的同级位置 `index`。保存只接受 HTTP(S) 地址，不接受含用户名和密码的 URL。创建目录使用相同结构并省略 `url`。

移动、改名和标签更新之前，先调用 `siftmark_get_bookmark`。可写客户端的响应会额外返回 `data.expected`，包含当时的 `parentId`、`index`、`title` 和 `url`；将其原样作为写工具的 `expected` 参数。标签更新还需将当前 `bookmark.tags` 作为 `expectedTags`。状态改变时返回 `conflict`，客户端应重新读取并核对意图，不能直接覆盖新状态。

- 移动：`requestId`、`id`、`parentId`、`expected`，可选 `index`。来源及目标均须位于授权范围内。
- 改名：`requestId`、`id`、`title`、`expected`，不提供修改 URL 的入口。
- 标签：`requestId`、`id`、`tags`、`expectedTags`、`expected`；最多 30 个不重复标签，每项 1–64 字符。通过事务保留其他元数据，避免覆盖并发编辑的私人笔记。
- 撤销：`requestId`、`operationId`。只接受本客户端成功请求产生的操作 ID，不允许借此撤销其他客户端或插件内部任意操作。

成功结果包含 `requestId`、`state: "succeeded"`、`bookmarkId` 和 `operationId`。拒绝写入返回 `forbidden`。写请求交给本机管道后发生超时、取消、断线或无法确认的错误，返回 `outcome_unknown`；取消仅停止等待，不能当作“操作未执行”。

使用 `siftmark_get_request` 并传入原 `requestId` 查询确认。状态为 `pending`、`succeeded`、`failed` 或 `outcome_unknown`。Worker 重启时遗留的未完成记录转为结果不确定，同一请求不会自动重做；`not_found` 也不能作为换一个新请求 ID 盲目重试的依据。

设置页显示最近 20 条外部写请求的客户端、工具、状态、时间及操作 ID，不显示凭据、URL 或笔记。去重记录保存在本机，跨浏览器重启有效；清理普通历史不会删除去重记录，以防旧请求重放。重置全部插件数据或卸载扩展会一并清除记录及旧客户端授权。

撤销会检查当前状态，不能覆盖后续手工编辑。撤销创建操作可能删除本客户端创建的收藏或空目录；目录新增内容，或收藏后来出现标签、笔记等元数据后，会保守拒绝该删除。没有通用删除工具或目录合并。

原生书签 API 与 IndexedDB 不能组成跨系统原子事务，因此本实现不承诺跨进程的严格 exactly-once；出现无法确认的状态时保守停止，保留记录交由用户检查，不自动重放。

## 批量分类与批准

外部 AI 可以根据检索结果提出方案。方案创建或修订只保存计划，不调用书签写入；实际执行既需要客户端的单条、批量权限，也需要用户在本扩展设置页检查并批准相同的 `version + contentHash`。MCP 没有批准或自行授予权限的工具。

每个方案最多 20 项，步骤 `id` 必须唯一。可使用前述保存、建目录、移动、改名和标签工具作为步骤，并省略各步骤的 `requestId`；插件为步骤生成固定内部请求 ID。方案控制请求自身仍必须有 UUID `requestId`，与单条操作共用去重记录。

示例：先建目录，再移动一条已读取快照的收藏。

```json
{
  "requestId": "22222222-2222-4222-8222-222222222222",
  "title": "整理开发资料",
  "items": [
    {
      "id": "development",
      "tool": "siftmark_create_folder",
      "input": { "parentId": "已授权目录ID", "title": "开发" },
      "reason": "把相关资料集中保存"
    },
    {
      "id": "move_guide",
      "tool": "siftmark_move_bookmark",
      "input": {
        "id": "已读取收藏ID",
        "parentId": "$development",
        "expected": {
          "parentId": "已授权目录ID",
          "index": 0,
          "title": "原始标题",
          "url": "https://example.com/guide"
        }
      }
    }
  ]
}
```

`$development` 只能引用前面步骤创建的目录，不支持任意变量或前向引用。目录步骤失败时，依赖步骤会跳过。MCP 消息仍受本机管道的 64 KiB 入站上限约束，20 项不是额外字节额度。

方案有效期为一天；批准有效期最多 15 分钟，并且不超过方案截止时间。修订使用 `expectedVersion`，版本递增且旧批准立即失效。已排队或开始执行的方案不能再修订；需要变更时先取消，再提出新方案。

设置页“批量方案审核”显示客户端、标题、版本、截止时间及每项原始快照、目标改动和原因。“批准并执行”先批准当前展示版本，再登记持久后台任务；过期页面不会自动替换成未审核的新版本。

`execute_plan` 需要 `planId`、`version`、`contentHash` 和 `requestId`，返回 `taskId`。通过 `get_plan` 查询 `state` 及逐项结果：

- 正常过程：`pending → approved → queued → running → completed`。
- 部分失败：`partial`；独立步骤可以继续，依赖失败、未执行和冲突分别展示。
- 取消：`cancelled`；已经完成的修改保留，不自动回滚。实际写入前仍检查最新取消和权限状态。
- 中断：`interrupted`，在途且无法确认的步骤为 `outcome_unknown`；后续步骤取消，不在重启后盲目重做。
- 撤销：`undo_queued → undo_running → undone`，有冲突则 `undo_partial`，逐项返回 `undoState`。

同一任务通过数据库原子领取，重复派发不会重复推进步骤或同级索引。插件只推导本批次确定造成的位置变化，不把重新读取的外部修改当作自己的修改。移动和撤销仍受目录、前置状态及操作归属限制。

批次撤销按执行相反顺序处理成功项；取消的撤销可显式重新发起以处理剩余安全项目。已经撤销成功或结果不确定的项目不会再重做。遇到用户后续编辑会保留冲突，空目录也只有在其内容安全撤回后才能删除。

方案与逐项状态留在本机，普通历史清理不会删除去重记录或方案，全部数据重置可清除。普通备份不迁移方案、批准或执行权限；新环境应重新配对并提出方案。

## 权限与数据

- 配对令牌在本机生成；扩展仅保存摘要。管理配对和读取一次性配置的消息只接受本扩展设置页，网页、弹窗及其他扩展不能使用该入口。
- 未授权的目录和笔记在建立外部检索索引前就被过滤。返回结果前再次核对权限，撤权期间的在途检索不会继续交付内容。
- 授权目录基于原生目录 ID。收藏被移出范围或删除后，后续查询不会返回它。
- MCP 组件不读取模型 API Key；若已授权 MCP 重排，由扩展已有本地配置驱动模型请求。AI 客户端自身如何处理取得的数据由其配置决定。
- Native Messaging 桥接与自动更新宿主使用不同名称和协议。命名管道按安装实例隔离，仅允许当前 Windows 用户，拒绝网络用户访问。
- 备份不包含外部客户端授权；导入备份也不恢复其中携带的授权数据。恢复到新环境后需要重新配对。
- 请求取消会关闭本机等待连接；已启动的检索或写入可能继续执行。写入返回结果不确定时必须查询原请求，不能把取消视为撤销。

## 开发与验收

```powershell
pnpm install --frozen-lockfile
pnpm mcp:build
pnpm build
```

`pnpm mcp:build` 生成：

- `.output/mcp/server.cjs`：打包后的 stdio MCP 入口，无需在安装目录执行 npm install。
- `.output/mcp/NativeHost.cs`、安装与卸载脚本：安装时使用 Windows PowerShell 5.1 编译宿主。
- `public/siftmark-windows-mcp.zip`：设置页下载包；`pnpm build` 与 `pnpm zip` 会自动重新生成并包含该文件。

按公开行为验收：

```powershell
pnpm exec vitest run tests/integration/external-application.test.ts tests/integration/external-management.test.ts tests/integration/external-native-bridge.test.ts tests/integration/mcp-server.test.ts tests/integration/native-mcp-host.test.ts tests/integration/mcp-installation.test.ts tests/integration/external-access-backup.test.ts tests/unit/external/pipe-client.test.ts tests/unit/ui/external-access-section.test.tsx --maxWorkers=2 --minWorkers=1
pnpm exec playwright test tests/e2e/external-access.spec.ts --workers=1
pnpm exec vitest run tests/integration/external-writes.test.ts tests/integration/external-request-migration.test.ts --maxWorkers=2 --minWorkers=1
pnpm exec playwright test tests/e2e/external-writes.spec.ts --workers=1
pnpm exec vitest run tests/integration/external-plans.test.ts tests/integration/external-plan-migration.test.ts tests/unit/ui/external-plans-section.test.tsx --maxWorkers=2 --minWorkers=1
```

Windows 宿主测试使用临时可执行文件与真实命名管道，不注册浏览器宿主。完整协议测试覆盖官方 SDK → MCP 服务 → Windows 管道 → C# 宿主 → Native Messaging 帧 → 扩展桥接 → 应用服务，并验证保存、去重与撤销。真实 Chromium 测试另行覆盖设置页、授权持久化、完整关闭并重启浏览器及撤权；单条写入浏览器测试仅在临时扩展副本替换原生端口，实际应用服务、数据库和浏览器书签 API 保持原实现。

测试边界延续已确认的[知识库与 MCP 规格](plans/2026-11-08-knowledge-base-mcp-spec.md)。M2 覆盖重排、单条收藏写入和批量审核；M3 提供可选正文、分块引用与本机持久向量后端。CLI 保持后续独立交付。
