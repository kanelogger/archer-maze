# 全服排行榜验证

全服榜只采用服务器重演得到的成绩。进入游戏后仍在本机完成整局模拟，移动、瞄准和攻击无需等待网络。玩家在结算页主动提交时才上传操作记录。排行榜服务不保存录像、凭证或输入日志到榜单文件。

## 本地验证

使用 Node.js 24 和带 `fcntl` 的 Python 3（macOS 或 Linux）。在仓库根目录安装依赖后，运行以下测试与构建命令。

```sh
npm test
npm run leaderboard:test
npm run build
```

`leaderboard:test` 会先构建独立的 `output/leaderboard/verify.mjs`，再用临时目录和随机回环端口测试 Python HTTP 服务。只需重建验证程序时运行 `npm run leaderboard:build`。本地联调使用独立目录。

```sh
LEADERBOARD_DATA="$(mktemp -d)/leaderboard.json" python3 -B scripts/lighthouse/leaderboard.py
```

另开终端运行 `npm run dev -- --host localhost --strictPort`。Vite 将 `/api/leaderboard` 转发至 `127.0.0.1:8787`。用 ego-lite 访问 [本地开发页](http://localhost:5173/)，不加固定种子参数。选角后进行完整对局，可使用 [player-input.ts](../scripts/qa/player-input.ts) 发送键鼠事件。核对结算的职业、经验、等级、击杀、阵亡、局内名次和达到最终分数的时间。提交后查看全服榜，再返回首页重新打开榜单，确认只有一条记录。不要向生产榜写测试成绩。

## 一场对局如何入榜

1. 菜单可调用 `POST /api/leaderboard/prepare` 预取地图。预加载编号有效 10 分钟，只能用于一次开局。它不计对局时长，也不能用于交分。
2. 选角时调用 `POST /api/leaderboard/start`。服务端验证规则版本、职业，领取预加载地图或随机生成新地图，记录开始时间，返回 `matchId`、一次性随机凭证、种子和规则信息。客户端不能指定种子。离线文件、没有拿到凭证的对局和开发环境指定种子的对局只使用本地榜。
3. [MatchSession](../src/scene/MatchSession.ts) 在每个固定步采样输入。按键方向、按下和松开、收弓、跳跃、闪步、视角及暂停取消蓄力都按原顺序保留。5 分钟共 18,000 步，相同输入按连续步数合并。每段用大端序存两个 16 位整数和两个双精度角度，Base64 编码最长 480,000 字符。摄影模式的 6 秒画面缓存独立运行。
4. 结算页读取当前前十。只有预计能进入前十且玩家确认提交时才发送记录。`POST /api/leaderboard` 只接收 `name`、`matchId`、`token`、`version` 和 `replay`。直接提交经验、击杀、名次等字段会被拒绝。客户端预估名次不参与实际排序。
5. 服务器以单调时钟检查时长，开局满 300 秒才可结算，30 分钟后凭证失效，暂停也计入有效期。服务繁忙或过早提交可以稍后重试。进入重演时在锁内一次性领取凭证，重复提交、无效记录、超时和重演失败均无法写入全服榜。
6. [重演程序](../scripts/lighthouse/verify.mjs) 在独立进程内使用服务器保存的种子和职业，校验输入并运行相同的 [GameSimulation](../src/core/GameSimulation.ts)。服务器重建越肩镜头、AI、碰撞、掉落和最终排名。只有服务端计算的结果通过校验且严格优于满榜第十名时才能替换旧记录。榜单不足十人时可直接收录验证通过的成绩。

## 服务边界和发布

- 单进程 HTTP 服务在内存中分别保留最多 4096 个预加载编号和 4096 个开局凭证。服务重启会使未结算凭证失效。多副本部署前需迁移到支持原子领取的共享存储。
- 每 IP 每分钟最多 20 次预加载与开局请求，提交默认为每分钟 5 次，读取不占配额。最多同时重演两局，每局限时 10 秒。使用 HTTPS，后端只监听回环地址，由 Nginx 覆写真实来源 IP，生产环境不记录请求体。
- 网页自动发布只更新静态文件。每次改动模拟、AI、平衡或输入格式时，同步更新 [REPLAY_VERSION](../src/core/soloReplay.ts)，从同一版本构建网页和验证程序。服务启动时从验证程序读取版本和时长。旧客户端不能绕过新服务直接报分。
- 发布前备份现有榜单、服务和反代配置。将 `leaderboard.py` 与生成的 `verify.mjs` 分别安装到 `/usr/local/lib/archer-leaderboard.py`、`/usr/local/lib/archer-verify.mjs`。服务单元优先使用独立的 `/opt/archer-leaderboard/node/bin/node`，也支持系统安装的 Node。使用对应的运行环境执行 `node /usr/local/lib/archer-verify.mjs --info` 核对规则。更新 [systemd 服务](../scripts/lighthouse/archer-leaderboard.service) 和 [Nginx 片段](../scripts/lighthouse/nginx-leaderboard.snippet)，请求体上限为 512 KiB。检查 `nginx -t` 后重载 Nginx，重载 systemd 单元并重启排行榜服务，再发布配套网页。
- 发布验收只读检查 `GET /api/leaderboard/health`、`GET /api/leaderboard` 和静态版本。健康响应中的 `replayVersion` 和 `matchSeconds` 应与验证程序的 `--info` 输出一致。保持原榜单格式及历史数据。旧记录缺少操作记录，无法追溯验证。需要单独开新榜时可另设 `LEADERBOARD_DATA` 路径，保留旧文件。回滚时应保留服务端验证，必要时暂时关闭写入。
- 此方案能阻止直接指定成绩，不能证明输入来自真人，也无法阻止自动操作、反复练习同一地图或为同一局生成多套输入后择优提交。不同引擎的浮点计算可能产生差异，全服榜以服务端结果为准。

## 2026-12-30 本地实测

在 ego-lite 专用任务空间通过 Vite、隔离的 Python 榜单服务和 Node 重演程序运行两局。使用项目的键鼠脚本，未修改分数、AI、伤害或计时。两次都完整运行了 18,000 步，浏览器结算与服务器写入的下列字段逐项相同。

| 职业 | 服务器种子 | 等级 | XP | 击杀 | 阵亡 | 局内名次 | 最后得分变化时间 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 弓箭手 | 462661177 | 1 | 10 | 3 | 7 | 8 | 298.73 秒 |
| 刺客 | 3709893003 | 1 | 10 | 26 | 3 | 7 | 299.42 秒 |

弓箭手对局中途暂停后恢复，提交后返回首页可重新读到记录。两局同分，测试榜按击杀数将刺客排在前面。刺客结算后选择再来一局，切换到弓箭手并拿到新的种子。实测未接入生产反代或正式榜单。
