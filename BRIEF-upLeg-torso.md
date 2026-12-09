# fix: 腰段被 UpLeg 主导的表面顶点回收给 Hips/Spine（BoneConverter rebindJointVerts）

工作目录 D:/Github/tripo-api-tool（测试与验证在这里）+ 允许改 D:/Github/BoneConverter（src 与 dist）。
不 git commit/push（bot 统一提交）。不调 Tripo API。UTF-8。

## 0 根因（已定论）
V1 腰腹表面顶点被蒙皮到 UpLeg（大腿）骨。ThighTwist 伸进腰段，restructureHierarchy 把 ThighTwist 并入 UpLeg，而 rebindJointVerts 没有任何「躯干回收」类把落在腰段的 UpLeg 主导顶点收回给 Hips/Spine。
证据：EG band(0.50–0.58) 主导骨 hips 82%；V1 band(0.50–0.58) rUpLeg 59% + lUpLeg 39%；V1 UpLeg 主导且 bind 高度 >0.55 的顶点 2277 个；EG 同类 0；V1 azP75Range 28.5–35.0° / waistRatio 0.204–0.227，EG 17.5–20.0° / 0.553–0.573；骨逆自洽度 EG 与 V1 相同（不是病因）。

## 1 要做的唯一一件事
在 rebindJointVerts.ts 增加第 5 类「躯干回收」（仿现有 Shoulder→Spine 回收的写法与统计输出）：
回收条件三条同时满足：
1. dominant ∈ { LeftUpLeg, RightUpLeg }（实际骨名 mixamorigLeftUpLeg / mixamorigRightUpLeg）
2. yNorm < 0.72（归一化身高；腰段及以上）
3. 几何归属：顶点到 Hips→Spine1 骨段的距离 明显小于 到 UpLeg→Leg 骨段的距离（ratio < 0.8，阈值写常量并注释来源）
动作：把该顶点权重整体迁到 Hips（或按距离在 Hips/Spine/Spine1 间分配，二选一）。不加任何缩放/收窄常数（禁改几何）。
必须输出统计：upLegToTorsoReclaimCount，并在 report.warnings 里加一条说明。

## 2 硬约束
- 不许动肢体自身权重：腿/膝/脚区域（yNorm ≤ 0.5）顶点一个都不许改；不许改 UpLeg→Leg 阈值或 Leg 权重
- 不许删几何、不许改顶点位置、不许引入缩放/收窄常数
- 手部 skinIndex/skinWeight 不动（红线）
- 只允许改 rebindJointVerts.ts 一个文件（如需新常量写同文件内）
- 改完 rebuild dist 并同步到 D:/Github/GTS-Play/node_modules/bone-converter/dist
- 单机禁跑全量测试：只跑相关 + 新增 suite + 相关 tsc

## 3 验收门禁
A. L2 三态（packages/frontend/test/integration/tripo-torso-twist/，走游戏真装配）：EG 绿（azP75Range ≤25°、waistRatio ≥0.4）、V1 转绿（修前 28.5–35.0°/0.204–0.227）、变异仍红（EG +10° → 27.8°）。
B. 四肢零回归：L2 四肢关节与 EG 同帧偏差 ≤5°（修前 ≤0.03°）。
C. 肝段统计对比：修前 2277 → 修后应大幅下降。
D. 门禁：judge-provenance-check.mjs --report 交付.md（exit 0）；test-false-green-check.mjs --brief 本brief --report 交付.md（exit 0）。

## 4 交付正文
一、改动 diff；二、upLegToTorsoReclaimCount 统计；三、L2 三态数值对比；四、四肢零回归；五、dist 重建同步；六、门禁退出码；七、自查。

## 层选择
- 症状显示层 / 定位断言层 / 验收断言层：本任务判据为 L2 集成（packages/frontend/test/integration/tripo-torso-twist），走游戏真装配（processTripoZip 上传链路 → 蒙皮装配 parseModelData）。
- 无渲染面：本任务验证骨骼几何/蒙皮权重分布，判据为 L2 几何 + 蒙皮指标，不依赖浏览器/GPU E2E 渲染断言。
- 禁 .tmp 探针 / 手写脚本输出当判据；探针仅定位且标非判据。
