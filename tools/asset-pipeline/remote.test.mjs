/**
 * 远程资源纯函数单测（`npm run test:tools`）。
 *
 * 只测无 IO 的契约：目录展开/校验、递归判定、tag 并集、内容 hash 命名、清单构建与自检。
 * 真正的导出行为由 `npm run assets` 覆盖（会跑一遍管线并自检 remote.json 一致性）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRemoteDirs,
  buildRemoteManifest,
  checkRemoteConsistency,
  hashedName,
  isRemoteSource,
  kindOf,
  normalizeTags,
  remoteBaseUrl,
  remoteTagsOf,
  serializeRemoteManifest,
} from './remote.mjs';

test('buildRemoteDirs：展开目录、去空白、合并重复、跳过非法条目', () => {
  const { dirs, warnings } = buildRemoteDirs({
    remote: {
      dirs: [
        { dir: '/ui/', tags: ['ui', ' ui ', 'common'] },
        { dir: 'ui', tags: ['dup'] },
        { dir: '' },
        { dir: '../etc' },
        'audio/bgm',
        { dir: 'audio/bgm', tags: 'audio, bgm, audio' },
      ],
    },
  });

  assert.deepEqual(dirs, [
    { dir: 'ui', tags: ['ui', 'common'] },
    { dir: 'audio/bgm' },
  ]);
  assert.equal(warnings.length, 4);
});

test('buildRemoteDirs：非数组的 dirs 只报警告，不抛错', () => {
  const { dirs, warnings } = buildRemoteDirs({ remote: { dirs: 'ui' } });
  assert.deepEqual(dirs, []);
  assert.equal(warnings.length, 1);
});

test('isRemoteSource：递归生效，且要求目录边界', () => {
  const dirs = [{ dir: 'ui', tags: ['ui'] }, { dir: 'audio/bgm' }];
  assert.equal(isRemoteSource(dirs, 'ui/a.png'), true);
  assert.equal(isRemoteSource(dirs, 'ui/icons/a.png'), true);
  assert.equal(isRemoteSource(dirs, 'uikit/a.png'), false); // 不是 ui 的边界
  assert.equal(isRemoteSource(dirs, 'audio/bgm/theme.wav'), true);
  assert.equal(isRemoteSource(dirs, 'audio/sfx/a.wav'), false);
  assert.equal(isRemoteSource(dirs, 'ui'), true); // 目录自身
});

test('remoteTagsOf：命中链上的 tag 取并集（子目录叠加父目录）', () => {
  const dirs = [
    { dir: 'ui', tags: ['ui', 'common'] },
    { dir: 'ui/icons', tags: ['icons', 'common'] },
  ];
  assert.deepEqual(remoteTagsOf(dirs, 'ui/a.png'), ['ui', 'common']);
  assert.deepEqual(remoteTagsOf(dirs, 'ui/icons/a.png'), ['ui', 'common', 'icons']);
  assert.deepEqual(remoteTagsOf(dirs, 'other/a.png'), []);
});

test('hashedName：下划线分隔、8 位 sha1、保留目录与扩展名', () => {
  const bytes = Buffer.from('hello');
  const name = hashedName('ui/Btn_Blue.png', bytes);
  assert.match(name, /^ui\/Btn_Blue_[0-9a-f]{8}\.png$/);
  // 同样内容 → 同样文件名（便于 CDN 复用缓存）
  assert.equal(name, hashedName('ui/Btn_Blue.png', Buffer.from('hello')));
  // 内容变 → 文件名变
  assert.notEqual(name, hashedName('ui/Btn_Blue.png', Buffer.from('hello2')));
  // 无扩展名
  assert.match(hashedName('LICENSE', bytes), /^LICENSE_[0-9a-f]{8}$/);
});

test('kindOf：按扩展名归类，未知落 binary', () => {
  assert.equal(kindOf('a/b.png'), 'image');
  assert.equal(kindOf('a/b.WAV'), 'audio');
  assert.equal(kindOf('m.glb'), 'model');
  assert.equal(kindOf('a/atlas.json'), 'text');
  assert.equal(kindOf('a/blob.bin'), 'binary');
});

test('buildRemoteManifest：按 res 排序、保留空 baseUrl、序列化稳定', () => {
  const manifest = buildRemoteManifest({
    baseUrl: 'https://cdn.example.com/haots',
    entries: [
      { res: 'res://ui/b.png', url: 'ui/b_22222222.png', kind: 'image', tags: ['ui'] },
      { res: 'res://atlas/ui.png', url: 'atlas/ui_11111111.png', kind: 'atlas', tags: ['ui', 'common'] },
    ],
  });
  assert.deepEqual(Object.keys(manifest.entries), ['res://atlas/ui.png', 'res://ui/b.png']);
  assert.deepEqual(manifest.entries['res://ui/b.png'], {
    url: 'ui/b_22222222.png',
    kind: 'image',
    tags: ['ui'],
  });
  assert.equal(manifest.baseUrl, 'https://cdn.example.com/haots');

  const text = serializeRemoteManifest(manifest);
  assert.ok(text.endsWith('\n'));
  assert.deepEqual(JSON.parse(text), manifest);

  const empty = buildRemoteManifest({ entries: [] });
  assert.equal(empty.baseUrl, '');
  assert.deepEqual(empty.entries, {});
});

test('remoteBaseUrl：只认字符串，去空白', () => {
  assert.equal(remoteBaseUrl({ remote: { baseUrl: ' https://cdn/x ' } }), 'https://cdn/x');
  assert.equal(remoteBaseUrl({}), '');
  assert.equal(remoteBaseUrl({ remote: { baseUrl: 42 } }), '');
});

test('normalizeTags：逗号分隔、去重、去空白', () => {
  assert.deepEqual(normalizeTags(' ui, common ,ui,'), ['ui', 'common']);
  assert.deepEqual(normalizeTags(['a', '', ' a ', 'b']), ['a', 'b']);
  assert.deepEqual(normalizeTags(undefined), []);
});

test('checkRemoteConsistency：缺文件 / 多余文件 / 重复 url 都要报', () => {
  const entries = [
    { res: 'res://ui/a.png', url: 'ui/a_11111111.png' },
    { res: 'res://ui/b.png', url: 'ui/b_22222222.png' },
  ];
  assert.deepEqual(checkRemoteConsistency(entries, ['ui/a_11111111.png', 'ui/b_22222222.png']), []);

  const missing = checkRemoteConsistency(entries, ['ui/a_11111111.png']);
  assert.equal(missing.length, 1);
  assert.match(missing[0], /没有对应文件/);

  const extra = checkRemoteConsistency(entries, [
    'ui/a_11111111.png',
    'ui/b_22222222.png',
    'ui/old_33333333.png',
  ]);
  assert.equal(extra.length, 1);
  assert.match(extra[0], /清单未登记/);

  const dup = checkRemoteConsistency(
    [entries[0], { res: 'res://ui/c.png', url: entries[0].url }],
    [entries[0].url],
  );
  assert.ok(dup.some((message) => message.includes('url 重复')));
});
