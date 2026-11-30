import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * 架构隔离规则：
 * 1. @haots/core 必须零引擎依赖（禁止 three / DOM 全局）
 * 2. 游戏代码（games/<name>/src/game.ts 等）只允许引用 @haots/core
 * 3. 后端引用只允许出现在各端的入口目录（src/web、src/unity）
 */
export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      // 工具产物（physics-baseline 会把 headless 运行器打包到这里）
      '.cache/**',
      '**/*.js',
      // 两个 Unity 工程（脚本由 Unity 自己编译，Puerts 包是第三方代码）
      'unity*-bridge/**',
      // 上游 puerts 源码（本地参考用，不参与本项目检查）
      'puerts-master/**',
      // Electron 客户端：独立 npm 工程（有自己的 tsconfig / 构建产物）
      'apps/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      'no-undef': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['three', 'three/*', '@haots/backend-*', '@haots/physics-rapier'],
              message: '@haots/core 必须保持零引擎依赖，只能包含纯 TS 抽象。',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'window', message: '@haots/core 不得依赖浏览器环境。' },
        { name: 'document', message: '@haots/core 不得依赖浏览器环境。' },
        { name: 'localStorage', message: '@haots/core 不得依赖浏览器环境。' },
        { name: 'navigator', message: '@haots/core 不得依赖浏览器环境。' },
      ],
    },
  },
  {
    files: ['tools/**/*.mjs', 'games/**/tools/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'writable',
        process: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        __dirname: 'readonly',
        globalThis: 'readonly',
      },
    },
    rules: {
      'no-undef': 'off',
    },
  },
  {
    files: ['games/**/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['three', 'three/*'],
              message:
                '游戏代码禁止直接引用 three。请通过 @haots/core 抽象接口开发，否则无法移植到 Unity。',
            },
            {
              group: ['@haots/backend-three', '@haots/backend-unity', '@haots/backend-weixin', '@haots/physics-rapier'],
              message: '游戏逻辑必须与后端解耦，后端只允许在 src/web、src/unity 或 src/weixin 入口中引用。',
            },
          ],
        },
      ],
      // 存档必须走 engine.storage（Web→localStorage / Unity→DBHelper），否则 Unity 里没有这些全局
      'no-restricted-globals': [
        'error',
        { name: 'localStorage', message: '请使用 engine.storage（IStorage），Unity 端没有 localStorage。' },
        { name: 'sessionStorage', message: '请使用 engine.storage（IStorage），Unity 端没有 sessionStorage。' },
        { name: 'indexedDB', message: '请使用 engine.storage（IStorage），Unity 端没有 IndexedDB。' },
      ],
    },
  },
  {
    files: ['games/*/src/web/**/*.ts', 'games/*/src/unity/**/*.ts', 'games/*/src/weixin/**/*.ts'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
);
