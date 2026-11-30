using System.IO;
using System.Text;
using Spine;
using UnityEditor;
using UnityEngine;
using SpineAtlas = Spine.Atlas;
using SpineSkeleton = Spine.Skeleton;

namespace Hao2D.Editor
{
    /// <summary>
    /// 用 spine-csharp 官方运行库（与 SpineBakeAnimator 同一个 DLL）直接采样 hero-pro.json，
    /// 打印 head-turn / idle 在关键时间点 head 的真实 local 变换，与 .hao2d 烘焙值对账。
    ///
    /// 用法：菜单 Tools/Hao2D/Spine 官方库采样对比 → 看 Console。
    /// 路径写死成 hero-pro，需要对比别的资源就改常量。
    /// </summary>
    public static class SpineCompareTool
    {
        const string Dir = "/Volumes/zzl_mac/unity/Bones2D-master/Assets/Spine Examples/Hero";
        const string JsonFile = "hero-pro.json";
        const string AtlasFile = "hero-pro.atlas.txt";

        // 与 SpineBakeAnimator 一致的空 TextureLoader：只让 Atlas 能解析区域名，附件几何失败也不影响骨骼采样
        class DummyLoader : TextureLoader
        {
            public void Load(AtlasPage page, string path) { }
            public void Unload(object texture) { }
        }

        [MenuItem("Tools/Hao2D/Spine 官方库采样对比")]
        static void Run()
        {
            string json = File.ReadAllText(Path.Combine(Dir, JsonFile));
            string atlasText = File.ReadAllText(Path.Combine(Dir, AtlasFile));

            var atlas = new SpineAtlas(new StringReader(atlasText), Dir, new DummyLoader());
            var reader = new SkeletonJson(atlas);
            SkeletonData data = reader.ReadSkeletonData(new StringReader(json));

            var skeleton = new SpineSkeleton(data);
            var sb = new StringBuilder();
            sb.AppendLine("==== Spine 官方库采样对比 ====");
            sb.AppendLine($"spine 版本: {data.Version}  骨骼数: {data.Bones.Count}  动画数: {data.Animations.Count}");
            // setup 值：SetupPose 后、未 Apply 之前读 head.Pose 就是 setup
            skeleton.SetupPose();
            skeleton.UpdateWorldTransform(Spine.Physics.Reset);
            var setupHead = skeleton.FindBone("head");
            sb.AppendLine($"head setup: Pose.Rot={setupHead.Pose.Rotation:F4}  Pose.ScaleX={setupHead.Pose.ScaleX:F4}  Pose.X={setupHead.Pose.X:F4}  Pose.Y={setupHead.Pose.Y:F4}");

            string[] anims = { "idle", "head-turn" };
            float[] times = { 0f, 0.083f, 0.1f, 0.5f, 0.54f, 1.0f, 1.083f, 1.1f, 1.5f, 2.0f };
            string[] bones = { "head", "hair01", "bone2", "hand2", "weapon-sword" };

            // ---- slot 显示状态对照：setup pose 时 weapon-sword / sword 的 attachment ----
            skeleton.SetupPose();
            skeleton.UpdateWorldTransform(Spine.Physics.Reset);
            sb.AppendLine("---- setup pose 时 slot 的 attachment ----");
            foreach (var slotName in new[] { "weapon-sword", "sword", "weapon-morningstar-path" })
            {
                var slot = skeleton.FindSlot(slotName);
                if (slot == null) { sb.AppendLine($"  {slotName}: 找不到"); continue; }
                var att = slot.Pose.Attachment;
                sb.AppendLine($"  {slotName,-24} Data.AttachmentName={slot.Data.AttachmentName ?? "(null)"}  " +
                              $"Pose.Attachment={att?.GetType().Name ?? "(null)"}  " +
                              $"Applied.Attachment={slot.AppliedPose.Attachment?.GetType().Name ?? "(null)"}");
            }
            sb.AppendLine();

            // ---- 剑（weapon-sword slot 的 sword 附件）在 setup 时的世界位置 ----
            var wsBone = skeleton.FindBone("weapon-sword");
            var wsSlot = skeleton.FindSlot("weapon-sword");
            var swordAtt = wsSlot?.Pose.Attachment as RegionAttachment;
            if (wsBone != null && swordAtt != null)
            {
                var wap = wsBone.AppliedPose;
                float ax = swordAtt.X, ay = swordAtt.Y;
                float swx = wap.A * ax + wap.B * ay + wap.WorldX;   // 附件中心经骨骼世界矩阵变换
                float swy = wap.C * ax + wap.D * ay + wap.WorldY;
                sb.AppendLine("---- 剑（sword 附件）setup 时的世界位置 ----");
                sb.AppendLine($"  weapon-sword 骨骼: WorldX={wap.WorldX:F4}  WorldY={wap.WorldY:F4}  WorldRotX={wap.WorldRotationX:F4}  WorldScaleX={wap.WorldScaleX:F4}");
                sb.AppendLine($"  sword 附件局部: X={ax:F4}  Y={ay:F4}  rotation={swordAtt.Rotation:F4}  width={swordAtt.Width:F4}  height={swordAtt.Height:F4}");
                sb.AppendLine($"  sword 附件中心世界位置: ({swx:F4}, {swy:F4})");
                sb.AppendLine();
            }

            foreach (var animName in anims)
            {
                var anim = data.Animations.Find(a => a.Name == animName);
                if (anim == null) { sb.AppendLine($"[跳过] 找不到动画 {animName}"); continue; }
                sb.AppendLine($"---- {animName}  duration={anim.Duration} ----");

                foreach (float t in times)
                {
                    if (t > anim.Duration + 1e-4f) continue;

                    skeleton.SetupPose();
                    anim.Apply(skeleton, 0, t, false, null, 1f, MixFrom.Setup, false, false, false);
                    skeleton.Time = t;
                    skeleton.UpdateWorldTransform(t == 0 ? Spine.Physics.Reset : Spine.Physics.Update);

                    foreach (var bn in bones)
                    {
                        var bone = skeleton.FindBone(bn);
                        if (bone == null) continue;
                        var pose = bone.Pose;
                        var ap = bone.AppliedPose;
                        sb.AppendLine($"  t={t,6:F3}  {bn,-8} Pose.Rot={pose.Rotation,9:F4}  Applied.Rot={ap.Rotation,9:F4}  " +
                                      $"ScaleX(P)={pose.ScaleX,7:F4}  ScaleX(A)={ap.ScaleX,7:F4}  " +
                                      $"WorldRotX={ap.WorldRotationX,9:F4}  WorldScaleX={ap.WorldScaleX,7:F4}  " +
                                      $"WorldX={ap.WorldX,9:F4}  WorldY={ap.WorldY,9:F4}");
                    }
                }
                sb.AppendLine();
            }

            Debug.Log(sb.ToString());
            EditorUtility.DisplayDialog("Spine 对比", "已输出到 Console，复制贴出来给我。", "OK");
        }
    }
}
