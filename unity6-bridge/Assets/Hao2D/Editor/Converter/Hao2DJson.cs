using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace Hao2D.Editor
{
    /// <summary>
    /// 轻量 JSON 解析器。Spine 的 skins 是 { skin: { slot: { attachment: {...} } } } 动态键嵌套，
    /// JsonUtility 无法反序列化，故自实现。产出 JNode 树。
    /// </summary>
    public sealed class JNode
    {
        public enum T { Obj, Arr, Str, Num, Bool, Null }
        public T t;
        public Dictionary<string, JNode> obj;
        public List<JNode> arr;
        public string s;
        public double n;
        public bool b;

        /// <summary>键缺失/越界时返回的共享空节点（非 C# null），使 .AsXxx() 安全返回默认值。</summary>
        static readonly JNode NullNode = new JNode { t = T.Null };

        public bool IsNull() { return t == T.Null; }

        public JNode this[string key]
        {
            get { return obj != null && obj.TryGetValue(key, out var v) ? v : NullNode; }
        }

        public bool Has(string key) { return obj != null && obj.ContainsKey(key); }

        public JNode this[int i]
        {
            get { return arr != null && i >= 0 && i < arr.Count ? arr[i] : NullNode; }
        }

        public int Count { get { return arr != null ? arr.Count : 0; } }

        public double AsDouble(double def = 0)
        {
            if (t == T.Num) return n;
            if (t == T.Str) return double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? d : def;
            if (t == T.Bool) return b ? 1 : 0;
            return def;
        }

        public float AsFloat(float def = 0f) { return (float)AsDouble(def); }

        public int AsInt(int def = 0) { return (int)AsDouble(def); }

        public bool AsBool(bool def = false)
        {
            if (t == T.Bool) return b;
            if (t == T.Str) return s == "true";
            if (t == T.Num) return n != 0;
            return def;
        }

        public string AsString(string def = null)
        {
            if (t == T.Str) return s;
            if (t == T.Null) return def;
            return def;
        }

        public static JNode Parse(string text)
        {
            int i = 0;
            SkipWs(text, ref i);
            var v = ParseValue(text, ref i);
            return v;
        }

        static void SkipWs(string t, ref int i)
        {
            while (i < t.Length)
            {
                char c = t[i];
                if (c == ' ' || c == '\t' || c == '\n' || c == '\r') { i++; continue; }
                // line comments (some atlas-ish text not via this parser, but harmless)
                if (c == '/' && i + 1 < t.Length && t[i + 1] == '/') { while (i < t.Length && t[i] != '\n') i++; continue; }
                break;
            }
        }

        static JNode ParseValue(string t, ref int i)
        {
            SkipWs(t, ref i);
            if (i >= t.Length) return Null();
            char c = t[i];
            switch (c)
            {
                case '{': return ParseObj(t, ref i);
                case '[': return ParseArr(t, ref i);
                case '"': return new JNode { t = T.Str, s = ParseStr(t, ref i) };
                case 't': case 'f': return ParseBool(t, ref i);
                case 'n': return ParseNull(t, ref i);
                default: return ParseNum(t, ref i);
            }
        }

        static JNode Null() { return new JNode { t = T.Null }; }

        static JNode ParseObj(string t, ref int i)
        {
            i++; // {
            var node = new JNode { t = T.Obj, obj = new Dictionary<string, JNode>() };
            SkipWs(t, ref i);
            if (i < t.Length && t[i] == '}') { i++; return node; }
            while (i < t.Length)
            {
                SkipWs(t, ref i);
                string key = ParseStr(t, ref i);
                SkipWs(t, ref i);
                if (i < t.Length && t[i] == ':') i++;
                var val = ParseValue(t, ref i);
                node.obj[key] = val;
                SkipWs(t, ref i);
                if (i < t.Length && t[i] == ',') { i++; continue; }
                if (i < t.Length && t[i] == '}') { i++; break; }
                break;
            }
            return node;
        }

        static JNode ParseArr(string t, ref int i)
        {
            i++; // [
            var node = new JNode { t = T.Arr, arr = new List<JNode>() };
            SkipWs(t, ref i);
            if (i < t.Length && t[i] == ']') { i++; return node; }
            while (i < t.Length)
            {
                var val = ParseValue(t, ref i);
                node.arr.Add(val);
                SkipWs(t, ref i);
                if (i < t.Length && t[i] == ',') { i++; continue; }
                if (i < t.Length && t[i] == ']') { i++; break; }
                break;
            }
            return node;
        }

        static string ParseStr(string t, ref int i)
        {
            // skip non-string chars until quote (lenient: allow keys without quotes? no, JSON requires quotes)
            if (i < t.Length && t[i] == '"') i++;
            var sb = new StringBuilder();
            while (i < t.Length)
            {
                char c = t[i++];
                if (c == '"') break;
                if (c == '\\')
                {
                    if (i >= t.Length) break;
                    char e = t[i++];
                    switch (e)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            if (i + 4 <= t.Length)
                            {
                                string hex = t.Substring(i, 4);
                                i += 4;
                                int code = int.Parse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                                sb.Append((char)code);
                            }
                            break;
                        default: sb.Append(e); break;
                    }
                }
                else sb.Append(c);
            }
            return sb.ToString();
        }

        static JNode ParseBool(string t, ref int i)
        {
            if (t.Length - i >= 4 && t.Substring(i, 4) == "true") { i += 4; return new JNode { t = T.Bool, b = true }; }
            if (t.Length - i >= 5 && t.Substring(i, 5) == "false") { i += 5; return new JNode { t = T.Bool, b = false }; }
            i++; return Null();
        }

        static JNode ParseNull(string t, ref int i)
        {
            if (t.Length - i >= 4 && t.Substring(i, 4) == "null") { i += 4; }
            else i++;
            return Null();
        }

        static JNode ParseNum(string t, ref int i)
        {
            int start = i;
            while (i < t.Length)
            {
                char c = t[i];
                if ((c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E') i++;
                else break;
            }
            string num = t.Substring(start, i - start);
            double.TryParse(num, NumberStyles.Float, CultureInfo.InvariantCulture, out var d);
            return new JNode { t = T.Num, n = d };
        }
    }
}
