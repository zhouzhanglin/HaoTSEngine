using System.Collections.Generic;
using System.IO;
using Unity.Mathematics;
using UnityEditor;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// 转换期共享工具：2D 矩阵、FK、拓扑排序、UV 计算、PNG 尺寸读取、并列材质命名。
    /// </summary>
    internal static class Hao2DConvertUtil
    {
        public const float Deg2Rad = Mathf.Deg2Rad;

        // ---- 与 .hao2d 并列的材质（子资产每次导入都会被重建，改 shader 会被覆盖，所以放成独立 .mat） ----

        /// <summary>
        /// 按名字取 Shader，带多重兜底：
        /// ① <see cref="Shader.Find"/>（最快，但**只返回已经加载进内存的 shader** —— 新建、还没有任何
        ///    材质/场景引用它的 shader 会是 null，这是本工程踩过的坑）；
        /// ② 按已知资产路径直接加载（本工程的 shader 就放在 Assets/Hao2D/Shader 下）；
        /// ③ 全工程扫一遍 t:Shader，按 shader 内部名字比对（路径被挪动也能找到）。
        /// 全失败才返回 null，由调用方决定回退到哪个内置 shader。
        /// </summary>
        public static Shader FindShaderByName(string name, params string[] assetPaths)
        {
            if (string.IsNullOrEmpty(name)) return null;

            Shader s = Shader.Find(name);
            if (s != null) return s;

            if (assetPaths != null)
                for (int i = 0; i < assetPaths.Length; ++i)
                {
                    s = AssetDatabase.LoadAssetAtPath<Shader>(assetPaths[i]);
                    if (s != null && s.name == name) return s;
                }

            foreach (var guid in AssetDatabase.FindAssets("t:Shader"))
            {
                var path = AssetDatabase.GUIDToAssetPath(guid);
                if (string.IsNullOrEmpty(path)) continue;
                s = AssetDatabase.LoadAssetAtPath<Shader>(path);
                if (s != null && s.name == name) return s;
            }
            return null;
        }

        /// <summary>
        /// 并列材质用的 shader（Hao2DRenderer / 网格路径）。
        /// 优先用自带的 <c>Hao2D/Sprite</c>（= Sprites/Default + 预乘 alpha 开关），
        /// 没导入时退回内置 Sprites/Default，保证转换不会因为缺 shader 而失败。
        /// </summary>
        public static Shader SpriteShader()
        {
            return FindShaderByName("Hao2D/Sprite", "Assets/Hao2D/Shader/Hao2DSprite.shader")
                ?? Shader.Find("Sprites/Default")
                ?? Shader.Find("Unlit/Transparent");
        }

        /// <summary>
        /// UGUI 路径用的 shader（<c>Hao2D/UI</c> = UI/Default + 预乘 alpha 开关）。
        /// 供 Editor 侧脚本（例如批量把材质换成 UI 版）使用；运行期 Hao2DUGUI 自己取，
        /// 不依赖本程序集。
        /// </summary>
        public static Shader UIShader()
        {
            return FindShaderByName("Hao2D/UI", "Assets/Hao2D/Shader/Hao2DUI.shader")
                ?? Shader.Find("UI/Default");
        }

        /// <summary>
        /// 与 .hao2d 并列的材质文件路径：同目录、<c>&lt;纹理名&gt;_Hao2D.mat</c>。
        /// 转换器（创建）与导入器（读取）共用同一规则，保证两边找的是同一个文件。
        /// </summary>
        public static string SiblingMaterialPath(string folder, string textureBaseName, int index)
        {
            string n = string.IsNullOrEmpty(textureBaseName) ? ("mat" + index) : textureBaseName;
            string p = (folder ?? string.Empty).Replace('\\', '/');
            if (p.Length > 0 && !p.EndsWith("/")) p += "/";
            return p + n + "_Hao2D.mat";
        }

        /// <summary>
        /// 把材质升级到 <c>Hao2D/Sprite</c>（转换 / 生成并列材质时调用）。
        /// 只在「材质还在用旧的系统默认 Shader（Sprites/Default、Unlit/Transparent）」时才换 ——
        /// 你自己换过的 Shader（例如 Hao2D/UI、不透明版）一律保留不动。
        /// 换 Shader 不会丢参数（属性名相同，_MainTex 等原样保留）。返回是否发生了更改。
        /// </summary>
        public static bool EnsureSpriteShader(Material mat)
        {
            if (mat == null || mat.shader == null) return false;
            Shader target = Shader.Find("Hao2D/Sprite");
            if (target == null || mat.shader == target) return false;      // 新 Shader 没导入 / 已是目标
            string sn = mat.shader.name;
            if (sn != "Sprites/Default" && sn != "Unlit/Transparent") return false;   // 用户换过 → 保留
            mat.shader = target;
            UnityEditor.EditorUtility.SetDirty(mat);
            return true;
        }

        /// <summary>按名字在目录里找贴图（.png / .PNG / .jpg / .jpeg / .tga）。</summary>
        public static Texture2D FindTexture(string dir, string baseName)
        {
            if (string.IsNullOrEmpty(baseName)) return null;
            string[] exts = { ".png", ".PNG", ".jpg", ".jpeg", ".tga" };
            foreach (var ext in exts)
            {
                string path = Path.Combine(dir, baseName + ext);
                if (File.Exists(path))
                    return AssetDatabase.LoadAssetAtPath<Texture2D>(path.Replace('\\', '/'));
            }
            return null;
        }

        // ---- 2D 矩阵 ----
        public static float4x4 Trs(float2 pos, float rotDeg, float2 scale)
        {
            return float4x4.TRS(new float3(pos.xy, 0f), quaternion.RotateZ(rotDeg * Deg2Rad), new float3(scale.xy, 1f));
        }

        public static float4x4 Mul(float4x4 a, float4x4 b) { return math.mul(a, b); }

        public static float4x4 Invert(float4x4 m) { return math.inverse(m); }

        public static float2 MulPoint(float4x4 m, float2 p)
        {
            return math.mul(m, new float4(p, 0f, 1f)).xy;
        }

        // ---- 拓扑排序：parentIndex[i] 为父在新序中的下标（-1 根） ----
        // 输入按原始顺序的 parent（可能 parent 在子之后）。输出 sortedOrder：newIndex -> oldIndex
        public static int[] TopoSort(int[] parentOriginal, int[] origToNew)
        {
            int n = parentOriginal.Length;
            // 先把 parent 从名字/原序映射到原序索引后，再排
            // 这里 parentOriginal 已是“父的原序索引”
            // 建邻接：父 -> 子列表
            var children = new List<List<int>>(n);
            for (int i = 0; i < n; ++i) children.Add(new List<int>());
            var inDeg = new int[n];
            for (int i = 0; i < n; ++i)
            {
                int p = parentOriginal[i];
                if (p >= 0 && p < n) { children[p].Add(i); inDeg[i]++; }
            }
            var queue = new Queue<int>();
            for (int i = 0; i < n; ++i) if (inDeg[i] == 0) queue.Enqueue(i);
            var sorted = new int[n];
            int idx = 0;
            while (queue.Count > 0)
            {
                int cur = queue.Dequeue();
                sorted[idx++] = cur;
                foreach (var c in children[cur]) { inDeg[c]--; if (inDeg[c] == 0) queue.Enqueue(c); }
            }
            // 防环：剩余按原序补
            for (int i = 0; i < n; ++i)
            {
                bool found = false;
                for (int j = 0; j < idx; ++j) if (sorted[j] == i) { found = true; break; }
                if (!found) sorted[idx++] = i;
            }

            // 构 origToNew
            for (int ni = 0; ni < n; ++ni) origToNew[sorted[ni]] = ni;
            return sorted;
        }

        // ---- FK：返回每骨骼世界矩阵（inherit-aware，与运行期 Skeleton.UpdateFK 同逻辑） ----
        // spineFk = true 时用矩阵式 FK（与运行期 Skeleton.useMatrixFK 一致），否则用 TRS 式。
        // 必须与运行期一致，否则转换期烘焙的 bindpose 与运行期骨架对不上。
        public static float4x4[] ComputeWorldMatrices(BoneData[] bones, float2[] localPos, float[] localRot, float2[] localScale,
            bool spineFk = false, float2[] localShear = null)
        {
            int n = bones.Length;
            var world = new float4x4[n];
            var wrot = new float[n];
            var wsc = new float2[n];
            Hao2DMath.FK(bones, localPos, localRot, localScale, localShear, world, wrot, wsc);
            return world;
        }

        // DB 仿射矩阵 [a,b,c,d,tx,ty] → [[a,c],[b,d]] + 平移（与 bonePose/slotPose 一致：= R_ccw(θ))
        public static float4x4 DbAffine(float a, float b, float c, float d, float tx, float ty)
        {
            return new float4x4(
                new float4(a, b, 0f, 0f),
                new float4(c, d, 0f, 0f),
                new float4(0f, 0f, 1f, 0f),
                new float4(tx, ty, 0f, 1f));
        }

        // ---- PNG 尺寸（不经导入设置，读真实像素） ----
        public static int2 GetPngSize(string absPath)
        {
            try
            {
                if (!File.Exists(absPath)) return new int2(1, 1);
                var bytes = File.ReadAllBytes(absPath);
                var tex = new Texture2D(2, 2);
                tex.LoadImage(bytes);
                int2 size = new int2(tex.width, tex.height);
                Object.DestroyImmediate(tex);
                return size;
            }
            catch { return new int2(1, 1); }
        }

        // ---- 图集区域 UV：像素(左上)原点 -> UV(左下)原点，支持 0/90/180/270 四种旋转 ----
        // 4 顶点顺序：左下 / 右下 / 右上 / 左上（与 MeshBuilder.EmitRegion 一致）。
        //
        // 换算与官方 MeshAttachment.ComputeUVs 对齐（区域相对坐标 (u,v) → 图集像素 (px,py)，v 向下）：
        //   0°  : px = X + u*w          , py = Y + v*h
        //   90° : px = X + v*h          , py = Y + (1-u)*w
        //   180°: px = X + (1-u)*w      , py = Y + (1-v)*h
        //   270°: px = X + (1-v)*h      , py = Y + u*w
        // 其中 w/h 是图集 bounds 里写的「未旋转尺寸」；90°/270° 时图片按交换后的矩形存储，公式已含该交换。
        // （旧实现只支持 0°/90°，180°/270° 被当成 0° 处理 → 这些区域 UV 全错；
        //   Spine 4.3 的图集打包器会输出 180/270，例如 celestial-circus 的头发 / 翅膀。）
        public static float2[] RegionUV(float px, float py, float pw, float ph, float texW, float texH, int degrees = 0)
        {
            var outUv = new float2[4];
            for (int i = 0; i < 4; ++i)
            {
                // 4 个角的「区域相对坐标」：左下(0,1) 右下(1,1) 右上(1,0) 左上(0,0)
                float u = (i == 1 || i == 2) ? 1f : 0f;
                float v = (i == 0 || i == 1) ? 1f : 0f;
                float ax, ay;
                switch (((degrees % 360) + 360) % 360)
                {
                    case 90: ax = px + v * ph; ay = py + (1f - u) * pw; break;
                    case 180: ax = px + (1f - u) * pw; ay = py + (1f - v) * ph; break;
                    case 270: ax = px + (1f - v) * ph; ay = py + u * pw; break;
                    default: ax = px + u * pw; ay = py + v * ph; break;
                }
                outUv[i] = new float2(ax / texW, 1f - ay / texH);
            }
            return outUv;
        }

        // ---- 绘制顺序（层级）展开 ----
        /// <summary>
        /// 把「(槽位下标, 相对偏移)」成对数据展开成完整的插槽绘制顺序：
        /// 目标位次 = 原下标 + 偏移（越界夹取），未提及的槽位按原顺序补空位。
        /// Spine 的 drawOrder 与 DragonBones 的 zOrder 都是这种成对表述，共用同一规则。
        /// 返回长度为 slotCount 的合法置换（不会出现 -1 或重复）。
        /// </summary>
        public static int[] ExpandDrawOrder(List<int> slotIndices, List<int> offsets, int slotCount)
        {
            var result = new int[slotCount];
            for (int i = 0; i < slotCount; ++i) result[i] = i;          // 默认：声明顺序
            if (slotCount <= 0 || slotIndices == null || slotIndices.Count == 0) return result;

            // 复制成 (下标, 偏移) 对，并按槽位下标升序排序（补空位规则要求顺序稳定）
            int n = Mathf.Min(slotIndices.Count, offsets != null ? offsets.Count : 0);
            var pairs = new int[n * 2];
            for (int i = 0; i < n; ++i) { pairs[i * 2] = slotIndices[i]; pairs[i * 2 + 1] = offsets[i]; }
            for (int i = 2; i < n * 2; i += 2)
            {
                int si = pairs[i], am = pairs[i + 1], j = i - 2;
                while (j >= 0 && pairs[j] > si)
                {
                    pairs[j + 2] = pairs[j]; pairs[j + 3] = pairs[j + 1];
                    j -= 2;
                }
                pairs[j + 2] = si; pairs[j + 3] = am;
            }

            // 被移动的槽位占据「原下标 + 偏移」的位次
            var moved = new bool[slotCount];
            for (int i = 0; i < slotCount; ++i) result[i] = -1;
            for (int i = 0; i < n; ++i)
            {
                int si = pairs[i * 2];
                if (si < 0 || si >= slotCount) continue;
                result[Mathf.Clamp(si + pairs[i * 2 + 1], 0, slotCount - 1)] = si;
                moved[si] = true;
            }

            // 空位按原顺序填入未移动的槽位
            int f = 0;
            for (int i = 0; i < slotCount; ++i)
            {
                if (moved[i]) continue;
                while (f < slotCount && result[f] != -1) ++f;
                if (f >= slotCount) break;
                result[f++] = i;
            }

            // 兜底：位次冲突时仍保证是合法置换（否则会出现槽位不绘制）
            var used = new bool[slotCount];
            for (int i = 0; i < slotCount; ++i) if (result[i] >= 0) used[result[i]] = true;
            int miss = 0;
            for (int i = 0; i < slotCount; ++i)
            {
                if (result[i] >= 0) continue;
                while (miss < slotCount && used[miss]) ++miss;
                if (miss >= slotCount) break;
                result[i] = miss; used[miss] = true;
            }
            return result;
        }

        public static BlendMode ToBlend(string s)
        {
            if (string.IsNullOrEmpty(s)) return BlendMode.Normal;
            switch (s.ToLowerInvariant())
            {
                case "add": case "additive": return BlendMode.Additive;
                case "multiply": return BlendMode.Multiply;
                case "screen": return BlendMode.Screen;
                case "erase": return BlendMode.Erase;
                case "mask":
                    // Mask 混合模式已移除：遮罩改由 clipping 附件承担
                    Debug.LogWarning("[Hao2D] 源文件使用了 Mask 混合模式，已按 Normal 导入；遮罩请使用 clipping 附件。");
                    return BlendMode.Normal;
                case "below": return BlendMode.Below;
                case "none": return BlendMode.None;
                default: return BlendMode.Normal;
            }
        }
    }
}
