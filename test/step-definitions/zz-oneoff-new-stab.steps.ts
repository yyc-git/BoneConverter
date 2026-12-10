/**
 * 一次性：新模型转换 + **转换后重算 boneInverses**（bind 恒等），落 .tmp 供与老样本同帧对照。
 */
import { convertToMixamo, loadOfficialRestPose, exportFbx, loadFbx } from "../../src/tool/upload_pipeline";
import * as THREE from "three";
import * as fs from "fs";

jest.setTimeout(180000);

function stabilize(obj: any): number {
    obj.updateMatrixWorld(true);
    let fixed = 0;
    obj.traverse((o: any) => {
        if (!o.isSkinnedMesh || !o.skeleton) return;
        o.skeleton.boneInverses = o.skeleton.bones.map((b: THREE.Object3D) =>
            new THREE.Matrix4().copy(b.matrixWorld).invert(),
        );
        (o.skeleton as any).boneMatrices = undefined;
        if (o.skeleton.update) o.skeleton.update();
        fixed++;
    });
    return fixed;
}

test("new model convert + stabilize bind", () => {
    const official = loadOfficialRestPose();
    const path = "D:/Github/tripo-api-tool/.tmp/demo-asset/original.fbx";
    const buf = fs.readFileSync(path);
    const obj: any = loadFbx(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    convertToMixamo(obj, official, {});
    const meshes = stabilize(obj);
    const fbx = exportFbx(obj, { textures: new Map() });
    const out = "D:/Github/tripo-api-tool/.tmp/demo-asset/new_stab.fbx";
    fs.writeFileSync(out, Buffer.from(fbx));
    // eslint-disable-next-line no-console
    console.log(`[new_stab] meshes=${meshes} -> ${out} (${fs.statSync(out).size} bytes)`);
});
