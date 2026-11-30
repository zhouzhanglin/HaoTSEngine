/**
 * 给导出的 Unity 工程装一个默认可 Play 场景。
 *
 * 模板来自 `tools/unity-scene-template/`：
 *   - HaoTSGame.unity          HaoTSDriver + UIDocument 的最小场景（bundle 名用 __BUNDLE__ 占位）
 *   - HaoTSGame.unity.meta     固定 GUID（改名不影响引用）
 *   - HaoTSPanelSettings.asset 1080×1920 + Expand（场景里的 UIDocument 引用它）
 *
 * 同时写入 `ProjectSettings/EditorBuildSettings.asset` 的 m_Scenes，
 * 这样打开工程直接按 Play 就能跑，不需要先执行菜单。
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * @param {string} projectDir 导出的 Unity 工程根目录
 * @param {{ framework: string, bundleName: string, sceneName?: string }} options
 * @returns {Promise<string | null>} 场景相对路径；没有模板时返回 null
 */
export async function installDefaultUnityScene(projectDir, options) {
  const { framework, bundleName } = options;
  // 与框架 build:unity 的规则一致：场景名 = 游戏目录名（如 2048 → 2048.unity）
  const sceneName = (options.sceneName || 'HaoTSGame').replace(/[\\/]+/g, '-') || 'HaoTSGame';
  const templateDir = path.join(framework, 'tools/unity-scene-template');
  const sceneSource = path.join(templateDir, 'HaoTSGame.unity');
  if (!existsSync(sceneSource)) return null;

  const scenesDir = path.join(projectDir, 'Assets/HaoTS/Scenes');
  await mkdir(scenesDir, { recursive: true });

  const scene = (await readFile(sceneSource, 'utf8')).split('__BUNDLE__').join(bundleName);
  const sceneFile = path.join(scenesDir, `${sceneName}.unity`);
  await writeFile(sceneFile, scene, 'utf8');

  const meta = await readFile(path.join(templateDir, 'HaoTSGame.unity.meta'), 'utf8');
  await writeFile(`${sceneFile}.meta`, meta, 'utf8');
  const guid = meta.match(/guid:\s*([0-9a-f]{32})/i)?.[1];

  const panelDir = path.join(projectDir, 'Assets/HaoTS/UI Toolkit');
  await mkdir(panelDir, { recursive: true });
  for (const file of ['HaoTSPanelSettings.asset', 'HaoTSPanelSettings.asset.meta']) {
    const from = path.join(templateDir, file);
    if (existsSync(from)) await copyFile(from, path.join(panelDir, file));
  }

  if (guid) await addSceneToBuildSettings(projectDir, sceneName, guid);
  return `Assets/HaoTS/Scenes/${sceneName}.unity`;
}

async function addSceneToBuildSettings(projectDir, sceneName, guid) {
  const file = path.join(projectDir, 'ProjectSettings/EditorBuildSettings.asset');
  if (!existsSync(file)) return;

  const scenePath = `Assets/HaoTS/Scenes/${sceneName}.unity`;
  let text = await readFile(file, 'utf8');
  if (text.includes(scenePath)) return;

  if (/m_Scenes:\s*\[\]/.test(text)) {
    // 保留原有的前导缩进，只替换键与值
    const entry = `m_Scenes:\n  - enabled: 1\n    path: ${scenePath}\n    guid: ${guid}`;
    text = text.replace(/m_Scenes:\s*\[\]/, entry);
  } else if (/m_Scenes:\s*\n/.test(text)) {
    text = text.replace(
      /(m_Scenes:\s*\n)/,
      `$1  - enabled: 1\n    path: ${scenePath}\n    guid: ${guid}\n`,
    );
  } else {
    return;
  }
  await writeFile(file, text, 'utf8');
}
