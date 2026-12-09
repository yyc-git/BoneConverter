/**
 * 逐阶段定位：BC 的哪一步破坏了「bind 恒等」（静止时蒙皮结果必须等于原始顶点）。
 * 原始 Tripo 模型实测 bindDev = 0.0000（该恒等是正确基线）。
 */
import { convertToMixamo, loadOfficialRestPose, exportFbx } from "../../src/tool/upload_pipeline";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader";
import * as THREE from "three";
import * as fs from "fs";

jest.setTimeout(180000);

const RAW = "D:/Github/tripo-api-tool/.tmp/demo-asset/original.fbx";

function bindDev(obj: THREE.Object3D) {
  obj.updateMatrixWorld(true);
  let worst = 0, mean = 0, n = 0, mesh: any = null;
  obj.traverse((o: any) => { if (!mesh && o.isSkinnedMesh && o.geometry.attributes.skinWeight) mesh = o; });
  if (!mesh) return { error: "no skinned mesh" };
  const p = mesh.geometry.attributes.position;
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  const step = Math.max(1, Math.floor(p.count / 3000));
  for (let i = 0; i < p.count; i += step) {
    a.fromBufferAttribute(p, i); b.copy(a);
    mesh.applyBoneTransform(i, b);
    const d = a.distanceTo(b);
    if (d > worst) worst = d; mean += d; n++;
  }
  const bb = new THREE.Box3().setFromObject(obj);
  const h = bb.getSize(new THREE.Vector3()).y || 1;
  return { worst: +worst.toFixed(3), mean: +(mean / n).toFixed(3), h: +h.toFixed(2), ratio: +(worst / h).toFixed(4), bones: mesh.skeleton.bones.length, mesh: mesh.name };
}

/** 重算 boneInverses = inverse(当前世界矩阵)：保证静止时 boneMat = I */
function recalcInverses(obj: THREE.Object3D) {
  obj.updateMatrixWorld(true);
  obj.traverse((o: any) => {
    if (o.isSkinnedMesh && o.skeleton) {
      o.skeleton.boneInverses = o.skeleton.bones.map((b: any) =>
        new THREE.Matrix4().copy(b.matrixWorld).invert(),
      );
      o.skeleton.boneMatrices = undefined as any;
    }
  });
}

test("locate which step breaks bind identity", async () => {
  const loader = new FBXLoader();
  const obj: any = loader.parse(fs.readFileSync(RAW).buffer as ArrayBuffer, "");
  // eslint-disable-next-line no-console
  console.log("\n[stage 0 原始]", JSON.stringify(bindDev(obj)));

  const official = loadOfficialRestPose();
  const report: any = convertToMixamo(obj, official, {});
  // eslint-disable-next-line no-console
  console.log("[stage 1 转换后]", JSON.stringify(bindDev(obj)));

  recalcInverses(obj);
  // eslint-disable-next-line no-console
  console.log("[stage 2 重算 boneInverses]", JSON.stringify(bindDev(obj)));

  const fbx = exportFbx(obj, { textures: new Map() });
  const out = "D:/Github/tripo-api-tool/.tmp/demo-asset/fixed_roundtrip.fbx";
  fs.writeFileSync(out, Buffer.from(fbx));
  const back: any = loader.parse(fs.readFileSync(out).buffer as ArrayBuffer, "");
  // eslint-disable-next-line no-console
  console.log("[stage 3 导出+重载]", JSON.stringify(bindDev(back)), "->", out);
  // eslint-disable-next-line no-console
  console.log("[report]", JSON.stringify({ mode: (report as any).mode, warnings: ((report as any).warnings || []).slice(0, 3) }));
});
