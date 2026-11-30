#!/usr/bin/env node
/**
 * 开发服务器启动器：在 games/ 下的多个示例之间切换。
 *
 *   npm run dev                 交互式选择（无 TTY 时只打印清单）
 *   npm run dev -- my-game      按名字直接启动
 *   npm run dev -- --list       只列清单
 *   npm run dev -- --all        同时启动全部（各自端口，互不冲突）
 *
 * 名字支持三种写法：目录名 `my-game`、前缀简写 `my`、包名 `@haots/example-my-game`。
 * 端口从各游戏的 `dev` 脚本里解析，不在这里硬编码。
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { reportStaleBundles } from './bundle-freshness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';

/** 扫描 games/：有 package.json 且有 dev 脚本的才算一个可启动项目 */
function loadGames() {
  const gamesDir = path.join(root, 'games');
  if (!existsSync(gamesDir)) return [];

  return readdirSync(gamesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const manifest = path.join(gamesDir, entry.name, 'package.json');
      if (!existsSync(manifest)) return null;

      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      const dev = pkg.scripts?.dev;
      if (!dev) return null;

      return {
        dir: entry.name,
        pkg: pkg.name,
        port: /--port\s+(\d+)/.exec(dev)?.[1] ?? null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

function matches(game, key) {
  const k = key.toLowerCase();
  const dir = game.dir.toLowerCase();
  const pkg = game.pkg.toLowerCase();
  // 前缀（my）、后缀（game）、全名（my-game）、简写包名（@haots/example-my-game）都认
  return (
    dir === k ||
    dir.startsWith(k) ||
    dir.endsWith(k) ||
    pkg === k ||
    pkg === `@haots/example-${k}` ||
    pkg.endsWith(`-${k}`)
  );
}

function pick(games, key) {
  const hits = games.filter((game) => matches(game, key));

  if (hits.length === 1) return hits[0];

  if (hits.length > 1) {
    console.error(`「${key}」匹配到多个项目：${hits.map((game) => game.dir).join(' / ')}`);
    console.error('请写得更具体一些。');
    process.exit(1);
  }

  console.error(`没有找到项目「${key}」。可选：${games.map((game) => game.dir).join(' / ')}`);
  process.exit(1);
}

function printList(games) {
  console.log('\n可用的示例：\n');
  games.forEach((game, index) => {
    const url = game.port ? `  http://localhost:${game.port}` : '';
    console.log(`  ${String(index + 1).padStart(2)}. ${game.dir.padEnd(14)}${game.pkg}${url}`);
  });
  console.log('\n  npm run dev -- <名字>     按名字启动，例：npm run dev -- my-game');
  console.log('  npm run dev -- --all      同时启动全部');
  console.log('  npm run dev -- --list     只列清单\n');
}

function spawnDev(game) {
  const url = game.port ? `  →  http://localhost:${game.port}` : '';
  console.log(`\n▶ ${game.dir}${url}\n`);

  return spawn('npm', ['run', 'dev', '-w', game.pkg], {
    cwd: root,
    stdio: 'inherit',
    shell: isWindows,
  });
}

const argv = process.argv.slice(2).filter((arg) => arg !== '--');
const games = loadGames();

if (games.length === 0) {
  console.error('games/ 下没有找到可启动的项目（需要 package.json 里有 dev 脚本）。');
  console.error('本仓库是框架仓库，示例游戏已移除：把游戏放进 games/<name>/ 后重试，');
  console.error('目录结构见 games/README.md。');
  process.exit(1);
}

if (argv.includes('--help') || argv.includes('-h')) {
  printList(games);
  process.exit(0);
}

if (argv.includes('--list')) {
  printList(games);
  process.exit(0);
}

// 启动前提醒：Web 有 HMR，改了 TS 立刻可见；Unity 跑的是打好的 .bytes，
// 不同步就会"Web 是新效果、Unity 还是旧的"。
await reportStaleBundles();

if (argv.includes('--all')) {
  const children = games.map((game) => spawnDev(game));

  const stop = () => {
    for (const child of children) {
      if (!child.killed) child.kill('SIGINT');
    }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  // 全部子进程退出后才算结束（Ctrl+C 走上面的路径）
  let alive = children.length;
  for (const child of children) {
    child.on('exit', () => {
      if (--alive <= 0) process.exit(0);
    });
  }
} else if (argv.length === 0) {
  // 没有参数：TTY 下给个菜单，非 TTY（CI / 管道）只打印清单，避免挂住
  if (!process.stdin.isTTY) {
    printList(games);
    process.exit(1);
  }

  printList(games);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`选择 1-${games.length}（回车默认 1）：`)).trim();
  rl.close();

  const index = answer === '' ? 0 : Number(answer) - 1;
  const game = games[index];
  if (!game) {
    console.error('无效的选择');
    process.exit(1);
  }

  const child = spawnDev(game);
  child.on('exit', (code) => process.exit(code ?? 0));
} else {
  const child = spawnDev(pick(games, argv[0]));
  child.on('exit', (code) => process.exit(code ?? 0));
}
