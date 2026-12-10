// 백그라운드 서비스 워커를 파일 하나로 묶는다 (manifest의 background.service_worker)
import { build } from "esbuild";
await build({
  entryPoints: ["src/background.ts"],
  bundle: true,
  format: "esm",
  target: "chrome120",
  outfile: "dist/background.js",
  logLevel: "warning",
});
console.log("background.js 빌드 완료");
