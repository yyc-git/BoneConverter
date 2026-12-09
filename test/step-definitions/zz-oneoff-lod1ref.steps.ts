/**
 * 一次性验证：把 rest 参照从 lod2 换成 lod1 后，转换产物是否还扭。
 * 产物只写 .tmp（不改 BC 合同、不改 d6/d7 基准）。
 */
import { processTripoZip } from "../../src/tool/upload_pipeline";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader";
import * as fs from "fs";
import * as path from "path";

jest.setTimeout(180000);

test("convert p2-twist with lod1 as official rest reference", async () => {
  const zipPath = "D:/Github/tripo-api-tool/packages/editor-unit-mod/test/fixtures/tripo-ref-p2-twist.zip";
  const lod1Path = "D:/Github/tripo-api-tool/asset-lib/unit-model/src/asset/elitegiantess/model_EliteGiantess10_lod1.fbx";
  const outPath = "D:/Github/tripo-api-tool/.tmp/demo-asset/lod1ref.fbx";

  const loader = new FBXLoader();
  const lod1 = loader.parse(fs.readFileSync(lod1Path).buffer as ArrayBuffer, "");

  const zipBytes = new Uint8Array(fs.readFileSync(zipPath));
  const r: any = await processTripoZip(zipBytes as unknown as ArrayBuffer, { officialRestPose: lod1 } as any);
  const fbx = r.fbxData || r.fbx;
  expect(fbx).toBeTruthy();
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.from(fbx));
  // eslint-disable-next-line no-console
  console.log("[lod1ref] WROTE", outPath, fs.statSync(outPath).size, "bytes; aligned=",
    r.report && r.report.restPoseAlignedCount, "warnings=", ((r.report && r.report.warnings) || []).slice(0, 4));
});
