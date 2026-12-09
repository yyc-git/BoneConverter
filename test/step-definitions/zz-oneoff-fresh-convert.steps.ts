/**
 * 一次性：用**当前 BC 代码**把 tripo-ref-p2-twist.zip 转成 fbx 落盘，供 demo A/B 使用。
 * 目的：判断"游戏 bundle 里的旧转换产物"与"当前管线产物"是否有差异。
 */
import { processTripoZip } from "../../src/tool/upload_pipeline";
import * as fs from "fs";
import * as path from "path";

jest.setTimeout(120000);

test("convert p2-twist fixture with current pipeline", async () => {
  const zipPath = "D:/Github/tripo-api-tool/packages/editor-unit-mod/test/fixtures/tripo-ref-p2-twist.zip";
  const outPath = "D:/Github/tripo-api-tool/.tmp/demo-asset/fresh.fbx";
  const zipBytes = new Uint8Array(fs.readFileSync(zipPath));
  const r: any = await processTripoZip(zipBytes as unknown as ArrayBuffer, {});
  const fbx = r.fbxData || r.fbx;
  expect(fbx).toBeTruthy();
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.from(fbx));
  // eslint-disable-next-line no-console
  console.log("[fresh-convert] WROTE", outPath, fs.statSync(outPath).size, "bytes; warnings=", (r.report && r.report.warnings || []).slice(0, 6));
});
