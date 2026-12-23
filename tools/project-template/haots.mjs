#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = path.dirname(fileURLToPath(import.meta.url));
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const record = readJson(path.join(project, 'project.json'));
const framework = process.env.HAOTS_FRAMEWORK ||
  readJson(path.join(project, '.haots/framework.json')).path;
const game = path.join(project, 'games', record.slug);
const [command, ...args] = process.argv.slice(2);
let script;
let options = [];
let cwd = project;
switch (command) {
  case 'assets':
    script = 'tools/asset-pipeline/pipeline.mjs';
    options = ['--assets', path.join(project, 'assets'), '--library', path.join(project, 'library'),
      '--web-public', path.join(game, 'public')];
    break;
  case 'dev':
    script = 'tools/preview-server.mjs';
    cwd = game;
    options = [process.env.PORT || '5188'];
    break;
  case 'edit:assets':
    script = 'tools/asset-editor/server.mjs';
    options = ['--assets', path.join(project, 'assets')];
    break;
  case 'build:web':
  case 'build:weixin':
  case 'build:native':
    script = 'tools/' + command.replace(':', '-') + '.mjs';
    options = ['--game-dir', game, '--framework', framework, '--out', path.join(project, 'dist', command.slice(6))];
    break;
  case 'typecheck':
    script = 'node_modules/typescript/bin/tsc';
    options = ['-p', path.join(project, 'tsconfig.json'), '--noEmit'];
    break;
  case 'test':
    script = 'node_modules/vitest/vitest.mjs';
    options = ['run', '--root', game, '--passWithNoTests'];
    cwd = game;
    break;
  default:
    throw new Error('Unknown HaoTS command: ' + command);
}
const child = spawn(process.execPath, [path.join(framework, script), ...options, ...args], {
  cwd, env: { ...process.env, HAOTS_FRAMEWORK: framework }, stdio: 'inherit',
});
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
