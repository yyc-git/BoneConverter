/**
 * 一次真实管线实验：新模型，**强制走老样本路径**（不 re-pose 全身，只 D6/D7），
 * 与老样本同帧对照姿势。
 */
import { processTripoZip } from "../../src/tool/upload_pipeline";
import * as fs from "fs";

jest.setTimeout(240000);

const FX = "D:/Github/tripo-api-tool/packages/editor-unit-mod/test/fixtures";

test("new model without full-body repose", async () => {
    const bytes = new Uint8Array(fs.readFileSync(`${FX}/tripo-ref-p2-twist.zip`));
    const r: any = await processTripoZip(bytes as unknown as ArrayBuffer, { reposeThresholdDeg: 999 });
    const fbx = r.fbxData || r.fbx;
    const out = "D:/Github/tripo-api-tool/.tmp/demo-asset/new_norepose.fbx";
    fs.writeFileSync(out, Buffer.from(fbx));
    // eslint-disable-next-line no-console
    console.log(`[new_norepose] -> ${out} (${fs.statSync(out).size} bytes)`);
    // eslint-disable-next-line no-console
    console.log("[warnings]", (r.warnings || []).join(" | ").slice(0, 400));
});
