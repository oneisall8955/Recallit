#if EMBEDDED_HUB
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace RecallEdge
{
    public sealed class EmbeddedHubManager : IDisposable
    {
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll")]
        private static extern bool SetInformationJobObject(
            IntPtr hJob,
            int infoType,
            IntPtr lpJobObjectInfo,
            uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll")]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr hObject);

        private readonly Action<string, string> _log;
        private readonly Action _onStateChanged;
        private readonly object _lock = new object();
        private IntPtr _jobHandle = IntPtr.Zero;
        private Process _proc;
        private bool _disposed;

        public string State { get; private set; }
        public int ManagedPid { get; private set; }
        public int ActivePort { get; private set; }
        public string ActiveDataDir { get; private set; }
        public string ActiveRuntimeInfo { get; private set; }
        public string ActiveServerEntry { get; private set; }
        public string ActiveWebDir { get; private set; }
        public string LastError { get; private set; }

        public EmbeddedHubManager(Action<string, string> log, Action onStateChanged)
        {
            _log = log;
            _onStateChanged = onStateChanged;
            State = "stopped";
            ManagedPid = 0;
            ActivePort = 3456;
            ActiveDataDir = "";
            ActiveRuntimeInfo = "";
            ActiveServerEntry = "";
            ActiveWebDir = "";
            LastError = "";
        }

        private void EnsureJobObject()
        {
            if (_jobHandle != IntPtr.Zero) return;
            IntPtr handle = CreateJobObject(IntPtr.Zero, null);
            if (handle == IntPtr.Zero) return;

            JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                if (SetInformationJobObject(handle, JobObjectExtendedLimitInformation, ptr, (uint)length))
                {
                    _jobHandle = handle;
                }
                else
                {
                    CloseHandle(handle);
                }
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
        }

        private void NotifyChanged()
        {
            if (_onStateChanged != null)
            {
                try { _onStateChanged(); } catch { }
            }
        }

        private void Log(string level, string msg)
        {
            if (_log != null) _log(level, msg);
        }

        private static string ResolveNodeBinary()
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string bundled = Path.Combine(baseDir, "runtime", "node.exe");
            if (File.Exists(bundled)) return bundled;

            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            string[] dirs = pathEnv.Split(';');
            for (int i = 0; i < dirs.Length; i++)
            {
                string d = dirs[i].Trim();
                if (string.IsNullOrEmpty(d)) continue;
                try
                {
                    string candidate = Path.Combine(d, "node.exe");
                    if (File.Exists(candidate)) return candidate;
                }
                catch { }
            }
            return null;
        }

        private static string ResolveServerEntry()
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string[] candidates = new string[]
            {
                Path.Combine(baseDir, "hub", "server.mjs"),
                Path.GetFullPath(Path.Combine(baseDir, "..", "..", "server", "dist-bundle", "server.mjs")),
                Path.GetFullPath(Path.Combine(baseDir, "..", "..", "server", "dist", "index.js"))
            };
            for (int i = 0; i < candidates.Length; i++)
            {
                if (File.Exists(candidates[i])) return candidates[i];
            }
            return null;
        }

        private static string ResolveWebDir()
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string[] candidates = new string[]
            {
                Path.Combine(baseDir, "hub", "web"),
                Path.GetFullPath(Path.Combine(baseDir, "..", "..", "web", "dist"))
            };
            for (int i = 0; i < candidates.Length; i++)
            {
                if (Directory.Exists(candidates[i])) return candidates[i];
            }
            return Path.Combine(baseDir, "hub", "web");
        }

        public static string ResolveDataDir(EdgeConfig cfg)
        {
            if (cfg != null && !string.IsNullOrWhiteSpace(cfg.HubDataDir))
            {
                return Path.GetFullPath(cfg.HubDataDir.Trim());
            }
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string flag = Path.Combine(baseDir, "portable.flag");
            string localData = Path.Combine(baseDir, "data");
            if (File.Exists(flag) || Directory.Exists(localData))
            {
                return localData;
            }
            return Path.Combine(EdgeConfig.GetConfigDir(), "data");
        }

        private static HttpClient CreateDirectClient(double timeoutSeconds)
        {
            HttpClientHandler handler = new HttpClientHandler();
            handler.UseProxy = false;
            handler.UseCookies = false;
            HttpClient client = new HttpClient(handler);
            client.Timeout = TimeSpan.FromSeconds(timeoutSeconds);
            return client;
        }

        private static async Task<bool> ProbeHealthAsync(int port, double timeoutSeconds)
        {
            try
            {
                using (HttpClient client = CreateDirectClient(timeoutSeconds))
                using (HttpResponseMessage res = await client.GetAsync(string.Format("http://127.0.0.1:{0}/api/health", port)))
                {
                    return res.IsSuccessStatusCode;
                }
            }
            catch
            {
                return false;
            }
        }

        private static async Task<string> FetchEdgeTokenAsync(int port)
        {
            try
            {
                using (HttpClient client = CreateDirectClient(2.5))
                using (HttpResponseMessage res = await client.GetAsync(string.Format("http://127.0.0.1:{0}/api/settings", port)))
                {
                    if (!res.IsSuccessStatusCode) return null;
                    string json = await res.Content.ReadAsStringAsync();
                    JavaScriptSerializer ser = new JavaScriptSerializer();
                    Dictionary<string, object> root = ser.Deserialize<Dictionary<string, object>>(json);
                    if (root != null && root.ContainsKey("edge") && root["edge"] is Dictionary<string, object>)
                    {
                        Dictionary<string, object> edge = (Dictionary<string, object>)root["edge"];
                        if (edge.ContainsKey("authToken") && edge["authToken"] != null)
                        {
                            string tok = Convert.ToString(edge["authToken"]).Trim();
                            if (!string.IsNullOrEmpty(tok)) return tok;
                        }
                    }
                }
            }
            catch { }
            return null;
        }

        public async Task<string> StartAsync(EdgeConfig cfg)
        {
            int port = (cfg.HubPort > 0 && cfg.HubPort <= 65535) ? cfg.HubPort : 3456;
            string dataDir = ResolveDataDir(cfg);
            string nodeExe = ResolveNodeBinary();
            string serverEntry = ResolveServerEntry();
            string webDir = ResolveWebDir();

            lock (_lock)
            {
                if (_proc != null && !_proc.HasExited && ActivePort == port && State == "running")
                {
                    return cfg.EdgeToken;
                }
                ActivePort = port;
                ActiveDataDir = dataDir;
                ActiveRuntimeInfo = nodeExe ?? "未找到 node.exe";
                ActiveServerEntry = serverEntry ?? "未找到 server.mjs";
                ActiveWebDir = webDir;
                LastError = "";
                State = "starting";
            }
            NotifyChanged();

            // Reuse existing Hub on this port rather than spawning a conflicting process
            bool alreadyUp = await ProbeHealthAsync(port, 1.5);
            if (alreadyUp)
            {
                string extToken = await FetchEdgeTokenAsync(port);
                lock (_lock)
                {
                    State = "external";
                    ManagedPid = 0;
                    ActiveRuntimeInfo = "外部运行实例 (复用 :" + port + ")";
                    LastError = "";
                }
                Log("HUB", string.Format("检测到端口 {0} 已有运行中的 Recall Hub，已自动复用（不会重复启动或关闭它）。", port));
                NotifyChanged();
                return !string.IsNullOrEmpty(extToken) ? extToken : cfg.EdgeToken;
            }

            if (string.IsNullOrEmpty(nodeExe))
            {
                string err = "未找到 Node.js 运行时（检查 runtime\\node.exe 或系统 PATH）";
                lock (_lock) { State = "error"; LastError = err; }
                Log("ERROR", err);
                NotifyChanged();
                return cfg.EdgeToken;
            }

            if (string.IsNullOrEmpty(serverEntry))
            {
                string err = "未找到 Hub 服务入口（hub\\server.mjs）";
                lock (_lock) { State = "error"; LastError = err; }
                Log("ERROR", err);
                NotifyChanged();
                return cfg.EdgeToken;
            }

            try
            {
                if (!Directory.Exists(dataDir)) Directory.CreateDirectory(dataDir);
            }
            catch (Exception ex)
            {
                string err = "创建数据目录失败: " + ex.Message;
                lock (_lock) { State = "error"; LastError = err; }
                Log("ERROR", err);
                NotifyChanged();
                return cfg.EdgeToken;
            }

            try
            {
                EnsureJobObject();

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = nodeExe;
                psi.Arguments = "\"" + serverEntry + "\"";
                psi.WorkingDirectory = Path.GetDirectoryName(serverEntry);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.StandardOutputEncoding = Encoding.UTF8;
                psi.StandardErrorEncoding = Encoding.UTF8;

                psi.EnvironmentVariables["NODE_ENV"] = "production";
                psi.EnvironmentVariables["HOST"] = cfg.HubAllowLan ? "0.0.0.0" : "127.0.0.1";
                psi.EnvironmentVariables["PORT"] = port.ToString();
                psi.EnvironmentVariables["DATA_DIR"] = dataDir;
                psi.EnvironmentVariables["WEB_DIST_DIR"] = webDir;
                if (!string.IsNullOrWhiteSpace(cfg.EdgeToken))
                {
                    psi.EnvironmentVariables["EDGE_AUTH_TOKEN"] = cfg.EdgeToken.Trim();
                }

                Process p = new Process();
                p.StartInfo = psi;
                p.EnableRaisingEvents = true;
                p.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) Log("HUB", e.Data);
                };
                p.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) Log("HUB", e.Data);
                };
                p.Exited += delegate
                {
                    bool shouldNotify = false;
                    lock (_lock)
                    {
                        if (_proc == p)
                        {
                            _proc = null;
                            ManagedPid = 0;
                            if (State == "running")
                            {
                                State = "stopped";
                                shouldNotify = true;
                            }
                        }
                    }
                    if (shouldNotify)
                    {
                        Log("HUB", "本地 Hub 进程已退出。");
                        NotifyChanged();
                    }
                };

                if (!p.Start())
                {
                    throw new Exception("启动 node.exe 进程失败");
                }

                if (_jobHandle != IntPtr.Zero)
                {
                    AssignProcessToJobObject(_jobHandle, p.Handle);
                }

                p.BeginOutputReadLine();
                p.BeginErrorReadLine();

                lock (_lock)
                {
                    _proc = p;
                    ManagedPid = p.Id;
                    ActiveRuntimeInfo = nodeExe;
                }
                Log("HUB", string.Format("正在启动本地 Hub（PID={0}, 端口={1}, 数据目录={2}）", p.Id, port, dataDir));
                NotifyChanged();

                // Poll /api/health every 250ms up to 15 seconds
                bool healthy = false;
                for (int i = 0; i < 60; i++)
                {
                    if (p.HasExited)
                    {
                        string exitErr = string.Format("本地 Hub 启动后意外退出（exitCode={0}），请查看日志。", p.ExitCode);
                        lock (_lock) { State = "error"; LastError = exitErr; ManagedPid = 0; _proc = null; }
                        Log("ERROR", exitErr);
                        NotifyChanged();
                        return cfg.EdgeToken;
                    }
                    healthy = await ProbeHealthAsync(port, 0.8);
                    if (healthy) break;
                    await Task.Delay(250);
                }

                if (!healthy)
                {
                    string timeoutErr = "等待本地 Hub /api/health 就绪超时（15s）";
                    lock (_lock) { State = "error"; LastError = timeoutErr; }
                    Log("ERROR", timeoutErr);
                    NotifyChanged();
                    return cfg.EdgeToken;
                }

                string confirmedToken = await FetchEdgeTokenAsync(port);
                lock (_lock)
                {
                    State = "running";
                    LastError = "";
                }
                Log("HUB", string.Format("本地 Hub 已就绪：http://127.0.0.1:{0}", port));
                NotifyChanged();
                return !string.IsNullOrEmpty(confirmedToken) ? confirmedToken : cfg.EdgeToken;
            }
            catch (Exception ex)
            {
                string err = "启动本地 Hub 异常: " + ex.Message;
                lock (_lock) { State = "error"; LastError = err; }
                Log("ERROR", err);
                NotifyChanged();
                return cfg.EdgeToken;
            }
        }

        public void Stop()
        {
            Process toStop = null;
            string currentState;
            lock (_lock)
            {
                currentState = State;
                if (currentState == "external")
                {
                    Log("HUB", "当前连接的是外部 Hub 实例，桌面端不会停止它。");
                    return;
                }
                toStop = _proc;
                _proc = null;
                ManagedPid = 0;
                State = "stopped";
            }

            if (toStop != null)
            {
                try
                {
                    if (!toStop.HasExited)
                    {
                        toStop.Kill();
                        toStop.WaitForExit(3000);
                    }
                }
                catch { }
                finally
                {
                    try { toStop.Dispose(); } catch { }
                }
                Log("HUB", "本地 Hub 已停止。");
            }
            NotifyChanged();
        }

        public async Task<string> RestartAsync(EdgeConfig cfg)
        {
            Stop();
            await Task.Delay(400);
            return await StartAsync(cfg);
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            Stop();
            if (_jobHandle != IntPtr.Zero)
            {
                CloseHandle(_jobHandle);
                _jobHandle = IntPtr.Zero;
            }
        }
    }
}
#endif
