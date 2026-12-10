/**
 * 分步导出：用真实管线转新模型，把**每个转换步骤**的中间产物落盘，
 * 供 demo 逐步加载定位「老样本对、新模型坏」的分叉步。
 */
import { processTripoZip, exportFbx } from "../../src/tool/upload_pipeline";
import * as fs from "fs";

jest.setTimeout(300000);

const FX = "D:/Github/tripo-api-tool/packages/editor-unit-mod/test/fixtures";
const OUT = "D:/Github/tripo-api-tool/.tmp/stepdump/new";

test("dump every conversion step for new model", async () => {
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(OUT, { recursive: true });
    const bytes = new Uint8Array(fs.readFileSync(`${FX}/tripo-ref-p2-twist.zip`));
    let n = 0;
    const r: any = await processTripoZip(bytes as unknown as ArrayBuffer, {
        dumpStep: (name: string, obj: any) => {
            try {
                const fbx = exportFbx(obj, { textures: new Map() });
                const p = `${OUT}/${name}.fbx`;
                fs.writeFileSync(p, Buffer.from(fbx));
                n++;
                // eslint-disable-next-line no-console
                console.log(`[dump] ${name} -> ${p} (${fs.statSync(p).size})`);
            } catch (e) {
                // eslint-disable-next-line no-console
                console.log(`[dump-fail] ${name}: ${String(e)}`);
            }
        },
    });
    const fbx = r.fbxData || r.fbx;
    fs.writeFileSync(`${OUT}/99-final.fbx`, Buffer.from(fbx));
    // eslint-disable-next-line no-console
    console.log(`[dump] final + ${n} steps`);
});
