/**
 * 轻量参数解析（零依赖）：支持 `--key value`、`--key=value`、重复值与布尔开关。
 *
 * 与各脚本原有手写解析的差异：这里把「带值的开关」显式建模，避免
 * `--no-physics air-strike` 把位置参数当成值吃掉 —— 调用方仍可用
 * `flag()` 判断布尔开关，用 `all()` 读取重复值。
 */
export function parseArgs(argv) {
  const positional = [];
  const flags = new Set();
  const values = new Map();

  const add = (key, value) => {
    const list = values.get(key) ?? [];
    list.push(value);
    values.set(key, list);
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq >= 0) {
      add(arg.slice(2, eq), arg.slice(eq + 1));
      continue;
    }
    const name = arg.slice(2);
    const next = argv[i + 1];
    // 只有「下一个不是开关」时才当作值；布尔开关后面通常跟位置参数
    if (next !== undefined && !next.startsWith('--')) {
      add(name, next);
      i += 1;
    } else {
      flags.add(name);
    }
  }

  return {
    positional,
    flags,
    values,
    value(key, fallback = '') {
      const list = values.get(key);
      return list && list.length > 0 ? list[list.length - 1] : fallback;
    },
    all(key) {
      return values.get(key) ?? [];
    },
    has(key) {
      return flags.has(key) || values.has(key);
    },
    flag(key) {
      return flags.has(key);
    },
  };
}

/** 多值开关的别名（同一次调用里允许 `--x a --x b`） */
export function allValues(cli, key) {
  return cli.all(key);
}
