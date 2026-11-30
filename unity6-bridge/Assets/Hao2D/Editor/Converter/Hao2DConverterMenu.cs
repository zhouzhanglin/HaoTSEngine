using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// 菜单：把选中的 DragonBones/Spine 骨骼 JSON 转成 .hao2d（输出到 JSON 同目录，存在则替换）。
    /// 自动按内容判别格式：含 "armature" → DragonBones；含 "skeleton" → Spine。
    /// 图集：DB 找同目录**全部**含 "SubTexture" 的 .json（DB 一张图集 = 一个 texture_N.json，支持多图集）；
    /// Spine 找同目录 *.atlas.txt。
    /// </summary>
    public static class Hao2DConverterMenu
    {
        // 两个入口，区别只在「采样烘焙帧率」：
        //   Spine 用官方运行库逐帧采样烘焙动画 —— 30fps 体积约是 60fps 的一半（关键帧简化会再压掉大量冗余帧），
        //   60fps 对带 Bezier 尖峰 / 快速位移的动画更平滑。
        //   DragonBones 走时间轴解析，与采样率无关（两个入口结果相同）。
        // [MenuItem("Assets/Hao2D/Convert to .hao2d (30fps)", false, 100)]
        // public static void ConvertSelected30() { ConvertSelected(30f); }

        [MenuItem("Assets/Hao2D/Convert to .hao2d (60fps)", false, 101)]
        public static void ConvertSelected60() { ConvertSelected(60f); }

        [MenuItem("Assets/Hao2D/Convert to .hao2d (30fps)", true)]
        static bool ValidateConvert30() { return Selection.activeObject is TextAsset; }

        [MenuItem("Assets/Hao2D/Convert to .hao2d (60fps)", true)]
        static bool ValidateConvert60() { return Selection.activeObject is TextAsset; }

        /// <summary>默认入口（30fps），供脚本 / 旧调用使用。</summary>
        public static void ConvertSelected() { ConvertSelected(30f); }

        /// <summary>
        /// 转换选中的 DragonBones/Spine 骨骼 JSON 成 .hao2d（输出到 JSON 同目录，存在则替换）。
        /// <paramref name="bakeSampleFps"/> 仅对 Spine 生效（DragonBones 走时间轴解析，不采样烘焙）。
        /// 运行时导出（<c>*_ske.json</c>）还会把 <c>nested[].file</c> 指向的同目录子骨架一起转换。
        /// </summary>
        public static void ConvertSelected(float bakeSampleFps)
        {
            var ta = Selection.activeObject as TextAsset;
            if (ta == null) { Debug.LogWarning("[Hao2D] 请选中骨骼数据 JSON（DragonBones / Spine / Hao2D 运行时导出的 *_ske.json，TextAsset）。"); return; }

            string jsonPath = AssetDatabase.GetAssetPath(ta);
            if (string.IsNullOrEmpty(jsonPath) || !jsonPath.EndsWith(".json")) { Debug.LogWarning("[Hao2D] 选中的不是 .json 骨骼数据。"); return; }

            string folder = Path.GetDirectoryName(jsonPath);
            string text = File.ReadAllText(jsonPath);

            // Hao2DEditor「导出运行时」产物（*_ske.json，format = hao2d-ske）也带 .json 后缀，
            // 先判别它：字段与 .hao2d v9 同构，走独立的直填转换器（不采样烘焙，与帧率无关）
            if (RuntimeSkeConverter.IsRuntimeSke(text)) { ConvertRuntimeSke(jsonPath, text, folder); return; }

            // 选中的是运行时导出的图集描述（hao2d-atlas）：给个明确指引，别让它落到「无法识别」
            if (text.Contains("\"hao2d-atlas\""))
            {
                Debug.LogWarning("[Hao2D] 选中的是运行时导出的图集描述（hao2d-atlas），请改选同目录的 *_ske.json（它会自动使用 atlas 里登记的图集页）。");
                return;
            }

            // 判别格式
            bool isDb = text.Contains("\"armature\"");
            bool isSpine = text.Contains("\"skeleton\"");
            if (!isDb && !isSpine) { Debug.LogWarning("[Hao2D] 无法识别格式：JSON 既非 DragonBones(armature)、Spine(skeleton)，也非 Hao2D 运行时导出(hao2d-ske)。"); return; }

            if (isDb) { ConvertDragonBones(jsonPath, text, folder); return; }

            // ---- Spine：一份 JSON = 一个骨架 ----
            string atlasPath = FindSpineAtlas(folder);
            if (atlasPath == null) { Debug.LogWarning("[Hao2D] 未在同目录找到 Spine 图集文本（*.atlas.txt）。"); return; }
            var asset = SpineConverter.Convert(text, File.ReadAllText(atlasPath), folder, bakeSampleFps);

            // 先建好「与 .hao2d 并列」的材质（<纹理名>_Hao2D.mat，用 Hao2D/Sprite），再写 .hao2d：
            // 这样导入时就能直接引用它们，材质成为可自由改 shader 的独立资产。
            EnsureSiblingMaterials(asset, folder, out _);

            string outPath = Path.Combine(folder, Path.GetFileNameWithoutExtension(jsonPath) + ".hao2d");
            string outAssetPath = WriteHao2D(asset, outPath);
            AssetDatabase.ImportAsset(outAssetPath, ImportAssetOptions.ForceUpdate);
            AssetDatabase.Refresh();
        }

        /// <summary>
        /// Hao2DEditor「导出运行时」的 <c>&lt;骨架&gt;_ske.json</c> → <c>&lt;骨架&gt;.hao2d</c>。
        ///
        /// 与 Spine 分支同一套落盘规则：同目录覆盖写（保住 GUID）→ 生成并列材质 → 导入 → 刷新。
        /// 区别只在数据来源：运行时导出是编辑器内部 RuntimeAsset 的直接序列化，字段与 .hao2d v9
        /// 同构，所以不需要采样烘焙，也不看菜单上的帧率。
        ///
        /// 图集页（png）与 ske / atlas json 由 Hao2DEditor 一起导出到同一目录，这里不改它们的导入设置。
        /// 嵌套子骨架：ske 里的 <c>nested[].file</c> 就是子骨架的 <c>*_ske.json</c>，
        /// 这里会在同目录里把它找出来**一起转换**（递归，子骨架再嵌套也照样处理）；
        /// 缺文件时不拦转换 —— 父骨架照常生成，只是那个 display 不渲染（CheckNested 已给出提示）。
        /// </summary>
        static void ConvertRuntimeSke(string jsonPath, string text, string folder)
        {
            var written = new List<string>();
            var visited = new HashSet<string>(System.StringComparer.OrdinalIgnoreCase);
            ConvertRuntimeSkeTree(jsonPath, text, folder, written, visited, 0);
            if (written.Count == 0) return;

            // 先 Refresh 让资产库认识刚写出的文件（新建的子骨架 .hao2d 此前不存在），
            // 再按「子 → 父」顺序强制重导：父骨架导入时必须在同目录 LoadAssetAtPath 到子资源，
            // 否则 nestedAssets 解析不到（written 是后序，天然子在前）。
            AssetDatabase.Refresh();
            for (int i = 0; i < written.Count; ++i)
                AssetDatabase.ImportAsset(written[i], ImportAssetOptions.ForceUpdate);
            AssetDatabase.Refresh();
        }

        /// <summary>嵌套转换的最大层数：与运行期 / 预览一致，超过基本可断定数据成环（A↔B）。</summary>
        const int MaxNestedConvertDepth = 8;

        /// <summary>
        /// 递归转换：先转 <c>nested[].file</c> 指向的子骨架（后序），再转自己。
        /// 所以 <paramref name="written"/> 天然是「子 → 父」的顺序，导入顺序也就天然正确。
        /// </summary>
        static bool ConvertRuntimeSkeTree(string jsonPath, string text, string folder,
            List<string> written, HashSet<string> visited, int depth)
        {
            if (!visited.Add(Path.GetFullPath(jsonPath))) return true;   // 已转过（多处引用同一子骨架 / 环）
            if (depth > MaxNestedConvertDepth)
            {
                Debug.LogWarning("[Hao2D] 嵌套层数超过 " + MaxNestedConvertDepth + "，已跳过「" +
                                 Path.GetFileName(jsonPath) + "」（数据可能成环）。");
                return false;
            }

            ConvertNestedSkeletons(text, folder, Path.GetFullPath(jsonPath), written, visited, depth);
            return WriteRuntimeSke(jsonPath, text, folder, written);
        }

        /// <summary>
        /// 在同目录找 <c>nested[].file</c> 指向的子骨架 <c>*_ske.json</c> 并递归转换。
        /// 文件不存在就跳过（父骨架照常生成，缺哪个由 <see cref="RuntimeSkeConverter"/> 的 CheckNested 提示）。
        /// </summary>
        static void ConvertNestedSkeletons(string text, string folder, string selfFullPath,
            List<string> written, HashSet<string> visited, int depth)
        {
            var nested = JNode.Parse(text)["nested"];
            for (int i = 0; i < nested.Count; ++i)
            {
                string file = nested[i]["file"].AsString(string.Empty);
                if (string.IsNullOrEmpty(file)) continue;

                string childPath = Path.Combine(folder, file);
                if (!File.Exists(childPath)) continue;

                string childFull = Path.GetFullPath(childPath);
                if (string.Equals(childFull, selfFullPath, System.StringComparison.OrdinalIgnoreCase)) continue;  // 自引用
                if (visited.Contains(childFull)) continue;                                                        // 已转 / 环

                string childText = File.ReadAllText(childPath);
                if (!RuntimeSkeConverter.IsRuntimeSke(childText))
                {
                    Debug.LogWarning("[Hao2D] 嵌套骨架文件「" + file +
                                     "」不是 Hao2D 运行时导出的格式（缺 format 标记），已跳过：请手动确认这个文件。");
                    continue;
                }
                // 子骨架的输出目录 / 它自己的嵌套引用都相对它所在的目录（file 可能带相对路径）
                string childFolder = Path.GetDirectoryName(childPath);
                ConvertRuntimeSkeTree(childPath, childText,
                    string.IsNullOrEmpty(childFolder) ? folder : childFolder, written, visited, depth + 1);
            }
        }

        /// <summary>
        /// 转换并写出单个骨架（不负责导入）。成功时把工程内路径追加到 <paramref name="written"/>，
        /// 由 <see cref="ConvertRuntimeSke"/> 在全部写盘后统一导入。
        /// </summary>
        static bool WriteRuntimeSke(string jsonPath, string text, string folder, List<string> written)
        {
            RuntimeSkeConverter.ConvertResult result;
            try
            {
                result = RuntimeSkeConverter.Convert(text, folder);
            }
            catch (System.Exception e)
            {
                Debug.LogError("[Hao2D] 运行时骨骼数据转换失败（" + Path.GetFileName(jsonPath) + "）：" + e.Message);
                return false;
            }

            var asset = result.asset;
            AppendTextureWarnings(asset, folder, result.warnings);
            string armatureName = asset.armatureName;
            string outFileName = RuntimeSkeConverter.OutputNameFor(Path.GetFileName(jsonPath), armatureName) + ".hao2d";
            string outAssetPath;
            try
            {
                // 先建并列材质再写 .hao2d：导入时就能直接引用（与 DB/Spine 一致）
                EnsureSiblingMaterials(asset, folder, out _);

                string outPath = Path.Combine(folder, outFileName);
                outAssetPath = WriteHao2D(asset, outPath);   // 内部会 DestroyImmediate(asset)
                asset = null;
            }
            finally
            {
                if (asset != null) Object.DestroyImmediate(asset, false);
            }

            // 自检：把刚写出的文件完整读一遍。字段映射错位（少写 / 多写）会在读端抛 EndOfStream，
            // 提前发现比让导入器报一堆看不懂的错误好排查。
            if (!VerifyHao2D(outAssetPath, out string verifyError))
            {
                Debug.LogError("[Hao2D] " + outFileName + " 自检失败（" + verifyError +
                               "）：数据段可能错位，已删除该文件。请把这份 *_ske.json 反馈给 Hao2D。");
                File.Delete(outAssetPath);
                return false;
            }

            written.Add(outAssetPath);

            string head = "[Hao2D] 已生成 " + outFileName + "（骨架「" + armatureName + "」";
            if (result.warnings.Count > 0)
            {
                Debug.LogWarning(head + "，有 " + result.warnings.Count + " 条与 Unity 运行时的差异提示）：\n  - " +
                                 string.Join("\n  - ", result.warnings));
            }
            else
            {
                Debug.Log(head + "）。");
            }
            return true;
        }

        /// <summary>
        /// 图集页贴图缺失检查。放在菜单侧（需要 AssetDatabase）：转换器本身只做纯数据映射。
        /// 缺 png 时材质不会生成，部件会没贴图 —— 提示用户把运行时导出的 png 一起拷进工程。
        /// </summary>
        static void AppendTextureWarnings(Hao2DAsset asset, string folder, List<string> warnings)
        {
            if (asset == null || asset.textureNames == null || asset.textureNames.Length == 0) return;

            var missing = new List<string>();
            for (int i = 0; i < asset.textureNames.Length; ++i)
            {
                string raw = asset.textureNames[i];
                if (string.IsNullOrEmpty(raw)) continue;
                if (Hao2DConvertUtil.FindTexture(folder, Path.GetFileNameWithoutExtension(raw)) == null) missing.Add(raw);
            }
            if (missing.Count > 0)
            {
                warnings.Add("这些图集页在目录里找不到对应贴图：" + string.Join("、", missing) +
                             "；对应材质不会生成，部件会没有贴图（请把运行时导出的 png 一起拷进工程）");
            }
        }

        /// <summary>
        /// 读回刚写的 .hao2d 做流对齐自检（只读，不加载资源）。
        /// 失败时 <paramref name="error"/> 给出原因（通常是 EndOfStream = 附件段字段数不一致）。
        /// </summary>
        static bool VerifyHao2D(string assetPath, out string error)
        {
            try
            {
                using (var fs = new FileStream(assetPath, FileMode.Open, FileAccess.Read))
                {
                    var check = Hao2DCodec.Read(fs);
                    long readEnd = fs.Position;
                    long length = fs.Length;
                    if (check == null)
                    {
                        error = "读回为空";
                        return false;
                    }
                    Object.DestroyImmediate(check, false);
                    if (readEnd != length)
                    {
                        error = "读端停在 " + readEnd + " / " + length + " 字节，存在多余或缺失字段";
                        return false;
                    }
                }
                error = null;
                return true;
            }
            catch (System.Exception e)
            {
                error = e.GetType().Name + ": " + e.Message;
                return false;
            }
        }

        /// <summary>
        /// DragonBones：一份骨骼 JSON 里可能有多个 armature —— 骨架嵌套的子骨架就是一个独立 armature
        /// （父骨架的 slot display 写成 <c>{"type":"armature","name":"Sword"}</c>）。
        /// 这里逐个转成独立 .hao2d 放在同一目录：导入器按 armatureName 在同目录 .hao2d 里解析 nestedAssets，
        /// 所以文件名无所谓，但 armatureName 必须与父骨架的 display 名严格一致（转换时就是同一个字符串）。
        /// 第 0 个沿用「与 JSON 同名」的输出（保住已有引用的 GUID），其余为 &lt;JSON名&gt;_&lt;armature名&gt;.hao2d。
        /// </summary>
        static void ConvertDragonBones(string jsonPath, string text, string folder)
        {
            var root = JNode.Parse(text.Replace('/', '_'));
            var armList = root["armature"];
            int count = armList != null ? armList.Count : 0;
            if (count == 0) { Debug.LogWarning("[Hao2D] 该 JSON 里没有 armature 节点。"); return; }

            // 骨骼名：图集 JSON 里的 name 与它相同，用来筛掉同目录混放的其他角色图集
            string skelName = root["name"].AsString("");
            var atlasTexts = FindDragonBonesAtlases(folder, jsonPath, skelName);
            if (atlasTexts.Length == 0) { Debug.LogWarning("[Hao2D] 未在同目录找到 DragonBones 图集 JSON（含 SubTexture 的 .json）。"); return; }
            if (atlasTexts.Length > 1)
                Debug.Log("[Hao2D] 「" + skelName + "」发现 " + atlasTexts.Length + " 个图集（多贴图），按多图集合并转换。");

            string baseName = Path.GetFileNameWithoutExtension(jsonPath);
            var written = new List<string>();
            for (int i = 0; i < count; ++i)
            {
                var asset = DragonBonesConverter.Convert(text, atlasTexts, folder, i);
                if (asset == null) continue;
                EnsureSiblingMaterials(asset, folder, out _);

                string outPath = i == 0
                    ? Path.Combine(folder, baseName + ".hao2d")
                    : Path.Combine(folder, baseName + "_" + SafeFileName(asset.armatureName) + ".hao2d");
                written.Add(WriteHao2D(asset, outPath));
            }

            // 全部写盘后再导入：父骨架导入时子骨架 .hao2d 必须已经在磁盘上，否则 nestedAssets 解析不到。
            for (int i = 0; i < written.Count; ++i) AssetDatabase.ImportAsset(written[i], ImportAssetOptions.ForceUpdate);
            AssetDatabase.Refresh();
            // 兜底：子骨架可能排在父骨架之后，父骨架第一次导入时子骨架还没导入（LoadAssetAtPath 为 null）→ 再导一遍
            if (written.Count > 1)
                for (int i = 0; i < written.Count; ++i) AssetDatabase.ImportAsset(written[i], ImportAssetOptions.ForceUpdate);

            if (count > 1)
                Debug.Log("[Hao2D] 「" + baseName + "」含 " + count + " 个 armature，已逐个导出为 .hao2d（嵌套骨架按名字在同目录自动关联）。");
        }

        /// <summary>
        /// 写 .hao2d：**直接覆盖**（不要先 DeleteAsset）。
        /// ⚠ DeleteAsset 会把 .meta 一起删掉，重新导入时 Unity 会分配新的 GUID ——
        /// 场景里引用该 .hao2d 的组件（Hao2DRenderer / Hao2DUGUI 的 asset 字段）会变成 Missing、
        /// 动画列表也读不出来，必须重新指定引用或运行一次才会恢复。
        /// 直接覆盖文件则保留原 GUID，引用它的组件完全不受影响。返回工程内路径。
        /// </summary>
        static string WriteHao2D(Hao2DAsset asset, string absOutPath)
        {
            using (var fs = new FileStream(absOutPath, FileMode.Create, FileAccess.Write))
            {
                Hao2DCodec.Write(fs, asset);
            }
            Object.DestroyImmediate(asset, false);
            return PathToAsset(absOutPath);
        }

        /// <summary>把 armature 名转成合法文件名（DB 的骨架名可能带 / : 等字符）。</summary>
        static string SafeFileName(string name)
        {
            if (string.IsNullOrEmpty(name)) return "armature";
            var bad = Path.GetInvalidFileNameChars();
            var sb = new System.Text.StringBuilder(name.Length);
            for (int i = 0; i < name.Length; ++i)
            {
                char c = name[i];
                sb.Append(c == '/' || c == '\\' || c == ':' || System.Array.IndexOf(bad, c) >= 0 ? '_' : c);
            }
            return sb.ToString();
        }

        /// <summary>
        /// 选中的 .hao2d：在同目录生成 / 补齐并列材质，并重新导入让 importer 改为引用它们。
        /// 已有材质不会被改动（保住你调过的 shader）。
        /// </summary>
        [MenuItem("Assets/Hao2D/生成 / 更新并列材质", false, 120)]
        public static void EnsureMaterialsForSelected()
        {
            var asset = Selection.activeObject as Hao2DAsset;
            if (asset == null) { Debug.LogWarning("[Hao2D] 请选中 .hao2d（Hao2DAsset）。"); return; }

            string path = AssetDatabase.GetAssetPath(asset);
            string folder = Path.GetDirectoryName(path);
            int made = EnsureSiblingMaterials(asset, folder, out int upgraded);
            if (made > 0 || upgraded > 0) AssetDatabase.Refresh();
            AssetDatabase.ImportAsset(path, ImportAssetOptions.ForceUpdate);
        }

        [MenuItem("Assets/Hao2D/生成 / 更新并列材质", true)]
        static bool ValidateEnsureMaterials()
        {
            return Selection.activeObject is Hao2DAsset;
        }

        /// <summary>
        /// 在 .hao2d 同目录创建「并列材质」<c>&lt;纹理名&gt;_Hao2D.mat</c>（Hao2D/Sprite + 对应贴图）。
        /// 已存在的材质不重建，但会把「还在用旧系统默认 Shader」的**升级到 Hao2D/Sprite**；
        /// 你自己换过的 Shader 与调好的参数都保留。找不到贴图的槽位先跳过。
        /// 返回本次新建的数量；<paramref name="upgraded"/> 返回被升级 shader 的数量。
        /// 导入器处于导入过程中不能创建 / 修改外部资产，所以只能在这里（编辑器菜单）做。
        /// </summary>
        static int EnsureSiblingMaterials(Hao2DAsset asset, string folder, out int upgraded)
        {
            upgraded = 0;
            if (asset == null || asset.textureNames == null || asset.textureNames.Length == 0) return 0;
            var shader = Hao2DConvertUtil.SpriteShader();
            int made = 0;
            for (int i = 0; i < asset.textureNames.Length; ++i)
            {
                string raw = asset.textureNames[i] ?? string.Empty;
                string baseName = Path.GetFileNameWithoutExtension(raw);
                string matPath = Hao2DConvertUtil.SiblingMaterialPath(folder, baseName, i);

                var existing = AssetDatabase.LoadAssetAtPath<Material>(matPath);
                if (existing != null)
                {
                    // 已有材质：不重建，只把仍是旧系统默认 Shader 的升级到 Hao2D/Sprite
                    if (Hao2DConvertUtil.EnsureSpriteShader(existing)) ++upgraded;
                    continue;
                }

                Texture2D tex = Hao2DConvertUtil.FindTexture(folder, baseName);
                if (tex == null && !string.IsNullOrEmpty(raw))
                    tex = AssetDatabase.LoadAssetAtPath<Texture2D>(Path.Combine(folder, raw));
                if (tex == null) continue;                                           // 贴图找不到就先不建

                var mat = new Material(shader);
                mat.mainTexture = tex;
                mat.name = baseName + "_Hao2D";
                AssetDatabase.CreateAsset(mat, matPath);
                ++made;
            }
            return made;
        }

        /// <summary>
        /// 收集同目录下的**全部** DragonBones 图集 JSON（含 SubTexture / imagePath 的 .json）。
        /// DB 一张图集 = 一个独立的 texture_N.json，只取第一个会让其余图集上的部件查不到 SubTexture
        /// （UV 为空、尺寸为 0 → 那些部件直接不显示），所以必须全收。
        /// 文件名排序保证图集 / 材质槽顺序稳定（texture_0 → texture_1 → …）。
        /// 图集 JSON 的 <c>name</c> 就是导出时的骨骼名：优先只收同名的，用来排除**同目录混放的其他角色**图集；
        /// 一个都没匹配上（老导出的 name 为空、或名字对不上）则退回全部，宁可多收也不漏收。
        /// </summary>
        static string[] FindDragonBonesAtlases(string folder, string excludeJsonPath, string skeletonName)
        {
            var files = Directory.GetFiles(folder, "*.json", SearchOption.TopDirectoryOnly);
            System.Array.Sort(files, System.StringComparer.OrdinalIgnoreCase);
            string excluded = Path.GetFileName(excludeJsonPath);
            var all = new List<string>();
            var sameName = new List<string>();
            foreach (var f in files)
            {
                if (Path.GetFileName(f) == excluded) continue;
                try
                {
                    var t = File.ReadAllText(f);
                    if (!t.Contains("\"SubTexture\"") && !t.Contains("\"imagePath\"")) continue;
                    all.Add(t);
                    if (!string.IsNullOrEmpty(skeletonName) &&
                        JNode.Parse(t.Replace('/', '_'))["name"].AsString("") == skeletonName) sameName.Add(t);
                }
                catch { }
            }
            return (sameName.Count > 0 ? sameName : all).ToArray();
        }

        static string FindSpineAtlas(string folder)
        {
            var files = Directory.GetFiles(folder, "*.atlas.txt", SearchOption.TopDirectoryOnly);
            if (files.Length > 0) return files[0];
            // 兜底：*.atlas
            files = Directory.GetFiles(folder, "*.atlas", SearchOption.TopDirectoryOnly);
            return files.Length > 0 ? files[0] : null;
        }

        static string PathToAsset(string absOrRel)
        {
            string p = absOrRel.Replace('\\', '/');
            int idx = p.IndexOf("/Assets/");
            if (idx >= 0) return p.Substring(idx + 1);
            if (p.StartsWith("Assets/")) return p;
            // 回退：相对到 project
            return "Assets/" + Path.GetFileName(p);
        }
    }
}
