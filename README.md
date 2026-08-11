# BoneConverter

将 **Tripo AI 生成的 FBX 模型**（自带骨骼绑定）一键转换为 **Mixamo 骨骼命名体系**，无需重新手动绑骨，即可直接播放 Mixamo 动画。

> 背景：Mixamo 官网手动绑骨在长头发女性等复杂模型上经常绑定失败。本项目在运行时完成骨骼名转换 + 层级重构 + rest pose 对齐，转换后的模型可直接播放任意 Mixamo 动画。

## ✨ 特性

- **一键转换**：输入 Tripo 模型的 zip 压缩包，输出可直接使用的 Mixamo 骨骼 FBX
- **完整管线**：解压 zip → 加载 FBX → 骨骼转换 → 纹理内嵌 → 导出 ASCII FBX
- **rest pose 对齐**：基于 Mixamo 官方骨架对齐骨骼静止姿态，动画播放不扭曲
- **纹理内嵌**：材质纹理以 base64 内嵌进 FBX，单文件交付，无需外部资源
- **零手动绑骨**：不需要 Mixamo 网页端手动标记关节
- **MIT 协议**：完全开源，可自由商用

## 🚀 快速开始

### 安装

```bash
git clone git@github.com:yyc-git/BoneConverter.git
cd BoneConverter
yarn install
```

> 环境要求：Node.js 18+，使用 yarn（推荐）或 npm。

### 核心 API

```ts
import { processTripoZip } from 'bone-converter';

// 读取 Tripo 模型压缩包（zip 内包含 .fbx + 纹理贴图）
const zipBytes = await file.arrayBuffer();

const result = await processTripoZip(zipBytes);

// result.fbxData: ArrayBuffer —— 转换后的 FBX（Mixamo 骨骼 + 内嵌纹理）
// 可直接保存为 .fbx 文件，或用 THREE.FBXLoader 加载进场景
```

**`processTripoZip(zipBytes, options?)`**

| 参数 | 类型 | 说明 |
|------|------|------|
| `zipBytes` | `ArrayBuffer` | Tripo 模型 zip 压缩包（内含 FBX + 纹理） |

**Options：**

| 选项 | 类型 | 默认 | 说明 |
|------|------|------|------|
| `officialRestPose` | `THREE.Object3D \| null` | 内置官方骨架 | 官方骨架参考，传 `null` 关闭 rest pose 对齐 |
| `embedTextures` | `boolean` | `true` | 是否把纹理内嵌进 FBX |

**返回 `UploadPipelineResult`：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `fbxName` | `string` | 原始 FBX 文件名（去扩展名） |
| `fbxData` | `ArrayBuffer` | 最终产物：Mixamo 骨骼 + 内嵌纹理的 ASCII FBX |
| `report` | `ConvertReport` | 转换报告（骨骼数、重命名数、rest pose 对齐数等） |
| `warnings` | `string[]` | 警告列表 |
| `textureCount` | `number` | 内嵌纹理数 |
| `fbxByteLength` | `number` | 产物字节数 |

### 完整示例（浏览器）

```ts
import { processTripoZip } from 'bone-converter';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';

const input = document.getElementById('file') as HTMLInputElement;
input.addEventListener('change', async () => {
  const file = input.files?.[0];
  if (!file) return;

  const result = await processTripoZip(await file.arrayBuffer());

  // 方式 1：保存为 FBX 文件
  const blob = new Blob([result.fbxData], { type: 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${result.fbxName}_mixamo.fbx`;
  a.click();

  // 方式 2：直接加载进 Three.js 场景播放 Mixamo 动画
  const loader = new FBXLoader();
  const model = loader.parse(result.fbxData, '');
  scene.add(model);

  // 然后加载任意 Mixamo 动画并播放（骨骼名已匹配，无需手动绑定）
  loader.load('/animations/Idle.fbx', (animObj) => {
    const mixer = new THREE.AnimationMixer(model);
    const clip = animObj.animations[0];
    mixer.clipAction(clip).play();
  });
});
```

## 🔄 转换管线

```
Tripo zip (FBX + 纹理)
  → unzipTripoZip       解压，定位 FBX 与贴图
  → loadFbx             THREE.FBXLoader 解析
  → convertTripoToMixamo 核心转换：
      ① restructureHierarchy  层级重构（删除 Root 合并 Pelvis）
      ② renameBones           骨骼名 → Mixamo 命名（mixamorig*）
      ③ fixSkinningIndices    修复指向已删骨骼的 skinIndex
      ④ alignRestPose         基于官方骨架对齐 rest pose
      ⑤ rebindJointVerts      重绑关节顶点
      ⑥ reposeModelBind       模型 bind 姿态重定位
  → exportFbx           导出 ASCII FBX + 纹理 base64 内嵌
  → Mixamo-ready FBX
```

转换后骨骼可直接匹配 Mixamo 动画轨道（`mixamorigHips.position`、`mixamorigLeftArm.quaternion` 等），配合 `AnimationMixer` 即可播放。

## 🖥️ 运行 Demo

```bash
yarn webpack:dev-server   # 默认 http://localhost:8095
```

Demo 功能：
1. **上传 Tripo zip** → 自动完成全链路转换并显示模型
2. **加载 Mixamo 动画** → 显示动画轨道列表 + 轨道匹配率
3. **播放 / 停止** → AnimationMixer 播放 / 停止

## 📁 目录结构

```
BoneConverter/
├── src/
│   ├── index.ts                    # 公开入口（processTripoZip + 类型）
│   └── tool/
│       ├── bone_converter/         # 核心转换逻辑
│       │   ├── index.ts            #   convertTripoToMixamo 入口
│       │   ├── BoneMapping.ts      #   骨骼映射表（Tripo → Mixamo）
│       │   ├── renameBones.ts
│       │   ├── fixSkinningIndices.ts
│       │   ├── restructureHierarchy.ts
│       │   ├── alignRestPose.ts
│       │   └── mergeBoneWeights.ts
│       └── upload_pipeline/        # zip → FBX 全链路
│           ├── index.ts            #   processTripoZip 入口
│           ├── unzipTripoZip.ts
│           ├── loadFbx.ts
│           ├── convertToMixamo.ts
│           ├── exportFbx.ts        #   ASCII FBX + 纹理内嵌
│           └── officialRestPose.ts #   内置官方骨架
├── demo/                           # 浏览器 Demo（Three.js + webpack）
├── test/                           # BDD 测试（jest-cucumber）+ E2E
├── asset-lib/                      # 测试动画资产
└── package.json
```

## ✅ 测试

```bash
yarn test:bdd          # BDD 单元/集成测试（jest-cucumber，8 suites / 69 tests）
yarn test:e2e          # E2E 场景（需先启动 dev-server，Playwright）
npx tsc --noEmit       # 类型检查
```

## 📄 License

[MIT](./LICENSE) — 可自由使用、修改、商用，保留版权声明即可。

---

**Made with ❤️ for the GTS-Play ecosystem** · 有问题欢迎提 [Issue](https://github.com/yyc-git/BoneConverter/issues)
