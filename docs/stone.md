# 庭院材质与实机校准

## 石材来源

迷宫的主墙面使用 ambientCG 的 [Bricks 075 B](https://ambientcg.com/view?id=Bricks075B) 表面摄影测量素材。原始采集范围约为 2 × 1 米，素材采用 [CC0 1.0 Universal](https://docs.ambientcg.com/license/) 授权。可以在离线包中分发，也可以用于商业项目。原始数据来自 [4K JPG 包](https://ambientcg.com/get?file=Bricks075B_4K-JPG.zip)。

城墙仍由原来的迷宫几何、角石和墙顶构成。旧的 [granite.webp](../public/art/granite.webp) 用作矿物颗粒、流水和风化的多尺度细节。两张新增图不含游戏里的月色、灯光或雨水。

| 文件 | 尺寸 | 通道 |
| --- | --- | --- |
| [quarry-stone.webp](../public/art/quarry-stone.webp) | 2048 × 1024 | RGB 为实拍底色，A 为环境遮蔽 |
| [quarry-shape.webp](../public/art/quarry-shape.webp) | 2048 × 1024 | RG 为 OpenGL 切线空间法线的 X、Y，B 为粗糙度，A 为相对高度 |

两个 A 通道都以 `0.2 + 0.8 × value` 保存，采样时还原。这样能避免低透明度像素在图像解码时丢失颜色。所有通道先从 4096 × 2048 用 Lanczos 滤波缩小到贴图尺寸，再打包。颜色图用 cwebp 的 `-q 78 -sharp_yuv -alpha_q 71 -m 5`，形状图用 `-lossless -near_lossless 55 -m 5`。

原始压缩包的 SHA-256 为 `32734b7ef171b256d262de7b857599de001c52e142e62af0702e315977e078d6`。两张图合计 3,563,548 字节，运行时完全从本地载入。

## 比例和视差

用扫描法线的斜率与高度图在原始像素间距下的中心差分做最小二乘拟合，排除法线 Z 小于 0.6 和 AO 小于 100/255 的陡面与极暗区域。水平和竖直方向得到的全高度范围分别约 44.47 毫米和 45.05 毫米，合并约 44.8 毫米。这是由贴图推算的比例，未做现场测量。

在游戏里将扫描片的基准覆盖范围放大到 4.88 × 2.44 米，保持宽高与深度同比例缩放，匹配原有的厚重城墙。按墙面变化朝向、起点和尺度，在连续的世界坐标上施加缓慢沉降，避免相邻迷宫格出现竖直拼缝。

[ashlar.glsl](../src/scene/glsl/ashlar.glsl) 最多进行九次高度采样，在首次交叉点附近插值。远处和接近墙面切线的视角逐渐收回视差。砖缝影响照明、遮蔽与粗糙度。角色碰撞、箭矢扫掠和远处投影仍使用稳定的墙体表面，因此极端掠射角看不到每个微小缺口的真实轮廓。

倒影沿迷宫网格追踪墙面交点，使用与墙体同一套[纹理投影](../src/scene/glsl/quarry.glsl)。转角、柱墩和拱肋本身已有独立体积，每块只采一段没有灰缝的石芯，避免一块实心拱石上又横穿一道假砖缝。脚下水膜、箭落地、鞋底带水和水花声都读取[同一张地面高差图](../src/core/StoneSurface.ts)。

## 实机对照

对照过原来的规则砌块、整面扫描、保留上下砌石的混合方案、把实拍石芯填入规则砖缝的方案和另一组 [Poly Haven Castle Wall Slates](https://polyhaven.com/a/castle_wall_slates) 扫描。后者由 Rob Tuytel 制作，按 [Poly Haven CC0 条款](https://polyhaven.com/license) 试验，最终未随游戏分发。拼接规则石芯容易拉长纹理，真实扫描按原尺寸重复时，同一片斑驳石面在一面墙内会重复多次。

同机位试验使用 M1 Max、ego-lite、WebGL 2、1920 × 1080、4× MSAA 和种子 42。将镜头移至距墙 1.18 米处，每次水平平移一个显示像素对应的世界距离，比较 326 × 172 区域在补偿一个像素后的绿色通道残差。原墙约为 0.842/255，所选方案约为 0.842/255。该检查能识别石纹大幅漂移，不涵盖所有闪烁和遮挡情况。

另在相同的贴墙摆动镜头中，预热 24 帧后每两帧进行一次 GPU 计时，采集 60 个有效值。原墙平均 5.99 毫秒，P95 为 9.43 毫秒。所选扫描方案平均 5.58 毫秒，P95 为 8.11 毫秒。测量时浏览器回调曾受到后台节流。这里只用来排查该视角的着色成本，不能据此推断整局帧率或其他设备的表现。

路面保留原有的大块不规则旗石。另试过 [Paving Stones 131](https://ambientcg.com/view?id=PavingStones131) 的成套扫描和由旧铺地图亮度重建的近场视差。前者的网格与遍地苔藓抢走了角色的视觉重心，后者在贴地横移时增加了纹理闪烁。同样的视角连续移动 12 次，按地平面透视逐行补偿一次像素偏移，绿色通道平均残差从 1.20 升到 3.05。两种替代方案均未采用。

## 木门、梁柱和树皮

普通侧门、灯座和老横梁使用 Rob Tuytel 制作的 [Poly Haven Rough Wood](https://polyhaven.com/a/rough_wood)，授权为 [CC0](https://polyhaven.com/license)。取 1K JPG 的 Diffuse、AO、Normal GL、Rough 和 Displacement，按石材相同的通道布局打包成 [oak.webp](../public/art/oak.webp) 和 [oak-shape.webp](../public/art/oak-shape.webp)，两张均为 768 × 768。颜色图质量为 83，形状图采用近无损 55。文件名用于指代游戏中的橡木构件。

树干使用 [ambientCG Bark 006](https://ambientcg.com/view?id=Bark006) 的 1K JPG Color，缩至 512 × 512，以质量 79 编成 [bark.webp](../public/art/bark.webp)。这份树皮是近似材质，采用 [CC0 1.0](https://docs.ambientcg.com/license/)。运行时按树干粗细、节长与方向展开，树皮凹凸由表面亮度变化近似。

同一种木料在门栓上横切，在竖板上顺纹展开。木板各自有取样起点和方向。铁件下面有接触阴影，雨水沿露出的铆钉向下带出锈渍。场景木材与手里的紫杉弓使用不同的纹理和粗糙度。

## 光线和水汽

- [CourtyardLight.ts](../src/scene/CourtyardLight.ts) 在关卡组装时估算可见天空、月光回照和壁灯的低频漫反射。光只在相连的空地之间扩散。移动的角色和箭头另外参与实时照明。
- [MoonVeil.ts](../src/scene/MoonVeil.ts) 沿月光方向投影天空的两层云，用一张 18 × 18 贴图存相邻两个四分之一秒的透光量。墙、人物、第一视角武器和水面共享这张图，回放跳转可直接重算。闪电亮度与照射方位取自同一个天气事件。
- [surface.frag](../src/scene/glsl/surface.frag) 对镜头到表面之间的高度密度做积分，再在线性光下合成空气散射并映射到显示颜色。远距消光、云影、积水和人物遮挡均为实时近似，没有逐条追踪所有反射路径。
- [water.glsl](../src/scene/glsl/water.glsl) 让雨、脚步与撞击改变水面法线和反射。静止地面的印痕最多保持七秒，近处最多同时显示 16 个落点。镜面和石面分开估算，灯光的漫反射衰减到零后，掠射角仍能看见灯芯倒影。
