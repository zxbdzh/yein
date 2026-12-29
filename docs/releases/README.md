# 页引发布与 Edge 提审

## 发布新版本

1. 在 `main` 更新 `package.json` 版本、中英文 README 下载链接和 `docs/releases/<版本>.md`。功能或权限变化时核对 `.github/edge-certification-notes.txt`、隐私政策以及 Partner Center 的商店说明。
2. 确认 [页引商品](https://partner.microsoft.com/en-us/dashboard/microsoftedge/8a5ae425-ec94-4f69-b028-44ff2b835009/packages/dashboard) 已首次上架，没有仍在审核的版本，也没有不打算发布的草稿改动。微软发布接口会提交当前商品的整份草稿。
3. 将发布提交推到 `main`。推送对应的 `vX.Y.Z` 标签，或从 `main` 手动运行 [Release Chromium extension](https://github.com/zxbdzh/yein/actions/workflows/release.yml)。两种入口任选一个，都会对外发布并提审。
4. 查看运行结果。GitHub Release 先发布，Edge 复用同一份正式 ZIP，校验通过后上传并提交。提交成功只代表微软接收申请，审核结果在 Partner Center 查看。

## 单独检查或补提审

在 `main` 运行 [Edge Add-ons submission](https://github.com/zxbdzh/yein/actions/workflows/edge.yml)，填最新正式版号，不带 `v`。默认校验 ZIP、版本、校验文件和凭据是否已配置，并用模拟响应测试提交流程。此模式不调用微软接口，无法验证密钥是否过期。

如果 GitHub 已发布但 Edge 失败，先核实 Partner Center 里的包、草稿和审核状态。只有确定尚未提交并需要重新上传时才勾选 `submit`。请求超时或状态不明时不要直接重跑。若包已上传、仅审核资料需要修正，可在 Partner Center 补全后直接提交。

## 发布凭据

使用 [Microsoft Edge Publish API](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api) v1.1。在 Partner Center 的 Publish API 页面为页引单独创建密钥，把客户端标识和密钥分别存入本仓库的 Actions Secrets `EDGE_CLIENT_ID` 和 `EDGE_API_KEY`。到期前在同一仓库更新，勿替换其他项目的密钥。仅向可信维护者开放工作流和发布标签的写权限。
