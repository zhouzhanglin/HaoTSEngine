using System;
using System.IO;
using System.Text;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// .hao2d 二进制读写。Reader 与 Writer 对称，转换器（Editor）调 Write，
    /// ScriptedImporter 调 Read。运行期只读数组、零 GC。
    /// 格式：MAGIC(uint) | VERSION(ushort) | armatureName | frameRate | bones | slots | skins | iks | animations | bindposes | textureNames | dataType(int)
    /// 不保留向后兼容：字段增删直接改读写、Version 不一致一律拒绝（重新转换资源即可）。
    /// </summary>
    public static class Hao2DCodec
    {
        public const uint Magic = 0x44324F48u;   // 'H2OD'
        public const ushort Version = 10;        // 10：iks 段后补 physics 段；动画补物理 / 全局物理轨道；文件尾补骨架级风向 / 重力。
                                                 // 9：文件尾补 defaultSkin（编辑器当前皮肤，作为叠加皮肤）。
                                                 // 8：嵌套骨架（附件 type=Armature + subArmature/subAnimation/subPlayTimes/
                                                 //    subOffset/subSpeed；SlotAnim 追加「子骨架」控制帧 subArmature）。
                                                 // 7：附件段补遮罩 clipEndSlot/clipInverse/clipConvex；BlendMode 移除 Mask。
                                                 // 5：BoneData 增加 localShear（setup 期 shearX/shearY）。旧 .hao2d 须重新转换。

        // ============================== write ==============================
        public static void Write(Stream stream, Hao2DAsset a)
        {
            using (var w = new BinaryWriter(stream, Encoding.UTF8, leaveOpen: true))
            {
                w.Write(Magic);
                w.Write(Version);
                WriteStr(w, a.armatureName);
                w.Write(a.frameRate);
                WriteBones(w, a.bones);
                WriteSlots(w, a.slots);
                WriteSkins(w, a.skins);
                WriteIks(w, a.iks);
                WritePhysics(w, a.physics);
                WriteAnimations(w, a.animations);
                WriteBindposes(w, a.bindposes);
                WriteStrArray(w, a.textureNames);
                w.Write((int)a.dataType);
                w.Write(a.defaultSkinIndex);
                WriteStr(w, a.defaultSkin);
                w.Write(a.windX);
                w.Write(a.windY);
                w.Write(a.gravityX);
                w.Write(a.gravityY);
            }
        }

        // ============================== read ==============================
        public static Hao2DAsset Read(Stream stream)
        {
            var a = ScriptableObject.CreateInstance<Hao2DAsset>();
            using (var r = new BinaryReader(stream, Encoding.UTF8, leaveOpen: true))
            {
                uint magic = r.ReadUInt32();
                if (magic != Magic) throw new InvalidDataException("Hao2D: bad magic 0x" + magic.ToString("X"));
                ushort ver = r.ReadUInt16();
                if (ver != Version) throw new InvalidDataException("Hao2D: unsupported version " + ver);

                a.armatureName = ReadStr(r);
                a.frameRate = r.ReadSingle();
                a.bones = ReadBones(r);
                a.slots = ReadSlots(r);
                a.skins = ReadSkins(r);
                a.iks = ReadIks(r);
                a.physics = ReadPhysics(r);
                a.animations = ReadAnimations(r);
                a.bindposes = ReadBindposes(r);
                a.textureNames = ReadStrArray(r);
                a.dataType = (AnimType)r.ReadInt32();
                a.defaultSkinIndex = r.ReadInt32();
                a.defaultSkin = ReadStr(r);
                a.windX = r.ReadSingle();
                a.windY = r.ReadSingle();
                a.gravityX = r.ReadSingle();
                a.gravityY = r.ReadSingle();
            }
            return a;
        }

        // ---------------- primitives ----------------
        static void WriteStr(BinaryWriter w, string s)
        {
            s = s ?? string.Empty;
            byte[] b = Encoding.UTF8.GetBytes(s);
            w.Write(b.Length);
            w.Write(b);
        }
        static string ReadStr(BinaryReader r)
        {
            int n = r.ReadInt32();
            if (n <= 0) return string.Empty;
            return Encoding.UTF8.GetString(r.ReadBytes(n));
        }

        static void WriteStrArray(BinaryWriter w, string[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i) WriteStr(w, arr[i]);
        }
        static string[] ReadStrArray(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new string[n];
            for (int i = 0; i < n; ++i) arr[i] = ReadStr(r);
            return arr;
        }

        static void WriteFloatArray(BinaryWriter w, float[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i) w.Write(arr[i]);
        }
        static float[] ReadFloatArray(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new float[n];
            for (int i = 0; i < n; ++i) arr[i] = r.ReadSingle();
            return arr;
        }

        static void WriteIntArray(BinaryWriter w, int[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i) w.Write(arr[i]);
        }
        static int[] ReadIntArray(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new int[n];
            for (int i = 0; i < n; ++i) arr[i] = r.ReadInt32();
            return arr;
        }

        static void WriteFloat2Array(BinaryWriter w, float2[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i) { w.Write(arr[i].x); w.Write(arr[i].y); }
        }
        static float2[] ReadFloat2Array(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new float2[n];
            for (int i = 0; i < n; ++i) arr[i] = new float2(r.ReadSingle(), r.ReadSingle());
            return arr;
        }

        static void WriteColor(BinaryWriter w, Color c)
        {
            w.Write(c.r); w.Write(c.g); w.Write(c.b); w.Write(c.a);
        }
        static Color ReadColor(BinaryReader r)
        {
            return new Color(r.ReadSingle(), r.ReadSingle(), r.ReadSingle(), r.ReadSingle());
        }

        static void WriteFloat4(BinaryWriter w, float4 v)
        {
            w.Write(v.x); w.Write(v.y); w.Write(v.z); w.Write(v.w);
        }
        static float4 ReadFloat4(BinaryReader r)
        {
            return new float4(r.ReadSingle(), r.ReadSingle(), r.ReadSingle(), r.ReadSingle());
        }

        static void WriteMatrix(BinaryWriter w, float4x4 m)
        {
            WriteFloat4(w, m.c0); WriteFloat4(w, m.c1); WriteFloat4(w, m.c2); WriteFloat4(w, m.c3);
        }
        static float4x4 ReadMatrix(BinaryReader r)
        {
            return new float4x4(ReadFloat4(r), ReadFloat4(r), ReadFloat4(r), ReadFloat4(r));
        }

        static void WriteBindposes(BinaryWriter w, float4x4[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i) WriteMatrix(w, arr[i]);
        }
        static float4x4[] ReadBindposes(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new float4x4[n];
            for (int i = 0; i < n; ++i) arr[i] = ReadMatrix(r);
            return arr;
        }

        // ---------------- bones ----------------
        static void WriteBones(BinaryWriter w, BoneData[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var b = arr[i];
                WriteStr(w, b.name);
                w.Write(b.parentIndex);
                w.Write(b.localPosition.x); w.Write(b.localPosition.y);
                w.Write(b.rotation);
                w.Write(b.localScale.x); w.Write(b.localScale.y);
                w.Write(b.localShear.x); w.Write(b.localShear.y);
                w.Write(b.inheritRotation);
                w.Write(b.inheritScale);
                w.Write(b.length);
            }
        }
        static BoneData[] ReadBones(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new BoneData[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].name = ReadStr(r);
                arr[i].parentIndex = r.ReadInt32();
                arr[i].localPosition = new float2(r.ReadSingle(), r.ReadSingle());
                arr[i].rotation = r.ReadSingle();
                arr[i].localScale = new float2(r.ReadSingle(), r.ReadSingle());
                arr[i].localShear = new float2(r.ReadSingle(), r.ReadSingle());
                arr[i].inheritRotation = r.ReadBoolean();
                arr[i].inheritScale = r.ReadBoolean();
                arr[i].length = r.ReadSingle();
            }
            return arr;
        }

        // ---------------- slots ----------------
        static void WriteSlots(BinaryWriter w, SlotData[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var s = arr[i];
                WriteStr(w, s.name);
                WriteStr(w, s.setupAttachment);
                w.Write(s.boneIndex);

                WriteColor(w, s.color);
                w.Write((int)s.blendMode);
                w.Write(s.defaultDisplayIndex);
                w.Write(s.defaultZOrder);
                w.Write(s.z);
            }
        }
        static SlotData[] ReadSlots(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new SlotData[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].name = ReadStr(r);
                arr[i].setupAttachment = ReadStr(r);
                arr[i].boneIndex = r.ReadInt32();
                arr[i].color = ReadColor(r);
                arr[i].blendMode = (BlendMode)r.ReadInt32();
                arr[i].defaultDisplayIndex = r.ReadInt32();
                arr[i].defaultZOrder = r.ReadInt32();
                arr[i].z = r.ReadSingle();
            }
            return arr;
        }

        // ---------------- attachments ----------------
        static void WriteAttachments(BinaryWriter w, AttachmentData[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i) WriteAttachment(w, arr[i]);
        }
        static AttachmentData[] ReadAttachments(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new AttachmentData[n];
            for (int i = 0; i < n; ++i) arr[i] = ReadAttachment(r);
            return arr;
        }

        static void WriteAttachment(BinaryWriter w, AttachmentData a)
        {
            WriteStr(w, a.name);
            w.Write((int)a.type);
            w.Write(a.position.x); w.Write(a.position.y);
            w.Write(a.rotation);
            w.Write(a.scale.x); w.Write(a.scale.y);
            w.Write(a.size.x); w.Write(a.size.y);
            w.Write(a.contentOffset.x); w.Write(a.contentOffset.y);
            WriteColor(w, a.color);
            WriteStr(w, a.textureName);
            WriteFloat2Array(w, a.uvs);
            WriteFloat2Array(w, a.vertices);
            WriteIntArray(w, a.triangles);
            WriteIntArray(w, a.edges);
            w.Write(a.hull);
            WriteWeights(w, a.weights);
            WriteStr(w, a.linkedMeshSkin);
            WriteStr(w, a.linkedMeshAttachment);
            w.Write(a.ffdInBoneSpace);
            // v7 遮罩（所有附件都写，保持附件记录定长）
            WriteStr(w, a.clipEndSlot);
            w.Write(a.clipInverse);
            w.Write(a.clipConvex);
            // v8 嵌套骨架（所有附件都写，保持附件记录定长）
            WriteStr(w, a.subArmature);
            WriteStr(w, a.subAnimation);
            w.Write(a.subPlayTimes);
            w.Write(a.subOffset);
            w.Write(a.subSpeed);
        }
        static AttachmentData ReadAttachment(BinaryReader r)
        {
            var a = new AttachmentData();
            a.name = ReadStr(r);
            a.type = (AttachmentType)r.ReadInt32();
            a.position = new float2(r.ReadSingle(), r.ReadSingle());
            a.rotation = r.ReadSingle();
            a.scale = new float2(r.ReadSingle(), r.ReadSingle());
            a.size = new float2(r.ReadSingle(), r.ReadSingle());
            a.contentOffset = new float2(r.ReadSingle(), r.ReadSingle());
            a.color = ReadColor(r);
            a.textureName = ReadStr(r);
            a.uvs = ReadFloat2Array(r);
            a.vertices = ReadFloat2Array(r);
            a.triangles = ReadIntArray(r);
            a.edges = ReadIntArray(r);
            a.hull = r.ReadInt32();
            a.weights = ReadWeights(r);
            a.linkedMeshSkin = ReadStr(r);
            a.linkedMeshAttachment = ReadStr(r);
            a.ffdInBoneSpace = r.ReadBoolean();
            a.clipEndSlot = ReadStr(r);
            a.clipInverse = r.ReadBoolean();
            a.clipConvex = r.ReadBoolean();
            a.subArmature = ReadStr(r);
            a.subAnimation = ReadStr(r);
            a.subPlayTimes = r.ReadInt32();
            a.subOffset = r.ReadSingle();
            a.subSpeed = r.ReadSingle();
            return a;
        }

        static void WriteWeights(BinaryWriter w, VertexWeight[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var v = arr[i];
                w.Write(v.b0); w.Write(v.b1); w.Write(v.b2); w.Write(v.b3);
                w.Write(v.lx0); w.Write(v.ly0); w.Write(v.lx1); w.Write(v.ly1);
                w.Write(v.lx2); w.Write(v.ly2); w.Write(v.lx3); w.Write(v.ly3);
                w.Write(v.w0); w.Write(v.w1); w.Write(v.w2); w.Write(v.w3);
            }
        }
        static VertexWeight[] ReadWeights(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new VertexWeight[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].b0 = r.ReadInt32(); arr[i].b1 = r.ReadInt32(); arr[i].b2 = r.ReadInt32(); arr[i].b3 = r.ReadInt32();
                arr[i].lx0 = r.ReadSingle(); arr[i].ly0 = r.ReadSingle();
                arr[i].lx1 = r.ReadSingle(); arr[i].ly1 = r.ReadSingle();
                arr[i].lx2 = r.ReadSingle(); arr[i].ly2 = r.ReadSingle();
                arr[i].lx3 = r.ReadSingle(); arr[i].ly3 = r.ReadSingle();
                arr[i].w0 = r.ReadSingle(); arr[i].w1 = r.ReadSingle(); arr[i].w2 = r.ReadSingle(); arr[i].w3 = r.ReadSingle();
            }
            return arr;
        }

        // ---------------- skins ----------------
        static void WriteSkins(BinaryWriter w, SkinData[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                WriteStr(w, arr[i].name);
                var slots = arr[i].slots;
                int m = slots != null ? slots.Length : 0;
                w.Write(m);
                for (int j = 0; j < m; ++j)
                {
                    WriteStr(w, slots[j].slotName);
                    WriteAttachments(w, slots[j].attachments);
                }
            }
        }
        static SkinData[] ReadSkins(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new SkinData[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].name = ReadStr(r);
                int m = r.ReadInt32();
                var ss = new SkinSlotData[m];
                for (int j = 0; j < m; ++j)
                {
                    ss[j].slotName = ReadStr(r);
                    ss[j].attachments = ReadAttachments(r);
                }
                arr[i].slots = ss;
            }
            return arr;
        }

        // ---------------- iks ----------------
        static void WriteIks(BinaryWriter w, IkData[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                WriteStr(w, arr[i].name);
                WriteIntArray(w, arr[i].boneIndices);
                w.Write(arr[i].targetBoneIndex);
                w.Write(arr[i].mix);
                w.Write(arr[i].bendSign);
                w.Write(arr[i].useBoneLength);
            }
        }
        static IkData[] ReadIks(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new IkData[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].name = ReadStr(r);
                arr[i].boneIndices = ReadIntArray(r);
                arr[i].targetBoneIndex = r.ReadInt32();
                arr[i].mix = r.ReadSingle();
                arr[i].bendSign = r.ReadSByte();
                arr[i].useBoneLength = r.ReadBoolean();
            }
            return arr;
        }

        // ---------------- physics ----------------
        static void WritePhysics(BinaryWriter w, PhysicsData[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var p = arr[i];
                WriteStr(w, p.name);
                w.Write(p.boneIndex);
                w.Write(p.x);
                w.Write(p.y);
                w.Write(p.rotate);
                w.Write(p.scaleX);
                w.Write(p.shearX);
                w.Write(p.limit);
                w.Write(p.step);
                w.Write(p.scaleYMode);
                w.Write(p.inertiaGlobal);
                w.Write(p.strengthGlobal);
                w.Write(p.dampingGlobal);
                w.Write(p.massGlobal);
                w.Write(p.windGlobal);
                w.Write(p.gravityGlobal);
                w.Write(p.mixGlobal);
                w.Write(p.inertia);
                w.Write(p.strength);
                w.Write(p.damping);
                w.Write(p.mass);
                w.Write(p.wind);
                w.Write(p.gravity);
                w.Write(p.mix);
            }
        }

        static PhysicsData[] ReadPhysics(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new PhysicsData[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].name = ReadStr(r);
                arr[i].boneIndex = r.ReadInt32();
                arr[i].x = r.ReadSingle();
                arr[i].y = r.ReadSingle();
                arr[i].rotate = r.ReadSingle();
                arr[i].scaleX = r.ReadSingle();
                arr[i].shearX = r.ReadSingle();
                arr[i].limit = r.ReadSingle();
                arr[i].step = r.ReadSingle();
                arr[i].scaleYMode = r.ReadInt32();
                arr[i].inertiaGlobal = r.ReadBoolean();
                arr[i].strengthGlobal = r.ReadBoolean();
                arr[i].dampingGlobal = r.ReadBoolean();
                arr[i].massGlobal = r.ReadBoolean();
                arr[i].windGlobal = r.ReadBoolean();
                arr[i].gravityGlobal = r.ReadBoolean();
                arr[i].mixGlobal = r.ReadBoolean();
                arr[i].inertia = r.ReadSingle();
                arr[i].strength = r.ReadSingle();
                arr[i].damping = r.ReadSingle();
                arr[i].mass = r.ReadSingle();
                arr[i].wind = r.ReadSingle();
                arr[i].gravity = r.ReadSingle();
                arr[i].mix = r.ReadSingle();
            }
            return arr;
        }

        static void WritePhysicsAnims(BinaryWriter w, PhysicsAnim[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var p = arr[i];
                w.Write(p.physicsIndex);
                WriteFloatArray(w, p.reset);
                WriteFloatKeyframes(w, p.inertia);
                WriteFloatKeyframes(w, p.strength);
                WriteFloatKeyframes(w, p.damping);
                WriteFloatKeyframes(w, p.mass);
                WriteFloatKeyframes(w, p.wind);
                WriteFloatKeyframes(w, p.gravity);
                WriteFloatKeyframes(w, p.mix);
            }
        }

        static PhysicsAnim[] ReadPhysicsAnims(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new PhysicsAnim[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].physicsIndex = r.ReadInt32();
                arr[i].reset = ReadFloatArray(r);
                arr[i].inertia = ReadFloatKeyframes(r);
                arr[i].strength = ReadFloatKeyframes(r);
                arr[i].damping = ReadFloatKeyframes(r);
                arr[i].mass = ReadFloatKeyframes(r);
                arr[i].wind = ReadFloatKeyframes(r);
                arr[i].gravity = ReadFloatKeyframes(r);
                arr[i].mix = ReadFloatKeyframes(r);
            }
            return arr;
        }

        static void WritePhysicsGlobal(BinaryWriter w, PhysicsGlobalAnim g)
        {
            WriteFloatKeyframes(w, g.inertia);
            WriteFloatKeyframes(w, g.strength);
            WriteFloatKeyframes(w, g.damping);
            WriteFloatKeyframes(w, g.mass);
            WriteFloatKeyframes(w, g.wind);
            WriteFloatKeyframes(w, g.gravity);
            WriteFloatKeyframes(w, g.mix);
        }

        static PhysicsGlobalAnim ReadPhysicsGlobal(BinaryReader r)
        {
            PhysicsGlobalAnim g;
            g.inertia = ReadFloatKeyframes(r);
            g.strength = ReadFloatKeyframes(r);
            g.damping = ReadFloatKeyframes(r);
            g.mass = ReadFloatKeyframes(r);
            g.wind = ReadFloatKeyframes(r);
            g.gravity = ReadFloatKeyframes(r);
            g.mix = ReadFloatKeyframes(r);
            return g;
        }

        // ---------------- animations ----------------
        static void WriteAnimations(BinaryWriter w, AnimData[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var a = arr[i];
                WriteStr(w, a.name);
                w.Write(a.duration);
                WriteBoneAnims(w, a.bones);
                WriteSlotAnims(w, a.slots);
                WriteDeformAnims(w, a.deforms);
                WriteDrawOrder(w, a.drawOrder);
                WriteEvents(w, a.events);
                WriteIkAnims(w, a.iks);
                WritePhysicsAnims(w, a.physics);
                WritePhysicsGlobal(w, a.physicsGlobal);
            }
        }
        static AnimData[] ReadAnimations(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new AnimData[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i] = new AnimData();
                arr[i].name = ReadStr(r);
                arr[i].duration = r.ReadSingle();
                arr[i].bones = ReadBoneAnims(r);
                arr[i].slots = ReadSlotAnims(r);
                arr[i].deforms = ReadDeformAnims(r);
                arr[i].drawOrder = ReadDrawOrder(r);
                arr[i].events = ReadEvents(r);
                arr[i].iks = ReadIkAnims(r);
                arr[i].physics = ReadPhysicsAnims(r);
                arr[i].physicsGlobal = ReadPhysicsGlobal(r);
            }
            return arr;
        }

        static void WriteFloatKeyframes(BinaryWriter w, FloatKeyframe[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var k = arr[i];
                w.Write(k.time); w.Write(k.value);
                w.Write((int)k.easing);
                WriteFloatArray(w, k.curve);
            }
        }
        static FloatKeyframe[] ReadFloatKeyframes(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new FloatKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].time = r.ReadSingle();
                arr[i].value = r.ReadSingle();
                arr[i].easing = (Easing)r.ReadInt32();
                arr[i].curve = ReadFloatArray(r);
            }
            return arr;
        }

        static void WriteFloat2Keyframes(BinaryWriter w, Float2Keyframe[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var k = arr[i];
                w.Write(k.time); w.Write(k.value.x); w.Write(k.value.y);
                w.Write((int)k.easing);
                WriteFloatArray(w, k.curve);
            }
        }
        static Float2Keyframe[] ReadFloat2Keyframes(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new Float2Keyframe[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].time = r.ReadSingle();
                arr[i].value = new float2(r.ReadSingle(), r.ReadSingle());
                arr[i].easing = (Easing)r.ReadInt32();
                arr[i].curve = ReadFloatArray(r);
            }
            return arr;
        }

        static void WriteColorKeyframes(BinaryWriter w, ColorKeyframe[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var k = arr[i];
                w.Write(k.time);
                WriteColor(w, k.value);
                w.Write((int)k.easing);
                WriteFloatArray(w, k.curve);
            }
        }
        static ColorKeyframe[] ReadColorKeyframes(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new ColorKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].time = r.ReadSingle();
                arr[i].value = ReadColor(r);
                arr[i].easing = (Easing)r.ReadInt32();
                arr[i].curve = ReadFloatArray(r);
            }
            return arr;
        }

        static void WriteIntKeyframes(BinaryWriter w, IntKeyframe[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var k = arr[i];
                w.Write(k.time); w.Write(k.value);
                w.Write((int)k.easing);
                WriteFloatArray(w, k.curve);
            }
        }
        static IntKeyframe[] ReadIntKeyframes(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new IntKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].time = r.ReadSingle();
                arr[i].value = r.ReadInt32();
                arr[i].easing = (Easing)r.ReadInt32();
                arr[i].curve = ReadFloatArray(r);
            }
            return arr;
        }

        static void WriteSubArmatureKeyframes(BinaryWriter w, SubArmatureKeyframe[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var k = arr[i];
                w.Write(k.time);
                WriteStr(w, k.animation);
                w.Write(k.playTimes);
                w.Write(k.offset);
                w.Write(k.speed);
            }
        }
        static SubArmatureKeyframe[] ReadSubArmatureKeyframes(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new SubArmatureKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].time = r.ReadSingle();
                arr[i].animation = ReadStr(r);
                arr[i].playTimes = r.ReadInt32();
                arr[i].offset = r.ReadSingle();
                arr[i].speed = r.ReadSingle();
            }
            return arr;
        }

        /// <summary>
        /// 只读文件头里的 armatureName（导入器给嵌套骨架建依赖时用，避免整份反序列化）。
        /// 读失败返回空串。
        /// </summary>
        public static string ReadArmatureName(Stream stream)
        {
            try
            {
                using (var r = new BinaryReader(stream, Encoding.UTF8, leaveOpen: true))
                {
                    if (r.ReadUInt32() != Magic) return string.Empty;
                    if (r.ReadUInt16() != Version) return string.Empty;
                    return ReadStr(r);
                }
            }
            catch
            {
                return string.Empty;
            }
        }

        static void WriteDeformKeyframes(BinaryWriter w, DeformKeyframe[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var k = arr[i];
                w.Write(k.time);
                WriteFloatArray(w, k.offsets);
                w.Write(k.vertexOffset);
                w.Write((int)k.easing);
                WriteFloatArray(w, k.curve);
            }
        }
        static DeformKeyframe[] ReadDeformKeyframes(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new DeformKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].time = r.ReadSingle();
                arr[i].offsets = ReadFloatArray(r);
                arr[i].vertexOffset = r.ReadInt32();
                arr[i].easing = (Easing)r.ReadInt32();
                arr[i].curve = ReadFloatArray(r);
            }
            return arr;
        }

        static void WriteBoneAnims(BinaryWriter w, BoneAnim[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var b = arr[i];
                w.Write(b.boneIndex);
                WriteFloat2Keyframes(w, b.translate);
                WriteFloatKeyframes(w, b.rotate);
                WriteFloat2Keyframes(w, b.scale);
                WriteFloat2Keyframes(w, b.shear);
            }
        }
        static BoneAnim[] ReadBoneAnims(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new BoneAnim[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].boneIndex = r.ReadInt32();
                arr[i].translate = ReadFloat2Keyframes(r);
                arr[i].rotate = ReadFloatKeyframes(r);
                arr[i].scale = ReadFloat2Keyframes(r);
                arr[i].shear = ReadFloat2Keyframes(r);
            }
            return arr;
        }

        static void WriteSlotAnims(BinaryWriter w, SlotAnim[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var s = arr[i];
                w.Write(s.slotIndex);
                WriteColorKeyframes(w, s.color);
                WriteIntKeyframes(w, s.displayIndex);
                WriteStrArray(w, s.displayAttachment);   // 与 displayIndex 一一对应的附件名
                WriteIntKeyframes(w, s.visible);
                WriteSubArmatureKeyframes(w, s.subArmature);
            }
        }
        static SlotAnim[] ReadSlotAnims(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new SlotAnim[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].slotIndex = r.ReadInt32();
                arr[i].color = ReadColorKeyframes(r);
                arr[i].displayIndex = ReadIntKeyframes(r);
                arr[i].displayAttachment = ReadStrArray(r);
                arr[i].visible = ReadIntKeyframes(r);
                arr[i].subArmature = ReadSubArmatureKeyframes(r);
            }
            return arr;
        }

        static void WriteDeformAnims(BinaryWriter w, DeformAnim[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var d = arr[i];
                w.Write(d.slotIndex);
                WriteStr(w, d.attachmentName);
                WriteDeformKeyframes(w, d.frames);
            }
        }
        static DeformAnim[] ReadDeformAnims(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new DeformAnim[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].slotIndex = r.ReadInt32();
                arr[i].attachmentName = ReadStr(r);
                arr[i].frames = ReadDeformKeyframes(r);
            }
            return arr;
        }

        static void WriteDrawOrder(BinaryWriter w, DrawOrderKeyframe[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                w.Write(arr[i].time);
                WriteIntArray(w, arr[i].order);
            }
        }
        static DrawOrderKeyframe[] ReadDrawOrder(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new DrawOrderKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].time = r.ReadSingle();
                arr[i].order = ReadIntArray(r);
            }
            return arr;
        }

        static void WriteEvents(BinaryWriter w, EventKeyframe[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                var e = arr[i];
                w.Write(e.time);
                WriteStr(w, e.name);
                WriteStr(w, e.stringParam);
                w.Write(e.intParam);
                w.Write(e.floatParam);
            }
        }
        static EventKeyframe[] ReadEvents(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new EventKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].time = r.ReadSingle();
                arr[i].name = ReadStr(r);
                arr[i].stringParam = ReadStr(r);
                arr[i].intParam = r.ReadInt32();
                arr[i].floatParam = r.ReadSingle();
            }
            return arr;
        }

        static void WriteIkAnims(BinaryWriter w, IkAnim[] arr)
        {
            int n = arr != null ? arr.Length : 0;
            w.Write(n);
            for (int i = 0; i < n; ++i)
            {
                w.Write(arr[i].ikIndex);
                WriteFloatKeyframes(w, arr[i].mix);
            }
        }
        static IkAnim[] ReadIkAnims(BinaryReader r)
        {
            int n = r.ReadInt32();
            var arr = new IkAnim[n];
            for (int i = 0; i < n; ++i)
            {
                arr[i].ikIndex = r.ReadInt32();
                arr[i].mix = ReadFloatKeyframes(r);
            }
            return arr;
        }
    }
}
