/**
 * normalizeToYUp.ts — 把转换产物统一成 **Y-up**（与游戏/官方资产同口径）。
 *
 * 根因（2026-12-09 实测）：
 *   Tripo 源模型是 **Z-up**（世界包围盒 `[88.06, 27.63, 99.75]`，身高在 Z），
 *   官方内置资产是 **Y-up**（`[90.43, 99.8, 27.15]`，身高在 Y）。
 *   BC 之前原样保留 Z-up → 进 three/游戏（Y-up 世界）后整具模型绕 X 躺倒 90°，
 *   观感为「身子朝地面、腰被折住、头发散开」。
 *   证据：边长保真（bind 下邻近顶点间距变化）实测 **0%** → 不是变形而是纯旋转；
 *         bindDev ≈ 90 ≈ 身高，正是 90° 旋转的量值。
 *
 * 做法：把整具模型（网格 + 骨骼一起）旋转到身高沿 Y。
 *   因为整体一起转，bind 关系保持不变（bindDev 仍为 0）。
 */
import * as THREE from 'three';

export interface NormalizeYUpResult {
    rotated: boolean;
    /** 旋转前世界包围盒尺寸 */
    sizeBefore: [number, number, number];
    /** 旋转后世界包围盒尺寸 */
    sizeAfter: [number, number, number];
    degX: number;
    meshes: number;
    bones: number;
}

function worldSize(obj: THREE.Object3D): THREE.Vector3 {
    obj.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(obj);
    return bb.getSize(new THREE.Vector3());
}

/**
 * 若身高沿 Z（Tripo 惯例），绕 X 旋转 -90° 使身高沿 Y；已是 Y-up 时幂等不动。
 * 必须烘焙进几何与骨骼根节点：包装 Group 的旋转在导出 FBX 时会丢失（实测字节数不变即未生效）。
 */
export function normalizeToYUp(obj: THREE.Object3D): NormalizeYUpResult {
    const before = worldSize(obj);
    const b: [number, number, number] = [+before.x.toFixed(2), +before.y.toFixed(2), +before.z.toFixed(2)];

    const isZUp = before.z > Math.max(before.x, before.y) * 1.05;
    if (!isZUp) {
        return { rotated: false, sizeBefore: b, sizeAfter: b, degX: 0, meshes: 0, bones: 0 };
    }

    const R = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    const meshes: any[] = [];
    obj.traverse((o: any) => {
        if (o.isMesh && o.geometry && o.geometry.attributes && o.geometry.attributes.position) meshes.push(o);
    });

    // 1) 几何烘焙（顶点/法线一起转）
    for (const m of meshes) {
        m.geometry.applyMatrix4(R);
        m.geometry.computeBoundingBox();
        m.geometry.computeBoundingSphere();
    }

    // 2) 骨骼：只动"根骨"（父节点不属于本骨架），后代自动跟随
    const skeletons = new Set<any>();
    for (const m of meshes) if (m.isSkinnedMesh && m.skeleton) skeletons.add(m.skeleton);
    let boneCount = 0;
    for (const sk of skeletons) {
        const set = new Set<THREE.Object3D>(sk.bones);
        for (const bone of sk.bones as THREE.Object3D[]) {
            const parentIsBone = bone.parent && set.has(bone.parent as THREE.Object3D);
            if (parentIsBone) continue;
            bone.matrix.multiplyMatrices(R, bone.matrix);
            bone.matrix.decompose(bone.position, bone.quaternion, bone.scale);
            bone.updateMatrix();
            boneCount++;
        }
        obj.updateMatrixWorld(true);
        // 3) bind 一致性：boneInverse = inverse(当前世界矩阵)
        sk.boneInverses = sk.bones.map((bone: THREE.Object3D) =>
            new THREE.Matrix4().copy(bone.matrixWorld).invert(),
        );
        (sk as any).boneMatrices = undefined;
        if (typeof sk.update === 'function') sk.update();
    }

    obj.updateMatrixWorld(true);
    const after = worldSize(obj);
    return {
        rotated: true,
        sizeBefore: b,
        sizeAfter: [+after.x.toFixed(2), +after.y.toFixed(2), +after.z.toFixed(2)],
        degX: -90,
        meshes: meshes.length,
        bones: boneCount,
    };
}
