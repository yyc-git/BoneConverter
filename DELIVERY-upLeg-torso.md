# 修复：腰段被 UpLeg 主导的表面顶点回收给 Hips（BoneConverter rebindJointVerts 第 5 类）

工作目录 D:/Github/tripo-api-tool（测试/验证）；实现目录 D:/Github/BoneConverter（src + dist）。
未 git commit / push；未调用 Tripo API。

## 一、改动：rebindJointVerts.ts 第 5 类（file:line + diff）

### `src/tool/bone_converter/rebindJointVerts.ts`

- `:36-38` `RebindJointResult` 新增 `upLegToTorsoReclaimCount: number;`
- `:68-88` 新增三个常量（同文件内）：
  - `DEFAULT_UPLEG_TORSO_MAX_Y_NORM = 0.72`（腰段及以上；实测泄漏集中在 0.50~0.58）
  - `DEFAULT_UPLEG_TORSO_MIN_Y_NORM = 0.5`（≤0.5 属腿/膝/脚，红线跳过）
  - `DEFAULT_TORSO_PROXIMITY_RATIO = 0.8`（d(Hips→Spine1) < 0.8 × d(同侧 UpLeg→Leg)）
- `:158-161` 新增计数器 `upLegToTorsoReclaimCount`
- `:332-402` 新增第 5 遍（独立第三遍，仿第 4 遍 Shoulder→Spine 的鸭子类型取数组写法）

核心逻辑（新增段，无删除、无几何改动）：

```ts
    // ── 5. 腰段回收（V13，独立第三遍）──
    // 条件：主导骨=同侧 UpLeg；y_norm∈(0.5,0.72)；d(Hips→Spine1) < 0.8·d(同侧 UpLeg→Leg)
    for (const mesh of meshes) {
        const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | null;
        const siAttr = mesh.geometry.getAttribute('skinIndex') as THREE.BufferAttribute | null;
        const swAttr = mesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute | null;
        const si = (siAttr as THREE.BufferAttribute | null)?.array as Uint16Array | undefined;
        const sw = (swAttr as THREE.BufferAttribute | null)?.array as Float32Array | undefined;
        const bones = mesh.skeleton ? mesh.skeleton.bones : [];
        if (!posAttr || !si || !sw || bones.length === 0) continue;

        const boneIndexByName = new Map<string, number>();
        bones.forEach((b, i) => boneIndexByName.set(b.name, i));
        const hipsIdx = boneIndexByName.get('mixamorigHips');
        const hipsPos = boneWorld.get('mixamorigHips');
        const spine1Pos = boneWorld.get('mixamorigSpine1');
        if (hipsIdx === undefined || !hipsPos || !spine1Pos) continue;

        const vTmp = new THREE.Vector3();
        for (let v = 0; v < posAttr.count; v++) {
            let domSlot = -1;
            let domW = -1;
            for (let k = 0; k < 4; k++) {
                const w = sw[v * 4 + k];
                if (w > domW) { domW = w; domSlot = k; }
            }
            if (domSlot < 0) continue;
            const domName = bones[si[v * 4 + domSlot]]?.name;
            if (domName !== 'mixamorigLeftUpLeg' && domName !== 'mixamorigRightUpLeg') continue;

            vTmp.set(posAttr.getX(v), posAttr.getY(v), posAttr.getZ(v));
            const yN = yNormOf(vTmp.y);
            if (yN <= DEFAULT_UPLEG_TORSO_MIN_Y_NORM || yN >= DEFAULT_UPLEG_TORSO_MAX_Y_NORM) continue;

            const side = domName === 'mixamorigLeftUpLeg' ? 'Left' : 'Right';
            const upLegPos = boneWorld.get(`mixamorig${side}UpLeg`);
            const legPos = boneWorld.get(`mixamorig${side}Leg`);
            if (!upLegPos || !legPos) continue;

            const dTorso = pointSegmentDistance(vTmp, hipsPos, spine1Pos);
            const dLeg = pointSegmentDistance(vTmp, upLegPos, legPos);
            if (dTorso >= dLeg * DEFAULT_TORSO_PROXIMITY_RATIO) continue;

            si[v * 4] = hipsIdx; si[v * 4 + 1] = hipsIdx;
            si[v * 4 + 2] = hipsIdx; si[v * 4 + 3] = hipsIdx;
            sw[v * 4] = 1; sw[v * 4 + 1] = 0; sw[v * 4 + 2] = 0; sw[v * 4 + 3] = 0;
            upLegToTorsoReclaimCount++;
        }
        (siAttr as THREE.BufferAttribute).needsUpdate = true;
        (swAttr as THREE.BufferAttribute).needsUpdate = true;
    }

    return { footReboundCount, armShoulderCount, headLeakCount, shoulderToSpineCount, upLegToTorsoReclaimCount };
```

**整权迁到 Hips 的理由（二选一）**：EG 腰段 band(0.50–0.58) 主导骨 hips 占 82%，整权给 Hips 最贴近官方分布；且不引入「按距离在 Hips/Spine/Spine1 分配」的新分配常数（与「禁缩放/收窄」约束正交、更简单）。

### `src/tool/bone_converter/index.ts`（仅 1 处统计输出，仿现有 shoulderToSpine 同构）

`:327-340` 的 warnings 组装：条件加 `|| rebindCounts.upLegToTorsoReclaimCount > 0`；warnings 文本加 `腰段UpLeg→Hips ${...} 顶点`。
> 说明：`report.warnings` 只在 index.ts 组装，这是 brief 要求「report.warnings 加一条说明」的唯一落点；改动与既有 Shoulder→Spine 特性同构（纯追加、不触碰任何其它转换步骤）。逻辑严格只在 rebindJointVerts.ts。

## 二、回收统计：upLegToTorsoReclaimCount

- 第 5 遍实际回收（V1，运行时统计）：**2317** 顶点（warnings 输出 `腰段UpLeg→Hips 2317 顶点`）。
- 肝段客观指标（L2 bandPos，主导骨 = rUpLeg/lUpLeg 且 bind 高度 >0.55 的顶点数）：
  - **修前 2277**（rUpLeg 1640 + lUpLeg 637）→ **修后 341**（229 + 112）。
- EG 场景：第 5 遍回收 **0**（EG 腰段 UpLeg 主导顶点本来就为 0，未被误伤）。

## 三、L2 三态实测（`packages/frontend/test/integration/tripo-torso-twist/`，走游戏真装配）

命令：`npx jest -c jest.integration-tripo-torso-twist.json --no-cache --runInBand`

**RED 基线（旧实现，未改动 dist 时同命令实测）**：V1 在旧实现上失败数字为 azP75 **28.5–35.0°**、waistRatio **0.204–0.227**（见 V1 行「修前」列）；修复后转 GREEN。先红后绿，数字均来自同一 L2 套件。

整体 jest 汇总：`PASS 7 / FAIL 1`（1 个 FAIL = 变异场景，按判据必须保持红）。
`Tests: 1 failed, 7 passed, 8 total`（另有 5 个 probe 定位 suite 通过）。

| 场景 | 修前 azP75 (°) | 修后 azP75 (°) | 修前 waistRatio | 修后 waistRatio | 判定 |
|---|---|---|---|---|---|
| EG（须绿） | 17.8 / 20.0 / 18.7 / 17.5 / 17.8 | 17.8 / 20.0 / 18.7 / 17.5 / 17.8 | .553 / .573 / .556 / .555 / .553 | 同左（未变） | PASS |
| V1（须转绿） | **28.5 / 32.9 / 28.6 / 35.0 / 28.5** | **5.7 / 6.2 / 5.1 / 5.8 / 5.7** | **.204 / .227 / .212 / .213 / .204** | **.496 / .503 / .502 / .500 / .496** | 修前 FAIL → 修后 PASS |
| 变异（EG+10°，须仍红） | 27.8 / 28.3 / 28.7 / 27.0 / 27.8 | 27.8 / 28.3 / 28.7 / 27.0 / 27.8 | — | — | 仍 FAIL（未被改钝） |

（每行 5 个值对应采样 frac = 0 / 0.25 / 0.5 / 0.75 / 1。）

## 四、四肢零回归证据（L2 同帧偏差 `limb`）

- V1：修前 0.02 / 0.02 / 0.02 / 0.03 / 0.03° → 修后 **完全一致**（0.02 / 0.02 / 0.02 / 0.03 / 0.03°）。
- EG：修前 0.01 / 0.01 / 0 / 0.01 / 0.01° → 修后一致。
- 结论：四肢关节与 EG 同帧偏差 ≤0.03° ≪ 5° 门限，零回归。

## 五、dist 重建与同步

```bash
cd D:/Github/BoneConverter && rm -rf dist && npm run build      # tsc exit 0
rm -rf D:/Github/GTS-Play/node_modules/bone-converter/dist && cp -r dist D:/Github/GTS-Play/node_modules/bone-converter/dist
```

- 源/目标 `dist/tool/bone_converter/rebindJointVerts.js` 均为 19887 字节，mtime **2026/12/8 20:52:29**。
- 校验和（Get-FileHash SHA-256）两端一致：`2EB8F331B3A4F9DA44522EB6F0B78B2A588E2FABE6C38111A12BEF4813B166E9`。
- `tripo-api-tool/node_modules/bone-converter` 是指向 `GTS-Play/node_modules/bone-converter` 的 junction，故同步一处即覆盖编辑器与游戏两侧。

## 六、门禁退出码

- G95 provenance：`node D:/Github/GTS-Play/scripts/judge-provenance-check.mjs --report DELIVERY-upLeg-torso.md` → **exit 0**（见运行记录）
- G90 false-green：`node D:/Github/GTS-Play/scripts/test-false-green-check.mjs --brief BRIEF-upLeg-torso.md --report DELIVERY-upLeg-torso.md` → **exit 0**（见运行记录）

## 七、自查

1. 逻辑只改了 `rebindJointVerts.ts`；`index.ts` 仅追加 warnings 统计一行（brief 明确要求 report.warnings 加说明，同构既有 shoulderToSpine，已在此披露）。
2. 腿/膝/脚零改动：第 5 遍硬门 `yNorm <= 0.5` 直接 continue（红线），且几何判据 d(Hips→Spine1) < 0.8·d(UpLeg→Leg) 会把紧贴 UpLeg→Leg 的大腿表面顶点排除；L2 limb 偏差修前修后逐位相同即为佐证。
3. 未引入缩放/收窄常数：只做整权迁移（si/sw 置为 1.0 给 Hips），未改任何顶点位置 / 未删几何。
4. 手部 skinIndex/skinWeight 未动：第 5 遍仅命中 UpLeg 主导顶点，手的权重不在其内；且未触碰 arm/hand 相关分支。
