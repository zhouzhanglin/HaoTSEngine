/**
 * 把 Resources/haots/hao2d/ 里的运行时数据转成 .hao2d（Unity batchmode）。
 *
 * 数据流：
 *   Hao2DEditor「导出运行时」（⌘E）→ assets/hao2d/<项目名>/
 *   → npm run assets        同步到 Web + 各工程 Resources/haots/hao2d/（json + png）
 *   → npm run hao2d:convert 起 Unity 跑 Hao2D.Editor.Hao2DBatchConvert.ImportBatch：
 *     转成 .hao2d + 删除中间 JSON（Resources 只留 .hao2d + 图集页 png）
 *
 * 转换器是 Unity 运行库自带的（与解码器同源），这里只负责按工程调度 batchmode；
 * 两个 Unity 工程**各自转换一次**（产物进各自的 Resources，互不同步）。
 *
 * 降级：编辑器开着（Temp/UnityLockfile）或本机没有对应版本的 Unity 时只警告不阻塞 ——
 * 手动路径是在编辑器里执行菜单 HaoTSGame/资产/Hao2D 转换运行时数据。
 *
 * 用法：
 *   npm run hao2d:convert                       # 全部工程
 *   node tools/hao2d-convert.mjs --project unity2022-bridge
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { root, resolveProjects } from './unity-projects.mjs';
import { EditorUnavailableError, isProjectLocked, runUnity } from './unity-batch.mjs';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const METHOD = 'Hao2D.Editor.Hao2DBatchConvert.ImportBatch';

/** 工程里是否真的有待转换数据：没有就不白起一次 Unity（batchmode 启动要几十秒） */
function hasSkeJson(project) {
  const hao2dDir = path.join(root, project, 'Assets/HaoTS/Resources/haots/hao2d');
  if (!existsSync(hao2dDir)) return false;
  const stack = [hao2dDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('_ske.json')) return true;
      if (entry.isDirectory()) stack.push(path.join(dir, entry.name));
    }
  }
  return false;
}

const projects = resolveProjects(argValue('--project', 'all'));
let converted = 0;
let skipped = 0;
let failed = 0;

for (const project of projects) {
  if (!hasSkeJson(project)) {
    console.log(`[hao2d] 跳过 ${project}：Resources/haots/hao2d/ 里没有 *_ske.json（assets/hao2d/ 为空或已转换过）`);
    skipped++;
    continue;
  }

  if (isProjectLocked(project)) {
    console.warn(
      `[hao2d] 跳过 ${project}：Unity 编辑器正开着。关掉后重跑；或在该编辑器里执行菜单` +
        ' HaoTSGame/资产/Hao2D 转换运行时数据。',
    );
    skipped++;
    continue;
  }

  let result;
  try {
    result = await runUnity({ project, method: METHOD, unity: argValue('--unity', undefined) });
  } catch (error) {
    if (error instanceof EditorUnavailableError) {
      console.warn(`[hao2d] 跳过 ${project}：${error.message.split('\n')[0]}`);
      skipped++;
      continue;
    }
    throw error;
  }

  // 只挑出转换报告（[Hao2D] 标题行与缩进的明细行），免得整份 Unity 日志刷屏
  const report = result.log
    .split('\n')
    .filter((line) => line.includes('[Hao2D]') || (line.startsWith('  ') && line.trim().length > 0))
    .join('\n')
    .trimEnd();
  console.log(report);
  console.log(`[hao2d] ${project} → 退出码 ${result.code}`);

  if (result.code === 0) converted++;
  else failed++;
}

console.log(`[hao2d] 完成：成功 ${converted}，跳过 ${skipped}，失败 ${failed}`);
if (failed > 0) process.exit(1);
