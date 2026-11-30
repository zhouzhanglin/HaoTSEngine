// #define LongObj
#define DoubleObj
#define ByteObj
// #define FloatObj
#define Encrypt

using System.IO;
using System.Security.Cryptography;
using IBoxDB.LocalServer;
using UnityEngine;
using System;
using System.Text;
using System.Collections.Generic;
#if WX || QQ
using WeChatWASM;
#elif TT
using StarkSDKSpace;
#endif

public class DBHelper
{
    private static DBHelper _instance;
    public static DBHelper Instance
    {
        get
        {
            if (_instance == null) _instance = new DBHelper();
            return _instance;
        }
    }
#if FloatObj
    [Serializable]
    public class FloatObj
    {
        public string key;
        public float value;
        public byte TAG;
    }
    private FloatObj _floatObj = new FloatObj();
#endif
#if LongObj
    [Serializable]
    public class LongObj
    {
        public string key;
        public long value;
        public byte TAG;
    }
    private LongObj _longObj = new LongObj();
#endif
#if DoubleObj
    [Serializable]
    public class DoubleObj
    {
        public string key;
        public double value;
        public byte TAG;
    }
    private DoubleObj _doubleObj = new DoubleObj();
#endif
#if ByteObj
    [Serializable]
    public class ByteObj
    {
        public string key;
        public byte[] value;
        public byte TAG;
    }
    private ByteObj _byteObj = new ByteObj();
#endif
    [Serializable]
    public class StringObj
    {
        public string key;
        public string value;
        public byte TAG;
    }
    private StringObj _stringObj = new StringObj();
    [Serializable]
    public class IntObj
    {
        public string key;
        public int value;
        public byte TAG;
    }
    private IntObj _intObj = new IntObj();


    private DB _db;
    public byte[] Buffer
    {
        get
        {
            if (_db == null || _box == null) return null;
#if UNITY_WEBGL
            return _db.GetBuffer();
#else
            return _box.GetDatabase().CopyTo();
#endif
        }
    }
    private AutoBox _box;
    public AutoBox Box
    {
        get { return _box; }
    }

#if Encrypt
    private Dictionary<string, string> _encryptKeys = new Dictionary<string, string>();
    private Dictionary<string, string> _decryptKeys = new Dictionary<string, string>();
#endif

    public string DBPath = "";
    public DBHelper()
    {
#if UNITY_EDITOR || UNITY_ANDROID || UNITY_IOS || UNITY_STANDALONE
        DBPath = Application.persistentDataPath + "/db1.box";
#elif WX || QQ
        DBPath = WX.env.USER_DATA_PATH + "/db1.box";
#elif TT && UNITY_WEBGL
        DBPath = StarkFileSystemManager.USER_DATA_PATH + "/db1.box";
#endif
    }

    public void Init()
    {
        if (_box == null)
        {
            Debug.Log($"iboxdb:{DBPath}");
#if Encrypt
            if (_encryptKeys == null) _encryptKeys = new Dictionary<string, string>();
            if (_decryptKeys == null) _decryptKeys = new Dictionary<string, string>();
#endif


#if UNITY_WEBGL
            var bytes = ReadBytes();
            if (bytes != null)
            {
                _db = new DB(bytes);
            }
            else
            {
                _db = new DB(new byte[0]);
            }
#else
            DB.Root(Application.persistentDataPath);
            _db = new DB();
#endif

            DatabaseConfig cfg = _db.MinConfig();
            cfg.EnsureTable<StringObj>("StringObj", "key", "TAG");
            cfg.EnsureTable<IntObj>("IntObj", "key", "TAG");
#if FloatObj
            cfg.EnsureTable<FloatObj>("FloatObj", "key", "TAG");
#endif
#if LongObj
            cfg.EnsureTable<LongObj>("LongObj", "key", "TAG");
#endif
#if DoubleObj
            cfg.EnsureTable<DoubleObj>("DoubleObj", "key", "TAG");
#endif
#if ByteObj
            cfg.EnsureTable<ByteObj>("ByteObj", "key", "TAG");
#endif

            _box = _db.Open();
        }
    }

    internal string GetEncryptString(string key)
    {
#if Encrypt
        string ekey;
        if (!_encryptKeys.TryGetValue(key, out ekey))
        {
            ekey = EncryptString(key);
            _encryptKeys.Add(key, ekey);
        }
        return ekey;
#else
        return key;
#endif
    }
    internal string GetDecryptString(string key)
    {
#if Encrypt
        string dekey;
        if (!_decryptKeys.TryGetValue(key, out dekey))
        {
            dekey = DecryptString(key);
            _decryptKeys.Add(key, dekey);
        }
        return dekey;
#else
        return key;
#endif
    }


    /// <summary>
    /// 是否有数据库文件
    /// </summary>
    /// <returns></returns>
    public bool DBExist()
    {
#if UNITY_EDITOR || UNITY_ANDROID || UNITY_IOS || UNITY_STANDALONE
        return File.Exists(DBPath);
#elif WX || QQ
        return WX.GetFileSystemManager().AccessSync(DBPath).Contains("access:ok");
#elif TT
        return StarkSDK.API.GetStarkFileSystemManager().AccessSync(DBPath);
#else
        return false;
#endif
    }

#if UNITY_WEBGL
    byte[] ReadBytes()
    {
#if UNITY_EDITOR || UNITY_ANDROID || UNITY_IOS || UNITY_STANDALONE
        if (File.Exists(DBPath)) return File.ReadAllBytes(DBPath);
#elif WX || QQ
        var fs = WX.GetFileSystemManager();
        if (fs.AccessSync(path).Contains("access:ok"))
        {
            return fs.ReadFileSync(path);
        }
#elif TT
        var fs =  StarkSDK.API.GetStarkFileSystemManager();
        if(fs.AccessSync(path))
        {
            return fs.ReadFileSync(path);
        }
#endif
        return null;
    }
#endif

    long Count(string table, string key, byte TAG)
    {
        return _box.Count("from " + table + " where key==? & TAG==?", key, TAG);
    }

    public void SetString(string key, string value, byte TAG = 0)
    {
#if Encrypt
        key = GetEncryptString(key);
        value = EncryptString(value);
#endif

        Init();

        string tb = "StringObj";
        _stringObj.key = key;
        _stringObj.value = value;
        _stringObj.TAG = TAG;

        if (Count(tb, key, TAG) > 0)
        {
            _box.Update(tb, _stringObj);
        }
        else
        {
            _box.Insert(tb, _stringObj);
        }
    }
    public string GetString(string key, string defValue = null, byte TAG = 0)
    {
#if Encrypt
        key = GetEncryptString(key);
#endif

        Init();

        var so = _box.Get<StringObj>("StringObj", key, TAG);
        return so == null ? defValue : DecryptString(so.value);
    }
    public List<StringObj> GetStrings(byte TAG)
    {
        Init();
        var lst = _box.Select<StringObj>("from StringObj where TAG==?", TAG);
#if Encrypt
        if (lst != null && lst.Count > 0)
        {
            foreach (var vo in lst)
            {
                vo.key = GetDecryptString(vo.key);
                vo.value = DecryptString(vo.value);
            }
        }
#endif
        return lst;
    }

    public void SetInt(string key, int value, byte TAG = 0)
    {
        var k = key;
#if Encrypt
        key = GetEncryptString(key);
        value = EncryptInt(value);
#endif
        Init();

        string tb = "IntObj";
        _intObj.key = key;
        _intObj.value = value;
        _intObj.TAG = TAG;

        bool flag;
        if (Count(tb, key, TAG) > 0)
        {
            flag = _box.Update(tb, _intObj);
        }
        else
        {
            flag = _box.Insert(tb, _intObj);
        }
        if (!flag) Debug.LogError("保存失败:" + k);
    }
    public int GetInt(string key, int defValue = 0, byte TAG = 0)
    {
#if Encrypt
        key = GetEncryptString(key);
#endif
        Init();

        var so = _box.Get<IntObj>("IntObj", key, TAG);
        return so == null ? defValue : DecryptInt(so.value);
    }
    public List<IntObj> GetInts(byte TAG)
    {
        Init();

        var lst = _box.Select<IntObj>("from IntObj where TAG==?", TAG);
#if Encrypt
        if (lst != null && lst.Count > 0)
        {
            foreach (var vo in lst)
            {
                vo.key = GetDecryptString(vo.key);
                vo.value = DecryptInt(vo.value);
            }
        }
#endif
        return lst;
    }
#if FloatObj
    public void SetFloat(string key, float value, byte TAG = 0)
    {
        string k = key;
#if Encrypt
        key = GetEncryptString(key);
        value = EncryptFloat(value);
#endif
        Init();

        string tb = "FloatObj";
        _floatObj.key = key;
        _floatObj.value = value;
        _floatObj.TAG = TAG;

        bool flag;
        if (Count(tb, key, TAG) > 0)
        {
            flag = _box.Update(tb, _floatObj);
        }
        else
        {
            flag = _box.Insert(tb, _floatObj);
        }
        if (!flag) Debug.LogError("保存失败:" + k);
    }
    public float GetFloat(string key, float defValue = 0f, byte TAG = 0)
    {
#if Encrypt
        key = GetEncryptString(key);
#endif
        Init();

        var so = _box.Get<FloatObj>("FloatObj", key, TAG);
        return so == null ? defValue : DecryptFloat(so.value);
    }
    public List<FloatObj> GetFloats(byte TAG)
    {
        Init();

        var lst = _box.Select<FloatObj>("from FloatObj where TAG==?", TAG);
#if Encrypt
        if (lst != null && lst.Count > 0)
        {
            foreach (var vo in lst)
            {
                vo.key = GetDecryptString(vo.key);
                vo.value = DecryptFloat(vo.value);
            }
        }
#endif
        return lst;
    }
#else
    public void SetFloat(string key, float value, byte TAG = 0)
    {
        SetDouble(key, value, TAG);
    }
    public float GetFloat(string key, float defValue = 0f, byte TAG = 0)
    {
        return (float)GetDouble(key, defValue, TAG);
    }

#endif

#if LongObj
    public void SetLong(string key, long value, byte TAG = 0)
    {
        string k = key;
#if Encrypt
        key = GetEncryptString(key);
        value = EncryptLong(value);
#endif
        Init();
        string tb = "LongObj";
        _longObj.key = key;
        _longObj.value = value;
        _longObj.TAG = TAG;

        bool flag;
        if (Count(tb, key, TAG) > 0)
        {
            flag = _box.Update(tb, _longObj);
        }
        else
        {
            flag = _box.Insert(tb, _longObj);
        }
        if (!flag) Debug.LogError("保存失败:" + k);
    }
    public long GetLong(string key, long defValue = 0L, byte TAG = 0)
    {
#if Encrypt
        key = GetEncryptString(key);
#endif
        Init();
        var so = _box.Get<LongObj>("LongObj", key, TAG);
        return so == null ? defValue : DecryptLong(so.value);
    }
    public List<LongObj> GetLongs(byte TAG)
    {
        Init();

        var lst = _box.Select<LongObj>("from LongObj where TAG==?", TAG);
#if Encrypt
        if (lst != null && lst.Count > 0)
        {
            foreach (var vo in lst)
            {
                vo.key = GetDecryptString(vo.key);
                vo.value = DecryptLong(vo.value);
            }
        }
#endif
        return lst;
    }
#endif
#if DoubleObj
    public void SetDouble(string key, double value, byte TAG = 0)
    {
        string k = key;
#if Encrypt
        key = GetEncryptString(key);
        value = EncryptDouble(value);
#endif
        Init();
        string tb = "DoubleObj";
        _doubleObj.key = key;
        _doubleObj.value = value;
        _doubleObj.TAG = TAG;

        bool flag;
        if (Count(tb, key, TAG) > 0)
        {
            flag = _box.Update(tb, _doubleObj);
        }
        else
        {
            flag = _box.Insert(tb, _doubleObj);
        }
        if (!flag) Debug.LogError("保存失败:" + k);
    }
    public double GetDouble(string key, double defValue = 0, byte TAG = 0)
    {
#if Encrypt
        key = GetEncryptString(key);
#endif
        Init();
        var so = _box.Get<DoubleObj>("DoubleObj", key, TAG);
        return so == null ? defValue : DecryptDouble(so.value);
    }
    public List<DoubleObj> GetDoubles(byte TAG)
    {
        Init();

        var lst = _box.Select<DoubleObj>("from DoubleObj where TAG==?", TAG);
#if Encrypt
        if (lst != null && lst.Count > 0)
        {
            foreach (var vo in lst)
            {
                vo.key = GetDecryptString(vo.key);
                vo.value = DecryptDouble(vo.value);
            }
        }
#endif
        return lst;
    }
#endif
#if ByteObj
    public void SetBytes(string key, byte[] value, byte TAG = 0)
    {
        string k = key;
#if Encrypt
        key = GetEncryptString(key);
#endif
        Init();

        string tb = "ByteObj";
        _byteObj.key = key;
        _byteObj.value = value;
        _byteObj.TAG = TAG;

        bool flag;
        if (Count(tb, key, TAG) > 0)
        {
            flag = _box.Update(tb, _byteObj);
        }
        else
        {
            flag = _box.Insert(tb, _byteObj);
        }
        if (!flag) Debug.LogError("保存失败:" + k);
    }
    public byte[] GetBytes(string key, byte[] defValue = null, byte TAG = 0)
    {
#if Encrypt
        key = GetEncryptString(key);
#endif
        Init();

        var so = _box.Get<ByteObj>("ByteObj", key, TAG);
        return so == null ? defValue : so.value;
    }
    public List<ByteObj> GetBytes(byte TAG)
    {
        Init();
        return _box.Select<ByteObj>("from ByteObj where TAG==?", TAG);
    }
#endif

    /// <summary>
    /// 判断是否有
    /// </summary>
    /// <param name="key"></param>
    /// <param name="type">s,i,f,l,d.b</param></param>
    /// <returns></returns>
    public bool HasKey(string key, char type, byte TAG = 0)
    {
#if Encrypt
        key = GetEncryptString(key);
#endif
        Init();

        long count = 0;
        switch (type)
        {
            case 's':
                count = _box.Count("from StringObj where key==? & TAG==?", key, TAG);
                break;
            case 'i':
                count = _box.Count("from IntObj where key==? & TAG==?", key, TAG);
                break;
#if FloatObj
            case 'f':
                count = _box.Count("from FloatObj where key==? & TAG==?", key, TAG);
                break;
#endif
#if LongObj
            case 'l':
                count = _box.Count("from LongObj where key==? & TAG==?", key, TAG);
                break;
#endif
#if DoubleObj
            case 'd':
                count = _box.Count("from DoubleObj where key==? & TAG==?", key, TAG);
                break;
#endif
#if ByteObj
            case 'b':
                count = _box.Count("from ByteObj where key==? & TAG==?", key, TAG);
                break;
#endif
            default:
                Debug.LogError("类型不支持:" + type);
                break;
        }
        return count > 0;
    }
    /// <summary>
    /// 通过Key删除
    /// </summary>
    /// <param name="key"></param>
    /// <param name="type">s,i,f,l,d,b</param>
    /// <returns></returns>
    public bool DeleteKey(string key, char type, byte TAG = 0)
    {
#if Encrypt
        key = GetEncryptString(key);
#endif
        Init();

        bool res = false;
        switch (type)
        {
            case 's':
                res = _box.Delete("StringObj", key, TAG);
                break;
            case 'i':
                res = _box.Delete("IntObj", key, TAG);
                break;
#if FloatObj
            case 'f':
                res = _box.Delete("FloatObj", key, TAG);
                break;
#endif
#if LongObj
            case 'l':
                res = _box.Delete("LongObj", key, TAG);
                break;
#endif
#if DoubleObj
            case 'd':
                res = _box.Delete("DoubleObj", key, TAG);
                break;
#endif
#if ByteObj
            case 'b':
                res = _box.Delete("ByteObj", key, TAG);
                break;
#endif
            default:
                Debug.LogError("类型错误:" + type);
                break;
        }
        return res;
    }
    public int DeleteTag(byte TAG, char type)
    {
        Init();

        int res = 0;
        switch (type)
        {
            case 's':
                var lst_s = GetStrings(TAG);
                if (lst_s != null)
                {
                    using (var cube = _box.Cube())
                    {
                        foreach (var o in lst_s)
                        {
                            if (cube["StringObj", o.key, TAG].Delete().Has())
                            {
                                res++;
                            }
                        }
                        cube.Commit();
                    }
                }
                break;
            case 'i':
                var lst_i = GetInts(TAG);
                if (lst_i != null)
                {
                    using (var cube = _box.Cube())
                    {
                        foreach (var o in lst_i)
                        {
                            if (cube["IntObj", o.key, TAG].Delete().Has())
                            {
                                res++;
                            }
                        }
                        cube.Commit();
                    }
                }
                break;
#if FloatObj
            case 'f':
                var lst_f = GetFloats(TAG);
                if (lst_f != null)
                {
                    using (var cube = _box.Cube())
                    {
                        foreach (var o in lst_f)
                        {
                            if (cube["FloatObj", o.key, TAG].Delete().Has())
                            {
                                res++;
                            }
                        }
                        cube.Commit();
                    }
                }
                break;
#endif
#if LongObj
            case 'l':
                var lst_l = GetLongs(TAG);
                if (lst_l != null)
                {
                    using (var cube = _box.Cube())
                    {
                        foreach (var o in lst_l)
                        {
                            if (cube["LongObj", o.key, TAG].Delete().Has())
                            {
                                res++;
                            }
                        }
                        cube.Commit();
                    }
                }
                break;
#endif
#if DoubleObj
            case 'd':
                var lst_d = GetDoubles(TAG);
                if (lst_d != null)
                {
                    using (var cube = _box.Cube())
                    {
                        foreach (var o in lst_d)
                        {
                            if (cube["DoubleObj", o.key, TAG].Delete().Has())
                            {
                                res++;
                            }
                        }
                        cube.Commit();
                    }
                }
                break;
#endif
#if ByteObj
            case 'b':
                var lst_b = GetBytes(TAG);
                if (lst_b != null)
                {
                    using (var cube = _box.Cube())
                    {
                        foreach (var o in lst_b)
                        {
                            if (cube["ByteObj", o.key, TAG].Delete().Has())
                            {
                                res++;
                            }
                        }
                        cube.Commit();
                    }
                }
                break;
#endif
            default:
                break;
        }
        return res;
    }

    public void Clear()
    {
        if (_db != null)
        {
            Dispose();
        }
        Init();
    }


    // public void SaveDB()
    // {
    //     string path = Application.persistentDataPath;
    //     File.WriteAllBytes(path, _db.GetBuffer());
    // }
    public void Dispose()
    {
        if (_db != null)
        {
            _db.Dispose();
            _db = null;
            _box = null;
            File.Delete(DBPath);
        }
    }


    #region 加解密
#if Encrypt
    static byte[] byte_key = { 0x38, 0x2A, 0x28, 0x61, 0x79, 0x74, 0x62, 0x34 };
    static byte[] byte_iv = { 0x3F, 0x2D, 0x2F, 0x79, 0x54, 0xA6, 0xE2, 0x32 };
#endif
    internal static string EncryptString(string str)
    {
#if Encrypt
        byte[] data = Encoding.UTF8.GetBytes(str);
        using (DESCryptoServiceProvider des = new DESCryptoServiceProvider())
        {
            des.Key = byte_key;
            des.IV = byte_iv;

            // 创建一个内存流来存储加密后的数据
            using (var memoryStream = new MemoryStream())
            {
                // 创建一个加密流来执行加密操作
                using (var cryptoStream = new CryptoStream(memoryStream, des.CreateEncryptor(), CryptoStreamMode.Write))
                {
                    // 将数据写入加密流
                    cryptoStream.Write(data, 0, data.Length);
                    cryptoStream.FlushFinalBlock();
                    return Convert.ToBase64String(memoryStream.ToArray());
                }
            }
        }
#else
        return str;
#endif
    }

    internal static string DecryptString(string str)
    {
#if Encrypt
        byte[] encryptedData = Convert.FromBase64String(str);
        using (DESCryptoServiceProvider des = new DESCryptoServiceProvider())
        {
            des.Key = byte_key;
            des.IV = byte_iv;

            // 创建一个内存流来存储解密后的数据
            using (var memoryStream = new MemoryStream())
            {
                // 创建一个解密流来执行解密操作
                using (var cryptoStream = new CryptoStream(memoryStream, des.CreateDecryptor(), CryptoStreamMode.Write))
                {
                    // 将加密数据写入解密流
                    cryptoStream.Write(encryptedData, 0, encryptedData.Length);
                    cryptoStream.FlushFinalBlock();
                    var data = memoryStream.ToArray();
                    return Encoding.UTF8.GetString(data);
                }
            }
        }
#else
        return str;
#endif
    }


#if Encrypt
    static readonly byte[] key_number = new byte[] { 0xBE, 0xEF, 0xCA, 0xFE };
#endif
    internal static int EncryptInt(int number)
    {
#if Encrypt
        byte[] numberBytes = BitConverter.GetBytes(number);
        for (int i = 0; i < numberBytes.Length; i++)
        {
            numberBytes[i] ^= key_number[i % key_number.Length];
        }
        return BitConverter.ToInt32(numberBytes, 0);
#else
        return number;
#endif
    }
    internal static int DecryptInt(int encryptedNumber)
    {
#if Encrypt
        byte[] numberBytes = BitConverter.GetBytes(encryptedNumber);
        for (int i = 0; i < numberBytes.Length; i++)
        {
            numberBytes[i] ^= key_number[i % key_number.Length];
        }
        return BitConverter.ToInt32(numberBytes, 0);
#else
        return encryptedNumber;
#endif
    }
#if FloatObj
    internal static float EncryptFloat(float number)
    {
#if Encrypt
        byte[] numberBytes = BitConverter.GetBytes(number);
        for (int i = 0; i < numberBytes.Length; i++)
        {
            numberBytes[i] ^= key_number[i % key_number.Length];
        }
        return BitConverter.ToSingle(numberBytes, 0);
#else
        return number;
#endif
    }
    internal static float DecryptFloat(float encryptedNumber)
    {
#if Encrypt
        byte[] numberBytes = BitConverter.GetBytes(encryptedNumber);
        for (int i = 0; i < numberBytes.Length; i++)
        {
            numberBytes[i] ^= key_number[i % key_number.Length];
        }
        return BitConverter.ToSingle(numberBytes, 0);
#else
        return encryptedNumber;
#endif
    }
#endif

#if DoubleObj
    internal static double EncryptDouble(double number)
    {
#if Encrypt
        byte[] numberBytes = BitConverter.GetBytes(number);
        for (int i = 0; i < numberBytes.Length; i++)
        {
            numberBytes[i] ^= key_number[i % key_number.Length];
        }
        return BitConverter.ToDouble(numberBytes, 0);
#else
        return number;
#endif
    }
    internal static double DecryptDouble(double encryptedNumber)
    {
#if Encrypt
        byte[] numberBytes = BitConverter.GetBytes(encryptedNumber);
        for (int i = 0; i < numberBytes.Length; i++)
        {
            numberBytes[i] ^= key_number[i % key_number.Length];
        }
        return BitConverter.ToDouble(numberBytes, 0);
#else
        return encryptedNumber;
#endif
    }
#endif
#if LongObj
    internal static long EncryptLong(long number)
    {
#if Encrypt
        byte[] numberBytes = BitConverter.GetBytes(number);
        for (int i = 0; i < numberBytes.Length; i++)
        {
            numberBytes[i] ^= key_number[i % key_number.Length];
        }
        return BitConverter.ToInt64(numberBytes, 0);
#else
        return number;
#endif
    }
    internal static long DecryptLong(long encryptedNumber)
    {
#if Encrypt
        byte[] numberBytes = BitConverter.GetBytes(encryptedNumber);
        for (int i = 0; i < numberBytes.Length; i++)
        {
            numberBytes[i] ^= key_number[i % key_number.Length];
        }
        return BitConverter.ToInt64(numberBytes, 0);
#else
        return encryptedNumber;
#endif
    }
#endif
    #endregion
}


#if UNITY_EDITOR
class DBEditor
{
    [UnityEditor.MenuItem("Tools/DBHelper/清除数据", false, 30)]
    static void ClearData()
    {
        DBHelper.Instance.Dispose();
        PlayerPrefs.DeleteAll();
        Directory.Delete(Application.persistentDataPath, true);
        Directory.CreateDirectory(Application.persistentDataPath);
    }

    [UnityEditor.MenuItem("Tools/DBHelper/读取数据文件", false, 30)]
    static void ReadData()
    {
        UnityEditor.EditorApplication.ExitPlaymode();
        // var filePath = UnityEditor.EditorUtility.OpenFilePanel("选择打开文件", Application.dataPath.Substring(0, Application.dataPath.Length - 7) + "/_Temp/data", "box");
        // if (!string.IsNullOrEmpty(filePath))
        // {
        //     File.Copy(filePath, Application.persistentDataPath + "/db1.box", true);
        // }

        var filePath = UnityEditor.EditorUtility.OpenFilePanel("选择打开文件", Application.dataPath.Substring(0, Application.dataPath.Length - 7) + "/_Temp/data", "json");
        if (!string.IsNullOrEmpty(filePath))
        {
            ClearData();

            var str = File.ReadAllText(filePath);
            var data = JsonUtility.FromJson<Data>(str);
            DBHelper.Instance.Init();
            using (var cube = DBHelper.Instance.Box.Cube())
            {
                foreach (var o in data.s)
                {
#if Encrypt
                    var obj = new DBHelper.StringObj
                    {
                        key = DBHelper.EncryptString(o.key),
                        value = DBHelper.EncryptString(o.value),
                        TAG = o.TAG
                    };
#else
                    var obj = new DBHelper.StringObj{
                        key = o.key,
                        value = o.value,
                        TAG = o.TAG
                    };
#endif
                    cube["StringObj"].Insert(obj);
                }

#if FloatObj
                foreach (var o in data.f)
                {
#if Encrypt
                    var obj = new DBHelper.FloatObj
                    {
                        key = DBHelper.EncryptString(o.key),
                        value = DBHelper.EncryptFloat(o.value),
                        TAG = o.TAG
                    };
#else
                    var obj = new DBHelper.FloatObj{
                        key = o.key,
                        value = o.value,
                        TAG = o.TAG
                    };
#endif
                    cube["FloatObj"].Insert(obj);
                }
#endif


                foreach (var o in data.i)
                {
#if Encrypt
                    var obj = new DBHelper.IntObj
                    {
                        key = DBHelper.EncryptString(o.key),
                        value = DBHelper.EncryptInt(o.value),
                        TAG = o.TAG
                    };
#else
                    var obj = new DBHelper.IntObj{
                        key = o.key,
                        value = o.value,
                        TAG = o.TAG
                    };
#endif
                    cube["IntObj"].Insert(obj);
                }

#if DoubleObj

                foreach (var o in data.d)
                {
#if Encrypt
                    var obj = new DBHelper.DoubleObj
                    {
                        key = DBHelper.EncryptString(o.key),
                        value = DBHelper.EncryptDouble(o.value),
                        TAG = o.TAG
                    };
#else
                    var obj = new DBHelper.DoubleObj{
                        key = o.key,
                        value = o.value,
                        TAG = o.TAG
                    };
#endif
                    cube["DoubleObj"].Insert(obj);
                }
#endif

#if LongObj

                foreach (var o in data.l)
                {
#if Encrypt
                    var obj = new DBHelper.LongObj
                    {
                        key = DBHelper.EncryptString(o.key),
                        value = DBHelper.EncryptLong(o.value),
                        TAG = o.TAG
                    };
#else
                    var obj = new DBHelper.LongObj{
                        key = o.key,
                        value = o.value,
                        TAG = o.TAG
                    };
#endif
                    cube["LongObj"].Insert(obj);
                }
#endif



#if ByteObj

                foreach (var o in data.b)
                {
#if Encrypt
                    var obj = new DBHelper.ByteObj
                    {
                        key = DBHelper.EncryptString(o.key),
                        value = o.value,
                        TAG = o.TAG
                    };
#else
                    var obj = new DBHelper.ByteObj{
                        key = o.key,
                        value = o.value,
                        TAG = o.TAG
                    };
#endif
                    cube["ByteObj"].Insert(obj);
                }
#endif
                cube.Commit();
            }

            DBHelper.Instance.Dispose();
        }
    }

    [Serializable]
    class Data
    {
        public List<DBHelper.StringObj> s;
        public List<DBHelper.IntObj> i;
#if FloatObj
        public List<DBHelper.FloatObj> f;
#endif
#if DoubleObj
        public List<DBHelper.DoubleObj> d;
#endif
#if LongObj
        public List<DBHelper.LongObj> l;
#endif
#if ByteObj
        public List<DBHelper.ByteObj> b;
#endif
    }

    [UnityEditor.MenuItem("Tools/DBHelper/保存数据", false, 30)]
    static void SaveDataNoZip()
    {
        var folder = Application.dataPath.Substring(0, Application.dataPath.Length - 7) + "/_Temp/data";
        if (!Directory.Exists(folder)) Directory.CreateDirectory(folder);

        if (File.Exists(Application.persistentDataPath + "/db1.box"))
        {
            // File.Copy(Application.persistentDataPath + "/db1.box", folder + "/db1.box");
            DBHelper.Instance.Init();
            var s = DBHelper.Instance.Box.Select<DBHelper.StringObj>("from StringObj");
            var i = DBHelper.Instance.Box.Select<DBHelper.IntObj>("from IntObj");
#if FloatObj
            var f = DBHelper.Instance.Box.Select<DBHelper.FloatObj>("from FloatObj");
#endif
#if DoubleObj
            var d = DBHelper.Instance.Box.Select<DBHelper.DoubleObj>("from DoubleObj");
#endif
#if LongObj
            var l = DBHelper.Instance.Box.Select<DBHelper.LongObj>("from LongObj");
#endif
#if ByteObj
            var b = DBHelper.Instance.Box.Select<DBHelper.ByteObj>("from ByteObj");
#endif
#if Encrypt
            foreach (var o in s)
            {
                o.key = DBHelper.DecryptString(o.key);
                o.value = DBHelper.DecryptString(o.value);
            }
            foreach (var o in i)
            {
                o.key = DBHelper.DecryptString(o.key);
                o.value = DBHelper.DecryptInt(o.value);
            }
#if FloatObj
            foreach (var o in f)
            {
                o.key = DBHelper.DecryptString(o.key);
                o.value = DBHelper.DecryptFloat(o.value);
            }
#endif
#if DoubleObj
            foreach (var o in d)
            {
                o.key = DBHelper.DecryptString(o.key);
                o.value = DBHelper.DecryptDouble(o.value);
            }
#endif
#if LongObj
            foreach (var o in l)
            {
                o.key = DBHelper.DecryptString(o.key);
                o.value = DBHelper.DecryptLong(o.value);
            }
#endif
#if ByteObj
            foreach (var o in b)
            {
                o.key = DBHelper.DecryptString(o.key);
            }
#endif
#endif
            var data = new Data();
            data.s = s;
            data.i = i;
#if FloatObj
            data.f = f;
#endif
#if DoubleObj
            data.d = d;
#endif
#if LongObj
            data.l = l;
#endif
#if ByteObj
            data.b = b;
#endif
            var str = JsonUtility.ToJson(data, true);
            File.WriteAllText(folder + "/" + DateTime.Now.ToString("yyyyMMddHHmmss") + ".json", str);
        }
        else
        {
            Debug.LogError("没有数据文件");
        }
        DBHelper.Instance.Dispose();

        OpenFolder(folder);
    }

    [UnityEditor.MenuItem("Tools/DBHelper/打开数据库目录", false, 30)]
    static void OpenDataFolder()
    {
        OpenFolder(Application.persistentDataPath);
    }

    static void OpenFolder(string folder)
    {
        folder = string.Format("\"{0}\"", folder);
        switch (Application.platform)
        {
            case RuntimePlatform.WindowsEditor:
                System.Diagnostics.Process.Start("Explorer.exe", folder.Replace('/', '\\'));
                break;

            case RuntimePlatform.OSXEditor:
                System.Diagnostics.Process.Start("open", folder);
                break;
        }
    }
}
#endif