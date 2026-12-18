import { readFile } from 'node:fs/promises';
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
for (const [name, command] of Object.entries(pkg.scripts)) console.log(`npm run ${name}  →  ${command}`);
