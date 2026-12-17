import { describe, expect, it } from 'vitest';
import {
  Button,
  Canvas,
  CanvasGroup,
  Image,
  NullUGUIRenderer,
  Slider,
  Text,
  UGUIRoot,
  UGUI_CONFIG_FORMAT,
  buildUGUIFromConfig,
  formatUGUIColor,
  loadUGUIPrefab,
  parseUGUIColor,
  serializeUGUI,
  type IAssetManager,
  type UGUIPrefabDoc,
} from '../src/index';

function createMockAssets(files: Record<string, string>): IAssetManager {
  return {
    async loadModel() {
      throw new Error('not implemented');
    },
    async loadTexture() {
      throw new Error('not implemented');
    },
    async loadAudio() {
      throw new Error('not implemented');
    },
    async exists(path: string) {
      return path in files;
    },
    async loadText(path: string) {
      if (!(path in files)) throw new Error(`Missing: ${path}`);
      return files[path];
    },
    async loadJson<T = unknown>(path: string) {
      if (!(path in files)) throw new Error(`Missing: ${path}`);
      return JSON.parse(files[path]) as T;
    },
  };
}

describe('UGUI prefab config', () => {
  it('parses and formats colors cleanly', () => {
    expect(parseUGUIColor('#ff8000')).toEqual({ r: 255, g: 128, b: 0, a: 1 });
    expect(parseUGUIColor('#10203080').a).toBeCloseTo(128 / 255, 3);
    expect(parseUGUIColor('rgba(10, 20, 30, 0.5)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(formatUGUIColor({ r: 255, g: 128, b: 0, a: 1 })).toBe('#ff8000');
  });

  it('builds hierarchy, components, refs, and supports key/path lookup', () => {
    const ugui = new UGUIRoot(new NullUGUIRenderer(), { viewport: { width: 1080, height: 1920 } });
    const doc: UGUIPrefabDoc = {
      format: UGUI_CONFIG_FORMAT,
      version: 1,
      designResolution: { width: 1080, height: 1920 },
      root: {
        name: 'MainMenu',
        components: [{ type: 'Canvas', sortOrder: 10 }, { type: 'GraphicRaycaster' }],
        children: [
          {
            name: 'Panel',
            rect: {
              anchorMin: { x: 0.5, y: 0.5 },
              anchorMax: { x: 0.5, y: 0.5 },
              sizeDelta: { x: 600, y: 400 },
            },
            components: [
              { type: 'Image', color: '#1b2434cc' },
              { type: 'CanvasGroup', alpha: 0.9 },
            ],
            children: [
              {
                name: 'Title',
                key: 'titleText',
                rect: { anchoredPosition: { x: 0, y: -120 }, sizeDelta: { x: 500, y: 80 } },
                components: [
                  {
                    type: 'Text',
                    text: '星际征途',
                    fontSize: 48,
                    color: '#ffffff',
                    fontWeight: 'bold',
                    outlineWidth: 2,
                  },
                ],
              },
              {
                name: 'BtnStart',
                key: 'startBtn',
                rect: { anchoredPosition: { x: 0, y: 80 }, sizeDelta: { x: 320, y: 96 } },
                components: [
                  { type: 'Image', sprite: 'res://ui/Btn_Blue.png', imageType: 'Sliced' },
                  { type: 'Button', interactable: true },
                ],
              },
              {
                name: 'VolumeSlider',
                components: [
                  {
                    type: 'Slider',
                    minValue: 0,
                    maxValue: 100,
                    value: 60,
                    fillRectRef: 'Panel/VolumeSlider/Fill',
                  },
                ],
                children: [
                  {
                    name: 'Fill',
                    components: [{ type: 'Image', color: '#3fb950' }],
                  },
                ],
              },
            ],
          },
        ],
      },
    };

    const instance = buildUGUIFromConfig(ugui, doc);
    expect(instance.root.name).toBe('MainMenu');
    expect(instance.root.getComponent(Canvas)?.sortOrder).toBe(10);

    const title = instance.requireComponent('titleText', Text);
    expect(title.text).toBe('星际征途');
    expect(title.fontSize).toBe(48);
    expect(title.outlineWidth).toBe(2);

    const btn = instance.requireComponent('Panel/BtnStart', Button);
    expect(btn.interactable).toBe(true);
    expect(instance.requireComponent('startBtn', Image).sprite).toBe('res://ui/Btn_Blue.png');

    const group = instance.requireComponent('Panel', CanvasGroup);
    expect(group.alpha).toBeCloseTo(0.9, 5);

    const slider = instance.requireComponent('VolumeSlider', Slider);
    expect(slider.value).toBe(60);
    expect(slider.fillRect?.name).toBe('Fill');

    const serialized = serializeUGUI(instance.root);
    expect(serialized.format).toBe(UGUI_CONFIG_FORMAT);
    expect(serialized.root.name).toBe('MainMenu');
    expect(serialized.root.children?.[0].children?.[0].name).toBe('Title');

    instance.dispose();
    expect(ugui.objectCount).toBe(0);
  });

  it('loads prefab preferentially from res:// config and falls back when missing', async () => {
    const ugui = new UGUIRoot(new NullUGUIRenderer());
    const doc: UGUIPrefabDoc = {
      format: UGUI_CONFIG_FORMAT,
      version: 1,
      root: {
        name: 'Hud',
        components: [{ type: 'Canvas' }],
        children: [
          {
            name: 'Score',
            key: 'score',
            components: [{ type: 'Text', text: '100' }],
          },
        ],
      },
    };
    const assets = createMockAssets({
      'res://ui/hud.ugui.json': JSON.stringify(doc),
    });

    const loaded = await loadUGUIPrefab(ugui, assets, 'res://ui/hud.ugui.json');
    expect(loaded.requireComponent('score', Text).text).toBe('100');

    const fallbackLoaded = await ugui.loadPrefab(assets, 'res://ui/missing.ugui.json', {
      fallback: () => ({
        format: UGUI_CONFIG_FORMAT,
        version: 1,
        root: {
          name: 'FallbackHud',
          components: [{ type: 'Canvas' }],
        },
      }),
    });
    expect(fallbackLoaded.root.name).toBe('FallbackHud');
  });
});
