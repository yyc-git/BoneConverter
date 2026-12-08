/**
 * normalizeBindSpace — bind 空间轴归一化（LOD 盒契约）
 *
 * 背景 / 根因：
 *   游戏侧 `computeCharacterUnitLODBox`（ModelBoxUtils.ts:56）把 SkinnedMesh 的
 *   蒙皮局部盒作为 originBox，出生时再乘一次 mesh.quaternion。其隐含契约是
 *   **bind 几何盒 × mesh.quaternion == 蒙皮局部盒**。
 *   官方 Studio 参考（lod2）满足此契约：几何 attr 最长轴 Y、mesh.quaternion +90°X、
 *   蒙皮局部盒最长轴 Z。而 P2 API 输出从 Tripo 的 Z-up bind 约定出来，经 repose/rebind
 *   后几何 attr 最长轴变成 **Z**，`Z × +90°X` 得到 Y 高 → 游戏按错轴算朝向/贴地/缩放。
 *
 * 修复（纯几何，数据驱动，无角色/文件名特判）：
 *   仅当 bind 几何 attr 的包围盒最长轴为 Z 时触发，做一次「帧置换」：
 *     p' = R · p                       R = 绕 X +90°，Z→Y（几何 attr 变成 Y 高）
 *     n' = R · n                       （法线同样刚性旋转）
 *     boneInverse' = boneInverse · (B · R⁻¹ · B⁻¹)
 *     bindMatrix B / mesh.quaternion / 骨骼 rest 全部不变
 *   对任意姿态 W 恒有（B 为网格 bindMatrix）：
 *     B⁻¹·W·G'·B·p' = B⁻¹·W·(G·B·R⁻¹·B⁻¹)·B·R·p = B⁻¹·W·G·B·p
 *   即**蒙皮/渲染世界位置逐顶点完全不变**（stretch 指标亦不变），
 *   只把 bind 空间的表达轴从 Z 高换成和官方一致的 Y 高。
 *   触发后：几何盒最长轴 Y → `Y × +90°X` = Z，与蒙皮局部盒（仍 Z）一致。
 */
import * as THREE from 'three';

function geometryLongestAxis(geo: THREE.BufferGeometry): 'X' | 'Y' | 'Z' | null {
    if (!geo.getAttribute('position')) return null;
    geo.computeBoundingBox();
    const box = geo.boundingBox;
    if (!box) return null;
    const size = box.getSize(new THREE.Vector3());
    if (size.x >= size.y && size.x >= size.z) return 'X';
    if (size.y >= size.z) return 'Y';
    return 'Z';
}

/**
 * 把「bind 几何最长轴为 Z」的模型旋转为官方 Y 高约定。
 * @param obj 已转换完成的模型根节点（原地修改 geometry / boneInverses）
 * @returns applied=是否触发；sizeBefore/sizeAfter 为触发前后的几何 attr 尺寸（未触发为 null）
 */
export function normalizeBindSpaceToYHeight(obj: THREE.Object3D): {
    applied: boolean;
    sizeBefore: THREE.Vector3 | null;
    sizeAfter: THREE.Vector3 | null;
} {
    const meshes: THREE.SkinnedMesh[] = [];
    obj.traverse((n) => {
        if ((n as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(n as THREE.SkinnedMesh);
    });
    if (meshes.length === 0) return { applied: false, sizeBefore: null, sizeAfter: null };

    // 契约：帧置换的 boneInverse 修正量 delta 由单个 bindMatrix B 推导
    //   （boneInverse' = boneInverse · (B · R⁻¹ · B⁻¹)），对网格几何/所有 skeleton 统一施加。
    // 故要求所有 SkinnedMesh 共享同一 bindMatrix；多 SkinnedMesh 且 bindMatrix 不同时，
    // 单一 B 推导的 delta 对其它网格不再满足「蒙皮/渲染世界位置逐顶点完全不变」的不变量。
    // 生产契约每模型 1 个 SkinnedMesh（见文件头注释），违反即为上游回归，直接报错而非静默出错。
    const B0 = meshes[0].bindMatrix;
    for (let i = 1; i < meshes.length; i++) {
        if (meshes[i].bindMatrix.elements.some((v, k) => v !== B0.elements[k])) {
            throw new Error(
                `normalizeBindSpace: 发现 ${meshes.length} 个 SkinnedMesh 且 bindMatrix 不一致` +
                    `（mesh[0]=${meshes[0].name || '<unnamed>'} vs mesh[${i}]=${meshes[i].name || '<unnamed>'}）；` +
                    '本函数以单一 bindMatrix 推导 boneInverse 修正量，多 bindMatrix 会破坏蒙皮/渲染位置不变性。' +
                    '请先保证所有 SkinnedMesh 共享同一 bindMatrix 再调用 normalizeBindSpaceToYHeight。'
            );
        }
    }

    // 以第一个蒙皮网格的 bind 几何 attr 判定轴（生产契约每模型 1 个 SkinnedMesh）
    const axis = geometryLongestAxis(meshes[0].geometry);
    if (axis !== 'Z') return { applied: false, sizeBefore: null, sizeAfter: null };

    const sizeBefore = meshes[0].geometry.boundingBox!.getSize(new THREE.Vector3());
    const R = new THREE.Matrix4().makeRotationX(Math.PI / 2); // (x,y,z) -> (x,-z,y)：Z 高 → Y 高
    const Rinv = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

    // 1) 几何 attr：position / normal 刚性旋转 R
    const tmp = new THREE.Vector3();
    for (const mesh of meshes) {
        const geo = mesh.geometry;
        const pos = geo.getAttribute('position') as THREE.BufferAttribute | null;
        if (pos) {
            for (let i = 0; i < pos.count; i++) {
                tmp.fromBufferAttribute(pos, i).applyMatrix4(R);
                pos.setXYZ(i, tmp.x, tmp.y, tmp.z);
            }
            pos.needsUpdate = true;
        }
        const normal = geo.getAttribute('normal') as THREE.BufferAttribute | null;
        if (normal) {
            for (let i = 0; i < normal.count; i++) {
                tmp.fromBufferAttribute(normal, i).transformDirection(R);
                normal.setXYZ(i, tmp.x, tmp.y, tmp.z);
            }
            normal.needsUpdate = true;
        }
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
    }

    // 2) 骨骼 bind 帧：boneInverse' = boneInverse · (B · R⁻¹ · B⁻¹)
    //    B 取第一个网格的 bindMatrix；B=R 时退化为右乘 R⁻¹。
    const B = meshes[0].bindMatrix.clone();
    const delta = B.clone().multiply(Rinv).multiply(B.clone().invert());
    const seen = new Set<THREE.Skeleton>();
    for (const mesh of meshes) {
        const skeleton = mesh.skeleton;
        if (!skeleton || seen.has(skeleton)) continue;
        seen.add(skeleton);
        for (const inv of skeleton.boneInverses) {
            if (inv) inv.multiply(delta);
        }
    }

    const sizeAfter = meshes[0].geometry.boundingBox!.getSize(new THREE.Vector3());
    return { applied: true, sizeBefore, sizeAfter };
}
