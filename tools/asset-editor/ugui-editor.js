/**
 * HaoTS UGUI 可视化预览与属性编辑器（嵌入在 tools/asset-editor/index.html 中，零依赖）
 *
 * 当用户在桌面端「资源编辑」里选中 .ugui.json（或含 format: "haots-ugui" 的 JSON）时：
 * - 中间区域：层级树 + 按真实 RectTransform 规则渲染的交互式 UI 预览画布（支持点击选中、拖拽移动、角点缩放）
 * - 最右侧区域：选中节点的 RectTransform 与组件属性检查器（实时编辑并保存回源文件）
 */
(() => {
  'use strict';

  const ALIGNMENTS = [
    'UpperLeft', 'UpperCenter', 'UpperRight',
    'MiddleLeft', 'MiddleCenter', 'MiddleRight',
    'LowerLeft', 'LowerCenter', 'LowerRight',
  ];

  const ADDABLE_COMPONENTS = [
    'Image', 'Text', 'Button', 'RawImage', 'CanvasGroup',
    'Slider', 'Toggle', 'InputField', 'ScrollRect',
    'HorizontalLayoutGroup', 'VerticalLayoutGroup', 'GridLayoutGroup',
    'LayoutElement', 'ContentSizeFitter', 'RectMask2D', 'Mask',
    'Shadow', 'Outline', 'Canvas', 'CanvasScaler', 'GraphicRaycaster',
  ];

  const RT_H_MODES = [
    { id: 'left', label: 'left', min: 0, max: 0, pivot: 0 },
    { id: 'center', label: 'center', min: 0.5, max: 0.5, pivot: 0.5 },
    { id: 'right', label: 'right', min: 1, max: 1, pivot: 1 },
    { id: 'stretch', label: 'stretch', min: 0, max: 1, pivot: 0.5 },
  ];
  const RT_V_MODES = [
    { id: 'top', label: 'top', min: 0, max: 0, pivot: 0 },
    { id: 'middle', label: 'middle', min: 0.5, max: 0.5, pivot: 0.5 },
    { id: 'bottom', label: 'bottom', min: 1, max: 1, pivot: 1 },
    { id: 'stretch', label: 'stretch', min: 0, max: 1, pivot: 0.5 },
  ];

  function detectAxisMode(min, max, modes) {
    const eq = (a, b) => Math.abs(a - b) < 0.001;
    for (const m of modes) {
      if (eq(min, m.min) && eq(max, m.max)) return m.id;
    }
    return 'custom';
  }

  /** 生成 Unity 风格的 Anchor Preset SVG 小图标 */
  function renderAnchorIconSvg(hMode, vMode) {
    const posOf = (mode) => (mode === 'left' || mode === 'top' ? 11 : mode === 'right' || mode === 'bottom' ? 27 : 19);
    const isHStretch = hMode === 'stretch';
    const isVStretch = vMode === 'stretch';
    const x1 = isHStretch ? 8 : posOf(hMode);
    const x2 = isHStretch ? 30 : posOf(hMode);
    const y1 = isVStretch ? 8 : posOf(vMode);
    const y2 = isVStretch ? 30 : posOf(vMode);

    let inner = '<rect x="6" y="6" width="26" height="26" fill="none" stroke="#6e7681" stroke-width="1"/>';
    // 黄色锚点小角标
    const pins = isHStretch && isVStretch
      ? [[6, 6], [32, 6], [6, 32], [32, 32]]
      : isHStretch
        ? [[6, y1], [32, y1]]
        : isVStretch
          ? [[x1, 6], [x1, 32]]
          : [[x1, y1]];
    for (const [px, py] of pins) {
      inner += `<rect x="${px - 1.5}" y="${py - 1.5}" width="3" height="3" fill="#f2cc60"/>`;
    }
    // 蓝色拉伸箭头或红色定位十字
    if (isHStretch || isVStretch) {
      inner += '<rect x="12" y="12" width="14" height="14" fill="none" stroke="#8b949e" stroke-width="1"/>';
      if (isHStretch) inner += '<line x1="13" y1="19" x2="25" y2="19" stroke="#58a6ff" stroke-width="1.8"/><polygon points="12,19 15,17 15,21" fill="#58a6ff"/><polygon points="26,19 23,17 23,21" fill="#58a6ff"/>';
      if (isVStretch) inner += '<line x1="19" y1="13" x2="19" y2="25" stroke="#58a6ff" stroke-width="1.8"/><polygon points="19,12 17,15 21,15" fill="#58a6ff"/><polygon points="19,26 17,23 21,23" fill="#58a6ff"/>';
    } else if (hMode !== 'custom' && vMode !== 'custom') {
      inner += `<line x1="${x1 - 5}" y1="${y1}" x2="${x1 + 5}" y2="${y1}" stroke="#f85149" stroke-width="1.4"/>`;
      inner += `<line x1="${x1}" y1="${y1 - 5}" x2="${x1}" y2="${y1 + 5}" stroke="#f85149" stroke-width="1.4"/>`;
      inner += `<rect x="${x1 - 2.5}" y="${y1 - 2.5}" width="5" height="5" fill="#58a6ff"/>`;
    } else {
      inner += '<text x="19" y="22" text-anchor="middle" fill="#8b949e" font-size="11">?</text>';
    }
    return `<svg width="38" height="38" viewBox="0 0 38 38">${inner}</svg>`;
  }

  function getOffsets(r) {
    const px = r.pivot.x ?? 0.5;
    const py = r.pivot.y ?? 0.5;
    const posX = r.anchoredPosition.x ?? 0;
    const posY = r.anchoredPosition.y ?? 0;
    const sizeX = r.sizeDelta.x ?? 100;
    const sizeY = r.sizeDelta.y ?? 100;
    return {
      left: Math.round((posX - px * sizeX) * 100) / 100,
      right: Math.round(-(posX + (1 - px) * sizeX) * 100) / 100,
      top: Math.round((posY - py * sizeY) * 100) / 100,
      bottom: Math.round(-(posY + (1 - py) * sizeY) * 100) / 100,
    };
  }

  function setHorizontalOffsets(r, left, right) {
    const px = r.pivot.x ?? 0.5;
    r.sizeDelta.x = Math.round((-right - left) * 100) / 100;
    r.anchoredPosition.x = Math.round((left + px * r.sizeDelta.x) * 100) / 100;
  }

  function setVerticalOffsets(r, top, bottom) {
    const py = r.pivot.y ?? 0.5;
    r.sizeDelta.y = Math.round((-bottom - top) * 100) / 100;
    r.anchoredPosition.y = Math.round((top + py * r.sizeDelta.y) * 100) / 100;
  }

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function parseColor(spec, fallback = { r: 255, g: 255, b: 255, a: 1 }) {
    if (!spec) return { ...fallback };
    if (typeof spec === 'object') {
      return {
        r: spec.r ?? fallback.r,
        g: spec.g ?? fallback.g,
        b: spec.b ?? fallback.b,
        a: spec.a ?? fallback.a,
      };
    }
    const s = String(spec).trim();
    if (s.startsWith('#')) {
      const hex = s.slice(1);
      if (hex.length === 6 || hex.length === 8) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return { r, g, b, a };
      }
      if (hex.length === 3 || hex.length === 4) {
        const r = parseInt(hex[0] + hex[0], 16);
        const g = parseInt(hex[1] + hex[1], 16);
        const b = parseInt(hex[2] + hex[2], 16);
        const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return { r, g, b, a };
      }
    }
    const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
    if (m) {
      return {
        r: clamp(Math.round(Number(m[1])), 0, 255),
        g: clamp(Math.round(Number(m[2])), 0, 255),
        b: clamp(Math.round(Number(m[3])), 0, 255),
        a: m[4] !== undefined ? clamp(Number(m[4]), 0, 1) : 1,
      };
    }
    return { ...fallback };
  }

  function colorToHex6(c) {
    const h = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
    return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
  }

  function formatColor(c) {
    const base = colorToHex6(c);
    if (c.a >= 0.999) return base;
    const ah = clamp(Math.round(c.a * 255), 0, 255).toString(16).padStart(2, '0');
    return `${base}${ah}`;
  }

  function colorToCss(spec, extraAlpha = 1) {
    const c = parseColor(spec);
    return `rgba(${c.r}, ${c.g}, ${c.b}, ${clamp(c.a * extraAlpha, 0, 1)})`;
  }

  function ensureRect(node) {
    if (!node.rect) node.rect = {};
    const r = node.rect;
    if (!r.anchorMin) r.anchorMin = { x: 0.5, y: 0.5 };
    if (!r.anchorMax) r.anchorMax = { x: 0.5, y: 0.5 };
    if (!r.anchoredPosition) r.anchoredPosition = { x: 0, y: 0 };
    if (!r.sizeDelta) r.sizeDelta = { x: 100, y: 100 };
    if (!r.pivot) r.pivot = { x: 0.5, y: 0.5 };
    if (!r.localScale) r.localScale = { x: 1, y: 1 };
    return r;
  }

  function getComp(node, type) {
    return (node.components ?? []).find((c) => c.type === type) ?? null;
  }

  function defaultComponent(type) {
    switch (type) {
      case 'Image': return { type: 'Image', color: '#ffffff', imageType: 'Simple', raycastTarget: true };
      case 'RawImage': return { type: 'RawImage', color: '#ffffff', raycastTarget: true };
      case 'Text': return { type: 'Text', text: '文本内容', fontSize: 32, color: '#ffffff', alignment: 'MiddleCenter' };
      case 'Button': return { type: 'Button', interactable: true, transition: 'colorTint' };
      case 'CanvasGroup': return { type: 'CanvasGroup', alpha: 1, interactable: true, blocksRaycasts: true };
      case 'Slider': return { type: 'Slider', minValue: 0, maxValue: 1, value: 0.5, direction: 'LeftToRight' };
      case 'Toggle': return { type: 'Toggle', isOn: true, interactable: true };
      case 'InputField': return { type: 'InputField', text: '', characterLimit: 0, contentType: 'Standard', lineType: 'SingleLine' };
      case 'ScrollRect': return { type: 'ScrollRect', horizontal: false, vertical: true, movementType: 'Elastic' };
      case 'HorizontalLayoutGroup': return { type: 'HorizontalLayoutGroup', spacing: 12, padding: { left: 0, right: 0, top: 0, bottom: 0 }, childAlignment: 'MiddleLeft', childControlWidth: false, childControlHeight: false };
      case 'VerticalLayoutGroup': return { type: 'VerticalLayoutGroup', spacing: 12, padding: { left: 0, right: 0, top: 0, bottom: 0 }, childAlignment: 'UpperCenter', childControlWidth: false, childControlHeight: false };
      case 'GridLayoutGroup': return { type: 'GridLayoutGroup', cellSize: { x: 120, y: 120 }, spacing: { x: 12, y: 12 }, padding: { left: 0, right: 0, top: 0, bottom: 0 } };
      case 'LayoutElement': return { type: 'LayoutElement', preferredWidth: -1, preferredHeight: -1 };
      case 'ContentSizeFitter': return { type: 'ContentSizeFitter', horizontalFit: 'Unconstrained', verticalFit: 'Unconstrained' };
      case 'RectMask2D': return { type: 'RectMask2D' };
      case 'Mask': return { type: 'Mask', showMaskGraphic: true };
      case 'Shadow': return { type: 'Shadow', effectColor: '#00000080', effectDistance: { x: 2, y: 2 }, useGraphicAlpha: true };
      case 'Outline': return { type: 'Outline', effectColor: '#000000cc', effectDistance: { x: 2, y: 2 }, useGraphicAlpha: true };
      case 'Canvas': return { type: 'Canvas', renderMode: 'Overlay', sortOrder: 0 };
      case 'CanvasScaler': return { type: 'CanvasScaler', uiScaleMode: 'ScaleWithScreenSize', referenceResolution: { width: 1080, height: 1920 }, screenMatchMode: 'Expand' };
      case 'GraphicRaycaster': return { type: 'GraphicRaycaster', blockRaycasts: true };
      default: return { type };
    }
  }

  function createPresetNode(kind) {
    if (kind === 'Panel') {
      return {
        name: 'Panel',
        rect: { anchorMin: { x: 0.5, y: 0.5 }, anchorMax: { x: 0.5, y: 0.5 }, anchoredPosition: { x: 0, y: 0 }, sizeDelta: { x: 520, y: 360 }, pivot: { x: 0.5, y: 0.5 } },
        components: [{ type: 'Image', color: '#161b22dd' }],
        children: [],
      };
    }
    if (kind === 'Image') {
      return {
        name: 'Image',
        rect: { anchorMin: { x: 0.5, y: 0.5 }, anchorMax: { x: 0.5, y: 0.5 }, anchoredPosition: { x: 0, y: 0 }, sizeDelta: { x: 160, y: 160 }, pivot: { x: 0.5, y: 0.5 } },
        components: [{ type: 'Image', color: '#ffffff' }],
      };
    }
    if (kind === 'Text') {
      return {
        name: 'Label',
        rect: { anchorMin: { x: 0.5, y: 0.5 }, anchorMax: { x: 0.5, y: 0.5 }, anchoredPosition: { x: 0, y: 0 }, sizeDelta: { x: 320, y: 64 }, pivot: { x: 0.5, y: 0.5 } },
        components: [{ type: 'Text', text: '新文本', fontSize: 36, color: '#ffffff', alignment: 'MiddleCenter' }],
      };
    }
    if (kind === 'Button') {
      return {
        name: 'BtnAction',
        key: 'actionBtn',
        rect: { anchorMin: { x: 0.5, y: 0.5 }, anchorMax: { x: 0.5, y: 0.5 }, anchoredPosition: { x: 0, y: 0 }, sizeDelta: { x: 320, y: 96 }, pivot: { x: 0.5, y: 0.5 } },
        components: [
          { type: 'Image', color: '#1f6feb', imageType: 'Sliced' },
          { type: 'Button', interactable: true, transition: 'colorTint' },
        ],
        children: [
          {
            name: 'Text',
            rect: { anchorMin: { x: 0, y: 0 }, anchorMax: { x: 1, y: 1 }, anchoredPosition: { x: 0, y: 0 }, sizeDelta: { x: 0, y: 0 }, pivot: { x: 0.5, y: 0.5 } },
            components: [{ type: 'Text', text: '按钮', fontSize: 34, color: '#ffffff', fontWeight: 'bold', alignment: 'MiddleCenter', raycastTarget: false }],
          },
        ],
      };
    }
    return {
      name: 'Node',
      rect: { anchorMin: { x: 0.5, y: 0.5 }, anchorMax: { x: 0.5, y: 0.5 }, anchoredPosition: { x: 0, y: 0 }, sizeDelta: { x: 200, y: 120 }, pivot: { x: 0.5, y: 0.5 } },
      children: [],
    };
  }

  /** 按核心 RectTransform 算法自顶向下解析世界矩形（x/y/w/h，原点左上） */
  function resolveLayoutTree(rootNode, designW, designH) {
    const rectMap = new Map();

    function resolveNode(node, px, py, pw, ph, isRootCanvas) {
      const r = node.rect ?? {};
      const aMinX = isRootCanvas ? 0 : (r.anchorMin?.x ?? 0.5);
      const aMinY = isRootCanvas ? 0 : (r.anchorMin?.y ?? 0.5);
      const aMaxX = isRootCanvas ? 1 : (r.anchorMax?.x ?? 0.5);
      const aMaxY = isRootCanvas ? 1 : (r.anchorMax?.y ?? 0.5);
      const pivX = r.pivot?.x ?? 0.5;
      const pivY = r.pivot?.y ?? 0.5;
      const posX = isRootCanvas ? 0 : (r.anchoredPosition?.x ?? 0);
      const posY = isRootCanvas ? 0 : (r.anchoredPosition?.y ?? 0);
      const sizeX = isRootCanvas ? 0 : (r.sizeDelta?.x ?? 100);
      const sizeY = isRootCanvas ? 0 : (r.sizeDelta?.y ?? 100);

      const anchorSpanX = (aMaxX - aMinX) * pw;
      const anchorSpanY = (aMaxY - aMinY) * ph;
      const w = Math.max(0, anchorSpanX + sizeX);
      const h = Math.max(0, anchorSpanY + sizeY);
      const anchorRefX = px + aMinX * pw + anchorSpanX * pivX;
      const anchorRefY = py + aMinY * ph + anchorSpanY * pivY;
      const x = anchorRefX + posX - pivX * w;
      const y = anchorRefY + posY - pivY * h;

      const world = { x, y, width: w, height: h, pivotX: pivX, pivotY: pivY, parentRect: { x: px, y: py, width: pw, height: ph } };
      rectMap.set(node, world);

      const children = node.children ?? [];
      if (children.length === 0) return;

      // 简易支持 HorizontalLayoutGroup / VerticalLayoutGroup / GridLayoutGroup 预览排版
      const hGroup = getComp(node, 'HorizontalLayoutGroup');
      const vGroup = getComp(node, 'VerticalLayoutGroup');
      const gGroup = getComp(node, 'GridLayoutGroup');
      if (hGroup && hGroup.enabled !== false) {
        const pad = hGroup.padding ?? {};
        const spacing = hGroup.spacing ?? 0;
        let cursor = x + (pad.left ?? 0);
        for (const child of children) {
          if (child.active === false) continue;
          const cw = child.rect?.sizeDelta?.x ?? 100;
          const ch = child.rect?.sizeDelta?.y ?? 100;
          const innerH = h - (pad.top ?? 0) - (pad.bottom ?? 0);
          let cy = y + (pad.top ?? 0);
          if ((hGroup.childAlignment ?? '').startsWith('Middle')) cy += (innerH - ch) / 2;
          else if ((hGroup.childAlignment ?? '').startsWith('Lower')) cy += innerH - ch;
          const childWorld = { x: cursor, y: cy, width: cw, height: ch, pivotX: 0.5, pivotY: 0.5, parentRect: world };
          rectMap.set(child, childWorld);
          for (const grand of child.children ?? []) resolveNode(grand, childWorld.x, childWorld.y, childWorld.width, childWorld.height, false);
          cursor += cw + spacing;
        }
        return;
      }
      if (vGroup && vGroup.enabled !== false) {
        const pad = vGroup.padding ?? {};
        const spacing = vGroup.spacing ?? 0;
        let cursor = y + (pad.top ?? 0);
        for (const child of children) {
          if (child.active === false) continue;
          const cw = child.rect?.sizeDelta?.x ?? 100;
          const ch = child.rect?.sizeDelta?.y ?? 100;
          const innerW = w - (pad.left ?? 0) - (pad.right ?? 0);
          let cx = x + (pad.left ?? 0);
          if ((vGroup.childAlignment ?? '').endsWith('Center')) cx += (innerW - cw) / 2;
          else if ((vGroup.childAlignment ?? '').endsWith('Right')) cx += innerW - cw;
          const childWorld = { x: cx, y: cursor, width: cw, height: ch, pivotX: 0.5, pivotY: 0.5, parentRect: world };
          rectMap.set(child, childWorld);
          for (const grand of child.children ?? []) resolveNode(grand, childWorld.x, childWorld.y, childWorld.width, childWorld.height, false);
          cursor += ch + spacing;
        }
        return;
      }
      if (gGroup && gGroup.enabled !== false) {
        const pad = gGroup.padding ?? {};
        const cellW = gGroup.cellSize?.x ?? 100;
        const cellH = gGroup.cellSize?.y ?? 100;
        const spX = gGroup.spacing?.x ?? 0;
        const spY = gGroup.spacing?.y ?? 0;
        const innerW = Math.max(cellW, w - (pad.left ?? 0) - (pad.right ?? 0));
        const cols = gGroup.constraint === 'FixedColumnCount' && gGroup.constraintCount > 0
          ? gGroup.constraintCount
          : Math.max(1, Math.floor((innerW + spX) / (cellW + spX)));
        let idx = 0;
        for (const child of children) {
          if (child.active === false) continue;
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const cx = x + (pad.left ?? 0) + col * (cellW + spX);
          const cy = y + (pad.top ?? 0) + row * (cellH + spY);
          const childWorld = { x: cx, y: cy, width: cellW, height: cellH, pivotX: 0.5, pivotY: 0.5, parentRect: world };
          rectMap.set(child, childWorld);
          for (const grand of child.children ?? []) resolveNode(grand, childWorld.x, childWorld.y, childWorld.width, childWorld.height, false);
          idx++;
        }
        return;
      }

      for (const child of children) {
        resolveNode(child, x, y, w, h, false);
      }
    }

    const rootHasCanvas = Boolean(getComp(rootNode, 'Canvas'));
    resolveNode(rootNode, 0, 0, designW, designH, rootHasCanvas);
    return rectMap;
  }

  function alignmentToFlex(alignment = 'MiddleCenter') {
    let justify = 'center';
    let align = 'center';
    let textAlign = 'center';
    if (alignment.startsWith('Upper')) align = 'flex-start';
    else if (alignment.startsWith('Lower')) align = 'flex-end';
    if (alignment.endsWith('Left')) { justify = 'flex-start'; textAlign = 'left'; }
    else if (alignment.endsWith('Right')) { justify = 'flex-end'; textAlign = 'right'; }
    return { justify, align, textAlign };
  }

  function findParentAndIndex(root, target) {
    if (!root || root === target) return null;
    const children = root.children ?? [];
    for (let i = 0; i < children.length; i++) {
      if (children[i] === target) return { parent: root, index: i };
      const hit = findParentAndIndex(children[i], target);
      if (hit) return hit;
    }
    return null;
  }

  function createUguiEditor(host) {
    const st = {
      asset: null,
      doc: null,
      selectedNode: null,
      selectedNodes: new Set(),
      lastClickedNode: null,
      dirty: false,
      zoomMode: 'fit',
      zoom: 0.35,
      panX: 0,
      panY: 0,
      showGuides: true,
      showHidden: false,
      showHierarchy: true,
      anchorsExpanded: true,
      scaleLocked: false,
      presetPopupOpen: false,
      closePopupHandler: null,
      inspectorTab: 'props', // 'props' | 'meta' | 'json'
      rectMap: new Map(),
      nodeIdMap: new Map(),
      idToNode: new Map(),
      parentMap: new Map(),
      nodeElMap: new Map(),
      paintOrder: [],
      hierarchyOrder: [],
      container: null,
      ro: null,
      keydownHandler: null,
      undoStack: [],
      redoStack: [],
      lastCommittedSnap: '',
      lastCommittedSel: null,
      lastUndoMergeKey: '',
      lastUndoTime: 0,
      skipNextAutoUndo: false,
      inDragGesture: false,
    };

    function getNodePath(node) {
      if (!node || !st.doc?.root) return null;
      const path = [];
      let cur = node;
      while (cur && cur !== st.doc.root) {
        const parent = st.parentMap.get(cur);
        if (!parent || !Array.isArray(parent.children)) return null;
        const idx = parent.children.indexOf(cur);
        if (idx < 0) return null;
        path.push(idx);
        cur = parent;
      }
      return cur === st.doc.root ? path.reverse() : null;
    }

    function resolveNodePath(path) {
      if (!Array.isArray(path) || !st.doc?.root) return null;
      let cur = st.doc.root;
      for (const idx of path) {
        if (!Array.isArray(cur.children) || idx < 0 || idx >= cur.children.length) return null;
        cur = cur.children[idx];
      }
      return cur;
    }

    function getSelectedPaths() {
      const selected = getSelectedArray();
      const paths = [];
      for (const n of selected) {
        const p = getNodePath(n);
        if (p) paths.push(p);
      }
      return { paths, primary: getNodePath(st.selectedNode) };
    }

    function restoreSelectedPaths(sel) {
      if (!sel || !Array.isArray(sel.paths)) {
        setSelection(st.doc?.root ? [st.doc.root] : [], st.doc?.root, { silent: true });
        return;
      }
      const nodes = sel.paths.map(resolveNodePath).filter(Boolean);
      const primary = resolveNodePath(sel.primary) ?? nodes[nodes.length - 1] ?? st.doc?.root ?? null;
      if (nodes.length === 0 && st.doc?.root) nodes.push(st.doc.root);
      setSelection(nodes, primary, { silent: true });
    }

    function updateHistoryButtons() {
      const undoBtn = st.container?.querySelector('#ugui-btn-undo');
      const redoBtn = st.container?.querySelector('#ugui-btn-redo');
      if (undoBtn) undoBtn.disabled = st.undoStack.length === 0;
      if (redoBtn) redoBtn.disabled = st.redoStack.length === 0;
    }

    function syncCommittedState() {
      if (!st.doc) return;
      st.lastCommittedSnap = JSON.stringify(st.doc);
      st.lastCommittedSel = getSelectedPaths();
    }

    function getSelectedArray() {
      const list = [];
      for (const n of st.selectedNodes) {
        if (st.nodeIdMap.has(n)) list.push(n);
      }
      if (list.length === 0 && st.selectedNode && st.nodeIdMap.has(st.selectedNode)) {
        st.selectedNodes.add(st.selectedNode);
        list.push(st.selectedNode);
      }
      return list;
    }

    function isDescendant(ancestor, node) {
      let cur = st.parentMap.get(node);
      while (cur) {
        if (cur === ancestor) return true;
        cur = st.parentMap.get(cur);
      }
      return false;
    }

    function getTopLevelSelected(nodes) {
      const set = new Set(nodes);
      return nodes.filter((n) => {
        let cur = st.parentMap.get(n);
        while (cur) {
          if (set.has(cur)) return false;
          cur = st.parentMap.get(cur);
        }
        return true;
      });
    }

    function clearPopupCloseHandler() {
      if (st.closePopupHandler) {
        window.removeEventListener('pointerdown', st.closePopupHandler);
        st.closePopupHandler = null;
      }
    }

    function bindPresetPopupClose() {
      clearPopupCloseHandler();
      if (!st.presetPopupOpen) return;
      st.closePopupHandler = (ev) => {
        if (ev.target?.closest?.('#rt-popup') || ev.target?.closest?.('#rt-preset-btn')) return;
        st.presetPopupOpen = false;
        clearPopupCloseHandler();
        renderInspector();
      };
      window.addEventListener('pointerdown', st.closePopupHandler);
    }

    function setSelection(nodes, primary = null, options = {}) {
      const prevHidden = getSelectedArray().some((n) => isEffectivelyHidden(n));
      st.selectedNodes.clear();
      for (const n of nodes) {
        if (n) st.selectedNodes.add(n);
      }
      if (primary && st.selectedNodes.has(primary)) {
        st.selectedNode = primary;
      } else {
        const arr = Array.from(st.selectedNodes);
        st.selectedNode = arr[arr.length - 1] ?? null;
      }
      st.presetPopupOpen = false;
      clearPopupCloseHandler();
      if (options.silent) return;
      const nextHidden = getSelectedArray().some((n) => isEffectivelyHidden(n));
      renderHierarchy();
      if (options.rebuildStage || prevHidden || nextHidden) renderStage();
      else renderSelectionOverlay();
      renderInspector();
    }

    function nodeHitContains(node, cx, cy) {
      const rect = st.rectMap.get(node);
      if (!rect || rect.width <= 0 || rect.height <= 0) return false;
      const sx = node.rect?.localScale?.x ?? 1;
      const sy = node.rect?.localScale?.y ?? 1;
      if (sx === 0 || sy === 0) return false;
      const px = rect.x + rect.pivotX * rect.width;
      const py = rect.y + rect.pivotY * rect.height;
      const lx = px + (cx - px) / sx;
      const ly = py + (cy - py) / sy;
      return lx >= rect.x && lx <= rect.x + rect.width && ly >= rect.y && ly <= rect.y + rect.height;
    }

    /** 按屏幕从上到下（后画优先）返回命中点 (cx, cy) 的所有可选节点 */
    function hitTestCanvas(cx, cy) {
      const hits = [];
      for (let i = st.paintOrder.length - 1; i >= 0; i--) {
        const node = st.paintOrder[i];
        if (nodeHitContains(node, cx, cy)) hits.push(node);
      }
      return hits;
    }

    function rectIntersects(a, b) {
      return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
    }

    function pushUndo(mergeKey = '') {
      if (!st.doc) return;
      const snap = JSON.stringify(st.doc);
      const now = Date.now();
      if (mergeKey && mergeKey === st.lastUndoMergeKey && (now - st.lastUndoTime) < 600 && st.undoStack.length > 0) {
        st.lastUndoTime = now;
        st.skipNextAutoUndo = true;
        return;
      }
      const top = st.undoStack[st.undoStack.length - 1];
      if (!top || top.doc !== snap) {
        st.undoStack.push({ doc: snap, sel: getSelectedPaths() });
        if (st.undoStack.length > 60) st.undoStack.shift();
      }
      st.redoStack.length = 0;
      st.lastUndoMergeKey = mergeKey;
      st.lastUndoTime = now;
      st.skipNextAutoUndo = true;
      updateHistoryButtons();
    }

    function undo() {
      if (st.undoStack.length === 0 || !st.doc) return;
      const curSnap = JSON.stringify(st.doc);
      const entry = st.undoStack.pop();
      st.redoStack.push({ doc: curSnap, sel: getSelectedPaths() });
      if (st.redoStack.length > 60) st.redoStack.shift();
      try {
        st.doc = JSON.parse(entry.doc);
        assignIds();
        restoreSelectedPaths(entry.sel);
        st.lastCommittedSnap = entry.doc;
        st.lastCommittedSel = entry.sel;
        st.lastUndoMergeKey = '';
        st.skipNextAutoUndo = false;
        st.dirty = true;
        host.onDirtyChange(true);
        const saveBtn = st.container?.querySelector('#ugui-btn-save');
        if (saveBtn) saveBtn.disabled = false;
        updateHistoryButtons();
        renderHierarchy();
        renderStage();
        renderInspector();
        host.toast('已撤销');
      } catch { /* ignore */ }
    }

    function redo() {
      if (st.redoStack.length === 0 || !st.doc) return;
      const curSnap = JSON.stringify(st.doc);
      const entry = st.redoStack.pop();
      st.undoStack.push({ doc: curSnap, sel: getSelectedPaths() });
      if (st.undoStack.length > 60) st.undoStack.shift();
      try {
        st.doc = JSON.parse(entry.doc);
        assignIds();
        restoreSelectedPaths(entry.sel);
        st.lastCommittedSnap = entry.doc;
        st.lastCommittedSel = entry.sel;
        st.lastUndoMergeKey = '';
        st.skipNextAutoUndo = false;
        st.dirty = true;
        host.onDirtyChange(true);
        const saveBtn = st.container?.querySelector('#ugui-btn-save');
        if (saveBtn) saveBtn.disabled = false;
        updateHistoryButtons();
        renderHierarchy();
        renderStage();
        renderInspector();
        host.toast('已重做');
      } catch { /* ignore */ }
    }

    function markDirty(mergeKey = '') {
      if (!st.inDragGesture && st.doc) {
        const nowSnap = JSON.stringify(st.doc);
        if (st.skipNextAutoUndo) {
          st.skipNextAutoUndo = false;
          st.lastCommittedSnap = nowSnap;
          st.lastCommittedSel = getSelectedPaths();
        } else if (st.lastCommittedSnap && nowSnap !== st.lastCommittedSnap) {
          const autoKey = mergeKey || (document.activeElement?.id ? `el:${document.activeElement.id}` : '');
          const now = Date.now();
          const coalesced = autoKey && autoKey === st.lastUndoMergeKey && (now - st.lastUndoTime) < 600 && st.undoStack.length > 0;
          if (!coalesced) {
            const top = st.undoStack[st.undoStack.length - 1];
            if (!top || top.doc !== st.lastCommittedSnap) {
              st.undoStack.push({ doc: st.lastCommittedSnap, sel: st.lastCommittedSel });
              if (st.undoStack.length > 60) st.undoStack.shift();
            }
          }
          st.redoStack.length = 0;
          st.lastUndoMergeKey = autoKey;
          st.lastUndoTime = now;
          st.lastCommittedSnap = nowSnap;
          st.lastCommittedSel = getSelectedPaths();
        }
      }
      st.dirty = true;
      host.onDirtyChange(true);
      const saveBtn = st.container?.querySelector('#ugui-btn-save');
      if (saveBtn) saveBtn.disabled = false;
      updateHistoryButtons();
    }

    function collectAllKeys(node, set = new Set()) {
      if (!node) return set;
      if (node.key) set.add(node.key);
      for (const c of node.children ?? []) collectAllKeys(c, set);
      return set;
    }

    function stripCollidingKeys(node, existingKeys) {
      if (node.key && existingKeys.has(node.key)) delete node.key;
      else if (node.key) existingKeys.add(node.key);
      for (const c of node.children ?? []) stripCollidingKeys(c, existingKeys);
    }

    function uniqueNodeName(siblings, baseName) {
      const names = new Set((siblings ?? []).map((n) => n.name));
      if (!names.has(baseName)) return baseName;
      const clean = baseName.replace(/_Copy\d*$/, '');
      let candidate = `${clean}_Copy`;
      let i = 2;
      while (names.has(candidate)) candidate = `${clean}_Copy${i++}`;
      return candidate;
    }

    function copySelectedNodes() {
      if (!st.doc?.root) return;
      const targets = getTopLevelSelected(getSelectedArray()).filter((n) => n !== st.doc.root);
      if (targets.length === 0) {
        host.toast('请先选择要复制的节点（根节点不可复制）', true);
        return;
      }
      window.__haotsUguiClipboard = {
        items: targets.map((n) => JSON.parse(JSON.stringify(n))),
        sources: new Set(targets),
        pasteCount: 0,
      };
      host.toast(targets.length === 1 ? `已复制「${targets[0].name}」` : `已复制 ${targets.length} 个节点`);
    }

    function pasteNodes() {
      if (!st.doc?.root) return;
      const clip = window.__haotsUguiClipboard;
      if (!clip || !Array.isArray(clip.items) || clip.items.length === 0) {
        host.toast('剪贴板为空，请先复制节点', true);
        return;
      }
      const anchor = st.selectedNode ?? st.doc.root;
      const asSibling = anchor !== st.doc.root && clip.sources?.has(anchor);
      const targetParent = asSibling ? (st.parentMap.get(anchor) ?? st.doc.root) : anchor;
      if (!Array.isArray(targetParent.children)) targetParent.children = [];

      pushUndo();
      clip.pasteCount = (clip.pasteCount || 0) + 1;
      const offset = asSibling ? 24 * clip.pasteCount : 0;
      const existingKeys = collectAllKeys(st.doc.root);

      let insertIdx = asSibling ? targetParent.children.indexOf(anchor) + 1 : targetParent.children.length;
      if (insertIdx < 0) insertIdx = targetParent.children.length;

      const pasted = [];
      for (const raw of clip.items) {
        const clone = JSON.parse(JSON.stringify(raw));
        stripCollidingKeys(clone, existingKeys);
        clone.name = uniqueNodeName(targetParent.children, clone.name || 'Node');
        if (offset !== 0) {
          const r = ensureRect(clone);
          r.anchoredPosition.x = Math.round((r.anchoredPosition.x ?? 0) + offset);
          r.anchoredPosition.y = Math.round((r.anchoredPosition.y ?? 0) + offset);
        }
        targetParent.children.splice(insertIdx++, 0, clone);
        pasted.push(clone);
        clip.sources?.add(clone);
      }

      assignIds();
      setSelection(pasted, pasted[pasted.length - 1], { silent: true });
      st.lastClickedNode = pasted[pasted.length - 1] ?? null;
      markDirty();
      renderHierarchy();
      renderStage();
      renderInspector();
      host.toast(pasted.length === 1 ? `已粘贴「${pasted[0].name}」` : `已粘贴 ${pasted.length} 个节点`);
    }

    function duplicateSelectedNodes() {
      if (!st.doc?.root) return;
      const targets = getTopLevelSelected(getSelectedArray()).filter((n) => n !== st.doc.root);
      if (targets.length === 0) return;
      pushUndo();
      const existingKeys = collectAllKeys(st.doc.root);
      const clones = [];
      for (const orig of targets) {
        const pInfo = findParentAndIndex(st.doc.root, orig);
        if (!pInfo) continue;
        const clone = JSON.parse(JSON.stringify(orig));
        stripCollidingKeys(clone, existingKeys);
        clone.name = uniqueNodeName(pInfo.parent.children, orig.name || 'Node');
        const r = ensureRect(clone);
        r.anchoredPosition.x = Math.round((r.anchoredPosition.x ?? 0) + 24);
        r.anchoredPosition.y = Math.round((r.anchoredPosition.y ?? 0) + 24);
        pInfo.parent.children.splice(pInfo.index + 1, 0, clone);
        clones.push(clone);
      }
      if (clones.length === 0) return;
      assignIds();
      setSelection(clones, clones[clones.length - 1], { silent: true });
      st.lastClickedNode = clones[clones.length - 1];
      markDirty();
      renderHierarchy();
      renderStage();
      renderInspector();
      host.toast(clones.length === 1 ? `已创建副本「${clones[0].name}」` : `已创建 ${clones.length} 个副本`);
    }

    function assignIds() {
      st.nodeIdMap.clear();
      st.idToNode.clear();
      st.parentMap.clear();
      let seq = 1;
      function walk(n, parent) {
        const id = String(seq++);
        st.nodeIdMap.set(n, id);
        st.idToNode.set(id, n);
        if (parent) st.parentMap.set(n, parent);
        for (const c of n.children ?? []) walk(c, n);
      }
      if (st.doc?.root) walk(st.doc.root, null);
    }

    function designSize() {
      const res = st.doc?.designResolution;
      return {
        w: Math.max(100, Number(res?.width) || 1080),
        h: Math.max(100, Number(res?.height) || 1920),
      };
    }

    function resToUrl(resPath) {
      if (!resPath || typeof resPath !== 'string') return '';
      if (resPath.startsWith('res://')) {
        return host.assetUrl(resPath.slice(6));
      }
      return resPath;
    }

    function normalizeSliceBorder(border) {
      if (!border || typeof border !== 'object') return null;
      const left = Math.max(0, Number(border.left) || 0);
      const right = Math.max(0, Number(border.right) || 0);
      const top = Math.max(0, Number(border.top) || 0);
      const bottom = Math.max(0, Number(border.bottom) || 0);
      if (left <= 0 && right <= 0 && top <= 0 && bottom <= 0) return null;
      return { left, right, top, bottom };
    }

    function resolveImageSlice(img) {
      const own = normalizeSliceBorder(img?.spriteBorder);
      if (own) return own;
      const sprite = img?.sprite;
      if (!sprite || typeof sprite !== 'string') return null;
      const assets = host.getManifest?.()?.assets ?? [];
      const rel = sprite.startsWith('res://') ? sprite.slice(6) : sprite;
      const entry = assets.find((a) => a.path === sprite || a.source === rel);
      return normalizeSliceBorder(entry?.notes?.nineSlice);
    }

    function applySlicedBorderWidth(sliceEl, slice, width, height) {
      const hSum = slice.left + slice.right;
      const vSum = slice.top + slice.bottom;
      const sx = hSum > 0 && width < hSum ? Math.max(0, width) / hSum : 1;
      const sy = vSum > 0 && height < vSum ? Math.max(0, height) / vSum : 1;
      sliceEl.style.borderWidth = `${slice.top * sy}px ${slice.right * sx}px ${slice.bottom * sy}px ${slice.left * sx}px`;
    }

    function imageAssetsList() {
      const imgs = [];
      for (const a of host.getManifest()?.assets ?? []) {
        if (/\.(png|jpg|jpeg|webp|gif|svg)$/i.test(a.source)) imgs.push(a.path);
      }
      return imgs;
    }

    function computeFitScale(viewportEl, designW, designH) {
      if (!viewportEl) return 0.35;
      const pad = 44;
      const availW = Math.max(120, viewportEl.clientWidth - pad);
      const availH = Math.max(120, viewportEl.clientHeight - pad);
      return clamp(Math.min(availW / designW, availH / designH), 0.1, 1.5);
    }

    // ---------------- 渲染整个三栏中的「中 + 右」 ----------------

    function mount(container, asset, doc) {
      st.container = container;
      st.asset = asset;
      st.doc = doc;
      st.dirty = false;
      st.panX = 0;
      st.panY = 0;
      st.zoomMode = 'fit';
      st.inspectorTab = 'props';
      st.undoStack.length = 0;
      st.redoStack.length = 0;
      st.lastUndoMergeKey = '';
      st.lastUndoTime = 0;
      st.skipNextAutoUndo = false;
      st.inDragGesture = false;
      host.onDirtyChange(false);
      assignIds();
      setSelection(doc.root ? [doc.root] : [], doc.root, { silent: true });
      st.lastClickedNode = doc.root ?? null;
      syncCommittedState();
      renderShell();
      renderHierarchy();
      renderStage();
      renderInspector();
    }

    function renderShell() {
      const { w, h } = designSize();
      st.container.innerHTML = `
        <div class="ugui-workspace">
          <div class="ugui-center">
            <div class="ugui-toolbar">
              <button class="ugui-tb-btn" id="ugui-toggle-tree" title="显示/隐藏节点层级">层级</button>
              <span class="ugui-sep"></span>
              <select id="ugui-res-preset" style="width: auto; padding: 3px 6px; font-size: 11px;">
                <option value="1080x1920" ${w === 1080 && h === 1920 ? 'selected' : ''}>1080×1920 (竖屏)</option>
                <option value="1920x1080" ${w === 1920 && h === 1080 ? 'selected' : ''}>1920×1080 (横屏)</option>
                <option value="1280x720" ${w === 1280 && h === 720 ? 'selected' : ''}>1280×720</option>
                <option value="750x1334" ${w === 750 && h === 1334 ? 'selected' : ''}>750×1334</option>
              </select>
              <select id="ugui-zoom" style="width: auto; padding: 3px 6px; font-size: 11px;">
                <option value="fit" ${st.zoomMode === 'fit' ? 'selected' : ''}>自适应</option>
                <option value="0.25" ${st.zoomMode === '0.25' ? 'selected' : ''}>25%</option>
                <option value="0.35" ${st.zoomMode === '0.35' ? 'selected' : ''}>35%</option>
                <option value="0.5" ${st.zoomMode === '0.5' ? 'selected' : ''}>50%</option>
                <option value="0.75" ${st.zoomMode === '0.75' ? 'selected' : ''}>75%</option>
                <option value="1" ${st.zoomMode === '1' ? 'selected' : ''}>100%</option>
              </select>
              <label class="ugui-check"><input type="checkbox" id="ugui-guides" ${st.showGuides ? 'checked' : ''} /> 辅助框</label>
              <label class="ugui-check" title="半透明预览 active=false 的隐藏节点（不修改 JSON 中的 active）"><input type="checkbox" id="ugui-show-hidden" ${st.showHidden ? 'checked' : ''} /> 显示隐藏</label>
              <span class="ugui-sep"></span>
              <select id="ugui-add-kind" style="width: auto; padding: 3px 6px; font-size: 11px;">
                <option value="">+ 添加子节点…</option>
                <option value="Panel">Panel 面板</option>
                <option value="Image">Image 图片</option>
                <option value="Text">Text 文本</option>
                <option value="Button">Button 按钮</option>
                <option value="Node">空节点</option>
              </select>
              <span class="ugui-sep"></span>
              <button class="ugui-tb-btn" id="ugui-btn-copy" title="复制选中节点 (Cmd/Ctrl+C)">复制</button>
              <button class="ugui-tb-btn" id="ugui-btn-paste" title="粘贴节点 (Cmd/Ctrl+V)">粘贴</button>
              <button class="ugui-tb-btn" id="ugui-btn-undo" title="撤销 (Cmd/Ctrl+Z)" ${st.undoStack.length === 0 ? 'disabled' : ''}>撤销</button>
              <button class="ugui-tb-btn" id="ugui-btn-redo" title="重做 (Cmd/Ctrl+Shift+Z)" ${st.redoStack.length === 0 ? 'disabled' : ''}>重做</button>
              <span style="flex:1"></span>
              <button class="primary" id="ugui-btn-save" ${st.dirty ? '' : 'disabled'}>保存 UI</button>
            </div>
            <div class="ugui-stage-split">
              <div class="ugui-hierarchy ${st.showHierarchy ? '' : 'hidden'}" id="ugui-hierarchy"></div>
              <div class="splitter ${st.showHierarchy ? '' : 'hidden'}" id="ugui-split-tree" title="拖动调整节点层级宽度"></div>
              <div class="ugui-viewport" id="ugui-viewport">
                <div class="ugui-canvas-frame" id="ugui-canvas-frame"></div>
              </div>
            </div>
          </div>

          <div class="splitter" id="ugui-split-inspector" title="拖动调整属性面板宽度"></div>

          <aside class="ugui-inspector" id="ugui-inspector">
            <div class="ugui-tabs">
              <button class="ugui-tab active" data-tab="props">属性</button>
              <button class="ugui-tab" data-tab="meta">资源说明</button>
              <button class="ugui-tab" data-tab="json">JSON</button>
            </div>
            <div class="ugui-inspector-body" id="ugui-inspector-body"></div>
          </aside>
        </div>
      `;

      const c = st.container;
      c.querySelector('#ugui-toggle-tree').addEventListener('click', () => {
        st.showHierarchy = !st.showHierarchy;
        c.querySelector('#ugui-hierarchy').classList.toggle('hidden', !st.showHierarchy);
        c.querySelector('#ugui-split-tree').classList.toggle('hidden', !st.showHierarchy);
        renderStage();
      });

      if (typeof window.__haotsAttachSplitter === 'function') {
        window.__haotsAttachSplitter(
          c.querySelector('#ugui-split-tree'),
          c.querySelector('#ugui-hierarchy'),
          { min: 150, max: 520, direction: 1, storageKey: 'haots.assetEditor.uguiTreeW' },
        );
        window.__haotsAttachSplitter(
          c.querySelector('#ugui-split-inspector'),
          c.querySelector('#ugui-inspector'),
          { min: 260, max: 580, direction: -1, storageKey: 'haots.assetEditor.uguiInspectorW' },
        );
      }
      c.querySelector('#ugui-res-preset').addEventListener('change', (e) => {
        const [rw, rh] = e.target.value.split('x').map(Number);
        st.doc.designResolution = { width: rw, height: rh };
        markDirty();
        renderStage();
      });
      c.querySelector('#ugui-zoom').addEventListener('change', (e) => {
        st.zoomMode = e.target.value;
        if (st.zoomMode === 'fit') {
          st.panX = 0;
          st.panY = 0;
        }
        updateLayoutInPlace();
      });
      c.querySelector('#ugui-guides').addEventListener('change', (e) => {
        st.showGuides = e.target.checked;
        renderStage();
      });
      c.querySelector('#ugui-show-hidden').addEventListener('change', (e) => {
        st.showHidden = e.target.checked;
        renderStage();
      });
      c.querySelector('#ugui-add-kind').addEventListener('change', (e) => {
        const kind = e.target.value;
        e.target.value = '';
        if (!kind) return;
        const parent = st.selectedNode ?? st.doc.root;
        if (!Array.isArray(parent.children)) parent.children = [];
        const created = createPresetNode(kind);
        parent.children.push(created);
        assignIds();
        setSelection([created], created, { silent: true });
        st.lastClickedNode = created;
        markDirty();
        renderHierarchy();
        renderStage();
        renderInspector();
      });
      c.querySelector('#ugui-btn-copy').addEventListener('click', () => copySelectedNodes());
      c.querySelector('#ugui-btn-paste').addEventListener('click', () => pasteNodes());
      c.querySelector('#ugui-btn-undo').addEventListener('click', () => undo());
      c.querySelector('#ugui-btn-redo').addEventListener('click', () => redo());
      c.querySelector('#ugui-btn-save').addEventListener('click', () => save());

      c.querySelectorAll('.ugui-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
          st.inspectorTab = btn.dataset.tab;
          c.querySelectorAll('.ugui-tab').forEach((b) => b.classList.toggle('active', b === btn));
          renderInspector();
        });
      });

      st.ro?.disconnect();
      st.ro = new ResizeObserver(() => {
        if (st.zoomMode === 'fit') updateLayoutInPlace();
      });
      st.ro.observe(c.querySelector('#ugui-viewport'));

      if (st.keydownHandler) window.removeEventListener('keydown', st.keydownHandler);
      st.keydownHandler = (ev) => {
        if (!st.container || !st.doc) return;
        const targetEl = ev.target;
        const tag = (targetEl?.tagName ?? '').toUpperCase();
        const isTextInput =
          tag === 'TEXTAREA' ||
          targetEl?.isContentEditable ||
          (tag === 'INPUT' && ['text', 'number', 'search', 'url', 'email', 'password'].includes((targetEl.type || 'text').toLowerCase()));
        if (isTextInput) return;

        const mod = ev.ctrlKey || ev.metaKey;
        const key = ev.key.toLowerCase();
        if (mod && key === 'z') {
          ev.preventDefault();
          if (ev.shiftKey) redo();
          else undo();
          return;
        }
        if (mod && key === 'y') {
          ev.preventDefault();
          redo();
          return;
        }
        if (mod && key === 'c') {
          const selText = window.getSelection?.()?.toString();
          if (selText) return;
          ev.preventDefault();
          copySelectedNodes();
          return;
        }
        if (mod && key === 'v') {
          ev.preventDefault();
          pasteNodes();
          return;
        }
        if (mod && key === 'd') {
          ev.preventDefault();
          duplicateSelectedNodes();
          return;
        }
        if (tag === 'SELECT') return;
        if (ev.key === 'Escape') {
          if (st.selectedNodes.size > 1 || (st.selectedNode && st.selectedNode !== st.doc.root)) {
            ev.preventDefault();
            setSelection(st.doc.root ? [st.doc.root] : [], st.doc.root);
          }
          return;
        }
        const selected = getSelectedArray();
        const movable = getTopLevelSelected(selected).filter((n) => !(n === st.doc.root && getComp(n, 'Canvas')));
        if (ev.key === 'Delete' || ev.key === 'Backspace') {
          const deletable = movable.filter((n) => n !== st.doc.root);
          if (deletable.length === 0) return;
          ev.preventDefault();
          pushUndo();
          let fallback = st.doc.root;
          for (const target of deletable) {
            const pInfo = findParentAndIndex(st.doc.root, target);
            if (pInfo) {
              pInfo.parent.children.splice(pInfo.index, 1);
              fallback = pInfo.parent;
            }
          }
          assignIds();
          setSelection(fallback ? [fallback] : [], fallback, { silent: true });
          markDirty();
          renderHierarchy();
          renderStage();
          renderInspector();
          return;
        }
        if (movable.length === 0) return;
        const step = ev.shiftKey ? 10 : 1;
        let dx = 0;
        let dy = 0;
        if (ev.key === 'ArrowLeft') dx = -step;
        else if (ev.key === 'ArrowRight') dx = step;
        else if (ev.key === 'ArrowUp') dy = -step;
        else if (ev.key === 'ArrowDown') dy = step;
        else return;
        ev.preventDefault();
        pushUndo();
        for (const n of movable) {
          const r = ensureRect(n);
          r.anchoredPosition.x = Math.round((r.anchoredPosition.x ?? 0) + dx);
          r.anchoredPosition.y = Math.round((r.anchoredPosition.y ?? 0) + dy);
        }
        markDirty();
        updateLayoutInPlace();
        syncRectInputs();
      };
      window.addEventListener('keydown', st.keydownHandler);

      // 画布统一拾取、重叠循环穿透、Cmd/Shift 多选、空白处框选、滚轮缩放与中键拖拽平移
      const viewportEl = c.querySelector('#ugui-viewport');
      viewportEl?.addEventListener('wheel', (ev) => {
        if (!st.doc?.root) return;
        ev.preventDefault();
        const oldZoom = st.zoom || 0.35;
        const factor = clamp(Math.pow(1.0018, -ev.deltaY), 0.75, 1.35);
        const nextZoom = clamp(oldZoom * factor, 0.1, 4);
        if (Math.abs(nextZoom - oldZoom) < 0.0001) return;

        const vpRect = viewportEl.getBoundingClientRect();
        const mx = ev.clientX - (vpRect.left + vpRect.width / 2);
        const my = ev.clientY - (vpRect.top + vpRect.height / 2);
        const ratio = nextZoom / oldZoom;
        st.panX = mx - (mx - st.panX) * ratio;
        st.panY = my - (my - st.panY) * ratio;
        st.zoomMode = 'custom';
        st.zoom = nextZoom;
        syncZoomSelect();
        updateLayoutInPlace();
      }, { passive: false });

      viewportEl?.addEventListener('auxclick', (ev) => {
        if (ev.button === 1) ev.preventDefault();
      });

      viewportEl?.addEventListener('pointerdown', (ev) => {
        if (ev.button === 1) {
          ev.preventDefault();
          startPanViewport(ev, viewportEl);
          return;
        }
        if (ev.button !== 0) return;
        if (ev.target?.closest?.('.ugui-handle')) return;
        const frame = c.querySelector('#ugui-canvas-frame');
        if (!frame || !st.doc?.root) return;

        const frameRect = frame.getBoundingClientRect();
        const cx = (ev.clientX - frameRect.left) / st.zoom;
        const cy = (ev.clientY - frameRect.top) / st.zoom;
        const hits = hitTestCanvas(cx, cy);
        const modKey = ev.metaKey || ev.ctrlKey || ev.shiftKey;

        if (hits.length === 0) {
          startMarqueeSelect(ev, modKey);
          return;
        }

        ev.preventDefault();
        const topHit = hits[0];

        if (modKey) {
          // 多选切换：排除根 Canvas 以避免和普通节点混选
          const next = new Set(getSelectedArray().filter((n) => !(n === st.doc.root && getComp(n, 'Canvas'))));
          if (next.has(topHit)) {
            next.delete(topHit);
            const arr = Array.from(next);
            if (arr.length === 0) setSelection([st.doc.root], st.doc.root);
            else setSelection(arr, arr[arr.length - 1]);
          } else {
            next.add(topHit);
            setSelection(Array.from(next), topHit);
            st.lastClickedNode = topHit;
            const movable = getTopLevelSelected(Array.from(next)).filter((n) => !(n === st.doc.root && getComp(n, 'Canvas')));
            if (movable.length > 0) startMoveNodes(ev, movable);
          }
          return;
        }

        const selInHits = hits.find((n) => st.selectedNodes.has(n));
        if (selInHits && isDescendant(selInHits, topHit)) {
          // 已选中父级大图时，直接点中其内部子节点小图 → 立即选中子节点并可拖动
          setSelection([topHit], topHit);
          st.lastClickedNode = topHit;
          startMoveNodes(ev, [topHit]);
          return;
        }

        if (selInHits) {
          // 点在已选中节点上（或被同级大图盖住的已选中下层节点）：拖动则移动当前选中集合；未拖动则穿透循环选中下层重叠节点
          const movable = getTopLevelSelected(getSelectedArray()).filter((n) => !(n === st.doc.root && getComp(n, 'Canvas')));
          startMoveNodes(ev, movable.length > 0 ? movable : [selInHits], {
            onClickWithoutDrag: () => {
              if (hits.length > 1) {
                const curIdx = hits.indexOf(selInHits);
                const nextNode = hits[(curIdx + 1) % hits.length];
                setSelection([nextNode], nextNode);
                st.lastClickedNode = nextNode;
              } else if (st.selectedNodes.size > 1) {
                setSelection([selInHits], selInHits);
                st.lastClickedNode = selInHits;
              }
            },
          });
          return;
        }

        // 未命中当前选中集合 → 直接选中最顶层命中节点并可拖动
        setSelection([topHit], topHit);
        st.lastClickedNode = topHit;
        startMoveNodes(ev, [topHit]);
      });
    }

    // ---------------- 层级树 ----------------

    function renderHierarchy() {
      const box = st.container?.querySelector('#ugui-hierarchy');
      if (!box || !st.doc?.root) return;

      function iconOf(node) {
        if (getComp(node, 'Canvas')) return '▣';
        if (getComp(node, 'Button')) return '⬚';
        if (getComp(node, 'Text')) return 'T';
        if (getComp(node, 'Image') || getComp(node, 'RawImage')) return '◫';
        if (getComp(node, 'Slider')) return '━';
        if (getComp(node, 'ScrollRect')) return '⇅';
        return '◇';
      }

      st.hierarchyOrder = [];
      function renderTree(node, depth) {
        st.hierarchyOrder.push(node);
        const id = st.nodeIdMap.get(node);
        const active = st.selectedNodes.has(node);
        const hidden = node.active === false;
        let html = `<div class="ugui-h-item ${active ? 'active' : ''} ${hidden ? 'dim' : ''}" data-nid="${id}" style="padding-left:${8 + depth * 14}px">
          <span class="ugui-h-icon" data-toggle-nid="${id}" title="${hidden ? '已隐藏，点击激活显示' : '已激活，点击隐藏'}">${iconOf(node)}</span>
          <span class="ugui-h-name" title="${esc(node.name)}">${esc(node.name)}</span>
          ${node.key ? `<span class="ugui-h-key" title="绑定键 key">${esc(node.key)}</span>` : ''}
        </div>`;
        for (const child of node.children ?? []) {
          html += renderTree(child, depth + 1);
        }
        return html;
      }

      box.innerHTML = `<div class="ugui-h-title">节点层级${st.selectedNodes.size > 1 ? ` (已选 ${st.selectedNodes.size})` : ''}</div>${renderTree(st.doc.root, 0)}`;
      box.querySelectorAll('[data-toggle-nid]').forEach((el) => {
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const node = st.idToNode.get(el.dataset.toggleNid);
          if (!node) return;
          pushUndo();
          if (node.active === false) delete node.active;
          else node.active = false;
          markDirty();
          renderHierarchy();
          renderStage();
          if (st.selectedNodes.has(node)) renderInspector();
        });
      });
      box.querySelectorAll('[data-nid]').forEach((el) => {
        el.addEventListener('click', (ev) => {
          const node = st.idToNode.get(el.dataset.nid);
          if (!node) return;
          if (ev.shiftKey && st.lastClickedNode && st.hierarchyOrder.includes(st.lastClickedNode)) {
            const a = st.hierarchyOrder.indexOf(st.lastClickedNode);
            const b = st.hierarchyOrder.indexOf(node);
            const slice = st.hierarchyOrder.slice(Math.min(a, b), Math.max(a, b) + 1);
            const filtered = slice.length > 1 ? slice.filter((n) => !(n === st.doc.root && getComp(n, 'Canvas'))) : slice;
            setSelection(filtered.length > 0 ? filtered : [node], node);
          } else if (ev.metaKey || ev.ctrlKey) {
            const next = new Set(getSelectedArray().filter((n) => !(n === st.doc.root && getComp(n, 'Canvas'))));
            if (next.has(node)) {
              next.delete(node);
              const arr = Array.from(next);
              setSelection(arr.length > 0 ? arr : [st.doc.root], arr[arr.length - 1] ?? st.doc.root);
            } else {
              next.add(node);
              setSelection(Array.from(next), node);
            }
            st.lastClickedNode = node;
          } else {
            setSelection([node], node);
            st.lastClickedNode = node;
          }
        });
      });
    }

    /** 节点自身或任意祖先是否为 active: false */
    function isEffectivelyHidden(node) {
      if (!node || !st.doc?.root) return false;
      let cur = node;
      while (cur) {
        if (cur.active === false) return true;
        const p = findParentAndIndex(st.doc.root, cur);
        cur = p ? p.parent : null;
      }
      return false;
    }

    /** 收集「通往当前选中节点」的祖先链 + 选中节点自身，用于选中隐藏节点时自动临时预览 */
    function buildRevealSet() {
      const set = new Set();
      if (!st.doc?.root) return set;
      for (const sel of getSelectedArray()) {
        let cur = sel;
        while (cur) {
          set.add(cur);
          cur = st.parentMap.get(cur) ?? null;
        }
      }
      return set;
    }

    // ---------------- 中间画布预览（就地更新，零闪烁） ----------------

    /**
     * 编辑期画布点击命中规则（对齐 Unity Scene View）：
     * - 所有可见图形/控件节点（Image / RawImage / Text / Button / Slider / Toggle / InputField）
     *   无论运行时 raycastTarget 是否为 false，在编辑器画布里都可以直接点击选中；
     * - 仅跳过两类：
     *   1) 无任何图形/交互组件的纯空容器（避免透明容器挡住下方元素，仍可在层级树点选）；
     *   2) Button 内部纯 Text 子标签（点击按钮时直接选中并整体拖动 Button，单独调文字可在层级树点选）。
     */
    function isCanvasPickable(node) {
      if (node === st.doc?.root && getComp(node, 'Canvas')) return false;
      const comps = node.components ?? [];
      const hasVisualOrControl = comps.some(
        (c) =>
          c.enabled !== false &&
          (c.type === 'Image' ||
            c.type === 'RawImage' ||
            c.type === 'Text' ||
            c.type === 'Button' ||
            c.type === 'Slider' ||
            c.type === 'Toggle' ||
            c.type === 'InputField'),
      );
      if (!hasVisualOrControl) return false;

      const parentInfo = findParentAndIndex(st.doc?.root, node);
      if (
        parentInfo &&
        getComp(parentInfo.parent, 'Button') &&
        !getComp(node, 'Button') &&
        comps.every((c) => c.type === 'Text' || c.type === 'Shadow' || c.type === 'Outline')
      ) {
        return false;
      }
      return true;
    }

    function applyNodeBoxStyle(el, node) {
      const rect = st.rectMap.get(node);
      if (!rect) return;
      const parentX = rect.parentRect ? rect.parentRect.x : 0;
      const parentY = rect.parentRect ? rect.parentRect.y : 0;
      const isRoot = node === st.doc.root;
      el.style.left = `${isRoot ? rect.x : rect.x - parentX}px`;
      el.style.top = `${isRoot ? rect.y : rect.y - parentY}px`;
      el.style.width = `${rect.width}px`;
      el.style.height = `${rect.height}px`;
      const sliceEl = el.firstElementChild;
      if (sliceEl && sliceEl._slice) {
        applySlicedBorderWidth(sliceEl, sliceEl._slice, rect.width, rect.height);
      }
      const sx = node.rect?.localScale?.x ?? 1;
      const sy = node.rect?.localScale?.y ?? 1;
      if (sx !== 1 || sy !== 1) {
        el.style.transformOrigin = `${rect.pivotX * 100}% ${rect.pivotY * 100}%`;
        el.style.transform = `scale(${sx}, ${sy})`;
      } else {
        el.style.transform = '';
      }
    }

    function resolveZoom(viewport, w, h) {
      if (st.zoomMode === 'fit') return computeFitScale(viewport, w, h);
      if (st.zoomMode === 'custom') return clamp(st.zoom || 0.35, 0.1, 4);
      return Number(st.zoomMode) || 0.35;
    }

    function applyFrameViewportTransform(frame) {
      if (!frame) return;
      frame.style.transform = (st.panX || st.panY)
        ? `translate(${Math.round(st.panX)}px, ${Math.round(st.panY)}px)`
        : '';
    }

    function syncZoomSelect() {
      const sel = st.container?.querySelector('#ugui-zoom');
      if (!sel) return;
      let customOpt = sel.querySelector('option[value="custom"]');
      if (st.zoomMode === 'custom') {
        if (!customOpt) {
          customOpt = document.createElement('option');
          customOpt.value = 'custom';
          sel.appendChild(customOpt);
        }
        customOpt.textContent = `${Math.round(st.zoom * 100)}%`;
        sel.value = 'custom';
      } else {
        if (customOpt) customOpt.remove();
        sel.value = st.zoomMode;
      }
    }

    function startPanViewport(ev, viewportEl) {
      const frame = st.container?.querySelector('#ugui-canvas-frame');
      if (!frame) return;
      const startX = ev.clientX;
      const startY = ev.clientY;
      const origPanX = st.panX;
      const origPanY = st.panY;
      viewportEl.style.cursor = 'grabbing';

      const onMove = (mEv) => {
        st.panX = origPanX + (mEv.clientX - startX);
        st.panY = origPanY + (mEv.clientY - startY);
        applyFrameViewportTransform(frame);
      };
      const onUp = () => {
        viewportEl.style.cursor = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }

    /** 仅重算 RectTransform 并原地更新位置/尺寸/选框，不销毁重建 <img>，彻底杜绝闪烁 */
    function updateLayoutInPlace() {
      const viewport = st.container?.querySelector('#ugui-viewport');
      const frame = st.container?.querySelector('#ugui-canvas-frame');
      const inner = frame?.querySelector('.ugui-canvas-inner');
      if (!viewport || !frame || !inner || !st.doc?.root) {
        renderStage();
        return;
      }
      const { w, h } = designSize();
      st.zoom = resolveZoom(viewport, w, h);
      st.rectMap = resolveLayoutTree(st.doc.root, w, h);

      frame.style.width = `${Math.round(w * st.zoom)}px`;
      frame.style.height = `${Math.round(h * st.zoom)}px`;
      applyFrameViewportTransform(frame);
      inner.style.width = `${w}px`;
      inner.style.height = `${h}px`;
      inner.style.transform = `scale(${st.zoom})`;

      for (const [node, el] of st.nodeElMap.entries()) {
        applyNodeBoxStyle(el, node);
      }
      renderSelectionOverlay();
    }

    /** 在画布上层渲染选中框与 8 方向缩放句柄（选中框本身 pointer-events: none，不遮挡下层子节点点击） */
    function renderSelectionOverlay() {
      const frame = st.container?.querySelector('#ugui-canvas-frame');
      if (!frame) return;
      let overlay = frame.querySelector('.ugui-overlay');
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.className = 'ugui-overlay';
        frame.appendChild(overlay);
      }
      overlay.innerHTML = '';

      const selected = getSelectedArray().filter((n) => !(n === st.doc?.root && getComp(n, 'Canvas')));
      if (selected.length === 0) return;

      const z = st.zoom;
      const isMulti = selected.length > 1;
      const primary = st.selectedNode && selected.includes(st.selectedNode) ? st.selectedNode : selected[selected.length - 1];

      for (const node of selected) {
        const rect = st.rectMap.get(node);
        if (!rect) continue;
        const isPrimary = node === primary;
        const hiddenPreview = isEffectivelyHidden(node);

        const left = rect.x * z;
        const top = rect.y * z;
        const width = Math.max(2, rect.width * z);
        const height = Math.max(2, rect.height * z);

        const box = document.createElement('div');
        box.className = isPrimary ? 'ugui-sel-box' : 'ugui-sel-box secondary';
        box.style.left = `${left}px`;
        box.style.top = `${top}px`;
        box.style.width = `${width}px`;
        box.style.height = `${height}px`;

        if (isPrimary) {
          const label = document.createElement('div');
          label.className = 'ugui-sel-label';
          label.textContent = isMulti
            ? `已选 ${selected.length} 项 · ${node.name}`
            : `${node.name} (${Math.round(rect.width)}×${Math.round(rect.height)})${hiddenPreview ? ' [隐藏]' : ''}`;
          if (hiddenPreview && !isMulti) label.style.background = '#9e6a03';
          if (left + 180 > frame.clientWidth) {
            label.style.left = 'auto';
            label.style.right = '-2px';
          }
          box.appendChild(label);

          if (!isMulti) {
            const handles = [
              ['nw', '0%', '0%'], ['n', '50%', '0%'], ['ne', '100%', '0%'],
              ['w', '0%', '50%'],                     ['e', '100%', '50%'],
              ['sw', '0%', '100%'], ['s', '50%', '100%'], ['se', '100%', '100%'],
            ];
            for (const [dir, hx, hy] of handles) {
              const hEl = document.createElement('div');
              hEl.className = 'ugui-handle';
              hEl.dataset.dir = dir;
              hEl.style.left = hx;
              hEl.style.top = hy;
              hEl.title = '拖动调整大小';
              hEl.addEventListener('pointerdown', (ev) => {
                ev.stopPropagation();
                ev.preventDefault();
                startResizeNode(ev, node, dir);
              });
              box.appendChild(hEl);
            }
          }
        }
        overlay.appendChild(box);
      }
    }

    function renderStage() {
      const viewport = st.container?.querySelector('#ugui-viewport');
      const frame = st.container?.querySelector('#ugui-canvas-frame');
      if (!viewport || !frame || !st.doc?.root) return;

      const { w, h } = designSize();
      st.zoom = resolveZoom(viewport, w, h);
      st.rectMap = resolveLayoutTree(st.doc.root, w, h);
      st.nodeElMap.clear();
      st.paintOrder = [];

      frame.style.width = `${Math.round(w * st.zoom)}px`;
      frame.style.height = `${Math.round(h * st.zoom)}px`;
      applyFrameViewportTransform(frame);

      const inner = document.createElement('div');
      inner.className = 'ugui-canvas-inner';
      inner.style.width = `${w}px`;
      inner.style.height = `${h}px`;
      inner.style.transform = `scale(${st.zoom})`;
      inner.style.transformOrigin = 'top left';

      const revealSet = buildRevealSet();

      function buildEl(node, parentAlpha, parentHidden, underSelected) {
        const selfHidden = node.active === false;
        const hiddenNow = parentHidden || selfHidden;
        const isSelectedSubtree = underSelected || st.selectedNodes.has(node);
        if (hiddenNow && !st.showHidden && !revealSet.has(node) && !isSelectedSubtree) return null;
        const rect = st.rectMap.get(node);
        if (!rect) return null;

        const cg = getComp(node, 'CanvasGroup');
        const alpha = parentAlpha * (cg && cg.enabled !== false ? (cg.alpha ?? 1) : 1);

        const el = document.createElement('div');
        el.className = 'ugui-node';
        if (st.showGuides) el.classList.add('guide');
        if (selfHidden) el.classList.add('ghost');
        if (!isCanvasPickable(node)) el.classList.add('no-raycast');
        el.dataset.nid = st.nodeIdMap.get(node);
        st.nodeElMap.set(node, el);
        applyNodeBoxStyle(el, node);

        if (getComp(node, 'RectMask2D') || getComp(node, 'Mask')) {
          el.style.overflow = 'hidden';
        }

        const img = getComp(node, 'Image');
        const rawImg = getComp(node, 'RawImage');
        const txt = getComp(node, 'Text');
        const shadow = getComp(node, 'Shadow');
        const outline = getComp(node, 'Outline');

        if (img && img.enabled !== false) {
          const url = resToUrl(img.sprite);
          if (url) {
            const slice = (img.imageType === 'Sliced' || img.imageType === 'Tiled') ? resolveImageSlice(img) : null;
            if (slice) {
              const sliceEl = document.createElement('div');
              sliceEl.className = 'ugui-sliced-img';
              sliceEl._slice = slice;
              sliceEl.style.position = 'absolute';
              sliceEl.style.inset = '0';
              sliceEl.style.boxSizing = 'border-box';
              sliceEl.style.borderStyle = 'solid';
              sliceEl.style.borderColor = 'transparent';
              sliceEl.style.borderImageSource = `url("${url.replace(/["\\]/g, '\\$&')}")`;
              sliceEl.style.borderImageSlice = `${slice.top} ${slice.right} ${slice.bottom} ${slice.left} fill`;
              sliceEl.style.borderImageRepeat = img.imageType === 'Tiled' ? 'repeat' : 'stretch';
              sliceEl.style.opacity = String(clamp(parseColor(img.color).a * alpha, 0, 1));
              sliceEl.style.pointerEvents = 'none';
              applySlicedBorderWidth(sliceEl, slice, rect.width, rect.height);
              el.appendChild(sliceEl);
            } else {
              const imgEl = document.createElement('img');
              imgEl.src = url;
              imgEl.draggable = false;
              imgEl.style.width = '100%';
              imgEl.style.height = '100%';
              imgEl.style.objectFit = img.preserveAspect ? 'contain' : 'fill';
              imgEl.style.opacity = String(clamp(parseColor(img.color).a * alpha, 0, 1));
              imgEl.style.pointerEvents = 'none';
              if (img.imageType === 'Filled' && img.fillAmount !== undefined) {
                const pct = clamp(Number(img.fillAmount), 0, 1) * 100;
                imgEl.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
              }
              el.appendChild(imgEl);
            }
          } else {
            el.style.background = colorToCss(img.color ?? '#ffffff', alpha);
            if (img.imageType === 'Filled' && img.fillAmount !== undefined) {
              const pct = clamp(Number(img.fillAmount), 0, 1) * 100;
              el.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
            }
          }
        } else if (rawImg && rawImg.enabled !== false) {
          const url = resToUrl(rawImg.texture);
          if (url) {
            const imgEl = document.createElement('img');
            imgEl.src = url;
            imgEl.draggable = false;
            imgEl.style.width = '100%';
            imgEl.style.height = '100%';
            imgEl.style.objectFit = 'fill';
            imgEl.style.opacity = String(clamp(parseColor(rawImg.color).a * alpha, 0, 1));
            imgEl.style.pointerEvents = 'none';
            el.appendChild(imgEl);
          } else {
            el.style.background = colorToCss(rawImg.color ?? '#ffffff', alpha);
          }
        }

        if (txt && txt.enabled !== false) {
          const tEl = document.createElement('div');
          const fl = alignmentToFlex(txt.alignment);
          tEl.className = 'ugui-text-layer';
          tEl.style.justifyContent = fl.justify;
          tEl.style.alignItems = fl.align;
          tEl.style.textAlign = fl.textAlign;
          tEl.style.fontSize = `${txt.fontSize ?? 28}px`;
          tEl.style.fontWeight = txt.fontWeight === 'bold' || txt.fontStyle === 'Bold' || txt.fontStyle === 'BoldAndItalic' ? '700' : '400';
          tEl.style.fontStyle = txt.fontStyle === 'Italic' || txt.fontStyle === 'BoldAndItalic' ? 'italic' : 'normal';
          tEl.style.lineHeight = String((txt.lineSpacing ?? 1) * 1.35);
          tEl.style.color = colorToCss(txt.color ?? '#ffffff', alpha);
          if (txt.horizontalOverflow === 'Overflow') tEl.style.whiteSpace = 'pre';
          else tEl.style.whiteSpace = 'pre-wrap';

          const shadows = [];
          if (txt.outlineWidth > 0) {
            const oc = colorToCss(txt.outlineColor ?? '#000000', alpha);
            const ow = txt.outlineWidth;
            shadows.push(`${ow}px 0 0 ${oc}`, `${-ow}px 0 0 ${oc}`, `0 ${ow}px 0 ${oc}`, `0 ${-ow}px 0 ${oc}`);
          }
          if (outline && outline.enabled !== false) {
            const oc = colorToCss(outline.effectColor ?? '#00000080', alpha);
            const dx = outline.effectDistance?.x ?? 2;
            const dy = outline.effectDistance?.y ?? 2;
            shadows.push(`${dx}px ${dy}px 0 ${oc}`, `${-dx}px ${dy}px 0 ${oc}`, `${dx}px ${-dy}px 0 ${oc}`, `${-dx}px ${-dy}px 0 ${oc}`);
          }
          if (shadow && shadow.enabled !== false) {
            const sc = colorToCss(shadow.effectColor ?? '#00000080', alpha);
            const dx = shadow.effectDistance?.x ?? 2;
            const dy = shadow.effectDistance?.y ?? 2;
            shadows.push(`${dx}px ${dy}px 0 ${sc}`);
          }
          if (shadows.length) tEl.style.textShadow = shadows.join(', ');
          tEl.textContent = txt.text ?? '';
          el.appendChild(tEl);
        }

        // 记录屏幕绘制顺序，供画布统一拾取（支持父子穿透与重叠循环选中）
        if (isCanvasPickable(node)) {
          st.paintOrder.push(node);
        }

        for (const child of node.children ?? []) {
          const childEl = buildEl(child, alpha, hiddenNow, isSelectedSubtree);
          if (childEl) el.appendChild(childEl);
        }
        return el;
      }

      const rootEl = buildEl(st.doc.root, 1, false, false);
      if (rootEl) inner.appendChild(rootEl);
      frame.innerHTML = '';
      frame.appendChild(inner);
      renderSelectionOverlay();
    }

    function startMoveNodes(ev, nodes, options = {}) {
      const targets = nodes.map((n) => {
        const r = ensureRect(n);
        return { node: n, r, origX: r.anchoredPosition.x ?? 0, origY: r.anchoredPosition.y ?? 0 };
      });
      const startX = ev.clientX;
      const startY = ev.clientY;
      let moved = false;
      let rafId = 0;

      const onMove = (mEv) => {
        const dx = (mEv.clientX - startX) / st.zoom;
        const dy = (mEv.clientY - startY) / st.zoom;
        if (!moved && Math.abs(mEv.clientX - startX) < 3 && Math.abs(mEv.clientY - startY) < 3) return;
        if (!moved) {
          moved = true;
          pushUndo();
          st.inDragGesture = true;
        }
        for (const item of targets) {
          item.r.anchoredPosition.x = Math.round(item.origX + dx);
          item.r.anchoredPosition.y = Math.round(item.origY + dy);
        }
        markDirty();
        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            updateLayoutInPlace();
            syncRectInputs();
          });
        }
      };
      const onUp = () => {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        if (moved) {
          st.inDragGesture = false;
          st.skipNextAutoUndo = false;
          syncCommittedState();
          updateLayoutInPlace();
          syncRectInputs();
        } else if (options.onClickWithoutDrag) {
          options.onClickWithoutDrag();
        }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }

    function startMarqueeSelect(ev, additive) {
      const frame = st.container?.querySelector('#ugui-canvas-frame');
      if (!frame) return;
      const frameRect = frame.getBoundingClientRect();
      const startClientX = ev.clientX;
      const startClientY = ev.clientY;
      const startX = (startClientX - frameRect.left) / st.zoom;
      const startY = (startClientY - frameRect.top) / st.zoom;
      let dragging = false;
      let boxEl = null;

      const onMove = (mEv) => {
        if (!dragging && Math.abs(mEv.clientX - startClientX) < 4 && Math.abs(mEv.clientY - startClientY) < 4) return;
        if (!dragging) {
          dragging = true;
          boxEl = document.createElement('div');
          boxEl.className = 'ugui-marquee';
          frame.appendChild(boxEl);
        }
        const curX = (mEv.clientX - frameRect.left) / st.zoom;
        const curY = (mEv.clientY - frameRect.top) / st.zoom;
        const left = Math.min(startX, curX) * st.zoom;
        const top = Math.min(startY, curY) * st.zoom;
        const width = Math.abs(curX - startX) * st.zoom;
        const height = Math.abs(curY - startY) * st.zoom;
        boxEl.style.left = `${left}px`;
        boxEl.style.top = `${top}px`;
        boxEl.style.width = `${width}px`;
        boxEl.style.height = `${height}px`;
      };

      const onUp = (uEv) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (boxEl) boxEl.remove();

        if (!dragging) {
          if (!additive && st.doc?.root) {
            setSelection([st.doc.root], st.doc.root);
          }
          return;
        }
        const endX = (uEv.clientX - frameRect.left) / st.zoom;
        const endY = (uEv.clientY - frameRect.top) / st.zoom;
        const marquee = {
          x: Math.min(startX, endX),
          y: Math.min(startY, endY),
          width: Math.abs(endX - startX),
          height: Math.abs(endY - startY),
        };
        const hitNodes = st.paintOrder.filter((n) => {
          const r = st.rectMap.get(n);
          return r && rectIntersects(marquee, r);
        });
        if (additive) {
          const next = new Set(getSelectedArray().filter((n) => !(n === st.doc.root && getComp(n, 'Canvas'))));
          for (const n of hitNodes) next.add(n);
          const arr = Array.from(next);
          if (arr.length > 0) setSelection(arr, arr[arr.length - 1]);
        } else if (hitNodes.length > 0) {
          setSelection(hitNodes, hitNodes[hitNodes.length - 1]);
        } else if (st.doc?.root) {
          setSelection([st.doc.root], st.doc.root);
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }

    /** 8 方向缩放（严格按 pivot 补偿 anchoredPosition，保证对侧边固定不动、拖拽边 1:1 跟随鼠标） */
    function startResizeNode(ev, node, dir) {
      const r = ensureRect(node);
      const rect = st.rectMap.get(node);
      const startX = ev.clientX;
      const startY = ev.clientY;
      const origPosX = r.anchoredPosition.x ?? 0;
      const origPosY = r.anchoredPosition.y ?? 0;
      const origSizeX = r.sizeDelta.x ?? 100;
      const origSizeY = r.sizeDelta.y ?? 100;
      const origW = rect?.width ?? origSizeX;
      const origH = rect?.height ?? origSizeY;
      const px = r.pivot.x ?? 0.5;
      const py = r.pivot.y ?? 0.5;
      const minW = 8;
      const minH = 8;
      let moved = false;
      let rafId = 0;

      const hasE = dir.includes('e');
      const hasW = dir.includes('w');
      const hasS = dir.includes('s');
      const hasN = dir.includes('n');

      const onMove = (mEv) => {
        if (!moved && Math.abs(mEv.clientX - startX) < 2 && Math.abs(mEv.clientY - startY) < 2) return;
        if (!moved) {
          moved = true;
          pushUndo();
          st.inDragGesture = true;
        }
        const dx = (mEv.clientX - startX) / st.zoom;
        const dy = (mEv.clientY - startY) / st.zoom;

        let dW = 0;
        let dPosX = 0;
        if (hasE) {
          dW = Math.max(minW - origW, dx);
          dPosX = px * dW;
        } else if (hasW) {
          dW = Math.max(minW - origW, -dx);
          dPosX = -(1 - px) * dW;
        }

        let dH = 0;
        let dPosY = 0;
        if (hasS) {
          dH = Math.max(minH - origH, dy);
          dPosY = py * dH;
        } else if (hasN) {
          dH = Math.max(minH - origH, -dy);
          dPosY = -(1 - py) * dH;
        }

        r.sizeDelta.x = Math.round(origSizeX + dW);
        r.sizeDelta.y = Math.round(origSizeY + dH);
        r.anchoredPosition.x = Math.round(origPosX + dPosX);
        r.anchoredPosition.y = Math.round(origPosY + dPosY);
        markDirty();

        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            updateLayoutInPlace();
            syncRectInputs();
          });
        }
      };
      const onUp = () => {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        if (moved) {
          st.inDragGesture = false;
          st.skipNextAutoUndo = false;
          syncCommittedState();
          updateLayoutInPlace();
          syncRectInputs();
        }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }

    function syncRectInputs() {
      const body = st.container?.querySelector('#ugui-inspector-body');
      if (!body || st.inspectorTab !== 'props') return;
      const selected = getSelectedArray();
      if (selected.length > 1) {
        const setMixed = (sel, getter) => {
          const el = body.querySelector(sel);
          if (!el) return;
          const res = commonNumber(selected, getter);
          el.value = res.mixed ? '' : String(res.value);
          el.placeholder = res.mixed ? '混合' : '';
        };
        setMixed('#um-pos-x', (n) => ensureRect(n).anchoredPosition.x ?? 0);
        setMixed('#um-pos-y', (n) => ensureRect(n).anchoredPosition.y ?? 0);
        setMixed('#um-size-x', (n) => ensureRect(n).sizeDelta.x ?? 100);
        setMixed('#um-size-y', (n) => ensureRect(n).sizeDelta.y ?? 100);
        return;
      }
      const node = st.selectedNode;
      if (!node) return;
      const r = ensureRect(node);
      const off = getOffsets(r);
      const setVal = (sel, val) => { const el = body.querySelector(sel); if (el) el.value = String(val); };
      setVal('#u-pos-x', r.anchoredPosition.x ?? 0);
      setVal('#u-pos-y', r.anchoredPosition.y ?? 0);
      setVal('#u-size-x', r.sizeDelta.x ?? 100);
      setVal('#u-size-y', r.sizeDelta.y ?? 100);
      setVal('#u-off-left', off.left);
      setVal('#u-off-right', off.right);
      setVal('#u-off-top', off.top);
      setVal('#u-off-bottom', off.bottom);
    }

    function commonNumber(items, getter) {
      let first;
      for (let i = 0; i < items.length; i++) {
        const v = Number(getter(items[i]));
        if (i === 0) first = v;
        else if (Math.abs(v - first) > 0.001) return { mixed: true, value: undefined };
      }
      return { mixed: false, value: first };
    }

    function commonValue(items, getter) {
      let first;
      for (let i = 0; i < items.length; i++) {
        const v = getter(items[i]);
        if (i === 0) first = v;
        else if (v !== first) return { mixed: true, value: undefined };
      }
      return { mixed: false, value: first };
    }

    function commonColor(items, getter) {
      let first;
      for (let i = 0; i < items.length; i++) {
        const c = parseColor(getter(items[i]));
        const key = `${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${Math.round(c.a * 100)}`;
        if (i === 0) first = { key, hex: colorToHex6(c), raw: getter(items[i]) ?? '#ffffff' };
        else if (key !== first.key) return { mixed: true, value: first.raw };
      }
      return { mixed: false, value: first?.raw ?? '#ffffff' };
    }

    function alignSelectedNodes(nodes, mode) {
      const movable = getTopLevelSelected(nodes).filter((n) => !(n === st.doc?.root && getComp(n, 'Canvas')));
      const entries = movable.map((n) => ({ node: n, rect: st.rectMap.get(n) })).filter((e) => e.rect && e.rect.parentRect);
      if (entries.length < 2) return;

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const { rect } of entries) {
        if (rect.x < minX) minX = rect.x;
        if (rect.x + rect.width > maxX) maxX = rect.x + rect.width;
        if (rect.y < minY) minY = rect.y;
        if (rect.y + rect.height > maxY) maxY = rect.y + rect.height;
      }
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;

      pushUndo();
      for (const { node, rect } of entries) {
        const r = ensureRect(node);
        let dx = 0;
        let dy = 0;
        if (mode === 'left') dx = minX - rect.x;
        else if (mode === 'hcenter') dx = midX - (rect.x + rect.width / 2);
        else if (mode === 'right') dx = maxX - (rect.x + rect.width);
        else if (mode === 'top') dy = minY - rect.y;
        else if (mode === 'vcenter') dy = midY - (rect.y + rect.height / 2);
        else if (mode === 'bottom') dy = maxY - (rect.y + rect.height);
        if (dx !== 0) r.anchoredPosition.x = Math.round((r.anchoredPosition.x ?? 0) + dx);
        if (dy !== 0) r.anchoredPosition.y = Math.round((r.anchoredPosition.y ?? 0) + dy);
      }
      markDirty();
      updateLayoutInPlace();
      syncRectInputs();
    }

    function renderMultiInspector(body, nodes) {
      const imgs = imageAssetsList();
      const activeState = commonValue(nodes, (n) => n.active !== false);
      const posX = commonNumber(nodes, (n) => ensureRect(n).anchoredPosition.x ?? 0);
      const posY = commonNumber(nodes, (n) => ensureRect(n).anchoredPosition.y ?? 0);
      const sizeX = commonNumber(nodes, (n) => ensureRect(n).sizeDelta.x ?? 100);
      const sizeY = commonNumber(nodes, (n) => ensureRect(n).sizeDelta.y ?? 100);
      const aMinX = commonNumber(nodes, (n) => ensureRect(n).anchorMin.x ?? 0.5);
      const aMinY = commonNumber(nodes, (n) => ensureRect(n).anchorMin.y ?? 0.5);
      const aMaxX = commonNumber(nodes, (n) => ensureRect(n).anchorMax.x ?? 0.5);
      const aMaxY = commonNumber(nodes, (n) => ensureRect(n).anchorMax.y ?? 0.5);
      const pivX = commonNumber(nodes, (n) => ensureRect(n).pivot.x ?? 0.5);
      const pivY = commonNumber(nodes, (n) => ensureRect(n).pivot.y ?? 0.5);
      const sclX = commonNumber(nodes, (n) => ensureRect(n).localScale?.x ?? 1);
      const sclY = commonNumber(nodes, (n) => ensureRect(n).localScale?.y ?? 1);
      const rot = commonNumber(nodes, (n) => ensureRect(n).localRotation ?? 0);

      const hMode = !aMinX.mixed && !aMaxX.mixed ? detectAxisMode(aMinX.value, aMaxX.value, RT_H_MODES) : 'custom';
      const vMode = !aMinY.mixed && !aMaxY.mixed ? detectAxisMode(aMinY.value, aMaxY.value, RT_V_MODES) : 'custom';

      const popupHtml = st.presetPopupOpen ? `
        <div class="rt-popup" id="rt-popup">
          <div class="rt-popup-title">批量 Anchor Presets (${nodes.length} 个节点)</div>
          <div class="rt-popup-tip">直接点击：改 Anchor（保持各自位置） · Shift：同时改 Pivot · Alt：归位/铺满</div>
          <div class="rt-popup-grid">
            <div></div>
            ${RT_H_MODES.map((m) => `<div class="rt-popup-hdr">${m.label}</div>`).join('')}
            ${RT_V_MODES.map((vm, vi) => `
              <div class="rt-popup-hdr">${vm.label}</div>
              ${RT_H_MODES.map((hm, hi) => `
                <button class="rt-popup-cell ${hMode === hm.id && vMode === vm.id ? 'active' : ''}"
                  data-rt-h="${hi}" data-rt-v="${vi}" title="${hm.label} / ${vm.label}">
                  ${renderAnchorIconSvg(hm.id, vm.id)}
                </button>
              `).join('')}
            `).join('')}
          </div>
        </div>
      ` : '';

      const numAttr = (res) => (res.mixed ? 'value="" placeholder="混合"' : `value="${res.value}"`);
      const chips = nodes.slice(0, 8).map((n) => `<span class="ugui-multi-chip" data-pick-nid="${st.nodeIdMap.get(n)}" title="点击切换为单选 ${esc(n.name)}">${esc(n.name)}</span>`).join('')
        + (nodes.length > 8 ? `<span class="ugui-multi-chip" style="cursor:default">+${nodes.length - 8}</span>` : '');

      // 找出所有选中节点共同拥有的组件类型
      const primary = st.selectedNode && nodes.includes(st.selectedNode) ? st.selectedNode : nodes[0];
      const seenTypes = new Set();
      const sharedTypes = [];
      for (const c of primary.components ?? []) {
        if (seenTypes.has(c.type)) continue;
        seenTypes.add(c.type);
        if (nodes.every((n) => getComp(n, c.type))) sharedTypes.push(c.type);
      }

      const renderSharedCompCard = (type, idx) => {
        const p = `mc${idx}`;
        const list = nodes.map((n) => getComp(n, type));
        const enabledState = commonValue(list, (c) => c.enabled !== false);
        let inner = '';

        if (type === 'Image') {
          const sp = commonValue(list, (c) => c.sprite ?? '');
          const col = commonColor(list, (c) => c.color ?? '#ffffff');
          const imgType = commonValue(list, (c) => c.imageType ?? 'Simple');
          const fillAmt = commonNumber(list, (c) => c.fillAmount ?? 1);
          const preserve = commonValue(list, (c) => Boolean(c.preserveAspect));
          const raycast = commonValue(list, (c) => c.raycastTarget !== false);
          inner = `
            <label>贴图 (res://)
              <input id="${p}-sprite" list="ugui-img-list" value="${sp.mixed ? '' : esc(sp.value)}" placeholder="${sp.mixed ? '混合（输入后统一替换）' : '留空为纯色块'}" />
            </label>
            <datalist id="ugui-img-list">${imgs.map((u) => `<option value="${esc(u)}"></option>`).join('')}</datalist>
            ${colorField(`${p}-color`, col.mixed ? '颜色（混合）' : '颜色', col.value)}
            <div class="ugui-grid2">
              <label>类型
                <select id="${p}-imageType">
                  ${imgType.mixed ? '<option value="" selected>— 混合 —</option>' : ''}
                  ${['Simple', 'Sliced', 'Tiled', 'Filled'].map((t) => `<option value="${t}" ${!imgType.mixed && imgType.value === t ? 'selected' : ''}>${t}</option>`).join('')}
                </select>
              </label>
              <label>填充量 (0~1)
                <input type="number" min="0" max="1" step="0.05" id="${p}-fillAmount" ${numAttr(fillAmt)} />
              </label>
            </div>
            <div class="row" style="margin-top:6px">
              <label class="ugui-check"><input type="checkbox" id="${p}-preserveAspect" ${!preserve.mixed && preserve.value ? 'checked' : ''} /> 保持比例</label>
              <label class="ugui-check"><input type="checkbox" id="${p}-raycastTarget" ${!raycast.mixed && raycast.value ? 'checked' : ''} /> 射线检测</label>
            </div>
          `;
        } else if (type === 'RawImage') {
          const tex = commonValue(list, (c) => c.texture ?? '');
          const col = commonColor(list, (c) => c.color ?? '#ffffff');
          const raycast = commonValue(list, (c) => c.raycastTarget !== false);
          inner = `
            <label>贴图 (res://)
              <input id="${p}-texture" list="ugui-img-list" value="${tex.mixed ? '' : esc(tex.value)}" placeholder="${tex.mixed ? '混合' : ''}" />
            </label>
            <datalist id="ugui-img-list">${imgs.map((u) => `<option value="${esc(u)}"></option>`).join('')}</datalist>
            ${colorField(`${p}-color`, col.mixed ? '颜色（混合）' : '颜色', col.value)}
            <label class="ugui-check" style="margin-top:6px"><input type="checkbox" id="${p}-raycastTarget" ${!raycast.mixed && raycast.value ? 'checked' : ''} /> 射线检测</label>
          `;
        } else if (type === 'Text') {
          const fs = commonNumber(list, (c) => c.fontSize ?? 28);
          const fw = commonValue(list, (c) => c.fontWeight ?? 'normal');
          const align = commonValue(list, (c) => c.alignment ?? 'MiddleCenter');
          const ls = commonNumber(list, (c) => c.lineSpacing ?? 1);
          const col = commonColor(list, (c) => c.color ?? '#ffffff');
          const ow = commonNumber(list, (c) => c.outlineWidth ?? 0);
          const ho = commonValue(list, (c) => c.horizontalOverflow ?? 'Wrap');
          const oc = commonColor(list, (c) => c.outlineColor ?? '#000000');
          const rt = commonValue(list, (c) => Boolean(c.supportRichText));
          const raycast = commonValue(list, (c) => c.raycastTarget !== false);
          inner = `
            <div class="ugui-grid2">
              <label>字号<input type="number" min="8" max="200" step="1" id="${p}-fontSize" ${numAttr(fs)} /></label>
              <label>字重
                <select id="${p}-fontWeight">
                  ${fw.mixed ? '<option value="" selected>— 混合 —</option>' : ''}
                  <option value="normal" ${!fw.mixed && fw.value === 'normal' ? 'selected' : ''}>Normal</option>
                  <option value="bold" ${!fw.mixed && fw.value === 'bold' ? 'selected' : ''}>Bold</option>
                </select>
              </label>
              <label>对齐
                <select id="${p}-alignment">
                  ${align.mixed ? '<option value="" selected>— 混合 —</option>' : ''}
                  ${ALIGNMENTS.map((a) => `<option value="${a}" ${!align.mixed && align.value === a ? 'selected' : ''}>${a}</option>`).join('')}
                </select>
              </label>
              <label>行距<input type="number" min="0.5" max="3" step="0.1" id="${p}-lineSpacing" ${numAttr(ls)} /></label>
            </div>
            ${colorField(`${p}-color`, col.mixed ? '文字颜色（混合）' : '文字颜色', col.value)}
            <div class="ugui-grid2">
              <label>描边宽度<input type="number" min="0" max="20" step="0.5" id="${p}-outlineWidth" ${numAttr(ow)} /></label>
              <label>水平溢出
                <select id="${p}-horizontalOverflow">
                  ${ho.mixed ? '<option value="" selected>— 混合 —</option>' : ''}
                  <option value="Wrap" ${!ho.mixed && ho.value === 'Wrap' ? 'selected' : ''}>Wrap</option>
                  <option value="Overflow" ${!ho.mixed && ho.value === 'Overflow' ? 'selected' : ''}>Overflow</option>
                </select>
              </label>
            </div>
            ${colorField(`${p}-outlineColor`, oc.mixed ? '描边颜色（混合）' : '描边颜色', oc.value)}
            <div class="row" style="margin-top:6px">
              <label class="ugui-check"><input type="checkbox" id="${p}-supportRichText" ${!rt.mixed && rt.value ? 'checked' : ''} /> 富文本</label>
              <label class="ugui-check"><input type="checkbox" id="${p}-raycastTarget" ${!raycast.mixed && raycast.value ? 'checked' : ''} /> 射线检测</label>
            </div>
          `;
        } else if (type === 'Button') {
          const inter = commonValue(list, (c) => c.interactable !== false);
          const trans = commonValue(list, (c) => c.transition ?? 'colorTint');
          inner = `
            <div class="ugui-grid2">
              <label>过渡模式
                <select id="${p}-transition">
                  ${trans.mixed ? '<option value="" selected>— 混合 —</option>' : ''}
                  ${['none', 'colorTint', 'spriteSwap'].map((t) => `<option value="${t}" ${!trans.mixed && trans.value === t ? 'selected' : ''}>${t}</option>`).join('')}
                </select>
              </label>
              <label class="ugui-check" style="align-self:end;padding-bottom:6px"><input type="checkbox" id="${p}-interactable" ${!inter.mixed && inter.value ? 'checked' : ''} /> 可交互</label>
            </div>
          `;
        } else if (type === 'CanvasGroup') {
          const alpha = commonNumber(list, (c) => c.alpha ?? 1);
          const inter = commonValue(list, (c) => c.interactable !== false);
          const blocks = commonValue(list, (c) => c.blocksRaycasts !== false);
          inner = `
            <label>透明度<input type="number" min="0" max="1" step="0.05" id="${p}-alpha" ${numAttr(alpha)} /></label>
            <div class="row" style="margin-top:6px">
              <label class="ugui-check"><input type="checkbox" id="${p}-interactable" ${!inter.mixed && inter.value ? 'checked' : ''} /> 可交互</label>
              <label class="ugui-check"><input type="checkbox" id="${p}-blocksRaycasts" ${!blocks.mixed && blocks.value ? 'checked' : ''} /> 阻挡射线</label>
            </div>
          `;
        } else if (type === 'Shadow' || type === 'Outline') {
          const col = commonColor(list, (c) => c.effectColor ?? '#00000080');
          const dx = commonNumber(list, (c) => c.effectDistance?.x ?? 2);
          const dy = commonNumber(list, (c) => c.effectDistance?.y ?? 2);
          inner = `
            ${colorField(`${p}-effectColor`, col.mixed ? '效果颜色（混合）' : '效果颜色', col.value)}
            <div class="ugui-grid2">
              <label>偏移 X<input type="number" step="1" id="${p}-dx" ${numAttr(dx)} /></label>
              <label>偏移 Y<input type="number" step="1" id="${p}-dy" ${numAttr(dy)} /></label>
            </div>
          `;
        } else {
          inner = `<div class="hint" style="margin:0">共同拥有 ${esc(type)}（点击上方节点标签可单独编辑详细参数）</div>`;
        }

        return `
          <div class="ugui-sec ugui-comp-card">
            <div class="ugui-sec-head">
              <label class="ugui-check"><input type="checkbox" data-mcomp-enable="${idx}" ${!enabledState.mixed && enabledState.value ? 'checked' : ''} /> <b>${esc(type)}</b> <span class="hint" style="margin:0;font-weight:400">(共同)</span></label>
            </div>
            ${inner}
          </div>
        `;
      };

      const deletableCount = getTopLevelSelected(nodes).filter((n) => n !== st.doc.root).length;

      body.innerHTML = `
        <div class="ugui-sec">
          <div class="row" style="align-items:center">
            <strong style="font-size:12px">已选中 ${nodes.length} 个节点</strong>
            <span class="grow"></span>
            ${deletableCount > 0 ? `<button id="um-del" class="danger" style="padding:3px 8px;font-size:11px">批量删除 (${deletableCount})</button>` : ''}
          </div>
          <div class="ugui-multi-chips">${chips}</div>
          <div class="row" style="margin-top:8px">
            <label class="ugui-check"><input type="checkbox" id="um-active" ${!activeState.mixed && activeState.value ? 'checked' : ''} /> 激活显示</label>
            <span class="grow"></span>
            <span class="hint" style="margin:0">提示：点重叠处可穿透循环选下层</span>
          </div>
        </div>

        <div class="ugui-sec">
          <div class="ugui-sec-head"><span>批量对齐</span></div>
          <div class="ugui-align-bar">
            <button data-align="left" title="左对齐">左</button>
            <button data-align="hcenter" title="水平居中">横中</button>
            <button data-align="right" title="右对齐">右</button>
            <button data-align="top" title="顶对齐">顶</button>
            <button data-align="vcenter" title="垂直居中">纵中</button>
            <button data-align="bottom" title="底对齐">底</button>
          </div>
        </div>

        <div class="ugui-sec">
          <div class="ugui-sec-head"><span>Rect Transform（批量）</span></div>
          <div class="rt-top">
            <div class="rt-preset-wrap">
              <div class="rt-preset-h">${hMode}</div>
              <div class="rt-preset-mid">
                <div class="rt-preset-v">${vMode}</div>
                <button class="rt-preset-box" id="rt-preset-btn" title="批量设置 Anchor 预设">${renderAnchorIconSvg(hMode, vMode)}</button>
              </div>
              ${popupHtml}
            </div>
            <div class="rt-fields-2x2">
              <label>Pos X<input type="number" step="1" id="um-pos-x" ${numAttr(posX)} /></label>
              <label>Pos Y<input type="number" step="1" id="um-pos-y" ${numAttr(posY)} /></label>
              <label>Width<input type="number" step="1" id="um-size-x" ${numAttr(sizeX)} /></label>
              <label>Height<input type="number" step="1" id="um-size-y" ${numAttr(sizeY)} /></label>
            </div>
          </div>

          <div class="rt-fold" id="rt-anchors-toggle">${st.anchorsExpanded ? '▾' : '▸'} Anchors</div>
          ${st.anchorsExpanded ? `
            <div class="rt-row">
              <span class="rt-row-lbl indent">Min</span>
              <div class="rt-xy">
                <div class="rt-axis"><span>X</span><input type="number" step="0.05" min="0" max="1" id="um-amin-x" ${numAttr(aMinX)} /></div>
                <div class="rt-axis"><span>Y</span><input type="number" step="0.05" min="0" max="1" id="um-amin-y" ${numAttr(aMinY)} /></div>
              </div>
            </div>
            <div class="rt-row">
              <span class="rt-row-lbl indent">Max</span>
              <div class="rt-xy">
                <div class="rt-axis"><span>X</span><input type="number" step="0.05" min="0" max="1" id="um-amax-x" ${numAttr(aMaxX)} /></div>
                <div class="rt-axis"><span>Y</span><input type="number" step="0.05" min="0" max="1" id="um-amax-y" ${numAttr(aMaxY)} /></div>
              </div>
            </div>
          ` : ''}

          <div class="rt-row" style="margin-top:8px">
            <span class="rt-row-lbl">Pivot</span>
            <div class="rt-xy">
              <div class="rt-axis"><span>X</span><input type="number" step="0.1" min="0" max="1" id="um-piv-x" ${numAttr(pivX)} /></div>
              <div class="rt-axis"><span>Y</span><input type="number" step="0.1" min="0" max="1" id="um-piv-y" ${numAttr(pivY)} /></div>
            </div>
          </div>

          <div class="rt-row">
            <span class="rt-row-lbl">Scale</span>
            <div class="rt-xy">
              <div class="rt-axis"><span>X</span><input type="number" step="0.05" id="um-scl-x" ${numAttr(sclX)} /></div>
              <div class="rt-axis"><span>Y</span><input type="number" step="0.05" id="um-scl-y" ${numAttr(sclY)} /></div>
            </div>
          </div>

          <div class="rt-row">
            <span class="rt-row-lbl">Rotation</span>
            <div class="rt-xy">
              <div class="rt-axis" style="grid-column:span 2"><span>Z°</span><input type="number" step="1" id="um-rot" ${numAttr(rot)} /></div>
            </div>
          </div>
        </div>

        ${sharedTypes.length > 0
          ? sharedTypes.map((t, idx) => renderSharedCompCard(t, idx)).join('')
          : '<div class="ugui-sec"><div class="hint" style="margin:0">所选节点没有共同类型的组件，可编辑上方通用 RectTransform / 激活 / 对齐属性</div></div>'}
      `;

      // 设置混合态复选框的 indeterminate 样式
      const activeEl = body.querySelector('#um-active');
      if (activeEl && activeState.mixed) activeEl.indeterminate = true;

      body.querySelectorAll('[data-pick-nid]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const target = st.idToNode.get(chip.dataset.pickNid);
          if (target) setSelection([target], target);
        });
      });

      body.querySelector('#um-del')?.addEventListener('click', () => {
        const deletable = getTopLevelSelected(nodes).filter((n) => n !== st.doc.root);
        if (deletable.length === 0) return;
        pushUndo();
        let fallback = st.doc.root;
        for (const target of deletable) {
          const pInfo = findParentAndIndex(st.doc.root, target);
          if (pInfo) {
            pInfo.parent.children.splice(pInfo.index, 1);
            fallback = pInfo.parent;
          }
        }
        assignIds();
        setSelection(fallback ? [fallback] : [], fallback, { silent: true });
        markDirty();
        renderHierarchy();
        renderStage();
        renderInspector();
      });

      activeEl?.addEventListener('change', (e) => {
        pushUndo();
        for (const n of nodes) {
          if (e.target.checked) delete n.active;
          else n.active = false;
        }
        markDirty();
        renderHierarchy();
        renderStage();
        renderInspector();
      });

      body.querySelectorAll('[data-align]').forEach((btn) => {
        btn.addEventListener('click', () => alignSelectedNodes(nodes, btn.dataset.align));
      });

      const bindBatchNum = (sel, setter, layoutOnly = true) => {
        const el = body.querySelector(sel);
        if (!el) return;
        el.addEventListener('change', () => {
          if (el.value === '') return;
          const v = Number(el.value);
          if (!Number.isFinite(v)) return;
          pushUndo();
          for (const n of nodes) setter(ensureRect(n), v, n);
          markDirty();
          if (layoutOnly) updateLayoutInPlace();
          else renderStage();
          el.placeholder = '';
        });
      };
      bindBatchNum('#um-pos-x', (r, v) => { r.anchoredPosition.x = v; });
      bindBatchNum('#um-pos-y', (r, v) => { r.anchoredPosition.y = v; });
      bindBatchNum('#um-size-x', (r, v) => { r.sizeDelta.x = v; });
      bindBatchNum('#um-size-y', (r, v) => { r.sizeDelta.y = v; });
      bindBatchNum('#um-amin-x', (r, v) => { r.anchorMin.x = clamp(v, 0, 1); });
      bindBatchNum('#um-amin-y', (r, v) => { r.anchorMin.y = clamp(v, 0, 1); });
      bindBatchNum('#um-amax-x', (r, v) => { r.anchorMax.x = clamp(v, 0, 1); });
      bindBatchNum('#um-amax-y', (r, v) => { r.anchorMax.y = clamp(v, 0, 1); });
      bindBatchNum('#um-piv-x', (r, v) => { r.pivot.x = clamp(v, 0, 1); });
      bindBatchNum('#um-piv-y', (r, v) => { r.pivot.y = clamp(v, 0, 1); });
      bindBatchNum('#um-scl-x', (r, v) => { if (!r.localScale) r.localScale = { x: 1, y: 1 }; r.localScale.x = v; });
      bindBatchNum('#um-scl-y', (r, v) => { if (!r.localScale) r.localScale = { x: 1, y: 1 }; r.localScale.y = v; });
      bindBatchNum('#um-rot', (r, v) => { r.localRotation = v; }, false);

      body.querySelector('#rt-anchors-toggle')?.addEventListener('click', () => {
        st.anchorsExpanded = !st.anchorsExpanded;
        renderInspector();
      });

      body.querySelector('#rt-preset-btn')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        st.presetPopupOpen = !st.presetPopupOpen;
        renderInspector();
      });
      bindPresetPopupClose();
      body.querySelectorAll('[data-rt-h]').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          pushUndo();
          const hm = RT_H_MODES[Number(btn.dataset.rtH)];
          const vm = RT_V_MODES[Number(btn.dataset.rtV)];
          for (const n of nodes) {
            if (n === st.doc.root && getComp(n, 'Canvas')) continue;
            const r = ensureRect(n);
            const oldRect = st.rectMap.get(n);
            r.anchorMin = { x: hm.min, y: vm.min };
            r.anchorMax = { x: hm.max, y: vm.max };
            if (ev.shiftKey) r.pivot = { x: hm.pivot, y: vm.pivot };
            if (ev.altKey) {
              r.anchoredPosition = { x: 0, y: 0 };
              if (hm.id === 'stretch') r.sizeDelta.x = 0;
              if (vm.id === 'stretch') r.sizeDelta.y = 0;
            } else if (oldRect && oldRect.parentRect) {
              const pw = oldRect.parentRect.width || 1;
              const ph = oldRect.parentRect.height || 1;
              const localLeft = oldRect.x - oldRect.parentRect.x;
              const localTop = oldRect.y - oldRect.parentRect.y;
              const spanX = (r.anchorMax.x - r.anchorMin.x) * pw;
              const spanY = (r.anchorMax.y - r.anchorMin.y) * ph;
              r.sizeDelta.x = Math.round(oldRect.width - spanX);
              r.sizeDelta.y = Math.round(oldRect.height - spanY);
              const refX = r.anchorMin.x * pw + spanX * r.pivot.x;
              const refY = r.anchorMin.y * ph + spanY * r.pivot.y;
              r.anchoredPosition.x = Math.round(localLeft + r.pivot.x * oldRect.width - refX);
              r.anchoredPosition.y = Math.round(localTop + r.pivot.y * oldRect.height - refY);
            }
          }
          st.presetPopupOpen = false;
          markDirty();
          updateLayoutInPlace();
          renderInspector();
        });
      });

      // 共同组件字段绑定
      sharedTypes.forEach((type, idx) => {
        const p = `mc${idx}`;
        const list = nodes.map((n) => getComp(n, type));
        const applyComp = (fn) => {
          pushUndo();
          for (const c of list) fn(c);
          markDirty();
          renderStage();
        };

        const enEl = body.querySelector(`[data-mcomp-enable="${idx}"]`);
        if (enEl) {
          const enState = commonValue(list, (c) => c.enabled !== false);
          if (enState.mixed) enEl.indeterminate = true;
          enEl.addEventListener('change', () => {
            applyComp((c) => {
              if (enEl.checked) delete c.enabled;
              else c.enabled = false;
            });
          });
        }

        const bindStr = (id, key, emptyDeletes = false) => {
          body.querySelector(`#${p}-${id}`)?.addEventListener('change', (e) => {
            const v = e.target.value;
            if (e.target.tagName === 'SELECT' && v === '') return;
            applyComp((c) => {
              if (emptyDeletes && v === '') delete c[key];
              else c[key] = v;
            });
          });
        };
        const bindChk = (id, key, getter) => {
          const el = body.querySelector(`#${p}-${id}`);
          if (!el) return;
          if (commonValue(list, getter).mixed) el.indeterminate = true;
          el.addEventListener('change', () => applyComp((c) => { c[key] = el.checked; }));
        };
        const bindCNum = (id, key) => {
          body.querySelector(`#${p}-${id}`)?.addEventListener('change', (e) => {
            if (e.target.value === '') return;
            const v = Number(e.target.value);
            if (Number.isFinite(v)) applyComp((c) => { c[key] = v; });
          });
        };

        if (type === 'Image') {
          bindStr('sprite', 'sprite', true);
          bindColorField(body, `${p}-color`, commonColor(list, (c) => c.color ?? '#ffffff').value, (v) => applyComp((c) => { c.color = v; }));
          bindStr('imageType', 'imageType');
          bindCNum('fillAmount', 'fillAmount');
          bindChk('preserveAspect', 'preserveAspect', (c) => Boolean(c.preserveAspect));
          bindChk('raycastTarget', 'raycastTarget', (c) => c.raycastTarget !== false);
        } else if (type === 'RawImage') {
          bindStr('texture', 'texture', true);
          bindColorField(body, `${p}-color`, commonColor(list, (c) => c.color ?? '#ffffff').value, (v) => applyComp((c) => { c.color = v; }));
          bindChk('raycastTarget', 'raycastTarget', (c) => c.raycastTarget !== false);
        } else if (type === 'Text') {
          bindCNum('fontSize', 'fontSize');
          bindStr('fontWeight', 'fontWeight');
          bindStr('alignment', 'alignment');
          bindCNum('lineSpacing', 'lineSpacing');
          bindColorField(body, `${p}-color`, commonColor(list, (c) => c.color ?? '#ffffff').value, (v) => applyComp((c) => { c.color = v; }));
          bindCNum('outlineWidth', 'outlineWidth');
          bindStr('horizontalOverflow', 'horizontalOverflow');
          bindColorField(body, `${p}-outlineColor`, commonColor(list, (c) => c.outlineColor ?? '#000000').value, (v) => applyComp((c) => { c.outlineColor = v; }));
          bindChk('supportRichText', 'supportRichText', (c) => Boolean(c.supportRichText));
          bindChk('raycastTarget', 'raycastTarget', (c) => c.raycastTarget !== false);
        } else if (type === 'Button') {
          bindStr('transition', 'transition');
          bindChk('interactable', 'interactable', (c) => c.interactable !== false);
        } else if (type === 'CanvasGroup') {
          bindCNum('alpha', 'alpha');
          bindChk('interactable', 'interactable', (c) => c.interactable !== false);
          bindChk('blocksRaycasts', 'blocksRaycasts', (c) => c.blocksRaycasts !== false);
        } else if (type === 'Shadow' || type === 'Outline') {
          bindColorField(body, `${p}-effectColor`, commonColor(list, (c) => c.effectColor ?? '#00000080').value, (v) => applyComp((c) => { c.effectColor = v; }));
          for (const [id, k] of [['dx', 'x'], ['dy', 'y']]) {
            body.querySelector(`#${p}-${id}`)?.addEventListener('change', (e) => {
              if (e.target.value === '') return;
              const v = Number(e.target.value);
              if (!Number.isFinite(v)) return;
              applyComp((c) => {
                if (!c.effectDistance) c.effectDistance = { x: 2, y: 2 };
                c.effectDistance[k] = v;
              });
            });
          }
        }
      });
    }

    // ---------------- 右侧属性检查器 ----------------

    function renderInspector() {
      const body = st.container?.querySelector('#ugui-inspector-body');
      if (!body) return;

      if (st.inspectorTab === 'meta') {
        host.renderMetaInto(body, st.asset);
        return;
      }

      if (st.inspectorTab === 'json') {
        body.innerHTML = `
          <div class="ugui-sec">
            <div class="row" style="margin-bottom:8px">
              <span class="hint" style="margin:0">可直接编辑 JSON 后点击应用</span>
              <span class="grow"></span>
              <button id="u-json-apply" class="primary">应用 JSON</button>
            </div>
            <textarea id="u-json-raw" class="mono" style="min-height: 460px; font-size: 11px; line-height: 1.45;">${esc(JSON.stringify(st.doc, null, 2))}</textarea>
          </div>
        `;
        body.querySelector('#u-json-apply').addEventListener('click', () => {
          try {
            const parsed = JSON.parse(body.querySelector('#u-json-raw').value);
            if (!parsed || parsed.format !== 'haots-ugui' || !parsed.root?.name) {
              throw new Error('缺少 format: "haots-ugui" 或 root.name');
            }
            st.doc = parsed;
            assignIds();
            setSelection(parsed.root ? [parsed.root] : [], parsed.root, { silent: true });
            markDirty();
            renderHierarchy();
            renderStage();
            host.toast('已应用 JSON 变更');
          } catch (err) {
            host.toast(`JSON 无效：${err.message ?? err}`, true);
          }
        });
        return;
      }

      const selected = getSelectedArray();
      if (selected.length > 1) {
        renderMultiInspector(body, selected);
        return;
      }

      const node = st.selectedNode;
      if (!node) {
        body.innerHTML = '<div class="hint" style="padding:20px;text-align:center">请在画布或层级树中选择一个节点</div>';
        return;
      }

      const r = ensureRect(node);
      const isRoot = node === st.doc.root;
      const comps = node.components ?? [];
      const imgs = imageAssetsList();

      const hStretch = Math.abs((r.anchorMax.x ?? 0.5) - (r.anchorMin.x ?? 0.5)) > 0.001;
      const vStretch = Math.abs((r.anchorMax.y ?? 0.5) - (r.anchorMin.y ?? 0.5)) > 0.001;
      const hMode = detectAxisMode(r.anchorMin.x ?? 0.5, r.anchorMax.x ?? 0.5, RT_H_MODES);
      const vMode = detectAxisMode(r.anchorMin.y ?? 0.5, r.anchorMax.y ?? 0.5, RT_V_MODES);
      const off = getOffsets(r);

      const popupHtml = st.presetPopupOpen ? `
        <div class="rt-popup" id="rt-popup">
          <div class="rt-popup-title">Anchor Presets</div>
          <div class="rt-popup-tip">直接点击：改 Anchor · Shift：同时改 Pivot · Alt/Option：同时改位置/铺满</div>
          <div class="rt-popup-grid">
            <div></div>
            ${RT_H_MODES.map((m) => `<div class="rt-popup-hdr">${m.label}</div>`).join('')}
            ${RT_V_MODES.map((vm, vi) => `
              <div class="rt-popup-hdr">${vm.label}</div>
              ${RT_H_MODES.map((hm, hi) => `
                <button class="rt-popup-cell ${hMode === hm.id && vMode === vm.id ? 'active' : ''}"
                  data-rt-h="${hi}" data-rt-v="${vi}" title="${hm.label} / ${vm.label}">
                  ${renderAnchorIconSvg(hm.id, vm.id)}
                </button>
              `).join('')}
            `).join('')}
          </div>
        </div>
      ` : '';

      let html = `
        <div class="ugui-sec">
          <div class="ugui-sec-head">
            <span>节点基础</span>
            <label class="ugui-check"><input type="checkbox" id="u-active" ${node.active !== false ? 'checked' : ''} /> 激活</label>
          </div>
          <div class="ugui-grid2">
            <label>名称<input id="u-name" value="${esc(node.name)}" /></label>
            <label>绑定键 (key)<input id="u-key" value="${esc(node.key ?? '')}" placeholder="如 startBtn" /></label>
          </div>
          ${!isRoot ? `<div class="row" style="margin-top:8px">
            <button id="u-move-up" title="上移一层">↑ 上移</button>
            <button id="u-move-down" title="下移一层">↓ 下移</button>
            <button id="u-dup">复制</button>
            <span class="grow"></span>
            <button id="u-del" class="danger">删除</button>
          </div>` : ''}
        </div>

        <div class="ugui-sec">
          <div class="ugui-sec-head"><span>Rect Transform</span></div>
          <div class="rt-top">
            <div class="rt-preset-wrap">
              <div class="rt-preset-h">${hMode}</div>
              <div class="rt-preset-mid">
                <div class="rt-preset-v">${vMode}</div>
                <button class="rt-preset-box" id="rt-preset-btn" title="点击选择 Anchor 预设">${renderAnchorIconSvg(hMode, vMode)}</button>
              </div>
              ${popupHtml}
            </div>
            <div class="rt-fields-2x2">
              ${hStretch
                ? `<label>Left<input type="number" step="1" id="u-off-left" value="${off.left}" /></label>`
                : `<label>Pos X<input type="number" step="1" id="u-pos-x" value="${r.anchoredPosition.x ?? 0}" /></label>`}
              ${vStretch
                ? `<label>Top<input type="number" step="1" id="u-off-top" value="${off.top}" /></label>`
                : `<label>Pos Y<input type="number" step="1" id="u-pos-y" value="${r.anchoredPosition.y ?? 0}" /></label>`}
              ${hStretch
                ? `<label>Right<input type="number" step="1" id="u-off-right" value="${off.right}" /></label>`
                : `<label>Width<input type="number" step="1" id="u-size-x" value="${r.sizeDelta.x ?? 100}" /></label>`}
              ${vStretch
                ? `<label>Bottom<input type="number" step="1" id="u-off-bottom" value="${off.bottom}" /></label>`
                : `<label>Height<input type="number" step="1" id="u-size-y" value="${r.sizeDelta.y ?? 100}" /></label>`}
            </div>
          </div>

          <div class="rt-fold" id="rt-anchors-toggle">${st.anchorsExpanded ? '▾' : '▸'} Anchors</div>
          ${st.anchorsExpanded ? `
            <div class="rt-row">
              <span class="rt-row-lbl indent">Min</span>
              <div class="rt-xy">
                <div class="rt-axis"><span>X</span><input type="number" step="0.05" min="0" max="1" id="u-amin-x" value="${r.anchorMin.x ?? 0.5}" /></div>
                <div class="rt-axis"><span>Y</span><input type="number" step="0.05" min="0" max="1" id="u-amin-y" value="${r.anchorMin.y ?? 0.5}" /></div>
              </div>
            </div>
            <div class="rt-row">
              <span class="rt-row-lbl indent">Max</span>
              <div class="rt-xy">
                <div class="rt-axis"><span>X</span><input type="number" step="0.05" min="0" max="1" id="u-amax-x" value="${r.anchorMax.x ?? 0.5}" /></div>
                <div class="rt-axis"><span>Y</span><input type="number" step="0.05" min="0" max="1" id="u-amax-y" value="${r.anchorMax.y ?? 0.5}" /></div>
              </div>
            </div>
          ` : ''}

          <div class="rt-row" style="margin-top:8px">
            <span class="rt-row-lbl">Pivot</span>
            <div class="rt-xy">
              <div class="rt-axis"><span>X</span><input type="number" step="0.1" min="0" max="1" id="u-piv-x" value="${r.pivot.x ?? 0.5}" /></div>
              <div class="rt-axis"><span>Y</span><input type="number" step="0.1" min="0" max="1" id="u-piv-y" value="${r.pivot.y ?? 0.5}" /></div>
            </div>
          </div>

          <div class="rt-row">
            <span class="rt-row-lbl" style="display:flex;align-items:center;justify-content:space-between;padding-right:4px">
              Scale
              <button class="rt-lock-btn ${st.scaleLocked ? 'active' : ''}" id="u-scale-lock" title="等比锁定 Scale X / Y">⛓</button>
            </span>
            <div class="rt-xy">
              <div class="rt-axis"><span>X</span><input type="number" step="0.1" id="u-scl-x" value="${r.localScale.x ?? 1}" /></div>
              <div class="rt-axis"><span>Y</span><input type="number" step="0.1" id="u-scl-y" value="${r.localScale.y ?? 1}" /></div>
            </div>
          </div>
        </div>
      `;

      comps.forEach((comp, idx) => {
        html += renderComponentCard(comp, idx, imgs);
      });

      html += `
        <div class="ugui-sec">
          <div class="row">
            <select id="u-add-comp" class="grow">
              <option value="">+ 添加组件…</option>
              ${ADDABLE_COMPONENTS.map((t) => `<option value="${t}">${t}</option>`).join('')}
            </select>
          </div>
        </div>
      `;

      body.innerHTML = html;
      bindInspectorEvents(body, node);
    }

    function colorField(idPrefix, label, colorSpec) {
      const c = parseColor(colorSpec);
      return `
        <div class="ugui-color-row">
          <span class="ugui-lbl">${label}</span>
          <input type="color" id="${idPrefix}-hex" value="${colorToHex6(c)}" style="width:36px;height:26px;padding:1px;flex:none" />
          <input type="range" id="${idPrefix}-a" min="0" max="1" step="0.02" value="${c.a.toFixed(2)}" style="flex:1" title="透明度" />
          <span class="ugui-alpha-val" id="${idPrefix}-av">${Math.round(c.a * 100)}%</span>
        </div>
      `;
    }

    function renderComponentCard(comp, idx, imgs) {
      const p = `c${idx}`;
      let inner = '';
      switch (comp.type) {
        case 'Image':
          inner = `
            <label>贴图 (res://)
              <input id="${p}-sprite" list="ugui-img-list" value="${esc(comp.sprite ?? '')}" placeholder="留空为纯色块，或选 res://ui/..." />
            </label>
            <datalist id="ugui-img-list">${imgs.map((u) => `<option value="${esc(u)}"></option>`).join('')}</datalist>
            ${colorField(`${p}-color`, '颜色', comp.color ?? '#ffffff')}
            <div class="ugui-grid2">
              <label>类型
                <select id="${p}-imageType">
                  ${['Simple', 'Sliced', 'Tiled', 'Filled'].map((t) => `<option value="${t}" ${(comp.imageType ?? 'Simple') === t ? 'selected' : ''}>${t}</option>`).join('')}
                </select>
              </label>
              <label>填充量 (0~1)
                <input type="number" min="0" max="1" step="0.05" id="${p}-fillAmount" value="${comp.fillAmount ?? 1}" />
              </label>
            </div>
            <div class="row" style="margin-top:6px">
              <label class="ugui-check"><input type="checkbox" id="${p}-preserveAspect" ${comp.preserveAspect ? 'checked' : ''} /> 保持比例</label>
              <label class="ugui-check"><input type="checkbox" id="${p}-raycastTarget" ${comp.raycastTarget !== false ? 'checked' : ''} /> 射线检测</label>
            </div>
          `;
          break;
        case 'RawImage':
          inner = `
            <label>贴图 (res://)<input id="${p}-texture" list="ugui-img-list" value="${esc(comp.texture ?? '')}" /></label>
            ${colorField(`${p}-color`, '颜色', comp.color ?? '#ffffff')}
            <label class="ugui-check" style="margin-top:6px"><input type="checkbox" id="${p}-raycastTarget" ${comp.raycastTarget !== false ? 'checked' : ''} /> 射线检测</label>
          `;
          break;
        case 'Text':
          inner = `
            <label>文本内容<textarea id="${p}-text" style="min-height:54px">${esc(comp.text ?? '')}</textarea></label>
            <div class="ugui-grid2">
              <label>字号<input type="number" min="8" max="200" step="1" id="${p}-fontSize" value="${comp.fontSize ?? 28}" /></label>
              <label>字重
                <select id="${p}-fontWeight">
                  <option value="normal" ${(comp.fontWeight ?? 'normal') === 'normal' ? 'selected' : ''}>Normal</option>
                  <option value="bold" ${comp.fontWeight === 'bold' ? 'selected' : ''}>Bold</option>
                </select>
              </label>
              <label>对齐
                <select id="${p}-alignment">
                  ${ALIGNMENTS.map((a) => `<option value="${a}" ${(comp.alignment ?? 'MiddleCenter') === a ? 'selected' : ''}>${a}</option>`).join('')}
                </select>
              </label>
              <label>行距<input type="number" min="0.5" max="3" step="0.1" id="${p}-lineSpacing" value="${comp.lineSpacing ?? 1}" /></label>
            </div>
            ${colorField(`${p}-color`, '文字颜色', comp.color ?? '#ffffff')}
            <div class="ugui-grid2">
              <label>描边宽度<input type="number" min="0" max="20" step="0.5" id="${p}-outlineWidth" value="${comp.outlineWidth ?? 0}" /></label>
              <label>水平溢出
                <select id="${p}-horizontalOverflow">
                  <option value="Wrap" ${(comp.horizontalOverflow ?? 'Wrap') === 'Wrap' ? 'selected' : ''}>Wrap</option>
                  <option value="Overflow" ${comp.horizontalOverflow === 'Overflow' ? 'selected' : ''}>Overflow</option>
                </select>
              </label>
            </div>
            ${colorField(`${p}-outlineColor`, '描边颜色', comp.outlineColor ?? '#000000')}
            <div class="row" style="margin-top:6px">
              <label class="ugui-check"><input type="checkbox" id="${p}-supportRichText" ${comp.supportRichText !== false ? 'checked' : ''} /> 富文本</label>
              <label class="ugui-check"><input type="checkbox" id="${p}-raycastTarget" ${comp.raycastTarget !== false ? 'checked' : ''} /> 射线检测</label>
            </div>
          `;
          break;
        case 'Button':
          inner = `
            <div class="ugui-grid2">
              <label>过渡效果
                <select id="${p}-transition">
                  ${['colorTint', 'spriteSwap', 'none'].map((t) => `<option value="${t}" ${(comp.transition ?? 'colorTint') === t ? 'selected' : ''}>${t}</option>`).join('')}
                </select>
              </label>
              <label class="ugui-check" style="margin-top:18px"><input type="checkbox" id="${p}-interactable" ${comp.interactable !== false ? 'checked' : ''} /> 可交互</label>
            </div>
          `;
          break;
        case 'CanvasGroup':
          inner = `
            <label>透明度 Alpha (${Math.round((comp.alpha ?? 1) * 100)}%)
              <input type="range" min="0" max="1" step="0.02" id="${p}-alpha" value="${comp.alpha ?? 1}" />
            </label>
            <div class="row" style="margin-top:6px">
              <label class="ugui-check"><input type="checkbox" id="${p}-interactable" ${comp.interactable !== false ? 'checked' : ''} /> 可交互</label>
              <label class="ugui-check"><input type="checkbox" id="${p}-blocksRaycasts" ${comp.blocksRaycasts !== false ? 'checked' : ''} /> 阻挡射线</label>
            </div>
          `;
          break;
        case 'Slider':
          inner = `
            <div class="ugui-grid2">
              <label>Min<input type="number" id="${p}-minValue" value="${comp.minValue ?? 0}" /></label>
              <label>Max<input type="number" id="${p}-maxValue" value="${comp.maxValue ?? 1}" /></label>
              <label>Value<input type="number" step="0.05" id="${p}-value" value="${comp.value ?? 0}" /></label>
              <label>Fill Ref<input id="${p}-fillRectRef" value="${esc(comp.fillRectRef ?? '')}" placeholder="节点名或路径" /></label>
            </div>
          `;
          break;
        case 'Toggle':
          inner = `
            <div class="row">
              <label class="ugui-check"><input type="checkbox" id="${p}-isOn" ${comp.isOn ? 'checked' : ''} /> 默认选中</label>
              <label class="ugui-check"><input type="checkbox" id="${p}-interactable" ${comp.interactable !== false ? 'checked' : ''} /> 可交互</label>
            </div>
            <label style="margin-top:6px">勾选图形 Ref<input id="${p}-graphicRef" value="${esc(comp.graphicRef ?? '')}" placeholder="Checkmark" /></label>
          `;
          break;
        case 'InputField':
          inner = `
            <label>默认文本<input id="${p}-text" value="${esc(comp.text ?? '')}" /></label>
            <div class="ugui-grid2">
              <label>字数限制<input type="number" min="0" id="${p}-characterLimit" value="${comp.characterLimit ?? 0}" /></label>
              <label class="ugui-check" style="margin-top:18px"><input type="checkbox" id="${p}-readOnly" ${comp.readOnly ? 'checked' : ''} /> 只读</label>
            </div>
          `;
          break;
        case 'HorizontalLayoutGroup':
        case 'VerticalLayoutGroup':
          inner = `
            <div class="ugui-grid2">
              <label>间距 Spacing<input type="number" step="1" id="${p}-spacing" value="${comp.spacing ?? 0}" /></label>
              <label>子项对齐
                <select id="${p}-childAlignment">
                  ${ALIGNMENTS.map((a) => `<option value="${a}" ${(comp.childAlignment ?? 'UpperLeft') === a ? 'selected' : ''}>${a}</option>`).join('')}
                </select>
              </label>
              <label>Pad Left<input type="number" id="${p}-pad-left" value="${comp.padding?.left ?? 0}" /></label>
              <label>Pad Right<input type="number" id="${p}-pad-right" value="${comp.padding?.right ?? 0}" /></label>
              <label>Pad Top<input type="number" id="${p}-pad-top" value="${comp.padding?.top ?? 0}" /></label>
              <label>Pad Bottom<input type="number" id="${p}-pad-bottom" value="${comp.padding?.bottom ?? 0}" /></label>
            </div>
          `;
          break;
        case 'GridLayoutGroup':
          inner = `
            <div class="ugui-grid2">
              <label>Cell W<input type="number" id="${p}-cell-x" value="${comp.cellSize?.x ?? 100}" /></label>
              <label>Cell H<input type="number" id="${p}-cell-y" value="${comp.cellSize?.y ?? 100}" /></label>
              <label>Space X<input type="number" id="${p}-sp-x" value="${comp.spacing?.x ?? 0}" /></label>
              <label>Space Y<input type="number" id="${p}-sp-y" value="${comp.spacing?.y ?? 0}" /></label>
            </div>
          `;
          break;
        case 'Shadow':
        case 'Outline':
          inner = `
            ${colorField(`${p}-effectColor`, '效果颜色', comp.effectColor ?? '#00000080')}
            <div class="ugui-grid2">
              <label>偏移 X<input type="number" step="0.5" id="${p}-dx" value="${comp.effectDistance?.x ?? 2}" /></label>
              <label>偏移 Y<input type="number" step="0.5" id="${p}-dy" value="${comp.effectDistance?.y ?? 2}" /></label>
            </div>
          `;
          break;
        case 'Canvas':
          inner = `
            <div class="ugui-grid2">
              <label>排序 SortOrder<input type="number" id="${p}-sortOrder" value="${comp.sortOrder ?? 0}" /></label>
              <label>模式
                <select id="${p}-renderMode">
                  ${['Overlay', 'ScreenSpaceCamera', 'WorldSpace'].map((m) => `<option value="${m}" ${(comp.renderMode ?? 'Overlay') === m ? 'selected' : ''}>${m}</option>`).join('')}
                </select>
              </label>
            </div>
            ${comp.renderMode === 'WorldSpace' ? `
              <div class="rt-row" style="margin-top:6px">
                <span class="rt-row-lbl">位置</span>
                <div class="rt-xy" style="grid-template-columns:repeat(3,1fr)">
                  <div class="rt-axis"><span>X</span><input type="number" step="0.1" id="${p}-wpx" value="${comp.worldPosition?.x ?? 0}" /></div>
                  <div class="rt-axis"><span>Y</span><input type="number" step="0.1" id="${p}-wpy" value="${comp.worldPosition?.y ?? 0}" /></div>
                  <div class="rt-axis"><span>Z</span><input type="number" step="0.1" id="${p}-wpz" value="${comp.worldPosition?.z ?? 0}" /></div>
                </div>
              </div>
              <div class="rt-row">
                <span class="rt-row-lbl">旋转°</span>
                <div class="rt-xy" style="grid-template-columns:repeat(3,1fr)">
                  <div class="rt-axis"><span>X</span><input type="number" step="1" id="${p}-wex" value="${comp.worldEuler?.x ?? 0}" /></div>
                  <div class="rt-axis"><span>Y</span><input type="number" step="1" id="${p}-wey" value="${comp.worldEuler?.y ?? 0}" /></div>
                  <div class="rt-axis"><span>Z</span><input type="number" step="1" id="${p}-wez" value="${comp.worldEuler?.z ?? 0}" /></div>
                </div>
              </div>
              <div class="rt-row">
                <span class="rt-row-lbl">3D 尺寸</span>
                <div class="rt-xy">
                  <div class="rt-axis"><span>W</span><input type="number" step="0.1" min="0" id="${p}-wsw" value="${comp.worldSize?.width ?? 0}" /></div>
                  <div class="rt-axis"><span>H</span><input type="number" step="0.1" min="0" id="${p}-wsh" value="${comp.worldSize?.height ?? 0}" /></div>
                </div>
              </div>
              <label class="ugui-check" style="margin-top:6px"><input type="checkbox" id="${p}-worldDepthTest" ${comp.worldDepthTest ? 'checked' : ''} /> 参与 3D 深度遮挡（可被模型挡住）</label>
            ` : ''}
          `;
          break;
        default:
          inner = `<div class="hint" style="margin:0">可在「JSON」页签调整此组件高级字段</div>`;
      }

      return `
        <div class="ugui-sec ugui-comp-card">
          <div class="ugui-sec-head">
            <label class="ugui-check"><input type="checkbox" data-comp-enable="${idx}" ${comp.enabled !== false ? 'checked' : ''} /> <b>${esc(comp.type)}</b></label>
            <button class="ugui-icon-btn danger" data-comp-del="${idx}" title="移除组件">✕</button>
          </div>
          ${inner}
        </div>
      `;
    }

    function bindColorField(body, idPrefix, initialSpec, onChange) {
      const hexEl = body.querySelector(`#${idPrefix}-hex`);
      const aEl = body.querySelector(`#${idPrefix}-a`);
      const avEl = body.querySelector(`#${idPrefix}-av`);
      if (!hexEl || !aEl) return;
      const update = () => {
        const c = parseColor(hexEl.value);
        c.a = clamp(Number(aEl.value), 0, 1);
        if (avEl) avEl.textContent = `${Math.round(c.a * 100)}%`;
        onChange(formatColor(c));
      };
      hexEl.addEventListener('input', update);
      aEl.addEventListener('input', update);
    }

    function bindInspectorEvents(body, node) {
      const r = ensureRect(node);
      const notify = (rebuildHierarchy = false) => {
        markDirty();
        if (rebuildHierarchy) renderHierarchy();
        renderStage();
      };

      body.querySelector('#u-active')?.addEventListener('change', (e) => {
        if (e.target.checked) delete node.active;
        else node.active = false;
        notify(true);
      });
      body.querySelector('#u-name')?.addEventListener('input', (e) => {
        node.name = e.target.value || 'Node';
        notify(true);
      });
      body.querySelector('#u-key')?.addEventListener('input', (e) => {
        const v = e.target.value.trim();
        if (v) node.key = v;
        else delete node.key;
        notify(true);
      });

      const bindNum = (sel, setter) => {
        body.querySelector(sel)?.addEventListener('input', (e) => {
          const val = Number(e.target.value);
          if (!Number.isFinite(val)) return;
          setter(val);
          markDirty();
          updateLayoutInPlace();
        });
      };
      bindNum('#u-pos-x', (v) => { r.anchoredPosition.x = v; });
      bindNum('#u-pos-y', (v) => { r.anchoredPosition.y = v; });
      bindNum('#u-size-x', (v) => { r.sizeDelta.x = v; });
      bindNum('#u-size-y', (v) => { r.sizeDelta.y = v; });
      bindNum('#u-off-left', (v) => { setHorizontalOffsets(r, v, getOffsets(r).right); });
      bindNum('#u-off-right', (v) => { setHorizontalOffsets(r, getOffsets(r).left, v); });
      bindNum('#u-off-top', (v) => { setVerticalOffsets(r, v, getOffsets(r).bottom); });
      bindNum('#u-off-bottom', (v) => { setVerticalOffsets(r, getOffsets(r).top, v); });

      const bindAnchorNum = (sel, setter) => {
        body.querySelector(sel)?.addEventListener('change', (e) => {
          const val = Number(e.target.value);
          if (!Number.isFinite(val)) return;
          pushUndo();
          setter(clamp(val, 0, 1));
          markDirty();
          updateLayoutInPlace();
          renderInspector();
        });
      };
      bindAnchorNum('#u-amin-x', (v) => { r.anchorMin.x = v; });
      bindAnchorNum('#u-amin-y', (v) => { r.anchorMin.y = v; });
      bindAnchorNum('#u-amax-x', (v) => { r.anchorMax.x = v; });
      bindAnchorNum('#u-amax-y', (v) => { r.anchorMax.y = v; });

      bindNum('#u-piv-x', (v) => { r.pivot.x = clamp(v, 0, 1); });
      bindNum('#u-piv-y', (v) => { r.pivot.y = clamp(v, 0, 1); });

      body.querySelector('#u-scale-lock')?.addEventListener('click', () => {
        st.scaleLocked = !st.scaleLocked;
        renderInspector();
      });
      body.querySelector('#u-scl-x')?.addEventListener('input', (e) => {
        const val = Number(e.target.value);
        if (!Number.isFinite(val)) return;
        r.localScale.x = val;
        if (st.scaleLocked) {
          r.localScale.y = val;
          const yEl = body.querySelector('#u-scl-y');
          if (yEl) yEl.value = String(val);
        }
        markDirty();
        updateLayoutInPlace();
      });
      body.querySelector('#u-scl-y')?.addEventListener('input', (e) => {
        const val = Number(e.target.value);
        if (!Number.isFinite(val)) return;
        r.localScale.y = val;
        if (st.scaleLocked) {
          r.localScale.x = val;
          const xEl = body.querySelector('#u-scl-x');
          if (xEl) xEl.value = String(val);
        }
        markDirty();
        updateLayoutInPlace();
      });

      body.querySelector('#rt-anchors-toggle')?.addEventListener('click', () => {
        st.anchorsExpanded = !st.anchorsExpanded;
        renderInspector();
      });

      body.querySelector('#rt-anchors-toggle')?.addEventListener('click', () => {
        st.anchorsExpanded = !st.anchorsExpanded;
        renderInspector();
      });

      body.querySelector('#rt-preset-btn')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        st.presetPopupOpen = !st.presetPopupOpen;
        renderInspector();
      });
      bindPresetPopupClose();

      body.querySelectorAll('[data-rt-h]').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          pushUndo();
          const hm = RT_H_MODES[Number(btn.dataset.rtH)];
          const vm = RT_V_MODES[Number(btn.dataset.rtV)];
          const oldRect = st.rectMap.get(node);

          r.anchorMin = { x: hm.min, y: vm.min };
          r.anchorMax = { x: hm.max, y: vm.max };

          if (ev.shiftKey) {
            r.pivot = { x: hm.pivot, y: vm.pivot };
          }

          if (ev.altKey) {
            // Alt/Option：像 Unity 一样同时重置位置（stretch 模式归零铺满）
            r.anchoredPosition = { x: 0, y: 0 };
            if (hm.id === 'stretch') r.sizeDelta.x = 0;
            if (vm.id === 'stretch') r.sizeDelta.y = 0;
          } else if (oldRect && oldRect.parentRect) {
            // 普通点击：改 Anchor 但尽量保持元素当前世界位置与尺寸不变（Unity 同款体验）
            const pw = oldRect.parentRect.width || 1;
            const ph = oldRect.parentRect.height || 1;
            const localLeft = oldRect.x - oldRect.parentRect.x;
            const localTop = oldRect.y - oldRect.parentRect.y;
            const spanX = (r.anchorMax.x - r.anchorMin.x) * pw;
            const spanY = (r.anchorMax.y - r.anchorMin.y) * ph;
            r.sizeDelta.x = Math.round(oldRect.width - spanX);
            r.sizeDelta.y = Math.round(oldRect.height - spanY);
            const refX = r.anchorMin.x * pw + spanX * r.pivot.x;
            const refY = r.anchorMin.y * ph + spanY * r.pivot.y;
            r.anchoredPosition.x = Math.round(localLeft + r.pivot.x * oldRect.width - refX);
            r.anchoredPosition.y = Math.round(localTop + r.pivot.y * oldRect.height - refY);
          }

          st.presetPopupOpen = false;
          markDirty();
          updateLayoutInPlace();
          renderInspector();
        });
      });

      const parentInfo = findParentAndIndex(st.doc.root, node);
      if (parentInfo) {
        body.querySelector('#u-move-up')?.addEventListener('click', () => {
          const arr = parentInfo.parent.children;
          if (parentInfo.index <= 0) return;
          [arr[parentInfo.index - 1], arr[parentInfo.index]] = [arr[parentInfo.index], arr[parentInfo.index - 1]];
          assignIds(); markDirty(); renderHierarchy(); renderStage();
        });
        body.querySelector('#u-move-down')?.addEventListener('click', () => {
          const arr = parentInfo.parent.children;
          if (parentInfo.index >= arr.length - 1) return;
          [arr[parentInfo.index + 1], arr[parentInfo.index]] = [arr[parentInfo.index], arr[parentInfo.index + 1]];
          assignIds(); markDirty(); renderHierarchy(); renderStage();
        });
        body.querySelector('#u-dup')?.addEventListener('click', () => {
          const clone = JSON.parse(JSON.stringify(node));
          clone.name = `${node.name}_Copy`;
          delete clone.key;
          if (clone.rect?.anchoredPosition) {
            clone.rect.anchoredPosition.x = (clone.rect.anchoredPosition.x ?? 0) + 24;
            clone.rect.anchoredPosition.y = (clone.rect.anchoredPosition.y ?? 0) + 24;
          }
          parentInfo.parent.children.splice(parentInfo.index + 1, 0, clone);
          assignIds();
          setSelection([clone], clone, { silent: true });
          markDirty(); renderHierarchy(); renderStage(); renderInspector();
        });
        body.querySelector('#u-del')?.addEventListener('click', () => {
          parentInfo.parent.children.splice(parentInfo.index, 1);
          assignIds();
          setSelection([parentInfo.parent], parentInfo.parent, { silent: true });
          markDirty(); renderHierarchy(); renderStage(); renderInspector();
        });
      }

      // 组件开关与删除
      const comps = node.components ?? [];
      body.querySelectorAll('[data-comp-enable]').forEach((el) => {
        el.addEventListener('change', () => {
          const comp = comps[Number(el.dataset.compEnable)];
          if (el.checked) delete comp.enabled;
          else comp.enabled = false;
          notify(false);
        });
      });
      body.querySelectorAll('[data-comp-del]').forEach((el) => {
        el.addEventListener('click', () => {
          comps.splice(Number(el.dataset.compDel), 1);
          markDirty(); renderHierarchy(); renderStage(); renderInspector();
        });
      });

      // 各组件字段绑定
      comps.forEach((comp, idx) => {
        const p = `c${idx}`;
        const bindStr = (id, key, emptyDeletes = false) => {
          body.querySelector(`#${p}-${id}`)?.addEventListener('input', (e) => {
            const v = e.target.value;
            if (emptyDeletes && v === '') delete comp[key];
            else comp[key] = v;
            notify(false);
          });
        };
        const bindChk = (id, key) => {
          body.querySelector(`#${p}-${id}`)?.addEventListener('change', (e) => {
            comp[key] = e.target.checked;
            notify(false);
          });
        };
        const bindCNum = (id, key) => {
          body.querySelector(`#${p}-${id}`)?.addEventListener('input', (e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n)) { comp[key] = n; notify(false); }
          });
        };

        if (comp.type === 'Image') {
          bindStr('sprite', 'sprite', true);
          bindColorField(body, `${p}-color`, comp.color, (v) => { comp.color = v; notify(false); });
          bindStr('imageType', 'imageType');
          bindCNum('fillAmount', 'fillAmount');
          bindChk('preserveAspect', 'preserveAspect');
          bindChk('raycastTarget', 'raycastTarget');
        } else if (comp.type === 'RawImage') {
          bindStr('texture', 'texture', true);
          bindColorField(body, `${p}-color`, comp.color, (v) => { comp.color = v; notify(false); });
          bindChk('raycastTarget', 'raycastTarget');
        } else if (comp.type === 'Text') {
          bindStr('text', 'text');
          bindCNum('fontSize', 'fontSize');
          bindStr('fontWeight', 'fontWeight');
          bindStr('alignment', 'alignment');
          bindCNum('lineSpacing', 'lineSpacing');
          bindColorField(body, `${p}-color`, comp.color, (v) => { comp.color = v; notify(false); });
          bindCNum('outlineWidth', 'outlineWidth');
          bindStr('horizontalOverflow', 'horizontalOverflow');
          bindColorField(body, `${p}-outlineColor`, comp.outlineColor, (v) => { comp.outlineColor = v; notify(false); });
          bindChk('supportRichText', 'supportRichText');
          bindChk('raycastTarget', 'raycastTarget');
        } else if (comp.type === 'Button') {
          bindStr('transition', 'transition');
          bindChk('interactable', 'interactable');
        } else if (comp.type === 'CanvasGroup') {
          bindCNum('alpha', 'alpha');
          bindChk('interactable', 'interactable');
          bindChk('blocksRaycasts', 'blocksRaycasts');
        } else if (comp.type === 'Slider') {
          bindCNum('minValue', 'minValue');
          bindCNum('maxValue', 'maxValue');
          bindCNum('value', 'value');
          bindStr('fillRectRef', 'fillRectRef', true);
        } else if (comp.type === 'Toggle') {
          bindChk('isOn', 'isOn');
          bindChk('interactable', 'interactable');
          bindStr('graphicRef', 'graphicRef', true);
        } else if (comp.type === 'InputField') {
          bindStr('text', 'text');
          bindCNum('characterLimit', 'characterLimit');
          bindChk('readOnly', 'readOnly');
        } else if (comp.type === 'HorizontalLayoutGroup' || comp.type === 'VerticalLayoutGroup') {
          bindCNum('spacing', 'spacing');
          bindStr('childAlignment', 'childAlignment');
          for (const side of ['left', 'right', 'top', 'bottom']) {
            body.querySelector(`#${p}-pad-${side}`)?.addEventListener('input', (e) => {
              if (!comp.padding) comp.padding = { left: 0, right: 0, top: 0, bottom: 0 };
              comp.padding[side] = Number(e.target.value) || 0;
              notify(false);
            });
          }
        } else if (comp.type === 'GridLayoutGroup') {
          for (const [id, obj, k] of [['cell-x', 'cellSize', 'x'], ['cell-y', 'cellSize', 'y'], ['sp-x', 'spacing', 'x'], ['sp-y', 'spacing', 'y']]) {
            body.querySelector(`#${p}-${id}`)?.addEventListener('input', (e) => {
              if (!comp[obj]) comp[obj] = { x: 0, y: 0 };
              comp[obj][k] = Number(e.target.value) || 0;
              notify(false);
            });
          }
        } else if (comp.type === 'Shadow' || comp.type === 'Outline') {
          bindColorField(body, `${p}-effectColor`, comp.effectColor, (v) => { comp.effectColor = v; notify(false); });
          for (const [id, k] of [['dx', 'x'], ['dy', 'y']]) {
            body.querySelector(`#${p}-${id}`)?.addEventListener('input', (e) => {
              if (!comp.effectDistance) comp.effectDistance = { x: 2, y: 2 };
              comp.effectDistance[k] = Number(e.target.value) || 0;
              notify(false);
            });
          }
        } else if (comp.type === 'Canvas') {
          bindCNum('sortOrder', 'sortOrder');
          body.querySelector(`#${p}-renderMode`)?.addEventListener('change', (e) => {
            comp.renderMode = e.target.value;
            notify(false);
            renderInspector();
          });
          for (const [id, obj, k] of [
            ['wpx', 'worldPosition', 'x'], ['wpy', 'worldPosition', 'y'], ['wpz', 'worldPosition', 'z'],
            ['wex', 'worldEuler', 'x'], ['wey', 'worldEuler', 'y'], ['wez', 'worldEuler', 'z'],
            ['wsw', 'worldSize', 'width'], ['wsh', 'worldSize', 'height'],
          ]) {
            body.querySelector(`#${p}-${id}`)?.addEventListener('input', (e) => {
              const n = Number(e.target.value);
              if (!Number.isFinite(n)) return;
              if (!comp[obj]) comp[obj] = obj === 'worldSize' ? { width: 0, height: 0 } : { x: 0, y: 0, z: 0 };
              comp[obj][k] = n;
              notify(false);
            });
          }
          bindChk('worldDepthTest', 'worldDepthTest');
        }
      });

      body.querySelector('#u-add-comp')?.addEventListener('change', (e) => {
        const type = e.target.value;
        e.target.value = '';
        if (!type) return;
        if (!Array.isArray(node.components)) node.components = [];
        node.components.push(defaultComponent(type));
        markDirty(); renderHierarchy(); renderStage(); renderInspector();
      });
    }

    async function save() {
      if (!st.asset || !st.doc || !st.dirty) return true;
      const saveBtn = st.container?.querySelector('#ugui-btn-save');
      if (saveBtn) saveBtn.disabled = true;
      try {
        const url = '/api/ugui/' + st.asset.source.split('/').map(encodeURIComponent).join('/');
        const res = await fetch(url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(st.doc),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? res.statusText);
        st.dirty = false;
        host.onDirtyChange(false);
        host.toast(`已保存 UGUI 配置：assets/${st.asset.source}`);
        return true;
      } catch (err) {
        if (saveBtn) saveBtn.disabled = false;
        host.toast(`保存 UGUI 失败：${err.message ?? err}`, true);
        return false;
      }
    }

    function unmount() {
      st.ro?.disconnect();
      st.ro = null;
      clearPopupCloseHandler();
      if (st.keydownHandler) {
        window.removeEventListener('keydown', st.keydownHandler);
        st.keydownHandler = null;
      }
      st.asset = null;
      st.doc = null;
      st.selectedNode = null;
      st.selectedNodes.clear();
      st.lastClickedNode = null;
      st.dirty = false;
      st.container = null;
      st.nodeElMap.clear();
      st.paintOrder = [];
      st.hierarchyOrder = [];
      st.parentMap.clear();
      st.undoStack.length = 0;
      st.redoStack.length = 0;
      st.lastCommittedSnap = '';
      st.lastCommittedSel = null;
      st.lastUndoMergeKey = '';
      st.lastUndoTime = 0;
      st.skipNextAutoUndo = false;
      st.inDragGesture = false;
      host.onDirtyChange(false);
    }

    return {
      mount,
      unmount,
      save,
      isDirty: () => st.dirty,
    };
  }

  window.HaoTSUguiEditor = { create: createUguiEditor };
})();
