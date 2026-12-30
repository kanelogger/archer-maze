# AGENTS.md

迷宫弓箭手（Archer Maze）本地开发与测试约定。

## 项目命令

| 用途 | 命令 |
| --- | --- |
| 启动开发服务器（Vite，默认 http://localhost:5173/） | `npm run dev` |
| 单元测试（Vitest） | `npm test` |
| 排行榜重演与 HTTP 测试 | `npm run leaderboard:test` |
| 构建（类型检查 + 打包） | `npm run build` |
| 单机离线包 | `npm run portable` |
| 局域网双人原型（需 Bun） | `npm run lan` |

依赖安装：`npm install`。

## 浏览器开发与测试默认使用 ego-lite

- 浏览器相关的开发验证、预览与实机测试默认使用 **ego-lite**，按 `ego-browser` 技能执行。先运行 `ego-browser skill`，使用 `ego-browser nodejs` 在同一个专用任务空间完成操作。
- 通过本地开发服务器（`http://localhost:5173/`）验证。操作前先读取页面快照，Canvas/WebGL 画面按需截图。结束后按技能约定释放测试页。
- ego-lite 不可用时说明原因，未经用户同意不切换浏览器。不要另起 Playwright、Puppeteer 或直连 Chrome CDP。
- 实机 QA 脚本位于 `scripts/qa/`（如 `live-match.mjs`、`cleave.mjs`、`startup.mjs`），在本地 Vite 开发页上通过 DOM 输入驱动，不改分数、计时、伤害或 AI。

## 其他约定

- 纯逻辑改动用 `npm test`（可指定单个测试文件：`npx vitest run src/__tests__/<name>.test.ts`）验证；`npm run build` 做类型检查。
- 排行榜联调使用临时数据目录，操作步骤见 [docs/leaderboard.md](docs/leaderboard.md)。变更模拟、AI、平衡或输入格式时检查并同步更新 `REPLAY_VERSION`，运行 `npm run leaderboard:test`。固定种子的开发对局只进入本地榜。
- 性能/平衡对照脚本位于 `scripts/qa/*.ts`，用 Bun 运行（如 `bun scripts/qa/player-duel.ts --seeds=20 --detail`）。
- 保持 `docs/` 下的实测记录与代码行为一致；新增玩法或平衡改动同步更新对应文档。
