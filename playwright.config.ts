import { defineConfig, devices } from '@playwright/test';

const PREVIEW_URL = 'http://localhost:4173/gemini-Transcription-Master/';
const DEV_URL = 'http://localhost:5173/gemini-Transcription-Master/';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  // 解碼與多段並行在 CI 上可能較慢
  expect: { timeout: 15_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // GitHub 給公開專案的機器有 4 個核心
  workers: process.env.CI ? 4 : undefined,
  // 失敗的再跑一次，只為了錄下過程（每個測試都錄很慢）；重跑通過也算失敗，不能掩蓋時好時壞的測試
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: PREVIEW_URL,
    trace: process.env.CI ? 'on-first-retry' : 'retain-on-failure',
    // 假的 Gemini 靠攔截請求；service worker 只在 pwa.spec.ts 測
    serviceWorkers: 'block',
    // 系統沒設語系時（例如精簡的容器），Chromium 會把中文的下載檔名變成 download
    launchOptions: { env: { ...(process.env as Record<string, string>), LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } },
  },
  webServer: [
    // 測建置後的正式版本
    {
      command: 'npm run build && npx vite preview --port 4173 --strictPort',
      url: PREVIEW_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    // 開發伺服器：解碼比對測試直接在瀏覽器載入 TypeScript 模組
    {
      command: 'npx vite --port 5173 --strictPort',
      url: DEV_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
