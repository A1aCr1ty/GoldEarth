import type { Plugin as EsbuildPlugin } from 'esbuild';
import type { ViteDevServer } from 'vite';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

// paddleocr-js 只被 worker chunk 引入。SDK 的主线程入口（index.mjs）有两处在 worker
// 里必崩的代码，dev（依赖预打包）和 build（worker 子构建）两条路径都要打同一个补丁：
//
// 1) `createDefaultWorker` 里的 `new Worker(new URL('./assets/worker-entry-*.js', ...))`
//    被 worker:false 绕开，但打包器仍会静态识别它：build 多发一个 11MB 的死 chunk，
//    dev 也会留一个永远 404 的相对引用。改成抛错：既切断死引用，将来谁误开
//    worker:true 也会立刻拿到明确的错误。
// 2) index.mjs 里有两处裸 `document.createElement("canvas")`（sourceToImageBitmap 的
//    ImageData 分支、bitmapToSourceMat——后者每次 predict 都会调）。SDK 自带的
//    worker-entry 里有 typeof document 守卫并 fallback 到 OffscreenCanvas，但
//    worker:false 时实际执行的是 index.mjs，所以在 worker 里 predict() 必抛
//    "document is not defined"。补上与 SDK 一致的守卫。
function patchPaddleocrForWorker(code: string): string {
  return code
    .replace(
      /return \(\(\) => \{ const _w = new URL\("\.\/assets\/worker-entry[\s\S]*?\}\)\(\);/,
      'throw new Error("PaddleOCR 内置 worker 已禁用：OCR 产线跑在本项目自己的 worker 里");',
    )
    .replace(
      /document\.createElement\("canvas"\)/g,
      '(typeof document<"u"?document.createElement("canvas"):new OffscreenCanvas(1,1))',
    );
}

// opencv.js 的 imread 等函数里 `x instanceof HTMLImageElement` 在 worker 中是裸引用，
// 而 OffscreenCanvas 分支在 else if 里——第一个 if 求值就 ReferenceError，根本走不到。
// 加 typeof 守卫；主线程上 HTML*Element 都存在，条件结果与原来完全一致。
function patchOpencvForWorker(code: string): string {
  return code.replace(
    /([A-Za-z_$][\w$]*) instanceof (HTMLImageElement|HTMLCanvasElement|HTMLVideoElement)/g,
    '(typeof $2<"u" && $1 instanceof $2)',
  );
}

// build：paddleocr-js 只被 worker chunk 引入，插件必须进 worker 的子构建才生效。
// 另附 ONNX Runtime 的死引用处理：bundle 里两处 `new URL('...jsep.wasm', import.meta.url)`
// 只有未传 wasmPaths 时才走，我们运行时始终传 wasmPaths:'/ort/'（同源自托管），
// 但打包器照样把 28MB 的 wasm 当资产发一份出来，替换成字面量路径。
function patchPaddleocrInWorkerBuild() {
  return {
    name: 'patch-paddleocr-in-worker-build',
    apply: 'build' as const,
    transform(code: string, id: string) {
      if (id.includes('@paddleocr/paddleocr-js/dist/index.mjs')) return patchPaddleocrForWorker(code);
      if (id.includes('@techstark/opencv-js/dist/opencv.js')) return patchOpencvForWorker(code);
      if (id.includes('onnxruntime-web/dist/ort.bundle.min.mjs')) {
        return code.replace(
          /new URL\("ort-wasm-simd-threaded\.jsep\.wasm",import\.meta\.url\)\.href/g,
          '"/ort/ort-wasm-simd-threaded.jsep.wasm"',
        );
      }
      return undefined;
    },
  };
}

// dev：依赖预打包（esbuild）会把 index.mjs / opencv.js 原样并进预打包 chunk，Vite 插件
// 的 transform 不会作用到预打包产物上，所以补丁只能挂在预打包阶段。
function patchPaddleocrInPrebundle(): EsbuildPlugin {
  return {
    name: 'patch-paddleocr-in-prebundle',
    setup(build) {
      build.onLoad(
        { filter: /@paddleocr[\\/]paddleocr-js[\\/]dist[\\/]index\.mjs$/ },
        (args) => ({ contents: patchPaddleocrForWorker(readFileSync(args.path, 'utf8')), loader: 'js' }),
      );
      build.onLoad(
        { filter: /@techstark[\\/]opencv-js[\\/]dist[\\/]opencv\.js$/ },
        (args) => ({ contents: patchOpencvForWorker(readFileSync(args.path, 'utf8')), loader: 'js' }),
      );
    },
  };
}

// dev 专用：ONNX Runtime 用动态 import 加载 /ort/ 下的 jsep 胶水模块，
// Vite 对无法静态分析的动态 import 会用 __vite__injectQuery 给 URL 追加 ?import
// 查询（ORT 源码里的 @vite-ignore 注释被依赖预打包的 esbuild 重新格式化折行后，
// Vite 检测不到它了）。而 /ort/ 是 publicDir，public 文件一旦带 ?import 就会被
// Vite 当成待转换模块处理，直接 500。
// 这个中间件在 Vite 内部中间件之前剥掉 /ort/ 下请求的查询参数，让它们按原始静态
// 文件返回。仅作用于 dev（apply: 'serve'），生产构建走 express.static，不受影响。
//
// 注意 name 里的版本号：Vite 计算依赖缓存 key（configHash）时只哈希【插件名】，
// 不哈希 optimizeDeps 预打包插件的内容（rolldownOptions.plugins 被显式置空），
// 而预打包 chunk 的响应头是 Cache-Control: immutable。所以每次改上面的
// patchPaddleocrForWorker / patchOpencvForWorker 之后，若不改变 configHash，
// 浏览器会继续用旧 URL 命中本地缓存的未打补丁 chunk。把这个版本号同步 +1，
// configHash 变了，依赖 chunk 的 ?v= 查询才会变，浏览器才会重新拉取。
function stripOrtQueryInDev() {
  return {
    name: 'strip-ort-query-v3',
    apply: 'serve' as const,
    configureServer(server: ViteDevServer) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url;
        if (url && url.startsWith('/ort/') && url.includes('?')) {
          req.url = url.slice(0, url.indexOf('?'));
        }
        next();
      });
    },
  };
}

// dev 下也要发跨域隔离头：worker 里的 SharedArrayBuffer 只在页面处于跨域隔离
// 环境时可用，OCR 的多线程 wasm 才吃得起来。不加这俩头，crossOriginIsolated
// 永远是 false，worker 只能退回单线程。生产由 server.js 的安全头中间件负责。
function crossOriginIsolationInDev() {
  return {
    name: 'cross-origin-isolation-in-dev',
    apply: 'serve' as const,
    configureServer(server: ViteDevServer) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), stripOrtQueryInDev(), crossOriginIsolationInDev()],
  // OCR 的 ORT wasm 走 CDN 兜底时（本地 /ort/ 缺失）要拉与 node_modules 同版本的
  // dist，版本号构建时读出来注入 paddle.worker.ts 的 __ORT_VERSION__，
  // 免得 SDK 升级后 CDN 兜底还停在旧版本。
  define: {
    __ORT_VERSION__: JSON.stringify(
      (() => {
        try {
          return (
            JSON.parse(readFileSync(new URL('./node_modules/onnxruntime-web/package.json', import.meta.url), 'utf8'))
              .version as string
          );
        } catch {
          return '1.30.0'; // 读不到就与 package.json 的下限对齐
        }
      })(),
    ),
  },
  // paddleocr-js 只被 worker chunk 引入，插件必须进 worker 的子构建才生效
  worker: {
    format: 'es',
    plugins: () => [patchPaddleocrInWorkerBuild()],
  },
  // 构建产物落到 dist/，由 server.js 的 express.static(dist) 托管
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
  // public/ 是不参与打包的静态资源（OCR 模型、ONNX wasm、默认头像），
  // 构建时原样复制进 outDir；与 outDir(dist/) 不能重叠
  publicDir: 'public',
  optimizeDeps: {
    esbuildOptions: { plugins: [patchPaddleocrInPrebundle()] },
  },
  server: {
    // Windows 某些环境禁止 Vite 绑定 IPv6 回环地址 ::1，固定使用 IPv4 回环。
    host: '127.0.0.1',
    // 5173 在当前 Windows 环境的系统排除端口范围（5141–5240）内。
    port: 51888,
    // 本地开发时把服务端接口代理到 server.js
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/auth': 'http://127.0.0.1:3000',
      '/oss-upload': 'http://127.0.0.1:3000',
      '/img': 'http://127.0.0.1:3000', // 灯箱 OCR 的图片同源代理
    },
  },
});
