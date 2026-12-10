/**
 * upload_pipeline 主入口 —— processTripoZip
 *
 * 流程：
 *   unzipTripoZip(zipBytes)      jszip 解压 → fbx + 纹理
 *   loadFbx(fbxBytes)            FBXLoader 加载 → THREE.Object3D
 *   convertToMixamo(obj, official)  骨骼 → Mixamo + 官方 lod2 rest pose 对齐
 *   exportFbx(obj, { textures })     ASCII FBX + 纹理 base64 嵌入
 *   → UploadPipelineResult { fbxName, fbxData, report, warnings, textureCount, fbxByteLength }
 *
 * 供上层业务调用（后续单元，不在本轮）。
 */
import * as THREE from 'three';
import type { UnzippedTripo } from './unzipTripoZip';
import { unzipTripoZip } from './unzipTripoZip';
import { loadFbx } from './loadFbx';
import { convertToMixamo } from './convertToMixamo';
import { exportFbx, countEmbeddedTextures } from './exportFbx';
import { loadOfficialRestPose } from './officialRestPose';
import { normalizeToYUp } from './normalizeToYUp';
import type { ConvertReport } from '../bone_converter';

export type { UnzippedTripo } from './unzipTripoZip';
export { unzipTripoZip } from './unzipTripoZip';
export { loadFbx } from './loadFbx';
export { normalizeToYUp } from './normalizeToYUp';
export { convertToMixamo } from './convertToMixamo';
export { exportFbx, countEmbeddedTextures } from './exportFbx';
export { loadOfficialRestPose } from './officialRestPose';
export { uint8ArrayToBase64, base64ToUint8Array } from './base64';

export interface UploadPipelineOptions {
    /** 官方骨架参考（默认用内置 lod2，传 null 可关闭 rest pose 对齐） */
    officialRestPose?: THREE.Object3D | null;
    /** 是否嵌入纹理（默认 true） */
    embedTextures?: boolean;
    /** rest 差超过该角度才做全身 re-pose（默认 20°；排障用，设大值可强制走老样本路径） */
    reposeThresholdDeg?: number;
    /** 排障：每个转换子步骤结束后回调（stepName, obj），可导出中间产物逐步定位。 */
    dumpStep?: (stepName: string, obj: any) => void;
    /** 是否把网格顶点按轴缩放到官方 lod2 包围盒（默认 true） */
    alignMeshToOfficial?: boolean;
    /** 转换模式（默认 'legacy'）。'minimal' 只做命名/索引/骨架，不做任何几何变换，
     * 不加载官方 rest pose。用于 Tripo 原始产物本身自洽的场景（如新 API 产物）。 */
    mode?: 'legacy' | 'minimal';
}

export interface UploadPipelineResult {
    /** 原始 fbx 文件名去扩展名 */
    fbxName: string;
    /** 最终产物：mixamo 骨骼 + 嵌入纹理的 ASCII FBX */
    fbxData: ArrayBuffer;
    /** convertTripoToMixamo 的转换报告 */
    report: ConvertReport;
    /** 汇总警告（报告 warnings + 管线自身警告） */
    warnings: string[];
    /** 嵌入的纹理数 */
    textureCount: number;
    /** 转换后 fbx 字节数（lod 大小校验用） */
    fbxByteLength: number;
}

export async function processTripoZip(
    zipBytes: ArrayBuffer,
    options: UploadPipelineOptions = {},
): Promise<UploadPipelineResult> {
    const warnings: string[] = [];

    // 1. 解压
    const unzipped: UnzippedTripo = await unzipTripoZip(zipBytes);

    // 2. 加载
    const obj = loadFbx(unzipped.fbxBytes);

    // 3. 转换（默认用内置官方 lod2 rest pose；minimal 模式不加载、不依赖官方骨架）
    const mode = options.mode ?? 'legacy';
    const official =
        mode === 'minimal'
            ? undefined
            : options.officialRestPose === null
              ? undefined
              : (options.officialRestPose ?? loadOfficialRestPose());
    const report = convertToMixamo(obj, official, {
        alignMeshToOfficial: options.alignMeshToOfficial,
        mode,
        reposeThresholdDeg: options.reposeThresholdDeg,
        dumpStep: options.dumpStep,
    });
    warnings.push(...report.warnings);

    // 3.5 统一成 Y-up（游戏/官方资产口径）：Tripo 源是 Z-up，
    //     不转的话进游戏整具模型绕 X 躺倒 90°（观感=身子朝地、腰被折住）
    const yup = normalizeToYUp(obj);
    if (yup.rotated) {
        warnings.push(`轴向归一: ${yup.sizeBefore.join('/')} → ${yup.sizeAfter.join('/')}（绕 X ${yup.degX}°）`);
    }

    // 4. 导出 + 纹理嵌入
    const embedTextures = options.embedTextures ?? true;
    const textures = embedTextures ? unzipped.textures : new Map<string, Uint8Array>();
    const fbxData = exportFbx(obj, { textures });
    const textureCount = countEmbeddedTextures(obj, textures);

    if (textureCount === 0 && unzipped.textures.size > 0) {
        warnings.push(`纹理嵌入失败: 解压出 ${unzipped.textures.size} 个纹理但未能挂到材质`);
    }

    return {
        fbxName: unzipped.fbxName,
        fbxData,
        report,
        warnings,
        textureCount,
        fbxByteLength: fbxData.byteLength,
    };
}
