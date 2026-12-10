/**
 * 分步导出：老样本（基准）+ 新模型，各步骤中间产物都落盘，
 * 用于逐步对比「哪一步开始新模型的腰段偏离老样本」。
 */
import { processTripoZip, exportFbx } from "../../src/tool/upload_pipeline";
import * as fs from "fs";

jest.setTimeout(300000);

const FX = "D:/Github/tripo-api-tool/packages/editor-unit-mod/test/fixtures";
const ROOT = "D:/Github/tripo-api-tool/.tmp/stepdump";

const cases: Array<[string, string]> = [
    ["old", `${FX}/tripo-v1-default-lod1.zip`],
    ["new", `${FX}/tripo-ref-p2-twist.zip`],
];

test("dump every conversion step for old and new", async () => {
    for (const [tag, zip] of cases) {
        const out = `${ROOT}/${tag}`;
        fs.rmSync(out, { recursive: true, force: true });
        fs.mkdirSync(out, { recursive: true });
        const bytes = new Uint8Array(fs.readFileSync(zip));
        const r: any = await processTripoZip(bytes as unknown as ArrayBuffer, {
            dumpStep: (name: string, obj: any) => {
                try {
                    const fbx = exportFbx(obj, { textures: new Map() });
                    fs.writeFileSync(`${out}/${name}.fbx`, Buffer.from(fbx));
                } catch (e) {
                    // eslint-disable-next-line no-console
                    console.log(`[dump-fail] ${tag}/${name}: ${String(e)}`);
                }
            },
        });
        const fbx = r.fbxData || r.fbx;
        fs.writeFileSync(`${out}/99-final.fbx`, Buffer.from(fbx));
        // eslint-disable-next-line no-console
        console.log(`[dumped] ${tag}: ${fs.readdirSync(out).length} files`);
    }
});
