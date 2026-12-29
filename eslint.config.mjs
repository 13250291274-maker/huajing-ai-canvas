import globals from 'globals';

const CORE_RULES = {
  'no-undef': 'error',
  'no-unused-vars': ['error', {
    args: 'none',
    caughtErrors: 'none',
    ignoreRestSiblings: true,
    varsIgnorePattern: '^_'
  }],
  'no-redeclare': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-unreachable': 'error',
  'no-constant-condition': ['error', { checkLoops: false }],
  'no-func-assign': 'error',
  'no-import-assign': 'error',
  'no-class-assign': 'error',
  'no-const-assign': 'error',
  'no-duplicate-case': 'error',
  'no-obj-calls': 'error',
  'no-self-assign': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error'
};

const BROWSER_EXTENSION_GLOBALS = {
  ...globals.browser,
  chrome: 'readonly'
};

const UMD_SCRIPT_GLOBALS = {
  ...BROWSER_EXTENSION_GLOBALS,
  module: 'readonly',
  exports: 'readonly',
  require: 'readonly',
  global: 'readonly'
};

export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'dist-preview/**',
      'mobile/**',
      'integrations/**',
      'renderer/canvas/assets/**',
      // P1 后台去产物化之前，background.js 仍为上游 esbuild 打包产物；P1 还原源码后移除此排除项
      'renderer/canvas/background.js'
    ]
  },
  // 根目录 ESM 配置文件
  {
    files: ['eslint.config.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: globals.node
    },
    rules: CORE_RULES
  },
  // 主进程、脚本、冒烟测试、单元测试（CommonJS + Node）
  {
    files: [
      'src/**/*.js',
      'scripts/**/*.cjs',
      'tests/**/*.cjs',
      'smoke-core*.cjs'
    ],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'commonjs',
      globals: {
        ...globals.node
      }
    },
    rules: CORE_RULES
  },
  // Playwright 浏览器自动化测试脚本（内含 page.evaluate 浏览器上下文回调）
  {
    files: [
      'scripts/test-*.cjs',
      'scripts/gallery-layout-smoke.cjs'
    ],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
        ...globals.browser,
        chrome: 'readonly'
      }
    },
    rules: CORE_RULES
  },
  // src/site/chrome-shim.js 运行在站点 preload / 页面上下文
  {
    files: ['src/site/**/*.js', 'src/preload-*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
        ...globals.browser,
        chrome: 'readonly'
      }
    },
    rules: CORE_RULES
  },
  // 渲染层工作台与后台 ESM 模块
  {
    files: [
      'renderer/canvas/workbench/**/*.mjs',
      'renderer/canvas/background/**/*.{js,mjs}',
      'renderer/canvas/desktop-*.js',
      'renderer/canvas/desktopShared.js'
    ],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...BROWSER_EXTENSION_GLOBALS,
        ...globals.worker
      }
    },
    rules: CORE_RULES
  },
  // 渲染层传统外挂 / 策略 UMD 脚本
  {
    files: ['renderer/canvas/*.js'],
    ignores: [
      'renderer/canvas/background.js',
      'renderer/canvas/desktop-*.js',
      'renderer/canvas/desktopShared.js'
    ],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: UMD_SCRIPT_GLOBALS
    },
    rules: CORE_RULES
  }
];
