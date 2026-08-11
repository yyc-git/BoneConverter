/**
 * bone_converter upload-pipeline BDD 步骤定义
 *
 * 覆盖 upload-pipeline.feature 的 9 个场景（S1-S9）：
 *  S1 解压 tripo zip → fbx + 纹理
 *  S2 无 fbx 的 zip 抛明确错误
 *  S3 加载 tripo fbx → SkinnedMesh + >20 骨
 *  S4 转换骨骼 → 全 mixamorig、22 骨、无 Root/Pelvis/Twist、skinIndex 合法、报告完整
 *  S5 传官方 rest pose → restPoseAlignedCount > 0
 *  S6 导出 ASCII FBX → FBXLoader 重新解析：网格/骨骼存在、mixamorig、skinIndex 合法、权重和 ≈1
 *  S7 纹理嵌入 → 重解析材质 map.image.src 为 data URL、解码字节与原 PNG 一致
 *  S8 主流程 processTripoZip → fbxData 可解析、骨骼全 mixamorig、纹理嵌入 ≥1、< 3MB
 *  S9 幂等守卫 → alreadyConverted=true
 *
 * 资产：demo/snapshot_EliteGiantess10/ 下 tripo fbx + PNG + lod2 fbx。
 * zip 在测试内用 jszip 现场打包（不依赖桌面文件）。
 */
// ── Node 环境 polyfill（three FBXLoader 需要 browser globals）──
// B5/B11：已提取到 test/polyfills.ts（jest.config.js setupFiles 注入），不再在本文件
// 重复定义，避免全局 window/document/MockImage 污染同进程其他测试。
// 增强版 MockImage（支持 addEventListener('load') + crossOrigin + onload.call(this)）
// 使 TextureLoader 的 data: URL 图片加载能触发回调 → S7 可断言 map.image.src 为 data URL。

import { loadFeature, defineFeature } from 'jest-cucumber';
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import JSZip from 'jszip';
import * as fs from 'fs';
import * as path from 'path';
import {
    processTripoZip,
    unzipTripoZip,
    loadFbx,
    convertToMixamo,
    exportFbx,
    loadOfficialRestPose,
    base64ToUint8Array,
    UploadPipelineResult,
    UnzippedTripo,
} from '../../src/tool/upload_pipeline/index';
import { normalizeRootMotion } from '../../src/tool/bone_converter/index';

const feature = loadFeature('./test/features/upload-pipeline.feature');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SNAPSHOT_DIR = path.join(REPO_ROOT, 'demo/snapshot_EliteGiantess10');
const TRIPO_FBX = path.join(
    SNAPSHOT_DIR,
    'tripo_convert_1efef564-f149-410e-8df7-aff0deb624f6/tripo_convert_1efef564-f149-410e-8df7-aff0deb624f6.fbx',
);
const TRIPO_PNG = path.join(
    SNAPSHOT_DIR,
    'tripo_convert_1efef564-f149-410e-8df7-aff0deb624f6/tripo_convert_1efef564-f149-410e-8df7-aff0deb624f6.fbm/动漫女孩3d模型_basecolor.PNG',
);
const TRIPO_FBX_NAME = 'tripo_convert_1efef564-f149-410e-8df7-aff0deb624f6';
const TRIPO_PNG_NAME = '动漫女孩3d模型_basecolor.PNG';

const ANIM_IDLE_FBX = path.join(
    REPO_ROOT,
    'asset-lib/unit-action/src/asset/action/elitegiantess/default/Idle/1.fbx',
);

/** 读取文件 → Uint8Array */
function readBytes(file: string): Uint8Array {
    const buf = fs.readFileSync(file);
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

/** 用 jszip 现场打包真实资产（fbx 顶层 + png 在 .fbm 目录下） */
async function buildRealZip(): Promise<ArrayBuffer> {
    const zip = new JSZip();
    zip.file(`${TRIPO_FBX_NAME}.fbx`, readBytes(TRIPO_FBX));
    zip.file(`${TRIPO_FBX_NAME}.fbm/${TRIPO_PNG_NAME}`, readBytes(TRIPO_PNG));
    return zip.generateAsync({ type: 'arraybuffer' });
}

/** 构造不含 fbx 的 zip */
async function buildNoFbxZip(): Promise<ArrayBuffer> {
    const zip = new JSZip();
    zip.file('readme.txt', 'no fbx here');
    zip.file('notes/folder.txt', 'another');
    return zip.generateAsync({ type: 'arraybuffer' });
}

function collectBoneNames(root: THREE.Object3D): string[] {
    const names: string[] = [];
    root.traverse((n) => { if ((n as THREE.Bone).isBone) names.push(n.name); });
    return names;
}

function collectMeshes(root: THREE.Object3D): THREE.SkinnedMesh[] {
    const meshes: THREE.SkinnedMesh[] = [];
    root.traverse((n) => { if ((n as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(n as THREE.SkinnedMesh); });
    return meshes;
}

/** CPU 蒙皮（.array 直读，正确复现 GPU）：返回每顶点世界位置 */
function cpuSkinWorld(mesh: THREE.SkinnedMesh): THREE.Vector3[] {
    mesh.updateMatrixWorld(true);
    const sk = mesh.skeleton;
    const posAttr = mesh.geometry.attributes.position as THREE.BufferAttribute;
    const idxAttr = mesh.geometry.attributes.skinIndex as THREE.BufferAttribute;
    const wgtAttr = mesh.geometry.attributes.skinWeight as THREE.BufferAttribute;
    const ia = idxAttr.array as Uint16Array;
    const wa = wgtAttr.array as Float32Array;
    const n = posAttr.count;
    const out: THREE.Vector3[] = new Array(n);
    const vBind = new THREE.Vector3();
    const boneMat = new THREE.Matrix4();
    const skinV = new THREE.Vector3();
    const acc = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
        vBind.fromBufferAttribute(posAttr as any, i);
        skinV.copy(vBind).applyMatrix4(mesh.bindMatrix);
        acc.set(0, 0, 0);
        for (let k = 0; k < 4; k++) {
            const w = wa[i * 4 + k];
            if (w === 0) continue;
            const bi = ia[i * 4 + k];
            const bone = sk.bones[bi];
            if (!bone) continue;
            boneMat.copy(bone.matrixWorld).multiply(sk.boneInverses[bi]);
            acc.addScaledVector(skinV.clone().applyMatrix4(boneMat), w);
        }
        acc.applyMatrix4(mesh.bindMatrixInverse).applyMatrix4(mesh.matrixWorld);
        out[i] = acc.clone();
    }
    return out;
}

/** 骨骼链段长比值检查：动画态每子骨骼与父骨骼距离 / bind 态同段距离，检验链不拉伸 */
function chainLengthRatios(
    model: THREE.Object3D,
    bindBoneWorld: Map<string, THREE.Vector3>,
): { ratios: Map<string, number>; min: number; max: number; worst: string } {
    model.updateMatrixWorld(true);
    const boneByName = new Map<string, THREE.Bone>();
    model.traverse((n) => { if ((n as THREE.Bone).isBone) boneByName.set(n.name, n as THREE.Bone); });
    const ratios = new Map<string, number>();
    let min = Infinity; let max = 0; let worst = '';
    for (const [bn, b] of boneByName) {
        const parent = b.parent;
        if (!parent || !(parent as THREE.Bone).isBone) continue;
        const bindP = bindBoneWorld.get(parent.name);
        const bindC = bindBoneWorld.get(bn);
        if (!bindP || !bindC) continue;
        const bindLen = bindC.distanceTo(bindP);
        if (bindLen < 1e-6) continue;
        const curP = parent.getWorldPosition(new THREE.Vector3());
        const curC = b.getWorldPosition(new THREE.Vector3());
        const ratio = curC.distanceTo(curP) / bindLen;
        ratios.set(bn, ratio);
        if (ratio > max) { max = ratio; worst = bn; }
        if (ratio < min) min = ratio;
    }
    return { ratios, min, max, worst };
}

/** 捕获每骨骼世界位置快照 */
function captureBoneWorldPos(root: THREE.Object3D): Map<string, THREE.Vector3> {
    root.updateMatrixWorld(true);
    const out = new Map<string, THREE.Vector3>();
    root.traverse((n) => {
        if ((n as THREE.Bone).isBone) out.set(n.name, n.getWorldPosition(new THREE.Vector3()));
    });
    return out;
}
/** 顶点云包围盒尺寸 maxDim（用于动画态健康检查） */
function vertexCloudMaxDim(vertices: THREE.Vector3[]): number {
    if (vertices.length === 0) return NaN;
    const box = new THREE.Box3();
    for (const v of vertices) box.expandByPoint(v);
    const s = box.getSize(new THREE.Vector3());
    return Math.max(s.x, s.y, s.z);
}

/** bind 姿态贴合检查：CPU 蒙皮 vs 顶点直接 world 位置（boneMat=I 则 dev=0） */
function bindDeviation(model: THREE.Object3D): { maxDev: number; avgDev: number } {
    model.updateMatrixWorld(true);
    const meshes = collectMeshes(model);
    let maxDev = 0;
    let sumDev = 0;
    let cnt = 0;
    const v = new THREE.Vector3();
    for (const mesh of meshes) {
        const posA = mesh.geometry.getAttribute('position');
        if (!posA) continue;
        const world = cpuSkinWorld(mesh);
        mesh.updateWorldMatrix(true, false);
        for (let i = 0; i < posA.count; i += 50) {
            v.fromBufferAttribute(posA, i).applyMatrix4(mesh.matrixWorld);
            const d = world[i].distanceTo(v);
            if (d > maxDev) maxDev = d;
            sumDev += d;
            cnt++;
        }
    }
    return { maxDev, avgDev: cnt > 0 ? sumDev / cnt : 0 };
}

defineFeature(feature, (test) => {
    /** Background 共享步骤：feature 里每个场景都隐式含 `Given the bone_converter package directory exists` */
    const givenPackageDirectoryExists = (given: (step: string, fn: () => void) => void): void => {
        given('the bone_converter package directory exists', () => {
            expect(fs.existsSync(REPO_ROOT)).toBe(true);
        });
    };

    // ---- S1 解压 zip ----
    test('S1 解压 tripo zip 得到 fbx 与纹理', ({ given, when, then, and }) => {
        let zipBytes: ArrayBuffer;
        let result: UnzippedTripo;

        givenPackageDirectoryExists(given);

        given('a tripo zip built in-memory from the real snapshot_EliteGiantess10 assets', async () => {
            zipBytes = await buildRealZip();
        });
        when('unzipping the tripo zip', async () => {
            result = await unzipTripoZip(zipBytes);
        });
        then('the unzipped result should contain an fbx with at least 100KB and a matching fbx name', () => {
            expect(result.fbxBytes.length).toBeGreaterThan(100 * 1024);
            expect(result.fbxName).toBe(TRIPO_FBX_NAME);
        });
        and('the unzipped textures should contain exactly 1 entry whose bytes equal the original PNG', () => {
            expect(result.textures.size).toBe(1);
            const bytes = result.textures.get(TRIPO_PNG_NAME);
            expect(bytes).toBeDefined();
            expect(Buffer.from(bytes!)).toEqual(fs.readFileSync(TRIPO_PNG));
        });
    });

    // ---- S2 无 fbx 的 zip ----
    test('S2 无 fbx 的 zip 抛出明确错误', ({ given, when, then }) => {
        let zipBytes: ArrayBuffer;
        let error: Error | null = null;

        givenPackageDirectoryExists(given);

        given('a zip without any fbx file', async () => {
            zipBytes = await buildNoFbxZip();
        });
        when('unzipping the tripo zip', async () => {
            try {
                await unzipTripoZip(zipBytes);
            } catch (e) {
                error = e as Error;
            }
        });
        then('the unzip should reject with a clear error message', () => {
            expect(error).toBeDefined();
            expect(error!.message).toMatch(/fbx/i);
        });
    });

    // ---- S3 加载 tripo fbx ----
    test('S3 加载 tripo fbx 得到含蒙皮网格与骨骼的场景', ({ given, when, then }) => {
        let fbxBytes: Uint8Array;
        let obj: THREE.Object3D;

        givenPackageDirectoryExists(given);

        given('the unzipped tripo fbx bytes', async () => {
            fbxBytes = readBytes(TRIPO_FBX);
        });
        when('loading the fbx into a THREE.Object3D', () => {
            obj = loadFbx(fbxBytes);
        });
        then('the loaded object should contain a SkinnedMesh and more than 20 bones', () => {
            expect(collectMeshes(obj).length).toBeGreaterThan(0);
            expect(collectBoneNames(obj).length).toBeGreaterThan(20);
        });
    });

    // ---- S4 转换骨骼 ----
    test('S4 转换骨骼为 Mixamo 命名体系', ({ given, when, then, and }) => {
        let obj: THREE.Object3D;
        let report: ReturnType<typeof convertToMixamo>;

        givenPackageDirectoryExists(given);

        given('the loaded tripo Object3D', () => {
            obj = loadFbx(readBytes(TRIPO_FBX));
        });
        when('converting the bones to Mixamo skeleton', () => {
            report = convertToMixamo(obj);
        });
        then('all bones should start with mixamorig and the count should be 22', () => {
            const names = collectBoneNames(obj);
            expect(names.length).toBe(22);
            for (const n of names) expect(n.startsWith('mixamorig')).toBe(true);
        });
        and('no Root Pelvis or Twist bones should remain', () => {
            const names = collectBoneNames(obj);
            for (const n of names) {
                expect(n).not.toBe('Root');
                expect(n).not.toBe('Pelvis');
                expect(n).not.toMatch(/(Twist|twist)\d+$/i);
            }
        });
        and('every skinIndex should be less than the bone count', () => {
            for (const m of collectMeshes(obj)) {
                const si = m.geometry.getAttribute('skinIndex') as THREE.BufferAttribute;
                const arr = si.array as ArrayLike<number>;
                let max = -1;
                for (let i = 0; i < arr.length; i++) if (arr[i] > max) max = arr[i];
                expect(max).toBeLessThan(m.skeleton.bones.length);
            }
        });
        and('the convert report fields should be complete', () => {
            expect(report.alreadyConverted).toBe(false);
            expect(report.boneCountBefore).toBe(41);
            expect(report.boneCountAfter).toBe(22);
            expect(report.renameCount).toBeGreaterThanOrEqual(22);
            expect(report.skeletonRebuilt).toBe(true);
            expect(Array.isArray(report.boneNamesAfter)).toBe(true);
            expect(Array.isArray(report.warnings)).toBe(true);
        });
    });

    // ---- S5 官方 rest pose 对齐 ----
    test('S5 转换时传入官方 rest pose 对齐生效', ({ given, when, then }) => {
        let obj: THREE.Object3D;
        let report: ReturnType<typeof convertToMixamo>;

        givenPackageDirectoryExists(given);

        given('the loaded tripo Object3D and the official lod2 rest pose', () => {
            obj = loadFbx(readBytes(TRIPO_FBX));
        });
        when('converting the bones with the official rest pose', () => {
            report = convertToMixamo(obj, loadOfficialRestPose());
        });
        then('the report should count positive rest pose aligned bones', () => {
            expect(report.restPoseAlignedCount).toBeGreaterThan(0);
        });
    });

    // ---- S6 导出 FBX 可重解析 ----
    test('S6 导出 ASCII FBX 可被 FBXLoader 重新解析', ({ given, when, then, and }) => {
        let obj: THREE.Object3D;
        let fbxData: ArrayBuffer;
        let re: THREE.Object3D;

        givenPackageDirectoryExists(given);

        given('a converted Mixamo model with its embedded textures', () => {
            obj = loadFbx(readBytes(TRIPO_FBX));
            convertToMixamo(obj, loadOfficialRestPose());
        });
        when('exporting the model to an ASCII FBX ArrayBuffer', () => {
            const textures = new Map<string, Uint8Array>();
            textures.set(TRIPO_PNG_NAME, readBytes(TRIPO_PNG));
            fbxData = exportFbx(obj, { textures });
        });
        then('the exported ArrayBuffer should be non-empty', () => {
            expect(fbxData.byteLength).toBeGreaterThan(0);
        });
        and('the exported FBX should reparse successfully with bones named mixamorig', () => {
            re = new FBXLoader().parse(fbxData, '');
            const names = collectBoneNames(re);
            expect(names.length).toBe(22);
            for (const n of names) expect(n.startsWith('mixamorig')).toBe(true);
        });
        and('the reparsed mesh skinIndex values should be less than the bone count', () => {
            const mesh = collectMeshes(re)[0];
            expect(mesh).toBeDefined();
            const si = mesh.geometry.getAttribute('skinIndex') as THREE.BufferAttribute;
            const arr = si.array as ArrayLike<number>;
            let max = -1;
            for (let i = 0; i < arr.length; i++) if (arr[i] > max) max = arr[i];
            expect(max).toBeLessThan(mesh.skeleton.bones.length);
        });
        and('the reparsed per-vertex skin weight sums should be approximately 1', () => {
            const mesh = collectMeshes(re)[0];
            const sw = mesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute;
            const wArr = sw.array as ArrayLike<number>;
            const perVertex = wArr.length / 4;
            let sum = 0;
            for (let i = 0; i < wArr.length; i++) sum += wArr[i];
            const avg = sum / perVertex;
            expect(avg).toBeGreaterThan(0.95);
            expect(avg).toBeLessThan(1.05);
        });
    });

    // ---- S7 纹理嵌入 ----
    test('S7 纹理嵌入后 FBXLoader 可读出 data URL 且字节一致', ({ given, when, then, and }) => {
        let obj: THREE.Object3D;
        let fbxData: ArrayBuffer;
        let re: THREE.Object3D;

        givenPackageDirectoryExists(given);

        given('a converted Mixamo model with its embedded textures', () => {
            obj = loadFbx(readBytes(TRIPO_FBX));
            convertToMixamo(obj, loadOfficialRestPose());
        });
        when('exporting and reparsing the FBX', () => {
            const textures = new Map<string, Uint8Array>();
            textures.set(TRIPO_PNG_NAME, readBytes(TRIPO_PNG));
            fbxData = exportFbx(obj, { textures });
            re = new FBXLoader().parse(fbxData, '');
        });
        then('the reparsed material map should exist and its image src should start with data:image/png;base64,', () => {
            const mesh = collectMeshes(re)[0];
            const mat = mesh.material as THREE.MeshStandardMaterial;
            expect(mat.map).toBeDefined();
            const src = (mat.map as any).image?.src as string | undefined;
            expect(src).toBeDefined();
            expect(src!.startsWith('data:image/png;base64,')).toBe(true);
        });
        and('decoding the embedded base64 should equal the original PNG bytes', () => {
            const mesh = collectMeshes(re)[0];
            const mat = mesh.material as THREE.MeshStandardMaterial;
            const src = (mat.map as any).image?.src as string;
            const b64 = src.slice('data:image/png;base64,'.length);
            const decoded = base64ToUint8Array(b64);
            expect(Buffer.from(decoded)).toEqual(fs.readFileSync(TRIPO_PNG));
        });
    });

    // ---- S8 主流程 ----
    test('S8 主流程 processTripoZip 输出可解析且带嵌入纹理的 fbxData', ({ given, when, then, and }) => {
        let zipBytes: ArrayBuffer;
        let result: UploadPipelineResult;
        let re: THREE.Object3D;

        givenPackageDirectoryExists(given);

        given('a tripo zip built in-memory from the real snapshot_EliteGiantess10 assets', async () => {
            zipBytes = await buildRealZip();
        });
        when('calling processTripoZip on the zip bytes', async () => {
            result = await processTripoZip(zipBytes);
        });
        then('the result fbxData should reparse with all bones starting with mixamorig', () => {
            re = new FBXLoader().parse(result.fbxData, '');
            const names = collectBoneNames(re);
            expect(names.length).toBe(22);
            for (const n of names) expect(n.startsWith('mixamorig')).toBe(true);
        });
        and('the result should embed at least 1 texture', () => {
            expect(result.textureCount).toBeGreaterThanOrEqual(1);
        });
        and('the fbxByteLength should be less than 3MB', () => {
            expect(result.fbxByteLength).toBeLessThan(3 * 1024 * 1024);
        });
        and('the result report warnings should be an array', () => {
            expect(Array.isArray(result.warnings)).toBe(true);
        });
    });

    // ---- S9 幂等 ----
    test('S9 幂等守卫', ({ given, when, then }) => {
        let tree: THREE.Group;
        let report: ReturnType<typeof convertToMixamo>;

        givenPackageDirectoryExists(given);

        given('a bone tree already named with mixamorig names', () => {
            tree = new THREE.Group();
            tree.add(new THREE.Bone(), new THREE.Bone());
            const names = ['mixamorigHips', 'mixamorigRightArm', 'mixamorigRightUpLeg'];
            tree.children[0].name = names[0];
            tree.children[1].name = names[1];
            const third = new THREE.Bone();
            third.name = names[2];
            tree.add(third);
        });
        when('converting the bones to Mixamo skeleton', () => {
            report = convertToMixamo(tree);
        });
        then('the report should mark the model as already converted', () => {
            expect(report.alreadyConverted).toBe(true);
        });
    });

    // ---- S10 蒙皮质量（回归防线，链段长·顶点云不退）----
    test('S10 processTripoZip 输出模型播放 Mixamo 动画后蒙皮无扭曲', ({ given, when, then, and }) => {
        let zipBytes: ArrayBuffer;
        let result: UploadPipelineResult;
        let model: THREE.Object3D;
        let chainRatios: { ratios: Map<string, number>; min: number; max: number; worst: string } | null = null;
        let animVertices: THREE.Vector3[] | null = null;
        let bindMaxDev = 0;
        let bindAvgDev = 0;

        givenPackageDirectoryExists(given);

        given('a tripo zip built in-memory from the real snapshot_EliteGiantess10 assets', async () => {
            zipBytes = await buildRealZip();
        });

        when('calling processTripoZip on the zip bytes and parsing the output FBX and loading Mixamo Idle animation and playing to time 0.5s', async () => {
            result = await processTripoZip(zipBytes);
            model = new FBXLoader().parse(result.fbxData, '');

            const bindDev = bindDeviation(model);
            bindMaxDev = bindDev.maxDev;
            bindAvgDev = bindDev.avgDev;

            const bindBonePos = captureBoneWorldPos(model);

            const animBuf = fs.readFileSync(ANIM_IDLE_FBX);
            const animAb = animBuf.buffer.slice(animBuf.byteOffset, animBuf.byteOffset + animBuf.byteLength);
            const animObj = new FBXLoader().parse(animAb, '');
            const rawClip = animObj.animations[0];
            const normalizedClip = normalizeRootMotion(rawClip, model, animObj);
            const mixer = new THREE.AnimationMixer(model);
            const action = mixer.clipAction(normalizedClip);
            action.reset();
            action.play();
            mixer.setTime(0.5);
            model.updateMatrixWorld(true);

            chainRatios = chainLengthRatios(model, bindBonePos);

            animVertices = [];
            model.traverse((n) => {
                const mesh = n as THREE.SkinnedMesh;
                if (!mesh.isSkinnedMesh) return;
                const skinned = cpuSkinWorld(mesh);
                for (const v of skinned) animVertices!.push(v);
            });
        });

        then('bind 姿态贴合 avgDev 应小于 1', () => {
            console.log(`[S10 bind] maxDev=${bindMaxDev.toFixed(4)} avgDev=${bindAvgDev.toFixed(4)}`);
            expect(bindAvgDev).toBeLessThan(1);
        });

        then('骨骼链段长比值应在 0.8 到 1.25 之间（动画不拉伸骨架）', () => {
            expect(chainRatios).not.toBeNull();
            console.log(`[S10 chain] min=${chainRatios!.min.toFixed(4)} max=${chainRatios!.max.toFixed(4)} worst=${chainRatios!.worst}`);
            const bad = Array.from(chainRatios!.ratios.entries())
                .filter(([, r]) => r < 0.8 || r > 1.25)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 10)
                .map(([bn, r]) => `${bn}: ${r.toFixed(3)}`)
                .join(', ');
            if (bad.length > 0) {
                throw new Error(`骨骼链段长比值超出 [0.8, 1.25]（${bad.length} 处）: ${bad}`);
            }
            expect(chainRatios!.min).toBeGreaterThanOrEqual(0.8);
            expect(chainRatios!.max).toBeLessThanOrEqual(1.25);
        });

        and('播放到 0.5s 时蒙皮顶点云包围盒应未退化（尺寸大于 0 且有限）', () => {
            expect(animVertices).not.toBeNull();
            const dim = vertexCloudMaxDim(animVertices!);
            console.log(`[S10 anim t=0.5] vertexCloud maxDim=${dim.toFixed(4)}`);
            expect(isFinite(dim)).toBe(true);
            expect(dim).toBeGreaterThan(0);
        });
    });
});
