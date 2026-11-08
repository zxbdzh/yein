# SQLite + sqlite-vec 向量基准（2026-11-08）

## 实测前固定门禁

- 数据量固定为 **100,000 chunks × 384 dimensions**，恰好 **10,000 个 opaque doc IDs**，每文档 10 chunks。
- 固定随机种子 `0x51f7a11`，合成非零有限向量；写入批量固定 500，串行执行一个基准实例。
- 新进程重开数据库，先记录首次查询，然后 5 次 warmup、20 次正式查询，Top 10；p50/p95 采用 nearest-rank。
- 正式查询 **p95 < 1000 ms**；从加载后端前的 RSS 基线到全部阶段峰值，**RSS 增量 < 512 MiB**。
- 同时记录写入用时、重开用时、首次查询、p50/p95、各阶段 RSS 及 DB/WAL/SHM 字节数。
- 以上规模与门禁不得随实测结果调整；不达标必须如实记录。
- 本基准只衡量无关键词参与的精确余弦向量查询速度，合成数据不能证明真实语义检索质量。

## 环境与前置验证

- Windows x64；测试与基准显式使用 `D:/env/nvm/v22.22.0/node.exe`，PATH 上的 Node 26 不作为本次运行环境。
- 已实载 npm 官方 `sqlite-vec@0.1.9` 对应 `vec0.dll`，`vec_version()` 返回 `v0.1.9`。
- 内存库验证使用 Node 22 `DatabaseSync(':memory:', { allowExtension: true })`，vec0 cosine 分区查询的距离为 0。
- `node:sqlite` 的 `number` 绑定为 SQLite FLOAT；vec0 INTEGER 主键、partition key、k 使用 bigint 绑定。
- Context7 查询因配额失败；已通过 Anysearch 读取官方文档作为核对依据。

## 实现边界

- 后端为真实 `node:sqlite DatabaseSync`，加载官方 DLL 后立即 `enableLoadExtension(false)`；未提供内存后端或静默 fallback。
- 默认 `getLoadablePath()`；构造函数的可选 `extensionPath` 只面向可信启动代码。生产集成应传固定打包 DLL，不能从 MCP、网页或其他用户输入透传扩展路径。
- 仅有指定 API；`vector_namespaces` 保存 opaque namespace、scopeKey、spaceKey、维度与同步游标；`vector_items` 保存 opaque ID；`v_<dimensions>` 为 vec0 cosine 表，整数 namespace partition key 在 KNN 阶段隔离查询。
- namespace 的范围、模型空间、维度变化，target revision 倒退，或重开后发现上次未提交，均仅清空该 namespace 并返回 `sinceRevision: 0`。新进程查询仍会拒绝未完成 namespace，不能跳过恢复。
- 同 namespace 的二次 begin 会拒绝；同步期拒绝 query。每批 apply 是真实 SQLite 事务，任一校验或 SQL 写入失败均回滚该批并封锁本轮 commit；此前已成功的批次仍处于 dirty 状态，重开后从零重建。
- commit 必须匹配 begin 的 target revision；调用方负责在全部 delta 消费完毕后调用。相同已提交 revision 只接受空 delta，保留现有向量。重复 ID upsert 替换原向量；重复删除无副作用；同批同时 upsert/delete 同一 ID 时删除优先。
- 字符串限制为非空、最多 256 个 UTF-16 code units；revision 为非负安全整数；dimensions 为 1..4096；limit 为 1..100。有限非零向量先做安全缩放再单位化，防止 float32 上下溢。分数为 `1 - cosine_distance`，保留浮点误差。
- SQLite `PRAGMA user_version = 1` 持久保存 schema revision；未知版本会拒绝打开，不覆盖未来版本。
- `clear(namespace?)` 逻辑删除指定或全部 namespace；不会 VACUUM 或保证立即缩小磁盘文件。同 namespace 并发由上层串行；本后端没有跨实例锁租约或同步所有权协调。
- 不保存正文、URL、凭据，不做文件权限或注册表改动；数据库文件依赖调用方选择的系统目录及继承权限。本次使用系统临时目录，没有注册服务或修改 package。

## 真实 TDD 记录

每轮先新增行为断言并运行指定集成文件，观察真实失败，再实现对应行为并重跑。使用真实 DLL 和临时 SQLite 文件，没有 mock。

| 轮次 | 新增行为 | 实际 RED | 实际 GREEN |
| --- | --- | --- | --- |
| 1 | 余弦排序、重开持久化、游标 | 后端文件缺失导致 suite 收集失败；首次实现后另发现 Vite 5 无法解析 `node:sqlite` | 1 passed |
| 2 | 重复 delta、删除、同 opaque ID 的 namespace 隔离 | 1 failed / 1 passed，旧 ID 未删除 | 2 passed |
| 3 | 同步期 query、重入 begin、错误 revision commit | 1 failed / 2 passed，部分索引仍可查询 | 3 passed |
| 4 | scope/model/dimensions/revision 失效、同版本复用、未完成恢复 | 5 failed / 4 passed，失效与恢复返回旧游标；复用断言已满足 | 9 passed |
| 5 | metadata、向量、ID、limit 校验和失败游标保护 | 22 failed / 15 passed，非法值被接受或失败后可 commit | 37 passed |
| 6 | clear、同 revision 拒绝非空 delta、未来 schema 拒绝、真实 SQL 失败回滚、SQL-looking ID、缺失 DLL | 3 failed / 39 passed，clear 缺失、同版本允许改写、未来 schema 被覆盖 | **42 passed** |

第 6 轮 RED 同时暴露测试清理的 EBUSY：被错误接受的未来 schema 构造实例未被测试跟踪关闭。测试改为通过统一 openStore 跟踪成功实例，生产代码增加 schema guard；最终 GREEN 运行的临时文件均由用例正常清理。

RED 阶段遗留一份 `C:/Users/1/AppData/Local/Temp/siftmark-vector-test-jZ8KTr/database-jp7upj/vectors.sqlite`，大小 **69,632 bytes**。任务结束时先校验了其 resolved 路径边界；自动审批先拒绝递归清理，又拒绝逐个明确文件的非递归清理，均仅返回 `blocked by policy`，未给更具体原因。因此保留这份临时文件；没有用其他工具绕过拒绝。基准及最终 GREEN 创建的临时目录已按脚本自动清理，不受影响。

Vite 5 的内置模块表未识别 Node 22 的 `node:sqlite`，因此运行时使用 `process.getBuiltinModule('node:sqlite')` 取得同一个 Node 内置模块，类型仍取自 `node:sqlite`。这不是 mock、替代 SQLite 或第三方 SQLite 实现。

最终运行：**42/42 passed**，集成文件测试用时 **1.528 s**，Vitest 总用时 **2.27 s**。同时通过指定两个 TS 文件的 strict/noEmit 类型检查、三个代码文件的 ESLint 和基准脚本语法检查。

## 运行命令

以下命令在仓库根目录用 PowerShell 运行；没有执行 npm build、服务注册、Git commit 或全仓扫描。

```powershell
& 'D:/env/nvm/v22.22.0/node.exe' node_modules/vitest/vitest.mjs run tests/integration/knowledge-vector-store.test.ts --maxWorkers=2 --minWorkers=1
& 'D:/env/nvm/v22.22.0/node.exe' scripts/benchmark-knowledge-vectors.mjs
& 'D:/env/nvm/v22.22.0/node.exe' node_modules/typescript/bin/tsc --noEmit --strict --target ES2022 --module ESNext --moduleResolution Bundler --types node,vitest/globals --skipLibCheck scripts/mcp/vector-store.ts tests/integration/knowledge-vector-store.test.ts
& 'D:/env/nvm/v22.22.0/node.exe' node_modules/eslint/bin/eslint.js scripts/mcp/vector-store.ts tests/integration/knowledge-vector-store.test.ts scripts/benchmark-knowledge-vectors.mjs
& 'D:/env/nvm/v22.22.0/node.exe' --check scripts/benchmark-knowledge-vectors.mjs
```

基准内部由 esbuild 生成临时 ESM 后端模块，引用仓库已安装的 sqlite-vec。写入进程结束后才启动查询进程，二者均使用当前 Node 22 可执行文件；没有并行实例。程序每次输出完整 JSON；门禁不通过或工作进程失败时退出码非零。只删除自己创建并验证在临时根目录之内的文件。

## 固定规模实测

实测时间：**2026-11-08 14:54:28.843 +08:00**（`2026-11-08T06:54:28.843Z`）。Windows `10.0.26200`，Intel Core i9-14900K，Node `v22.22.0` x64，sqlite-vec `0.1.9`。

随机数为脚本内固定实现的整数 PRNG，seed **85948945**（`0x51f7a11`）。写入后通过真实 SQLite 重新统计确认 **100,000 chunks、10,000 distinct doc IDs**；原始 float32 数据量 **153,600,000 bytes**。每个 doc 恰好 10 个 chunk，opaque ID 为 `doc-00000/chunk-0` 此类格式。

| 指标 | 实测 | 门禁 / 说明 |
| --- | ---: | --- |
| 写入含 begin / commit | 9,237.330 ms | 包含合成数据生成、单位化及批次 RSS 采样 |
| close / checkpoint | 21.431 ms | 最后连接关闭时落盘 |
| 写入含 checkpoint | 9,258.761 ms | 100k / 384 / batch 500 |
| 新进程后端模块加载 | 3.935 ms | 不含新进程启动时间 |
| 新进程数据库与 DLL 打开 | 24.113 ms | 含构造函数 schema 配置 |
| 模块加载 + 数据库打开 | 28.048 ms | 进程已启动；OS 文件缓存未清空 |
| 首次 query | 216.379 ms | 尚未 warmup |
| 正式 query p50 | **251.120 ms** | 20 次，nearest-rank |
| 正式 query p95 | **390.776 ms** | **< 1,000 ms，通过** |
| 写入峰值 RSS 增量 | **98,537,472 bytes / 93.973 MiB** | 写入 worker 基线至峰值 |
| 查询峰值 RSS 增量 | 7,294,976 bytes / 6.957 MiB | 查询 worker 基线至峰值 |
| RSS 增量门禁值 | **93.973 MiB** | 取两阶段较大增量；**< 512 MiB，通过** |
| 关闭后 DB bytes | **162,377,728 bytes / 154.855 MiB** | WAL = 0，SHM = 0 |
| 查询阶段 DB + WAL + SHM | 162,414,648 bytes | DB 162,377,728 + WAL 4,152 + SHM 32,768 |

| RSS 阶段 | 基线 bytes | 峰值 bytes | 结束 bytes |
| --- | ---: | ---: | ---: |
| 写入 | 41,648,128 | 140,185,600 | 119,455,744 |
| 查询 | 41,603,072 | 48,898,048 | 45,367,296 |

RSS 基线在 worker 加载后端模块前取值；包括 Node 内的后端、DLL、SQLite 和本阶段向量数组，不包括父进程的 esbuild。峰值采用批次/查询采样和 `process.resourceUsage().maxRSS` 操作系统高水位的较大值，避免同步原生调用阻塞采样定时器。两个 worker 串行，RSS 不叠加。

5 次 warmup，单位 ms：

```text
140.2622, 141.1489, 223.8877, 134.5720, 136.0314
```

20 次正式查询，保留执行顺序，单位 ms：

```text
249.1352, 145.2809, 144.2624, 238.8066, 137.6871,
134.5490, 251.1196, 162.8782, 134.1314, 134.2283,
316.2684, 309.9338, 387.9229, 390.7761, 303.9273,
388.8389, 395.5496, 323.2413, 389.0059, 379.6727
```

## 结果边界

1. 本机固定规模的两项门禁均通过，未缩小语料。只做了一次完整基准任务，未并行跑多个实例。
2. “冷开”指新的 Node 进程、后端模块和 SQLite 连接；没有清空操作系统文件缓存，不代表物理冷盘延迟。
3. 数据与查询都是固定种子合成向量；没有关键词筛选，也没有真实 embedding 模型、正文或相关性标注，不能声称真实语义检索质量。
4. 只有 5 次 warmup 和 20 次正式查询，一次本机运行；没有控制其他进程的系统负载。正式查询后半段明显高于前半段，报告保留全部数据，不作稳定吞吐保证。
5. RSS 门禁针对独立后端 worker 的增量；不涵盖未来 MCP 主进程、embedding 模型或其他服务常驻开销。独立子任务未将后端接入生产 orchestrator。
6. Node 22 的 SQLite 会发出 ExperimentalWarning；DLL 缺失或加载失败会直接抛错，交由主代理决定 fallback。可选 DLL 路径的可信边界由生产集成负责。

## 核对来源

- [sqlite-vec 官方 Node.js 文档](https://alexgarcia.xyz/sqlite-vec/js.html)：官方 npm 包及扩展加载入口。
- [sqlite-vec 官方 vec0 文档](https://alexgarcia.xyz/sqlite-vec/features/vec0.html)：cosine distance、INTEGER partition key 及 KNN 的 namespace 过滤规则。
- 其余运行环境、RED/GREEN、统计和性能数据均来自本任务实际终端执行；不是模型记忆中的估算。
