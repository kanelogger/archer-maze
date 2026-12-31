# 月夜迷宫 · 第五轮交付记录

> 本文保留当时的玩法、画质和性能数据。新版本的闪步距离、钟波、重打、分屏和光照见[雨夜钟庭](courtyard.md)。

单机版用桌面浏览器打开 `ArcherMaze.html`。可玩的版本保留了月夜、红围巾、三座广场、随机迷宫、两职业和五分钟当前经验排名。本文记录发布前的本地验证。

## 最值得试的三个动作

- 找到旗帜下的铜锣，拉满弓后瞄准圆心松手，或让刺客逼近挥刀。铜锣每座广场共享 45 秒冷却。一次最多提前释放三颗普通水晶，受全场补给预算限制。撞击、惊鸟和锣声会暴露广场，水晶谁拿到算谁的。用满蓄箭穿过已落定的普通水晶，还可以一次牵回最多三颗。被人截走、跑到墙后、超出 22 米、阵亡或牵引超过 1.72 秒都会中断。
- 刺客面对来箭，在即将命中时重新按下左键。开刀后的前 7 个模拟步可以弹回一箭，长按连砍不会自动连续弹反。回箭按入射和朝向飞行，能被躲开。按 Q 向移动方向闪步，没有移动输入就后撤。位移最多 2.83 米，冷却 3.2 秒，没有无敌时间。右下角的闪步圈常驻，金环白箭头表示就绪，冷却时显示倒计时。按空格跳跃，脚底最高约 2.2 米，上半身超过石墙但仍不能翻墙。弓手满蓄贯穿护甲造成生命伤害时，会推退对手并打断蓄力。
- 单机按 P。最近六秒可拖动、逐帧回退和变速。选「本局高光」查看自动保留的高分事件，选「自动运镜」由游戏剪出一段，按 P 继续原局。点击「保存照片」可导出长边最高 3840 像素的 PNG。视频优先用浏览器编码 60 帧 / 秒的 MP4 或 WebM，设备不支持时尝试实时录制。音频取自游戏声道，静音设置会带入导出。回看缓存在内存，离开这局后清除。

## 三席独立复评

每项满分 10，按行业优秀作品的绝对标准打分。三位评审分别看了实机图片、录像、游戏音轨、两职业帧时和专项试验。验收时对照了 8 组截图，并导出了「鸣钟夺晶」「回箭反击」两段受控实机短片。镜头和音画由游戏生成。鸣钟段安排了站位和争抢路线，弹反段设置了来箭。普通对局录像另存，未改写 AI 或得分。

| 类别 | 图形与摄影 | 物理与玩法 | 创意与性能 |
|---|---:|---:|---:|
| 照片级真实感 | 5.5 | 5 | 5.5 |
| 画面保真度 | 7 | 6.5 | 7 |
| 光照 | 7.5 | 6.5 | 7.5 |
| 材质和纹理 | 7.5 | 6.5 | 7.5 |
| 环境细节 | 7.5 | 7 | 7.5 |
| 视觉特效 | 7.5 | 6.5 | 7.5 |
| 动画 | 6.5 | 6 | 6.5 |
| 物理 | 7 | 6 | 7.5 |
| 音效设计 | 7 | 7 | 7.5 |
| 沉浸感 | 7.5 | 6.5 | 7.5 |
| 玩法 | 7.5 | 7.5 | 8 |
| 艺术方向 | 7.5 | 7.5 | 7.5 |
| 性能 | 8 | 7.5 | 8 |
| 整体惊艳程度 | 8 | 7.5 | 8 |

主要剩余差距包括人物脸型相似、少数待机姿势下弦与衣物相交、急停或起步时上身插值跳动、两种视角的短刀比例不完全一致。职业对抗策略样本不能代表真人胜率。晨曦和追加的姿态候选均未合入。没有获得一致满分，也没有可以证明一千倍提升的统一尺度。

## 运行证据

本机 Apple M1 Max，ego-lite，WebGL 2，ANGLE Metal，1920 × 1080，4× MSAA。原版为 bb4365f，两个版本均以种子 1 各跑两职业，非录屏窗口各 15 秒，使用相同输入策略。帧率取自动画回调。录屏另测 20 秒。单一设备的短测无法保证其他设备的成绩。第四轮另完成一次弓手整局，第五轮沿用短测与专项回归。

| 版本与职业 | 平均 FPS | P99 帧间隔 | CPU P95 | 绘制次数 P95 | 大于 33.4 ms |
|---|---:|---:|---:|---:|---:|
| 原版弓手 | 120.00 | 9.3 ms | 4.5 ms | 140 | 0 |
| 第五轮弓手 | 119.93 | 9.3 ms | 4.8 ms | 166 | 0 |
| 原版刺客 | 120.00 | 9.3 ms | 4.5 ms | 143 | 0 |
| 第五轮刺客 | 120.00 | 9.3 ms | 4.6 ms | 169 | 0 |

第五轮录屏时帧率分别为 105.21 和 118.28 FPS。同路线截图检查 487 个模拟步，记录点未发现路径偏离。摄影室才开启额外的水面反射通道，常规对局使用环境反射和灯光近似。离线包直接打开后，移动、闪步、蓄力、摄影室、视频下载、恢复对局及暂停均实测，HTTP 请求为零，WebGL 错误为零。PNG 为 3840 × 2160，四条导出合计 1104 帧，H.264 与 48 kHz 双声道 AAC。鸣钟短片为 338 帧，弹反短片为 290 帧。射门专项依次识别橡木、橡木、铁箍，第二箭撞掉第一箭，最后一支插门，三段落地。牵引专项经验从 10 到 13。攻击、反击和动作按 60 Hz 固定步推进。

本轮 65 个测试文件共 642 项通过，生产静态版、单机单文件和局域网版均构建成功。未实测 Windows 或两台物理设备联机。浏览器验收脚本采用 ego-lite 的 Page 接口，见 [night.mjs](../scripts/qa/night.mjs)、[gpu.mjs](../scripts/qa/gpu.mjs) 和 [camera.mjs](../scripts/qa/camera.mjs)。用 [cadence.mjs](../scripts/qa/cadence.mjs) 检查视频帧的展示时间。

## 美术、物理和声音来源

- 拱廊、窗洞和湿地对照了 [Tintern Abbey 石门](https://www.uksouthwest.net/monmouthshire/tintern-abbey/tintern-cloister-doorway.html)、[Sighișoara 的夜间街道](https://mirandalovestravelling.com/nice-at-night-too/)和[旧铜锣](https://www.harpgallery.com/p/chinese-antique-1900-bronze-ceremonial-gong-hand-carved-stand/23629)。这些图片只用作观察。
- 箭杆侧向挠曲参考了 [World Archery 慢动作资料](https://www.worldarchery.sport/news/146270/why-do-arrows-bend)。湿地材质参考了 [Sébastien Lagarde 的水膜研究](https://seblagarde.wordpress.com/2013/03/19/water-drop-3a-physically-based-wet-surfaces/)，雷声延迟参考了 [美国国家气象局对雷声的说明](https://www.weather.gov/safety/lightning-science-thunder)。本作采用实时近似，保留玩法需要的投射物判定半径。
- 风吹植被与环境布置参考了 [Sucker Punch 的风场分享](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/)和 [Guerrilla 的程序化放置技术](https://www.guerrilla-games.com/read/gpu-based-procedural-placement-in-horizon-zero-dawn)。程序和几何由本项目实现。
- 门采用 Tina 的 [Large Castle Door](https://polyhaven.com/a/large_castle_door)，[Poly Haven CC0](https://polyhaven.com/license)。[处理脚本](../scripts/qa/gate.mjs)将网格、表面和 160 × 240 的材质与深度采样一起打包。石墙、木纹和树皮来源见[材质记录](stone.md)。原有资源见[资源档案](assets.md)。
- 本轮九组原创拟音由 OpenAI Sound 生成，经过分段、混音与循环处理。movement.wav 为湿靴、衣料与呼吸，shower.wav 为细雨，valley.wav 为锣、雷与群鸦，fall.wav 为木门、落箭和短刀。音效由实际接触、步态、遮挡和天气触发。未加音乐。
- 使用 Babylon.js（Apache 2.0）与未修改的 Mediabunny 1.66.8（MPL 2.0）。[Mediabunny 对应版本源码](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz)及[许可证](https://www.mozilla.org/MPL/2.0/)可供查阅。
