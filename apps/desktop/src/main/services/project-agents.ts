import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const read = (file: string) => readFile(file, 'utf8').catch(() => '');

function render(template: string, name: string, slug: string): string {
  return template.replaceAll('__NAME__', name).replaceAll('__SLUG__', slug);
}

/** Rebuild the Studio-owned entry on every project refresh, retaining project-specific rules. */
export async function regenerateProjectAgents(project: string, framework: string, name: string, slug: string): Promise<void> {
  const templateDir = path.join(framework, 'tools/project-template');
  const template = render(await readFile(path.join(templateDir, 'AGENTS.md'), 'utf8'), name, slug);
  const agentsFile = path.join(project, 'AGENTS.md');
  const stateFile = path.join(project, '.haots', 'agents-generated.sha256');
  const previous = await read(agentsFile);
  const previousHash = (await read(stateFile)).trim();
  let stock = !previous || digest(previous) === previousHash || previous.trim() === template.trim();

  // Recognize generated entries even after cloning without the local checksum.
  const withoutRules = previous.replace(/\n## 项目补充规则\s*\n\n(?:- \[项目规则\]\(docs\/PROJECT-RULES(?:-legacy-[\w-]+)?\.md\)\n?)+$/, '');
  const withoutLegacyLink = withoutRules.replace(/\n## 原项目约定\s*\n\n原有项目规则保存在 \[历史约定\]\(docs\/PROJECT-RULES-legacy-[^\n)]+\.md\)，请保留仍适用的项目规则并整理到本文件。\s*$/, '');
  if (withoutLegacyLink.trim() === template.trim()) stock = true;
  for (const version of [16, 19, 20, 21]) {
    const baseline = await read(path.join(templateDir, 'migrations', `AGENTS-v${version}.md`));
    if (baseline && withoutLegacyLink.trim() === render(baseline, name, slug).trim()) stock = true;
  }

  const docs = path.join(project, 'docs');
  if (!stock) {
    await mkdir(docs, { recursive: true });
    const rules = path.join(docs, 'PROJECT-RULES.md');
    let destination = rules;
    const exists = await readFile(rules).then(() => true).catch(() => false);
    if (exists) destination = path.join(docs, 'PROJECT-RULES-legacy-' + randomUUID() + '.md');
    await writeFile(destination, previous);
  }

  const ruleFiles = (await readdir(docs).catch(() => []))
    .filter(file => file === 'PROJECT-RULES.md' || /^PROJECT-RULES-legacy-[\w-]+\.md$/.test(file))
    .sort();
  const generated = template.trimEnd() + '\n' + (ruleFiles.length ? [
    '', '## 项目补充规则', '',
    ...ruleFiles.map(file => '- [项目规则](docs/' + file + ')'),
    '',
  ].join('\n') : '');

  await mkdir(path.dirname(stateFile), { recursive: true });
  if (previous !== generated) await writeFile(agentsFile, generated, 'utf8');
  if (previousHash !== digest(generated)) await writeFile(stateFile, digest(generated) + '\n');
}
