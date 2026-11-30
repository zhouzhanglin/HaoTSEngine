import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadRemoteManifest,
  preloadRemoteTags,
  remoteBase,
  remoteEntriesByTags,
  remoteEntryOf,
  remoteManifestUrl,
  resolveAssetUrl,
  setRemoteBaseOverride,
  setRemoteManifest,
} from '../src/remote';
import { getThreePlatform, setThreePlatform, type ThreePlatform } from '../src/platform';
import { ThreeAudio } from '../src/audio';
import { ThreeAssets } from '../src/assets';

const originalPlatform = getThreePlatform();

function installPlatform(calls: string[], overrides: Partial<ThreePlatform> = {}): void {
  const platform: ThreePlatform = {
    createCanvas: () => ({}) as HTMLCanvasElement,
    loadImage: async (url: string) => {
      calls.push(`image:${url}`);
      return { src: url } as HTMLImageElement;
    },
    loadArrayBuffer: async (url: string) => {
      calls.push(`buffer:${url}`);
      return new ArrayBuffer(4);
    },
    loadText: async (url: string) => {
      calls.push(`text:${url}`);
      return '{}';
    },
    devicePixelRatio: () => 2,
    fontFamily: 'sans-serif',
    isSameOrigin: () => true,
    exists: async () => true,
    ...overrides,
  };
  setThreePlatform(platform);
}

const manifest = {
  version: 1,
  baseUrl: 'https://cdn.example.com/haots',
  entries: {
    'res://ui/Btn.png': { url: 'ui/Btn_11112222.png', kind: 'image' as const, tags: ['ui', 'common'] },
    'res://ui/Icon.png': { url: 'ui/Icon_33334444.png', kind: 'image' as const, tags: ['ui'] },
    'res://audio/bgm.wav': { url: 'audio/bgm_55556666.wav', kind: 'audio' as const, tags: ['audio'] },
    'res://atlas/ui.png': { url: 'atlas/ui_77778888.png', kind: 'atlas' as const, tags: ['ui', 'common'] },
  },
};

beforeEach(() => {
  (globalThis as { __HAOTS_ASSET_BASE__?: string }).__HAOTS_ASSET_BASE__ = '/assets';
  setRemoteBaseOverride('');
  setRemoteManifest(null);
});

afterEach(() => {
  setThreePlatform(originalPlatform);
  setRemoteBaseOverride('');
  setRemoteManifest(null);
});

describe('远程资源解析', () => {
  it('没有清单时全部走本地包（行为与引入远程前一致）', () => {
    expect(resolveAssetUrl('res://ui/Btn.png')).toBe('/assets/ui/Btn.png');
    expect(remoteEntryOf('res://ui/Btn.png')).toBeNull();
    expect(remoteBase()).toBe('/remote'); // 同源远程目录，仅作为占位
  });

  it('命中清单时拼成 CDN 地址（res:// 写法与相对写法都认）', () => {
    setRemoteManifest(manifest);
    expect(remoteEntryOf('res://ui/Btn.png')?.url).toBe('ui/Btn_11112222.png');
    expect(resolveAssetUrl('res://ui/Btn.png')).toBe('https://cdn.example.com/haots/ui/Btn_11112222.png');
    expect(resolveAssetUrl('ui/Btn.png')).toBe('https://cdn.example.com/haots/ui/Btn_11112222.png');
  });

  it('运行时覆盖的基址优先于清单 baseUrl', () => {
    setRemoteManifest(manifest);
    setRemoteBaseOverride('https://other.example.com/x/');
    expect(remoteBase()).toBe('https://other.example.com/x');
    expect(resolveAssetUrl('res://ui/Btn.png')).toBe('https://other.example.com/x/ui/Btn_11112222.png');

    // 清空覆盖 → 回退到清单
    setRemoteBaseOverride('');
    expect(remoteBase()).toBe('https://cdn.example.com/haots');
  });

  it('清单 baseUrl 为空时用同源 remote/ 目录', () => {
    setRemoteManifest({ version: 1, baseUrl: '', entries: manifest.entries });
    expect(remoteBase()).toBe('/remote');
    expect(resolveAssetUrl('res://ui/Btn.png')).toBe('/remote/ui/Btn_11112222.png');
    expect(resolveAssetUrl('res://ui/Missing.png')).toBe('/assets/ui/Missing.png');
  });

  it('绝对 URL / data: / blob: 原样返回', () => {
    setRemoteManifest(manifest);
    expect(resolveAssetUrl('https://a.example.com/x.png')).toBe('https://a.example.com/x.png');
    expect(resolveAssetUrl('//cdn.example.com/x.png')).toBe('//cdn.example.com/x.png');
    expect(resolveAssetUrl('data:image/png;base64,AAA')).toBe('data:image/png;base64,AAA');
    expect(resolveAssetUrl('blob:abc')).toBe('blob:abc');
  });

  it('自定义资产基址同样生效', () => {
    setRemoteManifest(null);
    expect(resolveAssetUrl('res://ui/Btn.png', '/static/hao')).toBe('/static/hao/ui/Btn.png');
  });

  it('清单的相对 key 会归一化成 res://', () => {
    setRemoteManifest({
      version: 1,
      baseUrl: 'https://cdn.example.com/haots',
      entries: { 'ui/Btn.png': { url: 'ui/Btn_11112222.png', kind: 'image', tags: [] } },
    });
    expect(remoteEntryOf('res://ui/Btn.png')).not.toBeNull();
  });

  it('按 tag 取并集并去重（同 url 只出现一次）', () => {
    setRemoteManifest(manifest);
    expect(remoteEntriesByTags(['ui']).map((entry) => entry.url)).toEqual([
      'ui/Btn_11112222.png',
      'ui/Icon_33334444.png',
      'atlas/ui_77778888.png',
    ]);
    expect(remoteEntriesByTags(['ui', 'audio']).length).toBe(4);
    expect(remoteEntriesByTags(['nope'])).toEqual([]);
    expect(remoteEntriesByTags([])).toEqual([]);
  });
});

describe('按 tag 预加载', () => {
  it('按 kind 走对应通道，并统计成功数量', async () => {
    const calls: string[] = [];
    installPlatform(calls);
    setRemoteManifest(manifest);

    const result = await preloadRemoteTags(['ui', 'audio']);
    expect(result).toEqual({ total: 4, loaded: 4, failed: 0 });
    expect(calls).toContain('image:https://cdn.example.com/haots/ui/Btn_11112222.png');
    expect(calls).toContain('image:https://cdn.example.com/haots/atlas/ui_77778888.png');
    expect(calls).toContain('buffer:https://cdn.example.com/haots/audio/bgm_55556666.wav');
    expect(calls.length).toBe(4);
  });

  it('单个下载失败只计入 failed，不影响其它资源', async () => {
    const calls: string[] = [];
    installPlatform(calls, {
      loadImage: async (url: string) => {
        calls.push(`image:${url}`);
        if (url.includes('Icon')) throw new Error('boom');
        return { src: url } as HTMLImageElement;
      },
    });
    setRemoteManifest(manifest);

    const result = await preloadRemoteTags(['ui']);
    expect(result).toEqual({ total: 3, loaded: 2, failed: 1 });
  });

  it('onProgress 先报总数，再按完成项递增（失败也算完成）', async () => {
    installPlatform([]);
    setRemoteManifest(manifest);

    const snapshots: Array<{ total: number; loaded: number; failed: number }> = [];
    const result = await preloadRemoteTags(['ui'], { onProgress: (p) => snapshots.push(p) });

    expect(result).toEqual({ total: 3, loaded: 3, failed: 0 });
    expect(snapshots[0]).toEqual({ total: 3, loaded: 0, failed: 0 });
    expect(snapshots.at(-1)).toEqual(result);
    expect(snapshots).toHaveLength(4);
  });

  it('未知 tag 视为空集合，不抛错', async () => {
    installPlatform([]);
    setRemoteManifest(manifest);
    await expect(preloadRemoteTags(['nothing'])).resolves.toEqual({ total: 0, loaded: 0, failed: 0 });
  });

  it('并发上限与条目数取小，不会超过条目数', async () => {
    let peak = 0;
    let active = 0;
    installPlatform([], {
      loadImage: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return {} as HTMLImageElement;
      },
    });
    setRemoteManifest(manifest);
    await preloadRemoteTags(['ui'], { concurrency: 2 });
    expect(peak).toBeLessThanOrEqual(2);
  });
});

describe('清单加载', () => {
  it('从 assetBase 读 remote.json，且只读一次', async () => {
    const calls: string[] = [];
    installPlatform(calls, {
      loadText: async (url: string) => {
        calls.push(`text:${url}`);
        return JSON.stringify(manifest);
      },
    });
    expect(remoteManifestUrl()).toBe('/assets/remote.json');

    const first = await loadRemoteManifest();
    const second = await loadRemoteManifest();
    expect(first?.entries['res://ui/Btn.png'].url).toBe('ui/Btn_11112222.png');
    expect(second).toBe(first);
    expect(calls.filter((call) => call.startsWith('text:'))).toHaveLength(1);
  });

  it('remote.json 缺失时静默降级为空表', async () => {
    installPlatform([], {
      loadText: async () => {
        throw new Error('404');
      },
    });
    await expect(loadRemoteManifest()).resolves.toBeNull();
    expect(resolveAssetUrl('res://ui/Btn.png')).toBe('/assets/ui/Btn.png');
  });
});

describe('音频 URL 也走资源清单', () => {
  it('play() 用清单里的带 hash 地址', async () => {
    const created: string[] = [];
    class FakeAudio {
      loop = false;
      volume = 1;
      playbackRate = 1;
      currentTime = 0;
      constructor(src: string) {
        created.push(src);
      }
      addEventListener(): void {}
      play(): Promise<void> {
        return Promise.resolve();
      }
      pause(): void {}
    }
    vi.stubGlobal('Audio', FakeAudio);

    setRemoteManifest({
      version: 1,
      baseUrl: 'https://cdn.example.com/haots',
      entries: {
        'res://audio/laser.wav': { url: 'audio/laser_412fbf77.wav', kind: 'audio', tags: ['audio'] },
      },
    });

    const audio = new ThreeAudio('/assets');
    await audio.play('res://audio/laser.wav');
    expect(created).toEqual(['https://cdn.example.com/haots/audio/laser_412fbf77.wav']);

    // 未命中清单 → 本地相对路径（行为与引入 hash 前一致）
    await audio.play('res://audio/other.wav');
    expect(created[1]).toBe('/assets/audio/other.wav');

    vi.unstubAllGlobals();
  });
});

describe('启动顺序无关：异步入口自行确保清单就绪', () => {
  it('ThreeAudio.play 在清单未加载时会先读清单，再解析 hash 地址', async () => {
    const created: string[] = [];
    class FakeAudio {
      loop = false;
      volume = 1;
      playbackRate = 1;
      currentTime = 0;
      constructor(src: string) {
        created.push(src);
      }
      addEventListener(): void {}
      play(): Promise<void> {
        return Promise.resolve();
      }
      pause(): void {}
    }
    vi.stubGlobal('Audio', FakeAudio);

    // beforeEach 已清空内存清单：这里让平台「磁盘上」有 remote.json
    installPlatform([], { loadText: async () => JSON.stringify(manifest) });

    const audio = new ThreeAudio('/assets');
    await audio.play('res://audio/bgm.wav');
    expect(created[0]).toBe('https://cdn.example.com/haots/audio/bgm_55556666.wav');
    vi.unstubAllGlobals();
  });

  it('ThreeAssets.loadAudio 同样返回清单里的地址', async () => {
    installPlatform([], { loadText: async () => JSON.stringify(manifest) });
    const assets = new ThreeAssets('/assets');
    const handle = await assets.loadAudio('res://ui/Btn.png');
    expect(handle.native).toBe('https://cdn.example.com/haots/ui/Btn_11112222.png');
  });
});
