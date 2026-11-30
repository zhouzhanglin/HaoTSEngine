using UnityEditor;

namespace HaoTS.Editor
{
    /// <summary>
    /// 一次性完成「URP 校准 → 生成 Demo 场景 → 运行自检」。
    ///
    /// 命令行（需先关闭编辑器）：
    ///   Unity -batchmode -projectPath unity6-bridge \
    ///     -executeMethod HaoTS.Editor.HaoTSBootstrap.RunAll -logFile -
    ///
    /// 不加 -quit：自检是异步的（包通过 UnityWebRequest 读），由代码在结果出来后自行退出。
    /// 退出码：0 全部成功，1 有失败项。
    /// </summary>
    public static class HaoTSBootstrap
    {
        public static void RunAll()
        {
            var ok = true;

            ok &= HaoTSUrpSetup.Setup(false);
            HaoTSDemoScene.CreateSilent();

            var setupOk = ok;
            HaoTSEditorPump.Start(
                HaoTSAutoCheck.RunRoutine(checkOk => EditorApplication.Exit(setupOk && checkOk ? 0 : 1)));
        }
    }
}
