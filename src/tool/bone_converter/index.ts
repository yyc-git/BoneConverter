/**
 * bone_converter 入口 —— convertTripoToMixamo 主流程
 *
 * 实现（D4，方案 §5.5 9 步）：
 *   0. 幂等守卫（P0-2）
 *   1. 收集信息（boneCountBefore / 全部 bone.name / skinnedMesh）
 *   2. 构建映射（DEFAULT_TRIPO_TO_MIXAMO_MAP + 自动检测 Twist 骨）
 *   3. restructureHierarchy（Root/Pelvis 处理 + 全量 oldToNewIndexMap）
 *   4. fixSkinningIndices（按全量映射重映射）
 *   5. renameBones（在 fix 之后改名，旧名是修复参照系）
 *   6. mergeBoneWeights（Twist 骨槽 → 父骨新索引，权重不动）
 *   7. 独立终末步骤：重建一份 Skeleton + 所有 SkinnedMesh 共享 bind（B2）
 *   8. 删除标记为 delete/merge 的骨骼
 *   9. 生成 ConvertReport
 *
 * ⚠️ 顺序敏感：rename 必须在 fixSkinningIndices 之后；mergeBoneWeights 在 rename 之后用新索引。
 *   实现顺序：步骤 6（mergeBoneWeights）在步骤 7（Skeleton 重建）之前执行——此时
 *   mesh.skeleton.bones 仍是旧索引空间，Twist 骨仍在其中，安全网遍历有效。Twist 骨槽的
 *   最终重定向由全量映射在 fixSkinningIndices 中完成，mergeBoneWeights 作为 P1-2 简化算法的
 *   独立安全网保留（通常为 no-op，见 mergeBoneWeights.ts R4 说明）。
 */
import * as THREE from 'three';
import { ConvertOptions, ConvertReport, BoneMapEntry, BoneMappingEntry } from './types';
import { DEFAULT_TRIPO_TO_MIXAMO_MAP, TWIST_BONE_PATTERNS, DEFAULT_UNMAPPED_KEEP_PATTERNS } from './BoneMapping';
import { renameBones } from './renameBones';
import { restructureHierarchy } from './restructureHierarchy';
import { fixSkinningIndices } from './fixSkinningIndices';
import { alignRestPoseToOfficial, alignMeshToLod2, applyOfficialBoneInverses } from './alignRestPose';
import { rebindJointVerts, RebindJointResult } from './rebindJointVerts';
import { rePoseModelBindToAnimRest, measureRestPoseDelta } from './reposeModelBind';
import { normalizeBindSpaceToYHeight } from './normalizeBindSpace';
import { collectBones, collectSkinnedMeshes } from './utils';

export * from './types';
export * from './BoneMapping';
export * from './renameBones';
export * from './restructureHierarchy';
export * from './fixSkinningIndices';
export * from './mergeBoneWeights';
export * from './normalizeRootMotion';
export * from './reposeModelBind';
export * from './normalizeBindSpace';
export * from './alignRestPose';
export * from './rebindJointVerts';
export * from './utils';

/** 映射表数组 → renameBones 需要的 Map<string, BoneMapEntry> */
function buildRenameMap(mapping: BoneMappingEntry[]): Map<string, BoneMapEntry> {
    const map = new Map<string, BoneMapEntry>();
    for (const e of mapping) {
        map.set(e.tripoName, {
            newName: e.mixamoName,
            action: e.action,
            mergeTarget: e.mergeTarget,
        });
    }
    return map;
}

/** 从场景树中物理移除指定骨骼（先 reparent 其子骨到原父级，保持世界变换） */
function removeBonesFromTree(root: THREE.Object3D, names: string[]): void {
    const nameSet = new Set(names);
    const toRemove = collectBones(root).filter((b) => nameSet.has(b.name));
    for (const b of toRemove) {
        const parent = b.parent;
        if (!parent) continue;
        b.children.slice().forEach((c) => parent.attach(c));
        parent.remove(b);
    }
}

/** 记录骨骼世界坐标（按骨骼名，用于 restructureHierarchy 前后一致性断言） */
function captureBoneWorldPositions(root: THREE.Object3D): Map<string, THREE.Vector3> {
    root.updateMatrixWorld(true);
    const map = new Map<string, THREE.Vector3>();
    root.traverse((n) => {
        if ((n as THREE.Bone).isBone) {
            map.set(n.name, n.getWorldPosition(new THREE.Vector3()));
        }
    });
    return map;
}

/**
 * 断言 restructureHierarchy 前后存活骨骼的世界坐标保持一致（attach 保世界变换）。
 * Root/Pelvis 会被物理移除，故只比较两边都存在的同名骨骼。
 */
function assertBoneWorldPreserved(
    root: THREE.Object3D,
    before: Map<string, THREE.Vector3>,
    tolerance = 1e-3,
): void {
    root.updateMatrixWorld(true);
    let maxDelta = 0;
    let worst = '';
    root.traverse((n) => {
        if (!(n as THREE.Bone).isBone) return;
        const prev = before.get(n.name);
        if (!prev) return;
        const now = n.getWorldPosition(new THREE.Vector3());
        const delta = now.distanceTo(prev);
        if (delta > maxDelta) {
            maxDelta = delta;
            worst = n.name;
        }
    });
    if (maxDelta > tolerance) {
        throw new Error(
            `[bone_converter] restructureHierarchy 世界变换断言失败: 骨骼 ${worst} 世界位置偏移 ${maxDelta.toExponential(3)} > ${tolerance}`,
        );
    }
}

/**
 * 将 Tripo 模型的骨骼转换为 Mixamo 命名体系
 * 副作用：原地修改 obj 的骨骼名/层级/skinIndex/skeleton
 */
export function convertTripoToMixamo(
    obj: THREE.Object3D,
    options: ConvertOptions = {},
): ConvertReport {
    const startTime = Date.now();
    const mapping = options.mapping ?? DEFAULT_TRIPO_TO_MIXAMO_MAP;
    const keepPatterns = options.unmappedKeepPatterns ?? DEFAULT_UNMAPPED_KEEP_PATTERNS;
    const handleTwist = options.handleTwistBones ?? true;
    const dump = options.dumpStep;
    const mode = options.mode ?? 'legacy';
    const warnings: string[] = [];
    // minimal 模式跳过的步骤清单（legacy 为空）——仅做命名/索引/骨架，不做任何几何变换
    const skippedSteps: string[] =
        mode === 'minimal'
            ? [
                  'alignMeshToLod2',
                  'alignRestPoseToOfficial',
                  'rebindJointVerts',
                  'applyOfficialBoneInverses',
                  'mergeBoneWeights',
              ]
            : [];
    if (mode === 'minimal') {
        warnings.push(
            'minimal 模式: 跳过 alignMeshToLod2/alignRestPoseToOfficial/rebindJointVerts/applyOfficialBoneInverses（mergeBoneWeights 因 fixSkinningIndices 已做全量索引重映射（D10.1）而省略，重复作用会二次重映射导致错误）',
        );
    }

    // ── 0. 幂等守卫（P0-2）──
    const bones0 = collectBones(obj);
    const boneCountBefore = bones0.length;
    if (boneCountBefore > 0 && bones0.every((b) => b.name.startsWith('mixamorig'))) {
        return {
            mode,
            skippedSteps: [...skippedSteps],
            alreadyConverted: true,
            boneCountBefore,
            boneCountAfter: boneCountBefore,
            renameCount: 0,
            removedBones: [],
            skinIndexFixCount: 0,
            fixedVertexCount: 0,
            mergedTwistCount: 0,
            skeletonRebuilt: false,
            restPoseAlignedCount: 0,
            upAxisRotated: false,
            meshAlignedVertexCount: 0,
            reboundFootCount: 0,
            reboundArmCount: 0,
            reboundHeadCount: 0,
            reboundShoulderToSpineCount: 0,
            boneInverseAlignedCount: 0,
            unmatchedBones: [],
            durationMs: Date.now() - startTime,
            boneNamesAfter: bones0.map((b) => b.name),
            warnings,
        };
    }

    // ── 1. 收集信息 ──
    const meshes = collectSkinnedMeshes(obj);

    // ── 2. 构建映射 + 自动检测 Twist 骨 ──
    const twistBoneNames = new Set<string>();
    if (handleTwist) {
        for (const b of bones0) {
            const inMap = mapping.some((e) => e.tripoName === b.name);
            if (!inMap && TWIST_BONE_PATTERNS.some((p) => p.test(b.name))) twistBoneNames.add(b.name);
        }
    }

    // ── 3. 重组层级 ──
    // minimal 模式：restructureHierarchy 依赖 Object3D.attach 保世界变换，加前后断言防回退
    const worldBefore = mode === 'minimal' ? captureBoneWorldPositions(obj) : null;
    const { oldToNewIndexMap, deletedBoneNames, finalBones } = restructureHierarchy(obj, mapping, handleTwist, warnings);
    if (worldBefore) assertBoneWorldPreserved(obj, worldBefore);
    dump?.('01-restructureHierarchy', obj);

    // ── 4. 修复 skinIndex（全量映射重映射，含 Twist 骨 → 父骨新索引）──
    // V12.2：断言按重建后 Skeleton 长度（finalBones.length，含主链骨），确认改写后索引落在其内
    const { fixedVertexCount } = fixSkinningIndices(obj, oldToNewIndexMap, finalBones.length);
    dump?.('02-fixSkinningIndices', obj);

    // ── 5. 重命名（fix 之后，旧名是修复参照系）──
    const renameMap = buildRenameMap(mapping);
    // Twist 骨以 merge 条目进入 renameMap，避免计入 unmatched
    twistBoneNames.forEach((n) => renameMap.set(n, { newName: '', action: 'merge', mergeTarget: '' }));
    const renameResult = renameBones(obj, renameMap, keepPatterns);
    dump?.('03-renameBones', obj);

    // ── 6. mergeBoneWeights 已移除（D10.1 修复）──
    // ⚠️ 根因（probe-binding-map/fix 实锤）：mergeBoneWeights 在 fixSkinningIndices 之后运行，
    // 但此时 skinIndex 已是「新索引空间 0-21」，而 mergeBoneWeights 用旧 41 骨 skeleton.bones
    // 数组按新索引取值查 Twist —— 新索引 7/8/9/10/12/13/17/18 恰好命中旧数组中 Twist 骨位
    // （如新 8→旧 8=L_CalfTwist02），被误判为 Twist 槽再二次重映射到错误父骨 → 左手/右肩/
    // 脚趾等顶点被绑到腿部（LeftHand=0、RightShoulder=0），蒙皮网格不跟随骨骼 → 实机渲染
    // 手臂扭曲（V8/V9/V9.1 三轮回合全绿但视觉仍错，根因在此）。
    // fixSkinningIndices 的全量 oldToNewIndexMap 已把 Twist 骨 oldIdx → 语义父骨新索引
    // （restructureHierarchy lines 139-143），mergeBoneWeights 冗余且有害，删除即可。

    // ── 7. 独立终末步骤：重建一份 Skeleton + 所有 SkinnedMesh 共享 bind（B2）──
    // V12.2：finalBones 改用 restructureHierarchy 返回的全场景树骨骼（含全部 22 骨含 9 主链骨），
    // 使 Hips/UpLeg/Leg/Arm/ForeArm 恢复可寻址，Skeleton 含完整链
    let skeletonRebuilt = false;
    if (meshes.length > 0 && finalBones.length > 0) {
        obj.updateMatrixWorld(true);
        const skeleton = new THREE.Skeleton(finalBones);
        for (const m of meshes) {
            m.bind(skeleton); // 所有 SkinnedMesh 共享同一份 skeleton
        }
        skeletonRebuilt = true;
    }
    dump?.('04-skeletonRebuild', obj);

    // ── 8. 删除标记为 delete/merge 的骨骼 ──
    removeBonesFromTree(obj, deletedBoneNames);
    dump?.('05-removeBones', obj);

    // ── 8.45 bind re-pose 前置捕获（方案 F 全身扩展，22 骨）──
    // 病根：Tripo 源 rest pose（腿并拢 5.39 / 手臂 61°）与 Mixamo 动画 rest（腿分开 48~52 /
    // 手臂 88.5°）不一致。D6 只把骨骼摆到官方 rest 却不移动网格 → 动画驱动骨骼时网格仍停留在
    // 源姿态 → 蒙皮拉伸（P2 p95=2.542，脚踝 10.79）。
    // 修复：在 D7/D6 改动网格与骨骼【之前】（此时网格与骨骼同处源 rest 带、boneInverse 自洽）
    // 捕获旧绑定帧；随后 D7（坐标变换）/D6（骨骼对齐）完成后，在 8.6.5 把全身 22 骨 re-pose
    // 到官方 rest 并用旧帧把顶点重绑到新 bind 带（rebind 时用 D7 变换的逆复原局部坐标）。
    // 仅 legacy 生效；minimal 保持原状（跳过 D6/D7/rebind）。
    const reposeOldBindSnapshot = new Map<THREE.SkinnedMesh, THREE.Matrix4[]>();
    let reposeNeeded = false;
    if (mode !== 'minimal' && options.officialRestPose) {
        obj.traverse((n) => {
            const m = n as THREE.SkinnedMesh;
            if (m.isSkinnedMesh && m.skeleton) {
                reposeOldBindSnapshot.set(m, m.skeleton.boneInverses.map((mi) => mi.clone()));
            }
        });
        // 源 rest 与官方 rest 的全身最大【关节夹角】差；差异大才需要 re-pose + 顶点重绑。
        // 老样本（源版官方）差异 11.8°（膝部轻微弯曲噪声）→ 走原 D6+8.7 路径，避免无谓漂移；
        // P2（腿并拢 legSpan 32.8°）差异明显 → re-pose + 顶点重绑并跳过 8.7。
        // 🔴 浏览器安全：dist 会在 web 环境（编辑器/游戏）里跑，没有 Node 的 process。
        // 直接读取 process 的环境变量会 ReferenceError: process is not defined（12-08 真机崩溃实锤）。
        const debugRestPose =
            typeof process !== "undefined" && process.env?.BC_DEBUG_RESTPOSE
                ? (key: string, deg: number) => warnings.push(`rest pose bone ${key}: ${deg.toFixed(2)}`)
                : undefined;
        const restDeltaDeg = measureRestPoseDelta(obj, options.officialRestPose, debugRestPose);
        reposeNeeded = restDeltaDeg > (options.reposeThresholdDeg ?? 20);
        warnings.push(
            `rest pose 差异: ${restDeltaDeg.toFixed(2)}° (${reposeNeeded ? '需 re-pose 全身' : '已接近官方，保持原路径'})`,
        );
    }

    // ── 8.5 rest pose 对齐官方骨架（D6）+ 网格顶点变换到 lod2 坐标系（D7，V12.1）──
    // 传入官方 lod2 骨架时：
    //  D7 先做：把 SkinnedMesh 网格顶点原地乘 M（scale+translate，bbox 求）变换到 lod2
    //   坐标系，修复「骨骼已对齐但网格仍在 Tripo 坐标系 → 骨骼与网格错位 → 蒙皮扭曲」。
    //  D6 后做：把转换后骨骼（含 root）的 local pos/quat 对齐官方同名骨骼，
    //   并重建 skeleton/bindMatrix 联动。修复根因：转换后 rest pose 与官方不一致
    //   （Shoulder 差 179°）导致动画重定向错乱。
    let restPoseAlignedCount = 0;
    let meshAlignedVertexCount = 0;
    let reposePreTransformInverse: THREE.Matrix4 | null = null;
    if (mode !== 'minimal' && options.officialRestPose) {
        let alignScale = 1;
        let alignTranslation: THREE.Vector3 | null = null;
        if (options.alignMeshToOfficial !== false) {
            const meshResult = alignMeshToLod2(obj, options.officialRestPose);
            meshAlignedVertexCount = meshResult.transformedVertexCount;
            alignScale = meshResult.scale.x;
            alignTranslation = meshResult.translation;
            if (meshResult.applied) {
                warnings.push(
                    `网格顶点变换到 lod2 坐标系: ${meshResult.transformedVertexCount} 顶点, ` +
                    `scale=(${meshResult.scale.x.toFixed(6)},${meshResult.scale.y.toFixed(6)},${meshResult.scale.z.toFixed(6)}), ` +
                    `translate=(${meshResult.translation.x.toFixed(5)},${meshResult.translation.y.toFixed(5)},${meshResult.translation.z.toFixed(5)})`,
                );
            }
        }
        // D7 变换 M: v' = s·v + t → M⁻¹: v = (v' - t)/s = compose(scale=1/s, pos=-t/s)
        if (alignScale !== 1 || (alignTranslation && alignTranslation.lengthSq() > 0)) {
            const s = alignScale === 0 ? 1 : alignScale;
            const t = alignTranslation ?? new THREE.Vector3(0, 0, 0);
            reposePreTransformInverse = new THREE.Matrix4().compose(
                t.clone().multiplyScalar(-1 / s),
                new THREE.Quaternion(),
                new THREE.Vector3(1 / s, 1 / s, 1 / s),
            );
        }
        dump?.('06-alignMeshToLod2', obj);
        const alignResult = alignRestPoseToOfficial(
            obj,
            options.officialRestPose,
            alignScale,
            alignTranslation,
        );
        restPoseAlignedCount = alignResult.alignedCount;
        if (alignResult.notInOfficial.length) {
            warnings.push(`rest pose 对齐: 转换后骨骼不在官方骨架中: ${alignResult.notInOfficial.join(', ')}`);
        }
        dump?.('07-alignRestPoseToOfficial', obj);
    }

    // ── 8.6 关节区权重重绑（V12.3，方案 1：rebindJointVerts）──
    // 修复 twist 骨合并到语义父骨的权重错位：脚踝区 Leg→Foot、上臂区参数化 Shoulder、
    // 肩区 Head 泄漏、躯干 Shoulder→Spine。依赖官方 rest pose（骨骼已对齐 + 网格已变换到 lod2 坐标系）。
    // 需要 officialRestPose；未提供时跳过（不改变行为）。
    let rebindCounts: RebindJointResult | null = null;
    if (mode !== 'minimal' && options.officialRestPose) {
        rebindCounts = rebindJointVerts(obj, options.officialRestPose);
        if (
            rebindCounts.footReboundCount > 0 ||
            rebindCounts.armShoulderCount > 0 ||
            rebindCounts.headLeakCount > 0 ||
            rebindCounts.shoulderToSpineCount > 0 ||
            rebindCounts.upLegToTorsoReclaimCount > 0
        ) {
            warnings.push(
                `关节区权重重绑(V12.3/V12.5/V13): 脚踝Leg→Foot ${rebindCounts.footReboundCount} 顶点, ` +
                    `上臂Arm→Shoulder ${rebindCounts.armShoulderCount} 顶点, 肩区Head→Shoulder ${rebindCounts.headLeakCount} 顶点, ` +
                    `躯干Shoulder→Spine ${rebindCounts.shoulderToSpineCount} 顶点, ` +
                    `腰段UpLeg→Hips ${rebindCounts.upLegToTorsoReclaimCount} 顶点`,
            );
        }
        dump?.('08-rebindJointVerts', obj);
    }

    // ── 8.6.5 bind re-pose + 顶点重绑到官方动画 rest（方案 F 全身扩展，22 骨）──
    // 在 D7（网格变换）/D6（骨骼对齐）之后执行：此时骨骼已处于官方 rest，但网格仍在源姿态
    // （D6 只摆骨骼）。用 8.45 捕获的「D7 前旧绑定帧」把顶点从源 rest 重绑到新 bind 带，
    // 即把整张网格真正摆到官方 rest（全身 22 骨：躯干 + 手臂 + 腿），而不是只对齐骨骼。
    // rebind 前用 D7 变换逆矩阵复原几何局部坐标，保证旧帧与几何处于同一参考系。
    // 仅 legacy 生效；minimal 保持原状。
    const reposeApplied = mode !== 'minimal' && !!options.officialRestPose && reposeNeeded;
    if (reposeApplied) {
        rePoseModelBindToAnimRest(obj, options.officialRestPose!, {
            oldBoneInverses: reposeOldBindSnapshot,
            preTransformInverse: reposePreTransformInverse,
        });
        dump?.('08b-reposeModelBind', obj);
    }

    // ── 8.7 boneInverse 参考系统一（V12.4，方案 A）──
    // 根因（v11 定位轮实锤）：conv 重建骨架 calculateInverses() 生成自洽帧（boneMat=I），
    // 与官方 lod2 的 FBX TransformLink 原生绑定矩阵（boneMat≠I）参考系不一致（同名骨 maxDiff=6.031），
    // 经 rePoseModelBindToAnimRest 的 rebindSkinVertices 放大为 geometry 77 分歧 → 动画帧对比 un≈15000。
    // 修复：把官方 lod2 同名骨 boneInverse 按名映射覆盖到 conv skeleton，使：
    //   ① convert 输出直接播放（不走 normalize）的路径蒙皮公式与官方一致；
    //   ② rePoseModelBindToAnimRest 的 oldBoneInverses 捕获点捕获到官方帧，
    //      官方帧模式下不 rebind geometry、不 calculateInverses。
    // 必须在 step 7（Skeleton 重建 + bind，会重算 boneInverse）之后执行。
    // ⚠️ 全身 re-pose 已运行时必须跳过：re-pose 用 8.45 的自洽旧帧重绑，再注入官方非自洽帧会破坏对应关系。
    let boneInverseAlignedCount = 0;
    if (mode !== 'minimal' && options.officialRestPose && !reposeApplied) {
        boneInverseAlignedCount = applyOfficialBoneInverses(obj, options.officialRestPose);
        if (boneInverseAlignedCount > 0) {
            warnings.push(
                `boneInverse 参考系统一(V12.4): ${boneInverseAlignedCount} 骨对齐官方 lod2 TransformLink 帧`,
            );
        }
        dump?.('09-applyOfficialBoneInverses', obj);
    }

    // ── 8.8 minimal 模式：只做朝向立正（Z-up → Y-up），不做任何姿态对齐 ──
    // 依据（2026-12-08 实测）：Tripo 产物的 rest pose 自身是自洽的 —— 网格与骨架在同一姿态下
    // 蒙皮 stretch p95 = 1.000（老样本 / P2-DEC5000 / P2-FINAL 三者皆然），仅绕 X 轴旋转
    // 也不引入拉伸（仍 1.000）。而 legacy 的 alignRestPoseToOfficial 会把骨架强摆到官方
    // rest pose（双腿分开 45、手臂 88.5°）却不移动网格 → stretch p95 1.000 → 2.824、max 60，
    // 表现为前臂/脚扭曲、双腿视觉合拢。故 minimal 模式只摆正朝向、保留源姿态。
    let upAxisRotated = false;
    if (mode === 'minimal') {
        const boxBefore = new THREE.Box3().setFromObject(obj);
        const sizeBefore = boxBefore.getSize(new THREE.Vector3());
        // 源产物是 Z-up（高度在 z 轴）；若已是 Y-up（y 为最大轴）则跳过，保证幂等
        if (sizeBefore.z > sizeBefore.y * 1.5) {
            // 根节点旋转只动骨骼 matrixWorld，不动 SkinnedMesh 的 bindMatrix/boneInverses
            // → 蒙皮结果错位（渲染仍是人倒）。故旋转后必须「以新姿态重新 bind」：
            // 先原地旋转所有节点，再对每个 SkinnedMesh 重绑骨架并重算 boneInverses，
            // 使 bind pose == 旋转后的 rest pose（等价零变换，stretch 仍 1.000）。
            // FBX 导出器会丢弃 root 的 transform（实测 rootRot 序列化后为 0、bbox 仍 Z-up），
            // 故把旋转下推到每个子节点的局部矩阵上，导出时才不会被丢弃。
            const rot = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
            const kids = [...obj.children];
            for (const c of kids) {
                obj.remove(c);
                c.applyMatrix4(rot);
                obj.add(c);
            }
            obj.updateMatrixWorld(true);
            obj.traverse((o) => {
                const sm = o as THREE.SkinnedMesh;
                if (sm.isSkinnedMesh) {
                    sm.skeleton.calculateInverses();
                    sm.bind(sm.skeleton, sm.matrixWorld);
                    sm.bindMatrixInverse.copy(sm.bindMatrix).invert();
                }
            });
            obj.updateMatrixWorld(true);
            upAxisRotated = true;
            const sizeAfter = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3());
            warnings.push(
                `minimal 模式: 朝向立正 Z-up→Y-up（旋转 -90°X，已重绑骨架）；尺寸 ${sizeBefore.x.toFixed(1)}x${sizeBefore.y.toFixed(1)}x${sizeBefore.z.toFixed(1)} → ${sizeAfter.x.toFixed(1)}x${sizeAfter.y.toFixed(1)}x${sizeAfter.z.toFixed(1)}`,
            );
        }
        dump?.('10-minimalUpAxis', obj);
    }

    const bindSpaceNormalized = normalizeBindSpaceToYHeight(obj);
    if (bindSpaceNormalized.applied) {
        dump?.('11-normalizeBindSpace', obj);
        const b = bindSpaceNormalized.sizeBefore;
        const a = bindSpaceNormalized.sizeAfter;
        warnings.push(
            `bind 空间轴归一化: 几何最长轴 Z→Y（+90°X，boneInverse 右乘 R⁻¹，蒙皮世界位置不变）` +
                (b && a
                    ? ` 尺寸 ${b.x.toFixed(1)}x${b.y.toFixed(1)}x${b.z.toFixed(1)} → ${a.x.toFixed(1)}x${a.y.toFixed(1)}x${a.z.toFixed(1)}`
                    : ''),
        );
    }

    // ── 9. 生成报告 ──
    const boneNamesAfter = collectBones(obj).map((b) => b.name);
    return {
        mode,
        skippedSteps: [...skippedSteps],
        alreadyConverted: false,
        boneCountBefore,
        boneCountAfter: boneNamesAfter.length,
        renameCount: renameResult.renamed,
        removedBones: deletedBoneNames,
        skinIndexFixCount: fixedVertexCount,
        fixedVertexCount,
        mergedTwistCount: twistBoneNames.size,
        skeletonRebuilt,
        restPoseAlignedCount,
        upAxisRotated,
        meshAlignedVertexCount,
        reboundFootCount: rebindCounts?.footReboundCount ?? 0,
        reboundArmCount: rebindCounts?.armShoulderCount ?? 0,
        reboundHeadCount: rebindCounts?.headLeakCount ?? 0,
        reboundShoulderToSpineCount: rebindCounts?.shoulderToSpineCount ?? 0,
        boneInverseAlignedCount,
        unmatchedBones: renameResult.unmatched,
        durationMs: Date.now() - startTime,
        boneNamesAfter,
        warnings,
    };
}
