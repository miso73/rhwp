import { defineConfig } from 'vite';
import { resolve, extname, join } from 'path';
import { readFileSync, readFile, stat } from 'fs';
import { VitePWA } from 'vite-plugin-pwa';

const configDir = import.meta.dirname;
const pkg = JSON.parse(readFileSync(resolve(configDir, 'package.json'), 'utf-8'));
const subsecondWasmDir = resolve(
  configDir,
  '..',
  'target',
  'rhwp-subsecond-vite',
);
const useSubsecondWasm = process.env.RHWP_SUBSECOND === '1';
/**
 * hwpctrl 플러그인 포함 여부.
 *
 * `RHWP_WITHOUT_HWPCTRL=1` 로 빌드하면 studio 는 `npm/hwpctrl-ocx` 에 **빌드 시점에도** 묶이지
 * 않는다 — `main.ts` 의 동적 import 가 상수 분기 안에 있어 통째로 tree-shake 되고, 산출물에
 * `studio-plugin` 청크 자체가 남지 않는다. studio 만 떼어 배포할 때 쓴다.
 */
const withHwpctrl = process.env.RHWP_WITHOUT_HWPCTRL !== '1';
/**
 * AI 도우미 포함 여부. `RHWP_WITHOUT_AI=1` 이면 `main.ts` 의 동적 import 분기가 tree-shake 되어
 * AI 청크와 제공자 SDK 가 산출물에 남지 않는다.
 */
const withAi = process.env.RHWP_WITHOUT_AI !== '1';
const desktopPublicDir = process.env.RHWP_DESKTOP_PUBLIC_DIR;

/** 오프라인에 꼭 필요한 편집 엔진 WASM(빌드 결과 기준 경로). */
const ENGINE_WASM_GLOB = 'assets/rhwp_bg-*.wasm';

function requireEngineWasm<T extends { url: string }>(manifest: T[]): { manifest: T[]; warnings: string[] } {
  if (!manifest.some(({ url }) => /^assets\/rhwp_bg-[^/]+\.wasm$/.test(url))) {
    throw new Error(`오프라인 저장 목록에 편집 엔진(${ENGINE_WASM_GLOB})이 없습니다.`);
  }
  return { manifest, warnings: [] };
}

export default defineConfig({
  publicDir: desktopPublicDir,
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // 셀프 호스팅 빌드에서 외부(CDN) 웹폰트 로드를 빌드 시점에 끈다.
    // 확장 storage 설정(disableExternalWebFonts)이 있으면 그 값이 우선한다.
    __RHWP_DISABLE_EXTERNAL_WEBFONTS__: JSON.stringify(
      desktopPublicDir !== undefined || process.env.RHWP_DISABLE_EXTERNAL_WEBFONTS === '1',
    ),
    __RHWP_HWPCTRL__: JSON.stringify(withHwpctrl),
    __RHWP_AI__: JSON.stringify(withAi),
  },
  resolve: {
    alias: {
      '@': resolve(configDir, 'src'),
      '@wasm/rhwp.js': useSubsecondWasm
        ? resolve(subsecondWasmDir, 'rhwp-subsecond.js')
        : resolve(configDir, '..', 'pkg', 'rhwp.js'),
      '@wasm': resolve(configDir, '..', 'pkg'),
      // 플러그인 패키지 — 동적 import 로만 들어오므로 별도 청크가 된다.
      // 올리지 않으면 코드도 로드되지 않는다(플러그인 없는 studio 의 초기 비용 0).
      '@rhwp/hwpctrl/studio-plugin': resolve(configDir, '..', 'npm', 'hwpctrl-ocx', 'src', 'studio-plugin.mjs'),
    },
  },
  // AI SDK 는 질문할 때 동적 import 로만 들어온다. 개발 서버가 그때 처음 발견하면 의존성을
  // 다시 최적화하며 페이지를 새로 고쳐 진행 중인 대화와 열린 문서를 잃는다 — 시작할 때 미리 묶는다.
  optimizeDeps: withAi
    ? { include: ['@anthropic-ai/sdk', '@anthropic-ai/sdk/lib/transform-json-schema'] }
    : {},
  server: {
    host: '127.0.0.1',
    port: 7700,
    proxy: useSubsecondWasm ? {
      '/_dioxus': {
        target: 'http://127.0.0.1:7711',
        ws: true,
      },
      '/wasm': {
        target: 'http://127.0.0.1:7711',
      },
    } : undefined,
    fs: {
      // [Task #741 후속] 외부 file path 그림 영역 영역 samples/ dir 영역 영역 fetch 가능 영역.
      allow: [
        configDir,
        resolve(configDir, '..', 'pkg'),
        resolve(configDir, '..', 'rhwp-shared'),
        subsecondWasmDir,
        resolve(configDir, '..', 'samples'),
        resolve(configDir, '..', 'npm', 'editor'),
      ],
    },
    watch: {
      ignored: ['**/librhwp-subsecond-patch-*.wasm'],
    },
  },
  build: {
    // 현재 약 2.2 MB인 Studio 진입 청크는 허용하되 추가 증가는 계속 알린다.
    chunkSizeWarningLimit: 2500,
    rolldownOptions: {
      checks: { bundlerTimings: false },
      onwarn(warning, defaultHandler) {
        const message = warning.message.replaceAll('\\', '/');
        // CanvasKit의 Node 전용 분기에 있는 fs/path 참조만 경고에서 제외한다.
        if (
          message.includes('/canvaskit-wasm/') &&
          /Module "(fs|path)" has been externalized for browser compatibility/.test(message)
        ) return;
        defaultHandler(warning);
      },
    },
  },
  plugins: [
    {
      name: 'ignore-subsecond-patch-artifacts',
      handleHotUpdate(context) {
        if (/librhwp-subsecond-patch-\d+\.wasm$/.test(context.file)) {
          return [];
        }
      },
    },
    // [Task #741 후속] dev 서버 영역 영역 /samples/* 경로 영역 영역 parent samples/ dir 영역
    // 영역 정적 serve 영역 — wasm-bridge.ts 영역 영역 외부 image fetch 영역 영역 영역.
    {
      name: 'serve-samples-dir',
      configureServer(server) {
        const samplesDir = resolve(configDir, '..', 'samples');
        server.middlewares.use('/samples', (req, res, next) => {
          if (!req.url) return next();
          // URL decode + sanitize (path traversal 차단)
          const reqPath = decodeURIComponent(req.url.split('?')[0]);
          const relPath = reqPath.replace(/^\/+/, '');
          if (relPath.includes('..')) { res.statusCode = 403; return res.end(); }
          const full = join(samplesDir, relPath);
          if (!full.startsWith(samplesDir)) { res.statusCode = 403; return res.end(); }
          readFile(full, (err: NodeJS.ErrnoException | null, data: Buffer) => {
            // Repository samples take precedence; Vite serves existing public-only fixtures.
            if (err?.code === 'ENOENT') {
              stat(join(configDir, 'public', 'samples', relPath), (publicError, entry) => {
                if (!publicError && entry.isFile()) return next();
                res.statusCode = 404;
                res.end();
              });
              return;
            }
            if (err) { res.statusCode = 404; return res.end(); }
            const ext = extname(full).toLowerCase();
            const mime: Record<string, string> = {
              '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
              '.png': 'image/png', '.bmp': 'image/bmp', '.webp': 'image/webp',
            };
            res.setHeader('Content-Type', mime[ext] ?? 'application/octet-stream');
            // [Task #741 후속] OS 영역 절대 경로 영역 영역 response header 영역 노출 — JS
            // 영역 영역 dialog 영역 영역 한컴 viewer 정합 (D:\\... 영역 영역 영역 의 영역 영역) 영역.
            res.setHeader('X-File-Path', encodeURI(full));
            res.setHeader('Access-Control-Expose-Headers', 'X-File-Path');
            res.end(data);
          });
        });
      },
    },
    desktopPublicDir ? null : VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico', 'icons/*.png'],
      manifest: {
        name: 'rhwp-studio',
        short_name: 'rhwp',
        description: 'HWP/HWPX/HML 뷰어·에디터 — 알(R), 모두의 한글',
        lang: 'ko',
        theme_color: '#2b6cb0',
        background_color: '#ffffff',
        display: 'standalone',
        start_url: './',
        scope: './',
        file_handlers: [
          {
            action: '/rhwp/',
            accept: {
              'application/x-hwp': ['.hwp'],
              'application/hwp+zip': ['.hwpx'],
              'application/xml': ['.hml'],
              'text/xml': ['.hml'],
            },
          },
        ],
        icons: [
          { src: 'icons/icon-128.png', sizes: '128x128', type: 'image/png' },
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-256.png', sizes: '256x256', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        // [수정판 fix50] 편집 엔진 WASM 도 앱 파일과 함께 미리 저장한다. 예전에는 두 번째로 열 때부터,
        // 그것도 30일 기한으로만 저장되어 한 번만 열었거나 한 달이 지나면 오프라인에서 열리지 않았다.
        // 새 수정판으로 바뀔 때도 새 WASM 까지 다 받은 뒤에야 넘겨받으므로 앱과 엔진의 판이 어긋나지 않는다.
        // 이름에 해시가 붙은 것만 고른다 — public/ 의 rhwp_bg.wasm 은 같은 파일의 사본이라 넣지 않는다.
        globPatterns: ['**/*.{js,css,html,png,svg,ico,woff,woff2,ttf,otf}', ENGINE_WASM_GLOB],
        maximumFileSizeToCacheInBytes: 64 * 1024 * 1024,
        // 크기 제한을 넘은 파일은 경고만 남기고 목록에서 빠진다. 엔진이 빠진 채 배포되지 않게 빌드를 멈춘다.
        manifestTransforms: [requireEngineWasm],
        runtimeCaching: [
          {
            // [#9804 후속] 눈누(projectnoonnu) 등 jsDelivr CDN 글꼴 — 함초롬바탕·함초롬돋움 등.
            // 다른 도메인이라 precache 되지 않아 오프라인에서 고딕으로 바뀌었다. 한 번 받은 글꼴을 저장한다.
            urlPattern: ({ url }) =>
              url.hostname === 'cdn.jsdelivr.net' && /\.(woff2?|ttf|otf)$/i.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'cdn-font-cache',
              cacheableResponse: { statuses: [0, 200] },
              // 주소에 판 번호가 있어 내용이 바뀌지 않는다. 기한을 두면 오프라인에서 갑자기 고딕으로 바뀐다.
              expiration: { maxEntries: 200 },
            },
          },
          {
            // 엔진 말고 골라 쓸 때만 받는 WASM(CanvasKit). 이름에 해시가 있어 기한이 필요 없다.
            // 예전 'wasm-cache' 는 엔진이 판마다 쌓여 있어 이름을 바꾸고 앱이 지운다(offline-ready.ts).
            urlPattern: /\.wasm$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'optional-wasm-cache',
              expiration: { maxEntries: 2 },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
});
