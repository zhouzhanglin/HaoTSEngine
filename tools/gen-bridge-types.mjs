/**
 * 从 C# 桥接源码生成 TypeScript 类型（`packages/backend-unity/src/bridge.generated.ts`）。
 *
 * 为什么需要：桥接方法的手写类型和 C# 实现是两份东西 —— 给 `PhysicsCreateBody` 加两个参数时，
 * 忘了同步 `bridge.ts` 就会在真机上炸成 `Argument count mismatch`，而且只有跑到那一步才暴露。
 * 现在改为从 C# 生成，`npm run gen:bridge -- --check` 在 CI 里守住漂移。
 *
 * 解析范围（有意保守）：
 * - 只看四个 partial 文件里的 `public` **实例**成员（static / lifecycle / 属性字段除外）；
 * - 支持 `void / bool / int / float / double / long / short / byte / string`、
 *   `Action` / `Action<T…>`、`T[]`；
 * - 其它类型（Unity 类型、自定义类）会被跳过并打印警告 —— 这类成员本来也不该暴露给 JS。
 *
 * 用法：
 *   npm run gen:bridge            # 生成/覆盖
 *   npm run gen:bridge -- --check # 只校验，过期时退出码 1
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { root } from './unity-projects.mjs';

/** 扫描目录：所有 partial 都算（Storage / Physics / Diagnostics 各有自己的文件） */
const SOURCE_DIR = 'unity6-bridge/Assets/HaoTS/Scripts';

const OUTPUT = 'packages/backend-unity/src/bridge.generated.ts';

/** Unity 生命周期 / 静态入口，不是给 JS 调的 */
const SKIP_NAMES = new Set([
  'Start',
  'Awake',
  'Update',
  'FixedUpdate',
  'LateUpdate',
  'OnDestroy',
  'OnEnable',
  'OnDisable',
  'OnGUI',
  'OnApplicationQuit',
]);

const TYPE_MAP = {
  void: 'void',
  bool: 'boolean',
  int: 'number',
  float: 'number',
  double: 'number',
  long: 'number',
  short: 'number',
  byte: 'number',
  string: 'string',
};

const warnings = [];

/** 去掉注释（字符串里的 // 极少出现，这里够用） */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** 从 `(` 开始找到配对的 `)`，返回 [内容, 结束下标] */
function readBalanced(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return [text.slice(start + 1, i), i];
    }
  }
  return [null, text.length];
}

/** 按顶层逗号切分（忽略泛型 <> 与嵌套括号里的逗号） */
function splitParams(raw) {
  const out = [];
  let depth = 0;
  let current = '';
  for (const ch of raw) {
    if (ch === '<' || ch === '(' || ch === '[') depth++;
    if (ch === '>' || ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) {
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current);
  return out.map((item) => item.trim()).filter(Boolean);
}

/** C# 类型 → TS 类型；返回 null 表示不支持（跳过整个成员） */
function mapType(csharpType, context) {
  const type = csharpType.trim();

  if (TYPE_MAP[type]) return TYPE_MAP[type];

  if (type.endsWith('[]')) {
    const inner = mapType(type.slice(0, -2), context);
    return inner ? `${inner}[]` : null;
  }

  const actionMatch = /^Action(?:<(.+)>)?$/.exec(type);
  if (actionMatch) {
    if (!actionMatch[1]) return '() => void';
    const args = splitParams(actionMatch[1]).map((item, index) => {
      const mapped = mapType(item, context);
      return mapped ? `a${index}: ${mapped}` : null;
    });
    if (args.some((item) => item === null)) return null;
    return `(${args.join(', ')}) => void`;
  }

  warnings.push(`跳过不支持的参数/返回类型 "${type}"（${context}）`);
  return null;
}

/** 解析一个参数列表 */
function parseParams(raw, memberName) {
  const params = [];
  for (const piece of splitParams(raw)) {
    // 去掉默认值
    const withoutDefault = piece.split('=')[0].trim();
    const match = /^([\w<>[\],.\s]+?)\s+(\w+)$/.exec(withoutDefault);
    if (!match) {
      warnings.push(`跳过无法解析的参数 "${piece}"（${memberName}）`);
      return null;
    }

    const mapped = mapType(match[1], `${memberName}.${match[2]}`);
    if (!mapped) return null;

    params.push(`${match[2]}: ${mapped}`);
  }
  return params;
}

function collectMembers(source, file, members) {
  const text = stripComments(source);

  // public 成员：`public <type> <Name>(` / `=>` / `{`
  const pattern =
    /public\s+(?!static\b|class\b|partial\b|enum\b|override\b|const\b|readonly\b)([\w<>[\],.\s]+?)\s+(\w+)\s*(\(|=>|\{)/g;

  let match;
  while ((match = pattern.exec(text)) !== null) {
    const [, returnType, name, kind] = match;
    if (SKIP_NAMES.has(name)) continue;

    const context = `${path.basename(file)}.${name}`;

    if (kind === '(') {
      const [rawParams] = readBalanced(text, match.index + match[0].length - 1);
      if (rawParams === null) continue;

      const returns = mapType(returnType, context);
      if (!returns) continue;

      const params = parseParams(rawParams, name);
      if (!params) continue;

      members.set(name, { kind: 'method', name, params, returns });
      continue;
    }

    // 属性：`public float X => ...` / `public int X { get; }`
    const mapped = mapType(returnType, context);
    if (!mapped) continue;

    members.set(name, { kind: 'prop', name, type: mapped });
  }
}

const members = new Map();
const files = (await readdir(path.join(root, SOURCE_DIR)))
  .filter((name) => name.endsWith('.cs'))
  .sort();

for (const name of files) {
  const source = await readFile(path.join(root, SOURCE_DIR, name), 'utf8');
  collectMembers(source, name, members);
}

const lines = [...members.values()]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((member) =>
    member.kind === 'method'
      ? `  ${member.name}(${member.params.join(', ')}): ${member.returns};`
      : `  ${member.name}: ${member.type};`,
  );

const content = `// 本文件由 tools/gen-bridge-types.mjs 从 C# 桥接源码生成，**不要手改**。
// 重新生成：npm run gen:bridge      校验是否过期：npm run gen:bridge -- --check
//
// 只包含 JS 真正会调用到的 C# 成员；手写的补充（例如仅 JS 侧使用的辅助方法）放在 bridge.ts。

/** C# \`HaoTSBridge\`（含 UI / 物理 / 诊断 partial）暴露给 JS 的成员 */
export interface GeneratedBridge {
${lines.join('\n')}
}
`;

const target = path.join(root, OUTPUT);
const checkOnly = process.argv.includes('--check');

let previous = null;
try {
  previous = await readFile(target, 'utf8');
} catch {
  /* 首次生成 */
}

const stale = previous !== content;

if (checkOnly) {
  if (stale) {
    console.error(`[gen:bridge] ${OUTPUT} 与 C# 源码不一致，请运行 npm run gen:bridge`);
    process.exit(1);
  }
  console.log(`[gen:bridge] 一致（${members.size} 个成员）`);
} else {
  await writeFile(target, content);
  console.log(`[gen:bridge] 已生成 ${OUTPUT}（${members.size} 个成员）`);
}

if (warnings.length > 0) {
  const unique = [...new Set(warnings)];
  console.warn(`[gen:bridge] ${unique.length} 条警告：`);
  for (const warning of unique.slice(0, 10)) console.warn('  - ' + warning);
}
