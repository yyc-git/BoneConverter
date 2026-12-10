/**
 * 一次真实管线对照：processTripoZip（同一入口）分别转
 *   ① tripo-v1-default-lod1.zip（老样本，历史上游戏里正常）
 *   ② tripo-ref-p2-twist.zip（本次模型）
 * 产物落 .tmp，供 demo 同帧对照。
 */
import { processTripoZip } from "../../src/tool/upload_pipeline";
import * as fs from "fs";

jest.setTimeout(240000);

const FX = "D:/Github/tripo-api-tool/packages/editor-unit-mod/test/fixtures";
const cases: Array<[string, string]> = [
    ["old_v1default", `${FX}/tripo-v1-default-lod1.zip`],
    ["new_p2twist", `${FX}/tripo-ref-p2-twist.zip`],
];

test("same real pipeline, old vs new", async () => {
    for (const [tag, zip] of cases) {
        const bytes = new Uint8Array(fs.readFileSync(zip));
        const r: any = await processTripoZip(bytes as unknown as ArrayBuffer, {});
        const fbx = r.fbxData || r.fbx;
        const out = `D:/Github/tripo-api-tool/.tmp/demo-asset/${tag}.fbx`;
        fs.writeFileSync(out, Buffer.from(fbx));
        // eslint-disable-next-line no-console
        console.log(`[${tag}] ${zip} -> ${out} (${fs.statSync(out).size} bytes) warnings=${(r.warnings || []).length}`);
    }
});
