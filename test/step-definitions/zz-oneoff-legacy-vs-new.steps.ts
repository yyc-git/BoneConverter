/**
 * 一次性：用**同一个** BoneConverter 转换器分别处理
 *   ① 老样本 tripo-legacy-09140e64.fbx（历史上游戏里能正常走的）
 *   ② 本次新模型 original.fbx
 * 产物落 .tmp，供 demo 同帧对照姿势。
 */
import { convertToMixamo, loadOfficialRestPose, exportFbx, loadFbx } from "../../src/tool/upload_pipeline";
import * as fs from "fs";

jest.setTimeout(180000);

const cases = [
    ["legacy_converted", "D:/Github/tripo-api-tool/packages/editor-unit-mod/test/fixtures/tripo-legacy-09140e64.fbx"],
    ["new_converted", "D:/Github/tripo-api-tool/.tmp/demo-asset/original.fbx"],
];

test("convert legacy + new with identical pipeline", () => {
    const official = loadOfficialRestPose();
    for (const [tag, path] of cases) {
        const buf = fs.readFileSync(path);
        const obj = loadFbx(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
        const report: any = convertToMixamo(obj as any, official, {});
        const fbx = exportFbx(obj as any, { textures: new Map() });
        const out = `D:/Github/tripo-api-tool/.tmp/demo-asset/${tag}.fbx`;
        fs.writeFileSync(out, Buffer.from(fbx));
        // eslint-disable-next-line no-console
        console.log(`[${tag}] ${path} -> ${out} (${fs.statSync(out).size} bytes) warnings=${(report.warnings || []).length}`);
    }
});
