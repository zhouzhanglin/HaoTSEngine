import type { AnimationClipEvent, ResolvedAnimationLayer } from '@haots/core';

/**
 * 动画层列表 → 一条字符串，经 Puerts 一次传给 C#。
 *
 * 为什么不用数组/对象参数：桥接契约只允许标量（见 `bridge.ts` 的原则），
 * 逐层调用 `SetAnimationLayer` 会让「切一次动作」变成 N 次跨语言调用；
 * UI 样式批量下发（`UISetStyles`）用的是同一套思路。
 *
 * 格式（层之间 U+001E，字段之间 U+001F）：
 * ```
 * clip ␟ weight ␟ loop(0|1) ␟ speed ␟ offset ␟ removing(0|1) ␟ events
 * ```
 * 其中 `events = name@time ␝ name@time`，`@` 与分隔符在写入前会被替换成 `_`。
 */
export const LAYER_SEPARATOR = '\u001e';
export const FIELD_SEPARATOR = '\u001f';
export const EVENT_SEPARATOR = '\u001d';

/** 每层固定 7 个字段，C# 侧按这个顺序解析 */
export const FIELDS_PER_LAYER = 7;

/** 去掉会破坏分隔语义的字符（片段名/事件名里出现它们属于用法错误，静默降级不报错） */
function sanitize(value: string, keepAt: boolean): string {
  let out = '';
  for (const char of value) {
    const reserved = char === LAYER_SEPARATOR || char === FIELD_SEPARATOR || char === EVENT_SEPARATOR;
    out += reserved || (!keepAt && char === '@') ? '_' : char;
  }
  return out;
}

/** 固定小数位，避免 `0.30000000000000004` 这类噪声进跨语言字符串 */
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(Math.round(value * 10000) / 10000);
}

function encodeEvents(events: readonly AnimationClipEvent[] | undefined): string {
  if (!events || events.length === 0) return '';
  return events
    .filter((event) => Number.isFinite(event.time) && event.time >= 0 && event.name.length > 0)
    .map((event) => `${sanitize(event.name, false)}@${formatNumber(event.time)}`)
    .join(EVENT_SEPARATOR);
}

/** `speedScale` 是组件级倍率（`Animation.speed`），乘到每一层上 */
export function encodeAnimationPayload(
  layers: readonly ResolvedAnimationLayer[],
  speedScale = 1,
): string {
  return layers
    .map((layer) =>
      [
        sanitize(layer.clip, true),
        formatNumber(layer.weight),
        layer.loop ? '1' : '0',
        formatNumber(layer.speed * speedScale),
        formatNumber(layer.offset),
        layer.removing ? '1' : '0',
        encodeEvents(layer.events),
      ].join(FIELD_SEPARATOR),
    )
    .join(LAYER_SEPARATOR);
}
