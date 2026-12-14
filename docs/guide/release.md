# 发布流程

发布 = 改版本号 → 写 CHANGELOG → 提交 → 打 tag → 推 tag。剩下的交给
`.github/workflows/release.yml`：先跑完整门禁，通过后把包**暂存**到 npm 并创建 GitHub Release；
版本要维护者在 npm 侧用 2FA 批准（`npm stage approve`）之后才真正可安装。

## 步骤

1. 工作区干净，`package.json` 的 `version` 已改成目标版本。
2. `CHANGELOG.md` 有 `## [x.y.z] - YYYY-MM-DD` 段且非空。
3. 本地校验：

   ```sh
   bun install --frozen-lockfile
   bun run ci
   bun run release:check --tag v0.1.0
   ```

4. 提交（`chore: release x.y.z`），打 tag 并推送：

   ```sh
   git tag -a v0.1.0 -m "v0.1.0"
   git push origin master v0.1.0
   ```

5. 看 Actions：`Release` 工作流先跑 `verify`，通过后 `publish` 执行
   `npm stage publish --provenance --access public`，再用 CHANGELOG 对应段创建 GitHub Release。
6. 批准上线（需要 2FA）：

   ```sh
   npm stage list
   npm stage approve <id>
   ```

## 版本现状

- npm 最新：`0.1.0`（`@cmach_socket/opencode-token-to-task`），2026-12-15 手动首发，GPL-3.0-only。
- Trusted Publisher 已配置：GitHub Actions，仓库 `cmachsocket/opencode-token-to-task`，工作流 `release.yml`，
  只允许 `npm stage publish`（id `8cb97806-d53c-4851-aa05-bbca7bbe3957`）。之后的版本推 `v*` tag 即可由 CI 暂存。
- GitHub Release：`v0.1.0` 已创建。

## 首次发布

新包已由维护者在有权限的机器上用 `npm login --auth-type=web` + `npm publish --access public` 完成首发；
trusted publishing 要求包已存在于 registry，所以这一步不能省。

## 失败与回滚

- `verify` 失败：npm 上什么都没发。修完删 tag 重推。
- 已暂存但不要了：`npm stage reject <id>`。
- 发布后 72 小时内可以 `npm unpublish <包名>@<版本>`，超过就只能 `npm deprecate` 并尽快发 patch。
