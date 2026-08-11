/**
 * bone_converter Demo 入口
 *
 * 功能：
 *  1. 创建 Three.js 场景（Scene + PerspectiveCamera + WebGLRenderer + OrbitControls）
 *  2. 「上传 Tripo zip → 转换」→ processTripoZip 全链路处理 → 显示模型 + 骨骼列表
 *  3. 「加载 Mixamo 动画」按钮 → FBXLoader 加载 Mixamo 动画 → 显示动画轨道列表
 *  4. 「播放 / 停止」按钮 → AnimationMixer 播放 / 停止
 *  5. 底部日志区：console 风格日志（加载耗时、骨骼数、转换报告、轨道数）
 *
 * 资源通过 webpack-dev-server static 托管（publicPath /asset-lib），以 URL 引用。
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { DebugPanel } from './DebugPanel';
import { normalizeRootMotion } from '../src/tool/bone_converter';
import { processTripoZip } from '../src/tool/upload_pipeline';

// ===== 资源 URL（对应 asset-lib 真实文件）=====
const ANIM_URL = '/asset-lib/unit-action/src/asset/action/elitegiantess/default/DeathHeadshot/1.fbx'; // TEMP-V13: DeathHeadshot test (revert to Idle)

// ===== 按钮 =====
const btnLoadAnim = document.getElementById('btn-load-anim') as HTMLButtonElement;
const btnPlay = document.getElementById('btn-play') as HTMLButtonElement;
const btnStop = document.getElementById('btn-stop') as HTMLButtonElement;
const fileZip = document.getElementById('file-zip') as HTMLInputElement;
const statusEl = document.getElementById('status') as HTMLSpanElement;

// ===== Three.js 场景 =====
const container = document.getElementById('viewport') as HTMLDivElement;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1e1e1e);

const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
camera.position.set(3, 2.5, 5);
camera.lookAt(0, 1.2, 0);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
container.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.2, 0);
controls.enableDamping = true;
controls.update();

// 灯光
const hemiLight = new THREE.HemisphereLight(0xffffff, 0x444444, 1.2);
scene.add(hemiLight);
const dirLight = new THREE.DirectionalLight(0xffffff, 1.5);
dirLight.position.set(5, 10, 7);
scene.add(dirLight);

// 地面网格（便于观察位移）
const grid = new THREE.GridHelper(20, 20, 0x888888, 0x555555);
scene.add(grid);

// ===== 运行时状态 =====
let model: THREE.Object3D | null = null;
let mixer: THREE.AnimationMixer | null = null;
let currentClip: THREE.AnimationClip | null = null;
let animClip: THREE.AnimationClip | null = null;
/** 原始动画 FBX 骨架（含 Mixamo 静态 rest），供 normalizeRootMotion 变体 B 采样 S_w */
let animSkeleton: THREE.Object3D | null = null;

// window 访问出口：demo 专用（e2e 通过 window.__xxx__ 断言），统一走 win 保持简洁
const win = window as any;

/** e2e 探针：计算 model 世界包围盒（含骨骼变形，供「模型在视口内」断言） */
function computeModelBBox(): { min: number[]; max: number[]; center: number[]; size: number[] } | null {
    if (!model) return null;
    const box = new THREE.Box3();
    model.traverse((node) => {
        const mesh = node as THREE.SkinnedMesh;
        if (mesh.isSkinnedMesh && mesh.geometry) {
            // 用骨骼变形后的顶点算包围盒（geometry.computeBoundingBox 内部走 getVertexPosition）
            const geo = mesh.geometry as THREE.BufferGeometry;
            if (geo.boundingBox === null) geo.computeBoundingBox();
            if (!geo.boundingBox) return;
            const b = geo.boundingBox.clone();
            b.applyMatrix4(mesh.matrixWorld);
            box.union(b);
        } else if ((node as THREE.Mesh).isMesh && (node as THREE.Mesh).geometry) {
            const geo = (node as THREE.Mesh).geometry as THREE.BufferGeometry;
            if (geo.boundingBox === null) geo.computeBoundingBox();
            if (!geo.boundingBox) return;
            const b = geo.boundingBox.clone();
            b.applyMatrix4((node as THREE.Mesh).matrixWorld);
            box.union(b);
        }
    });
    if (box.isEmpty()) return null;
    return {
        min: box.min.toArray(),
        max: box.max.toArray(),
        center: box.getCenter(new THREE.Vector3()).toArray(),
        size: box.getSize(new THREE.Vector3()).toArray(),
    };
}

/** e2e 探针：统计骨骼世界矩阵合法性（无 NaN/无穷，scale 非 0） */
function computeBoneStats(): { count: number; nanCount: number; infCount: number; zeroScaleCount: number; sample: string[] } | null {
    if (!model) return null;
    let nanCount = 0;
    let infCount = 0;
    let zeroScaleCount = 0;
    let count = 0;
    const sample: string[] = [];
    model.traverse((node) => {
        const bone = node as THREE.Bone;
        if (!bone.isBone) return;
        count += 1;
        bone.updateWorldMatrix(true, false);
        const m = bone.matrixWorld;
        for (let i = 0; i < 16; i++) {
            const v = m.elements[i];
            if (Number.isNaN(v)) nanCount += 1;
            else if (!Number.isFinite(v)) infCount += 1;
        }
        const ws = new THREE.Vector3();
        bone.getWorldScale(ws);
        if (ws.lengthSq() === 0 || !Number.isFinite(ws.x + ws.y + ws.z)) zeroScaleCount += 1;
        if (count <= 5) sample.push(`${bone.name}@(${bone.position.x.toFixed(3)},${bone.position.y.toFixed(3)},${bone.position.z.toFixed(3)})`);
    });
    return { count, nanCount, infCount, zeroScaleCount, sample };
}

// 探针挂到 window（e2e 断言模型可见性/骨骼合法性）
win.__MODEL_BBOX__ = computeModelBBox;
win.__BONE_STATS__ = computeBoneStats;

/** e2e 探针：设置相机位置（拉近/旋转用），传入相机世界位置 [x,y,z] 和注视目标 [tx,ty,tz] */
win.__SET_CAMERA__ = (pos: number[], target: number[]) => {
    camera.position.set(pos[0], pos[1], pos[2]);
    controls.target.set(target[0], target[1], target[2]);
    controls.update();
};

/** e2e 蒙皮质量断言：检查 SkinnedMesh 顶点 skinned 世界位置与模型中心距离 */
function computeSkinCheck(threshold = 5): { maxDev: number; badCount: number; total: number } | null {
    if (!model) return null;
    const step = 50;
    let maxDev = 0;
    let badCount = 0;
    let total = 0;

    model.updateWorldMatrix(true, true);
    const modelCenter = new THREE.Vector3();
    model.getWorldPosition(modelCenter);

    const sv = new THREE.Vector3();
    const sk = new THREE.Vector3();

    model.traverse((node) => {
        const mesh = node as THREE.SkinnedMesh;
        if (!mesh.isSkinnedMesh) return;

        const geo = mesh.geometry;
        const posA = geo.getAttribute('position');
        const skIdx = geo.getAttribute('skinIndex');
        const skWt = geo.getAttribute('skinWeight');
        if (!posA || !skIdx || !skWt) return;

        mesh.skeleton.update();
        const bm = mesh.skeleton.boneMatrices;

        for (let i = 0; i < posA.count; i += step) {
            sv.fromBufferAttribute(posA, i);
            const w = [skWt.getX(i), skWt.getY(i), skWt.getZ(i), skWt.getW(i)];
            const idx = [skIdx.getX(i), skIdx.getY(i), skIdx.getZ(i), skIdx.getW(i)];

            sk.set(0, 0, 0);
            for (let j = 0; j < 4; j++) {
                if (w[j] <= 1e-8) continue;
                const off = idx[j] * 16;
                const px = sv.x * bm[off + 0] + sv.y * bm[off + 4] + sv.z * bm[off + 8] + bm[off + 12];
                const py = sv.x * bm[off + 1] + sv.y * bm[off + 5] + sv.z * bm[off + 9] + bm[off + 13];
                const pz = sv.x * bm[off + 2] + sv.y * bm[off + 6] + sv.z * bm[off + 10] + bm[off + 14];
                sk.x += px * w[j];
                sk.y += py * w[j];
                sk.z += pz * w[j];
            }

            sk.applyMatrix4(mesh.matrixWorld);
            const dev = sk.distanceTo(modelCenter);
            total += 1;
            if (dev > maxDev) maxDev = dev;
            if (dev > threshold) badCount += 1;
        }
    });

    return { maxDev, badCount, total };
}

win.__SKIN_CHECK__ = computeSkinCheck;

/** e2e 蒙皮 bind 姿态贴合断言：CPU 蒙皮 vs 顶点直接 world 位置（无动画 = bind pose
 * 下 boneMat = matrixWorld_bind × boneInverse。自洽帧 boneMat=I → 蒙皮输出 = 顶点
 * 自身；不自洽帧 boneMat≠I → 蒙皮输出偏离原始顶点，偏差 = avgDev/MaxDev）。
 *
 * 参考 diag-skin.steps.ts bindCheck 公式。
 */
function computeBindSkinCheck(): { maxDev: number; avgDev: number; badCount: number; total: number } | null {
    if (!model) return null;
    const step = 50;
    let maxDev = 0;
    let sumDev = 0;
    let badCount = 0;
    let total = 0;
    const v = new THREE.Vector3();
    const world = new THREE.Vector3();

    model.updateWorldMatrix(true, true);

    model.traverse((node) => {
        const mesh = node as THREE.SkinnedMesh;
        if (!mesh.isSkinnedMesh) return;
        const geo = mesh.geometry;
        const posA = geo.getAttribute('position');
        const skIdx = geo.getAttribute('skinIndex');
        const skWt = geo.getAttribute('skinWeight');
        if (!posA || !skIdx || !skWt) return;

        mesh.skeleton.update();
        const bm = mesh.skeleton.boneMatrices;
        const bf = mesh.bindMatrix;
        const bi = mesh.bindMatrixInverse;
        mesh.updateWorldMatrix(true, false);

        const bindV = new THREE.Vector3();
        const skinV = new THREE.Vector3();
        const acc = new THREE.Vector3();

        for (let i = 0; i < posA.count; i += step) {
            v.fromBufferAttribute(posA, i);
            world.copy(v).applyMatrix4(mesh.matrixWorld);

            bindV.copy(v).applyMatrix4(bf);
            acc.set(0, 0, 0);
            for (let k = 0; k < 4; k++) {
                const w = k === 0 ? skWt.getX(i) : k === 1 ? skWt.getY(i) : k === 2 ? skWt.getZ(i) : skWt.getW(i);
                if (w <= 1e-8) continue;
                const bi2 = k === 0 ? skIdx.getX(i) : k === 1 ? skIdx.getY(i) : k === 2 ? skIdx.getZ(i) : skIdx.getW(i);
                const off = bi2 * 16;
                skinV.set(
                    bindV.x * bm[off + 0] + bindV.y * bm[off + 4] + bindV.z * bm[off + 8] + bm[off + 12],
                    bindV.x * bm[off + 1] + bindV.y * bm[off + 5] + bindV.z * bm[off + 9] + bm[off + 13],
                    bindV.x * bm[off + 2] + bindV.y * bm[off + 6] + bindV.z * bm[off + 10] + bm[off + 14],
                );
                acc.x += skinV.x * w; acc.y += skinV.y * w; acc.z += skinV.z * w;
            }
            acc.applyMatrix4(bi);
            acc.applyMatrix4(mesh.matrixWorld);

            const dev = acc.distanceTo(world);
            total += 1;
            sumDev += dev;
            if (dev > maxDev) maxDev = dev;
            if (dev > 1) badCount++;
        }
    });

    return { maxDev, avgDev: total > 0 ? sumDev / total : 0, badCount, total };
}

win.__BIND_SKIN_CHECK__ = computeBindSkinCheck;

const panel = new DebugPanel();
const fbxLoader = new FBXLoader();

// ===== 工具函数 =====
function log(message: string, level: 'info' | 'ok' | 'warn' | 'error' = 'info'): void {
    panel.log(message, level);
    // eslint-disable-next-line no-console
    console.log(`[bone_converter] ${message}`); // demo only
}

/** 收集所有骨骼名（traverse + isBone） */
function collectBoneNames(root: THREE.Object3D): string[] {
    const names: string[] = [];
    root.traverse((node) => {
        if ((node as THREE.Bone).isBone) names.push(node.name);
    });
    return names;
}

/** 收集所有动画轨道名 */
function collectTrackNames(clip: THREE.AnimationClip): string[] {
    return clip.tracks.map((t) => t.name);
}

/** 动画轨道匹配统计（D5）：供面板显示 + e2e 断言 */
// demo 文件私有类型，e2e 通过 window.__ANIM_MATCH__ 访问
interface AnimMatchStat {
    total: number;
    matched: number;
    /** 匹配率 0~1 */
    rate: number;
    clipName: string;
}

/** 轨道名后缀（如 mixamorigHips.position → mixamorigHips） */
const TRACK_SUFFIX_RE = /\.(position|quaternion|scale|rotation)$/;

/** D5 验收匹配率阈值（S5：≥0.8 视为满足 Mixamo 命名匹配） */
const ANIM_MATCH_THRESHOLD = 0.8;

/**
 * 手指骨轨道（Mixamo 命名）。S5 验收明确「手指可不部分匹配」：
 * Tripo 生成模型通常没有手指骨（D3 已验证），因此动画中的手指轨道天然无法绑定。
 * 匹配率按「可绑定轨道」（非手指轨道）计算，手指轨道单列统计、不参与 rate 分母。
 *
 * TODO: 当前正则硬编码 mixamorig 前缀，仅支持 Mixamo 骨架体系；若未来支持
 * 其他骨架命名（如 Unity Humanoid HumanBone），需将前缀参数化。
 */
const FINGER_TRACK_RE = /mixamorig(?:Left|Right)Hand(?:Index|Middle|Ring|Pinky|Thumb)\d*$/;

/** 从轨道名提取骨骼名（去 .position/.quaternion/.scale/.rotation 后缀） */
function trackBoneName(trackName: string): string {
    return trackName.replace(TRACK_SUFFIX_RE, '');
}

/**
 * 计算动画轨道与模型骨骼的匹配统计，并挂到 window.__ANIM_MATCH__。
 *
 * 匹配规则：解析轨道名（去掉 .position/.quaternion/.scale/.rotation 后缀得到骨骼名），
 * 统计「骨骼名 ∈ 模型骨骼名集合」的轨道数量。
 * 模型未转换时（Tripo 命名）匹配率会很低 —— 这是预期，只有转换后（mixamorig 命名）才有高匹配。
 *
 * 匹配率按 S5 验收口径计算：rate = 匹配轨道数 / 可绑定轨道数（总轨道 - 手指轨道）。
 * 手指轨道因模型无手指骨（D3 已验证）天然无法命中，S5 明确「手指可不部分匹配」。
 *
 * @returns 统计结果；model 或 animClip 缺失时返回 null 并置 window.__ANIM_MATCH__ = null
 */
function computeAnimMatch(): AnimMatchStat | null {
    if (!model || !animClip) {
        win.__ANIM_MATCH__ = null;
        return null;
    }
    const boneNames = new Set(collectBoneNames(model));
    const tracks = animClip.tracks;
    const total = tracks.length;
    let matched = 0;
    let fingerTracks = 0;
    const unmatchedSet = new Set<string>();
    for (const t of tracks) {
        const boneName = trackBoneName(t.name);
        if (FINGER_TRACK_RE.test(boneName)) {
            fingerTracks += 1;
            continue;
        }
        if (boneNames.has(boneName)) {
            matched += 1;
        } else {
            unmatchedSet.add(boneName);
        }
    }
    // S5 口径：rate = 匹配 / 可绑定轨道（总轨道 - 手指轨道）
    const bindableTotal = total - fingerTracks;
    const rate = bindableTotal > 0 ? matched / bindableTotal : 0;
    const stat: AnimMatchStat = { total, matched, rate, clipName: animClip.name };
    win.__ANIM_MATCH__ = stat;
    const pct = (rate * 100).toFixed(1);
    log(`轨道匹配: ${matched}/${total}（${pct}%）${rate >= ANIM_MATCH_THRESHOLD ? ' ✓ 满足 Mixamo 命名匹配' : ''}`, rate >= ANIM_MATCH_THRESHOLD ? 'ok' : 'warn');
    if (fingerTracks > 0) {
        log(`手指轨道 ${fingerTracks} 条（S5: 手指可不部分匹配，模型无手指骨，不计入匹配率）`, 'info');
    }
    if (unmatchedSet.size > 0) {
        log(`未匹配轨道骨骼名（${unmatchedSet.size}）: ${Array.from(unmatchedSet).join(' , ')}`, 'warn');
    }
    return stat;
}

function setStatus(text: string): void {
    statusEl.textContent = text;
}

// ===== 上传 Tripo zip → processTripoZip 全链路转换 =====
// 与游戏侧 api.ModelLoader.parseModelData 内部一致：zip magic 检测 → processTripoZip → 解析
function handleZipUpload(file: File): void {
    const t0 = performance.now();
    setStatus('读取 zip 中…');
    log(`开始处理上传 zip: ${file.name}（${(file.size / 1024).toFixed(1)} KB）`, 'info');

    file.arrayBuffer()
        .then((zipBytes) => {
            // 校验 zip magic（PK\x03\x04）
            const isZip = zipBytes.byteLength >= 4 &&
                new Uint8Array(zipBytes, 0, 4)[0] === 0x50 &&
                new Uint8Array(zipBytes, 0, 4)[1] === 0x4b &&
                new Uint8Array(zipBytes, 0, 4)[2] === 0x03 &&
                new Uint8Array(zipBytes, 0, 4)[3] === 0x04;
            if (!isZip) {
                log('文件不是 zip（magic 非 PK\x03\x04）', 'error');
                setStatus('文件不是 zip');
                return;
            }
            setStatus('processTripoZip 转换中…（unzip→loadFbx→convert→exportFbx）');
            return processTripoZip(zipBytes);
        })
        .then((result) => {
            if (!result) return;
            const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
            log(`processTripoZip 完成，耗时 ${elapsed}s`, 'ok');
            log(`fbxName: ${result.fbxName}`, 'info');
            log(`fbx 字节数: ${result.fbxByteLength}（${(result.fbxByteLength / 1024).toFixed(1)} KB）`, 'info');
            log(`骨骼 ${result.report.boneCountBefore} → ${result.report.boneCountAfter}，重命名 ${result.report.renameCount}，rest pose 对齐 ${result.report.restPoseAlignedCount}`, 'info');
            log(`纹理嵌入: ${result.textureCount}`, 'info');
            if (result.warnings.length > 0) {
                result.warnings.forEach((w) => log(`警告: ${w}`, 'warn'));
            }

            // 解析转换后的 fbxData 展示模型
            setStatus('解析转换后 FBX…');
            const obj = fbxLoader.parse(result.fbxData, '');
            if (model) scene.remove(model);
            mixer = null;
            currentClip = null;
            win.__ANIM_MIXER__ = null;
            model = obj;
            scene.add(obj);

            const bones = collectBoneNames(obj);
            panel.setBoneList(bones);
            log(`解析成功，骨骼数量: ${bones.length}`, 'ok');
            log(`SkinnedMesh 数量: ${collectSkinnedMeshCount(obj)}`, 'info');
            normalizeModelScale(obj, 2.2);
            fitCameraToModel(obj);
            probeRootScale(obj);

            btnLoadAnim.disabled = false;
            if (animClip) computeAnimMatch();
            setStatus(`zip 转换完成：${bones.length} 骨骼，可加载动画播放`);
        })
        .catch((err) => {
            log(`zip 处理失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
            setStatus('zip 处理失败');
            console.error(err);
        });
}

/** 相机适配：按模型 bbox 拉远镜头（lod2/Tripo 模型约 100 单位，默认相机看不到全貌） */
function fitCameraToModel(root: THREE.Object3D): void {
    root.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = size.length() * 0.5;
    camera.position.set(center.x + radius * 0.8, center.y + radius * 0.6, center.z + radius * 1.2);
    controls.target.copy(center);
    controls.update();
    log(`[相机适配] center=(${center.x.toFixed(2)},${center.y.toFixed(2)},${center.z.toFixed(2)}) size=(${size.x.toFixed(1)},${size.y.toFixed(1)},${size.z.toFixed(1)})`, 'info');
}

function collectSkinnedMeshCount(root: THREE.Object3D): number {
    let count = 0;
    root.traverse((node) => {
        if ((node as THREE.SkinnedMesh).isSkinnedMesh) count += 1;
    });
    return count;
}

/**
 * 模型 scale 归一化（根节点整体缩放：骨骼/顶点/动画零改动，渲染统一变换）
 *
 * 背景：demo 的相机/网格/controls 与 e2e VIS_OK 断言（bbox size ≤10）都按「单位尺度」
 * 设计，但 Tripo 模型是原始尺度（~90 单位），加载后模型巨大。
 * 转换管线（convertTripoToMixamo）输出保持原始尺度，此处只做
 * **demo 显示层**归一化。
 *
 * 方案：root.scale.setScalar(s)，根节点整体缩放。
 * 骨骼 local position、顶点 geometry、boneInverses 均不修改 → 动画旋转不变、
 * 位移等比映射，**不可能尺度错配**。与烘焙式（改骨骼/顶点/重算 inverses）不同，
 * 此方案不会因动画 position track 绝对值覆盖已缩小骨骼而引起蒙皮扭曲。
 *
 * @param root 模型根节点
 * @param targetSize 目标 bbox 最大维度（单位尺度，~2.2）
 */
function normalizeModelScale(root: THREE.Object3D, targetSize = 2.2): void {
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    if (!isFinite(maxDim) || maxDim === 0 || maxDim <= targetSize) return;

    const s = targetSize / maxDim;
    root.scale.setScalar(s);
    log(`[scale 归一化] maxDim=${maxDim.toFixed(1)} → ${targetSize}（root.scale = ${s.toFixed(5)}）`, 'info');
}

/** 探针：Root 的 localScale / worldScale（方案 P2-1） */
function probeRootScale(root: THREE.Object3D): void {
    root.updateWorldMatrix(true, true);
    const localScale = root.scale.clone();
    const worldScale = new THREE.Vector3();
    root.getWorldScale(worldScale);
    log(`[探针] Root.localScale = (${localScale.x}, ${localScale.y}, ${localScale.z})`, 'info');
    log(`[探针] Root.worldScale = (${worldScale.x}, ${worldScale.y}, ${worldScale.z})`, 'info');
    log(
        localScale.lengthSq() === 3 ? '[探针] Root 缩放为单位阵' : '[探针] ⚠️ Root 携带非单位缩放，注意 attach() 烘焙',
        localScale.lengthSq() === 3 ? 'ok' : 'warn',
    );
}

// ===== 加载 Mixamo 动画 =====
function loadAnim(): void {
    const t0 = performance.now();
    setStatus('加载动画中…');
    log(`开始加载动画: ${ANIM_URL}`);

    fbxLoader.load(
        ANIM_URL,
        (object) => {
            const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
            if (!object.animations || object.animations.length === 0) {
                log('动画文件未包含 AnimationClip', 'warn');
                setStatus('动画文件无 clip');
                return;
            }
            animClip = object.animations[0];
            animSkeleton = object;
            const tracks = collectTrackNames(animClip);
            panel.setTrackList(tracks);

            log(`动画加载成功，耗时 ${elapsed}s`, 'ok');
            log(`AnimationClip: ${animClip.name}（时长 ${animClip.duration.toFixed(3)}s）`);
            log(`轨道数量: ${tracks.length}`);
            log(`轨道样例（前 5）: ${tracks.slice(0, 5).join(' , ')}`, 'info');

            // D1 验证：轨道名无冒号（如 mixamorigHips 而非 mixamorig:Hips）
            const colonTracks = tracks.filter((t) => t.includes(':'));
            if (colonTracks.length === 0) {
                log('✓ 轨道名无冒号（符合 Mixamo 规范）', 'ok');
            } else {
                log(`⚠️ 存在带冒号轨道: ${colonTracks.slice(0, 5).join(' , ')}`, 'warn');
            }

            // D5：计算转换后模型骨骼与动画轨道的匹配统计（模型未转换时匹配率会很低，属预期）
            const match = computeAnimMatch();

            // 有模型则建立 mixer 并启用播放/停止（setupMixer 内部会启用按钮）；
            // 无模型则保持禁用，等待先加载模型
            if (model) {
                setupMixer();
            } else {
                btnPlay.disabled = true;
                btnStop.disabled = true;
            }
            setStatus(match ? `动画已加载，轨道匹配 ${(match.rate * 100).toFixed(1)}%` : '动画已加载，可播放');
        },
        undefined,
        (err) => {
            log(`动画加载失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
            setStatus('动画加载失败');
        },
    );
}

/** 用 model 上的骨骼 + 动画 clip 建立 mixer */
function setupMixer(): void {
    if (!model || !animClip) return;
    // G7：Mixamo 动画轨道是动画自身骨架坐标系下的绝对值（Hips.position≈(3,58,-0.4)、
    // 各骨骼 quaternion 首帧与绑定姿态偏差 43~174°），直接播放会让骨架瞬移出视锥
    // （原 bug「播放后模型消失」）并整体脱离绑定姿态（躯干前倾、姿态扭曲）。
    // normalizeRootMotion 把所有被驱动的轨道重写为「相对绑定姿态的偏移」，
    // t=0 模型原地站立、保留 Idle 摆动。
    // 变体 B：传入原始动画骨架（animSkeleton）采样 S_w，保证 Mixamo rest 不丢失
    const clip = normalizeRootMotion(animClip, model, animSkeleton ?? undefined);
    // V11 180° Y 翻转：模型根节点绕世界 Y 轴转 180° → 角色面朝 +Z（相机方向）
    // normalizeRootMotion 输出 -Z 空间 clip track，mixer 播放时 model 旋转使骨骼
    // 世界系输出面朝 +Z。re-pose 在旋转前完成（读原始 bind 帧），不受影响。
    model.rotateY(Math.PI);
    // 用 model 根节点建 mixer（内部按骨骼名匹配轨道）
    mixer = new THREE.AnimationMixer(model);
    currentClip = clip;
    // 供 e2e 读取 mixer.time 验证动画推进（S2 非 T-pose 断言）
    win.__ANIM_MIXER__ = mixer;
    btnPlay.disabled = false;
    btnStop.disabled = false;
    log('AnimationMixer 已建立（轨道按骨骼名匹配）', 'info');
}

// ===== 播放 / 停止 =====
function playAnim(): void {
    if (!mixer || !currentClip) return;
    mixer.stopAllAction();
    const action = mixer.clipAction(currentClip);
    action.reset();
    action.play();
    win.__ANIM_PLAYING__ = true;
    setStatus(`播放中: ${currentClip.name}`);
    log(`播放: ${currentClip.name}`, 'ok');
}

function stopAnim(): void {
    if (!mixer) return;
    mixer.stopAllAction();
    win.__ANIM_PLAYING__ = false;
    setStatus('已停止');
    log('停止播放', 'info');
}

// ===== 事件绑定 =====
btnLoadAnim.addEventListener('click', loadAnim);
btnPlay.addEventListener('click', playAnim);
btnStop.addEventListener('click', stopAnim);
fileZip.addEventListener('change', () => {
    const file = fileZip.files && fileZip.files[0];
    if (file) handleZipUpload(file);
    fileZip.value = ''; // 允许重复选同一文件
});

// ===== 渲染循环 =====
function resize(): void {
    const w = container.clientWidth;
    const h = container.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

function animate(): void {
    requestAnimationFrame(animate);
    controls.update();
    if (mixer) mixer.update(1 / 60);
    renderer.render(scene, camera);
}
animate();

log('Demo 已启动', 'ok');
log('点击「上传 Tripo zip → 转换」上传 zip 文件，或直接加载动画。资源由 dev-server 托管于 /asset-lib', 'info');

