using System;
using System.Collections.Generic;

namespace Hao2D
{
    /// <summary>
    /// 世界坐标下的遮罩多边形。
    /// `Pieces` 是互不重叠的凸块：凸遮罩就是它自己，凹遮罩由耳切拆开，
    /// 反向遮罩用凸包（Spine 的 inverse 只支持凸形）。
    /// </summary>
    public sealed class ClipPolygon
    {
        public float[] Points;
        public int EndSlotIndex = -1;
        public bool Inverse;
        public bool Convex;
        public float[][] Pieces;
    }

    /// <summary>
    /// 多边形裁剪器（与编辑器 core/skin/clipping.ts 同构）。
    ///
    /// Hao2D 走 CPU 裁剪：遮罩不依赖 stencil / 额外材质，Hao2DRenderer 与
    /// Hao2DUGUI 共用 MeshBuilder 就能得到一致结果。GPU 烘焙路径不支持动态遮罩。
    /// </summary>
    public sealed class SkeletonClipping
    {
        public delegate void Emit(List<float> points, int count);

        private const float Epsilon = 1e-9f;
        private readonly List<float> _a = new List<float>(16);
        private readonly List<float> _b = new List<float>(16);
        private readonly List<float> _out = new List<float>(16);

        public static ClipPolygon Build(float[] points, int endSlotIndex, bool inverse, bool convex)
        {
            float[] world = Dedupe(points);
            if (world.Length < 6) return null;

            var source = new List<float>(world);
            if (Math.Abs(SignedArea(source)) < Epsilon) return null;

            List<float> basePolygon = source;
            if (inverse)
            {
                basePolygon = ConvexHull(source);
                if (basePolygon.Count < 6) return null;
            }

            var pieces = new List<float[]>();
            if (inverse || convex)
            {
                pieces.Add(ToArray(EnsureCcw(basePolygon)));
            }
            else
            {
                List<int> triangles = Triangulate(basePolygon);
                for (int i = 0; i + 2 < triangles.Count; i += 3)
                {
                    var triangle = new List<float>(6)
                    {
                        basePolygon[triangles[i] * 2],
                        basePolygon[triangles[i] * 2 + 1],
                        basePolygon[triangles[i + 1] * 2],
                        basePolygon[triangles[i + 1] * 2 + 1],
                        basePolygon[triangles[i + 2] * 2],
                        basePolygon[triangles[i + 2] * 2 + 1]
                    };
                    if (Math.Abs(SignedArea(triangle)) < Epsilon) continue;
                    pieces.Add(ToArray(EnsureCcw(triangle)));
                }
            }

            if (pieces.Count == 0) return null;
            return new ClipPolygon
            {
                Points = world,
                EndSlotIndex = endSlotIndex,
                Inverse = inverse,
                Convex = inverse || convex,
                Pieces = pieces.ToArray()
            };
        }

        /// <summary>
        /// 三角形与遮罩求交；结果按块通过 emit 吐出（世界坐标，x/y 交替）。
        /// 完全在遮罩外时不会触发回调。
        /// </summary>
        public void ClipTriangle(
            float ax, float ay, float bx, float by, float cx, float cy,
            ClipPolygon clip, Emit emit)
        {
            if (clip == null || clip.Pieces == null || clip.Pieces.Length == 0) return;
            if (clip.Inverse)
            {
                ClipOutside(ax, ay, bx, by, cx, cy, clip.Pieces[0], emit);
                return;
            }

            for (int p = 0; p < clip.Pieces.Length; p++)
            {
                int count = ClipConvex(ax, ay, bx, by, cx, cy, clip.Pieces[p]);
                if (count >= 6) emit(_out, count);
            }
        }

        private int ClipConvex(float ax, float ay, float bx, float by, float cx, float cy, float[] piece)
        {
            _a.Clear();
            _a.Add(ax); _a.Add(ay);
            _a.Add(bx); _a.Add(by);
            _a.Add(cx); _a.Add(cy);

            List<float> current = _a;
            List<float> other = _b;
            int count = 6;
            for (int i = 0; i < piece.Length; i += 2)
            {
                float ex = piece[i];
                float ey = piece[i + 1];
                float nx = piece[(i + 2) % piece.Length];
                float ny = piece[(i + 3) % piece.Length];
                other.Clear();
                count = ClipHalfPlane(current, count, ex, ey, nx, ny, true, other);
                if (count < 6) return 0;
                List<float> swap = current;
                current = other;
                other = swap;
            }

            _out.Clear();
            for (int i = 0; i < count; i++) _out.Add(current[i]);
            return count;
        }

        /// <summary>
        /// 三角形在凸多边形外的部分。第 i 条边取「前 i 条边内侧 + 第 i 条边外侧」，
        /// 这些区域互不重叠，合起来正好是多边形外部。
        /// </summary>
        private void ClipOutside(
            float ax, float ay, float bx, float by, float cx, float cy,
            float[] hull, Emit emit)
        {
            int edges = hull.Length / 2;
            for (int i = 0; i < edges; i++)
            {
                _a.Clear();
                _a.Add(ax); _a.Add(ay);
                _a.Add(bx); _a.Add(by);
                _a.Add(cx); _a.Add(cy);
                List<float> current = _a;
                List<float> other = _b;
                int count = 6;
                bool empty = false;
                for (int j = 0; j < i; j++)
                {
                    float ex = hull[j * 2];
                    float ey = hull[j * 2 + 1];
                    float nx = hull[((j + 1) % edges) * 2];
                    float ny = hull[((j + 1) % edges) * 2 + 1];
                    other.Clear();
                    count = ClipHalfPlane(current, count, ex, ey, nx, ny, true, other);
                    if (count < 6)
                    {
                        empty = true;
                        break;
                    }
                    List<float> swap = current;
                    current = other;
                    other = swap;
                }
                if (empty) continue;

                float oex = hull[i * 2];
                float oey = hull[i * 2 + 1];
                float onx = hull[((i + 1) % edges) * 2];
                float ony = hull[((i + 1) % edges) * 2 + 1];
                other.Clear();
                count = ClipHalfPlane(current, count, oex, oey, onx, ony, false, other);
                if (count < 6) continue;
                emit(other, count);
            }
        }

        private static int ClipHalfPlane(
            List<float> input, int count,
            float ex, float ey, float nx, float ny,
            bool keepInside, List<float> output)
        {
            float dx = nx - ex;
            float dy = ny - ey;
            float px = input[count - 2];
            float py = input[count - 1];
            float ps = Side(ex, ey, dx, dy, px, py, keepInside);

            for (int i = 0; i < count; i += 2)
            {
                float qx = input[i];
                float qy = input[i + 1];
                float qs = Side(ex, ey, dx, dy, qx, qy, keepInside);
                // 边界点按内侧处理，避免顶点恰好落在边上时重复插入交点
                if (ps >= 0)
                {
                    if (qs >= 0)
                    {
                        output.Add(qx); output.Add(qy);
                    }
                    else
                    {
                        PushIntersection(px, py, qx, qy, ps, qs, output);
                    }
                }
                else if (qs >= 0)
                {
                    PushIntersection(px, py, qx, qy, ps, qs, output);
                    output.Add(qx); output.Add(qy);
                }
                px = qx; py = qy; ps = qs;
            }
            return output.Count;
        }

        private static float Side(float ex, float ey, float dx, float dy, float x, float y, bool keepInside)
        {
            float value = dx * (y - ey) - dy * (x - ex);
            return keepInside ? value : -value;
        }

        private static void PushIntersection(
            float px, float py, float qx, float qy, float ps, float qs, List<float> output)
        {
            float denominator = ps - qs;
            if (Math.Abs(denominator) < Epsilon)
            {
                output.Add(qx); output.Add(qy);
                return;
            }
            float t = ps / denominator;
            output.Add(px + (qx - px) * t);
            output.Add(py + (qy - py) * t);
        }

        private static float[] Dedupe(float[] flat)
        {
            var output = new List<float>(flat.Length);
            for (int i = 0; i + 1 < flat.Length; i += 2)
            {
                float x = flat[i];
                float y = flat[i + 1];
                int last = output.Count;
                if (last >= 2 && Math.Abs(output[last - 2] - x) < Epsilon && Math.Abs(output[last - 1] - y) < Epsilon) continue;
                output.Add(x); output.Add(y);
            }
            while (output.Count >= 4 &&
                   Math.Abs(output[0] - output[output.Count - 2]) < Epsilon &&
                   Math.Abs(output[1] - output[output.Count - 1]) < Epsilon)
            {
                output.RemoveRange(output.Count - 2, 2);
            }
            return output.ToArray();
        }

        private static float SignedArea(List<float> points)
        {
            float area = 0f;
            int count = points.Count / 2;
            for (int i = 0; i < count; i++)
            {
                int next = (i + 1) % count;
                area += points[i * 2] * points[next * 2 + 1] - points[next * 2] * points[i * 2 + 1];
            }
            return area * 0.5f;
        }

        private static List<float> EnsureCcw(List<float> points)
        {
            if (SignedArea(points) >= 0) return new List<float>(points);
            var reversed = new List<float>(points.Count);
            for (int i = points.Count / 2 - 1; i >= 0; i--)
            {
                reversed.Add(points[i * 2]);
                reversed.Add(points[i * 2 + 1]);
            }
            return reversed;
        }

        private static float[] ToArray(List<float> points)
        {
            return points.ToArray();
        }

        private static List<float> ConvexHull(List<float> points)
        {
            int count = points.Count / 2;
            var order = new int[count];
            for (int i = 0; i < count; i++) order[i] = i;
            Array.Sort(order, (a, b) =>
            {
                int compare = points[a * 2].CompareTo(points[b * 2]);
                return compare != 0 ? compare : points[a * 2 + 1].CompareTo(points[b * 2 + 1]);
            });

            var hull = new List<int>(count * 2);
            for (int i = 0; i < count; i++)
            {
                while (hull.Count >= 2 &&
                       Cross(points, hull[hull.Count - 2], hull[hull.Count - 1], order[i]) <= 0)
                {
                    hull.RemoveAt(hull.Count - 1);
                }
                hull.Add(order[i]);
            }
            int lower = hull.Count + 1;
            for (int i = count - 2; i >= 0; i--)
            {
                while (hull.Count >= lower &&
                       Cross(points, hull[hull.Count - 2], hull[hull.Count - 1], order[i]) <= 0)
                {
                    hull.RemoveAt(hull.Count - 1);
                }
                hull.Add(order[i]);
            }
            if (hull.Count > 0) hull.RemoveAt(hull.Count - 1);

            var result = new List<float>(hull.Count * 2);
            for (int i = 0; i < hull.Count; i++)
            {
                result.Add(points[hull[i] * 2]);
                result.Add(points[hull[i] * 2 + 1]);
            }
            return EnsureCcw(result);
        }

        private static float Cross(List<float> points, int a, int b, int c)
        {
            return (points[b * 2] - points[a * 2]) * (points[c * 2 + 1] - points[a * 2 + 1]) -
                   (points[b * 2 + 1] - points[a * 2 + 1]) * (points[c * 2] - points[a * 2]);
        }

        /// <summary>耳切三角化，返回索引（每 3 个一组）</summary>
        private static List<int> Triangulate(List<float> points)
        {
            List<float> polygon = EnsureCcw(points);
            int count = polygon.Count / 2;
            var indices = new List<int>(count);
            for (int i = 0; i < count; i++) indices.Add(i);
            var triangles = new List<int>(Math.Max(0, (count - 2) * 3));

            int guard = 0;
            while (indices.Count > 3 && guard++ < count * count)
            {
                bool clipped = false;
                for (int i = 0; i < indices.Count; i++)
                {
                    int prev = indices[(i + indices.Count - 1) % indices.Count];
                    int current = indices[i];
                    int next = indices[(i + 1) % indices.Count];
                    if (!IsEar(polygon, indices, prev, current, next)) continue;
                    triangles.Add(prev);
                    triangles.Add(current);
                    triangles.Add(next);
                    indices.RemoveAt(i);
                    clipped = true;
                    break;
                }
                if (!clipped) break;
            }

            if (indices.Count == 3)
            {
                triangles.Add(indices[0]);
                triangles.Add(indices[1]);
                triangles.Add(indices[2]);
            }
            if (triangles.Count == 0)
            {
                for (int i = 1; i + 1 < count; i++)
                {
                    triangles.Add(0);
                    triangles.Add(i);
                    triangles.Add(i + 1);
                }
            }
            return triangles;
        }

        private static bool IsEar(List<float> points, List<int> indices, int a, int b, int c)
        {
            if (Cross(points, a, b, c) <= Epsilon) return false;
            for (int i = 0; i < indices.Count; i++)
            {
                int p = indices[i];
                if (p == a || p == b || p == c) continue;
                if (PointInTriangle(points, p, a, b, c)) return false;
            }
            return true;
        }

        private static bool PointInTriangle(List<float> points, int p, int a, int b, int c)
        {
            float x = points[p * 2];
            float y = points[p * 2 + 1];
            float d1 = (x - points[b * 2]) * (points[a * 2 + 1] - points[b * 2 + 1]) -
                       (points[a * 2] - points[b * 2]) * (y - points[b * 2 + 1]);
            float d2 = (x - points[c * 2]) * (points[b * 2 + 1] - points[c * 2 + 1]) -
                       (points[b * 2] - points[c * 2]) * (y - points[c * 2 + 1]);
            float d3 = (x - points[a * 2]) * (points[c * 2 + 1] - points[a * 2 + 1]) -
                       (points[c * 2] - points[a * 2]) * (y - points[a * 2 + 1]);
            bool hasNegative = d1 < 0 || d2 < 0 || d3 < 0;
            bool hasPositive = d1 > 0 || d2 > 0 || d3 > 0;
            return !(hasNegative && hasPositive);
        }
    }
}
