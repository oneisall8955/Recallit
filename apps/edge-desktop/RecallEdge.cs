using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

namespace RecallEdge
{
    public class EdgeConfig
    {
        public string HubUrl { get; set; }
        public string EdgeToken { get; set; }
        public string NodeName { get; set; }
        public string NodeId { get; set; }
        public string V2exUsername { get; set; }
        public string V2exPat { get; set; }
        public string V2exCookie { get; set; }
        public bool FetchFirstPageReplies { get; set; }
        public bool SyncThanks { get; set; }
        public bool StartWithWindows { get; set; }
        public bool MinimizeToTrayOnClose { get; set; }
        public string ProxyMode { get; set; }
        public string ProxyProtocol { get; set; }
        public string ProxyHost { get; set; }
        public int ProxyPort { get; set; }
        public string ProxyUsername { get; set; }
        public string ProxyPassword { get; set; }
        public int HubPort { get; set; }
        public bool HubAllowLan { get; set; }
        public bool HubAutoStart { get; set; }
        public bool HubOpenBrowserOnReady { get; set; }
        public string HubDataDir { get; set; }

        public EdgeConfig()
        {
            HubUrl = "http://127.0.0.1:3456";
            EdgeToken = "";
            NodeName = Environment.MachineName;
            NodeId = "";
            V2exUsername = "";
            V2exPat = "";
            V2exCookie = "";
            FetchFirstPageReplies = true;
            SyncThanks = true;
            StartWithWindows = false;
            MinimizeToTrayOnClose = true;
            ProxyMode = "system";
            ProxyProtocol = "http";
            ProxyHost = "127.0.0.1";
            ProxyPort = 7890;
            ProxyUsername = "";
            ProxyPassword = "";
            HubPort = 3456;
            HubAllowLan = false;
            HubAutoStart = true;
            HubOpenBrowserOnReady = false;
            HubDataDir = "";
        }

        public static string GetConfigDir()
        {
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
#if EMBEDDED_HUB
            return Path.Combine(appData, "RecallDesktop");
#else
            return Path.Combine(appData, "RecallEdge");
#endif
        }

        public static string GetConfigPath()
        {
            return Path.Combine(GetConfigDir(), "config.json");
        }

        public static EdgeConfig Load()
        {
            EdgeConfig cfg = new EdgeConfig();
            try
            {
                string path = GetConfigPath();
                if (File.Exists(path))
                {
                    string json = File.ReadAllText(path, Encoding.UTF8);
                    JavaScriptSerializer ser = new JavaScriptSerializer();
                    EdgeConfig loaded = ser.Deserialize<EdgeConfig>(json);
                    if (loaded != null) cfg = loaded;
                }
            }
            catch
            {
                // Keep defaults on malformed config
            }

            if (string.IsNullOrWhiteSpace(cfg.HubUrl)) cfg.HubUrl = "http://127.0.0.1:3456";
            if (string.IsNullOrWhiteSpace(cfg.NodeName)) cfg.NodeName = Environment.MachineName;
            if (string.IsNullOrWhiteSpace(cfg.ProxyMode)) cfg.ProxyMode = "system";
            if (string.IsNullOrWhiteSpace(cfg.ProxyProtocol)) cfg.ProxyProtocol = "http";
            if (cfg.ProxyPort <= 0 || cfg.ProxyPort > 65535) cfg.ProxyPort = 7890;
            if (cfg.HubPort <= 0 || cfg.HubPort > 65535) cfg.HubPort = 3456;
            bool dirty = false;
            if (string.IsNullOrWhiteSpace(cfg.NodeId))
            {
                string slug = Regex.Replace(cfg.NodeName.ToLowerInvariant(), "[^a-z0-9_-]+", "-").Trim('-');
                if (string.IsNullOrEmpty(slug)) slug = "desktop";
                if (slug.Length > 16) slug = slug.Substring(0, 16);
                cfg.NodeId = string.Format("desktop-{0}-{1}", slug, Guid.NewGuid().ToString("N").Substring(0, 6));
                dirty = true;
            }
#if EMBEDDED_HUB
            if (string.IsNullOrWhiteSpace(cfg.EdgeToken))
            {
                cfg.EdgeToken = "rc_" + Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N").Substring(0, 4);
                dirty = true;
            }
#endif
            if (dirty) cfg.Save();
            return cfg;
        }

        public void Save()
        {
            string dir = GetConfigDir();
            if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
            JavaScriptSerializer ser = new JavaScriptSerializer();
            File.WriteAllText(GetConfigPath(), ser.Serialize(this), Encoding.UTF8);
        }

        public EdgeConfig Clone()
        {
            EdgeConfig c = new EdgeConfig();
            c.HubUrl = HubUrl;
            c.EdgeToken = EdgeToken;
            c.NodeName = NodeName;
            c.NodeId = NodeId;
            c.V2exUsername = V2exUsername;
            c.V2exPat = V2exPat;
            c.V2exCookie = V2exCookie;
            c.FetchFirstPageReplies = FetchFirstPageReplies;
            c.SyncThanks = SyncThanks;
            c.StartWithWindows = StartWithWindows;
            c.MinimizeToTrayOnClose = MinimizeToTrayOnClose;
            c.ProxyMode = ProxyMode;
            c.ProxyProtocol = ProxyProtocol;
            c.ProxyHost = ProxyHost;
            c.ProxyPort = ProxyPort;
            c.ProxyUsername = ProxyUsername;
            c.ProxyPassword = ProxyPassword;
            c.HubPort = HubPort;
            c.HubAllowLan = HubAllowLan;
            c.HubAutoStart = HubAutoStart;
            c.HubOpenBrowserOnReady = HubOpenBrowserOnReady;
            c.HubDataDir = HubDataDir;
            return c;
        }
    }

    public sealed class Socks5HttpConnectBridge : IDisposable
    {
        private readonly string _proxyHost;
        private readonly int _proxyPort;
        private readonly string _username;
        private readonly string _password;
        private readonly bool _remoteDns;
        private readonly Action<string, string> _log;
        private TcpListener _listener;
        private CancellationTokenSource _cts;
        private int _localPort;
        private bool _disposed;

        public int LocalPort
        {
            get { return _localPort; }
        }

        public Socks5HttpConnectBridge(
            string proxyHost,
            int proxyPort,
            string username,
            string password,
            bool remoteDns,
            Action<string, string> log)
        {
            _proxyHost = proxyHost;
            _proxyPort = proxyPort;
            _username = username ?? "";
            _password = password ?? "";
            _remoteDns = remoteDns;
            _log = log;
        }

        public void Start()
        {
            _cts = new CancellationTokenSource();
            _listener = new TcpListener(IPAddress.Loopback, 0);
            _listener.Start();
            _localPort = ((IPEndPoint)_listener.LocalEndpoint).Port;
            Task.Factory.StartNew(new Action(AcceptLoop), CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
        }

        private void AcceptLoop()
        {
            while (!_cts.IsCancellationRequested)
            {
                TcpClient client = null;
                try { client = _listener.AcceptTcpClient(); }
                catch { break; }
                TcpClient captured = client;
                Task.Run(delegate { return HandleClientAsync(captured, _cts.Token); });
            }
        }

        private async Task HandleClientAsync(TcpClient client, CancellationToken ct)
        {
            TcpClient upstream = null;
            try
            {
                using (client)
                {
                    client.NoDelay = true;
                    NetworkStream clientStream = client.GetStream();
                    string headerText = await ReadHttpHeaderAsync(clientStream, ct);
                    if (string.IsNullOrEmpty(headerText)) return;

                    string[] lines = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                    if (lines.Length == 0) return;
                    string[] parts = lines[0].Split(' ');
                    if (parts.Length < 2) return;

                    string method = parts[0].ToUpperInvariant();
                    string target = parts[1];
                    string targetHost;
                    int targetPort;
                    bool isConnect = (method == "CONNECT");

                    if (isConnect)
                    {
                        ParseHostPort(target, 443, out targetHost, out targetPort);
                    }
                    else
                    {
                        Uri reqUri;
                        if (!Uri.TryCreate(target, UriKind.Absolute, out reqUri))
                        {
                            await WriteSimpleErrorAsync(clientStream, "400 Bad Request");
                            return;
                        }
                        targetHost = reqUri.Host;
                        targetPort = reqUri.Port > 0 ? reqUri.Port : (reqUri.Scheme == "https" ? 443 : 80);
                    }

                    upstream = new TcpClient();
                    upstream.NoDelay = true;
                    await upstream.ConnectAsync(_proxyHost, _proxyPort);
                    NetworkStream upStream = upstream.GetStream();

                    await PerformSocks5HandshakeAsync(upStream, targetHost, targetPort, ct);

                    if (isConnect)
                    {
                        byte[] okBytes = Encoding.ASCII.GetBytes("HTTP/1.1 200 Connection Established\r\n\r\n");
                        await clientStream.WriteAsync(okBytes, 0, okBytes.Length, ct);
                        await clientStream.FlushAsync(ct);
                    }
                    else
                    {
                        Uri reqUri = new Uri(target);
                        StringBuilder sb = new StringBuilder();
                        sb.Append(method).Append(' ').Append(reqUri.PathAndQuery).Append(" HTTP/1.1\r\n");
                        for (int i = 1; i < lines.Length; i++)
                        {
                            string line = lines[i];
                            if (string.IsNullOrEmpty(line)) break;
                            if (line.StartsWith("Proxy-Connection:", StringComparison.OrdinalIgnoreCase)) continue;
                            if (line.StartsWith("Proxy-Authorization:", StringComparison.OrdinalIgnoreCase)) continue;
                            sb.Append(line).Append("\r\n");
                        }
                        sb.Append("Connection: close\r\n\r\n");
                        byte[] reqBytes = Encoding.ASCII.GetBytes(sb.ToString());
                        await upStream.WriteAsync(reqBytes, 0, reqBytes.Length, ct);
                        await upStream.FlushAsync(ct);
                    }

                    Task t1 = clientStream.CopyToAsync(upStream, 81920, ct);
                    Task t2 = upStream.CopyToAsync(clientStream, 81920, ct);
                    await Task.WhenAny(t1, t2);
                }
            }
            catch (Exception ex)
            {
                if (!ct.IsCancellationRequested && _log != null)
                {
                    _log("WARN", "SOCKS5 桥接转发失败: " + ex.Message);
                }
            }
            finally
            {
                if (upstream != null)
                {
                    try { upstream.Close(); } catch { }
                }
            }
        }

        private async Task PerformSocks5HandshakeAsync(NetworkStream s, string targetHost, int targetPort, CancellationToken ct)
        {
            bool useAuth = !string.IsNullOrEmpty(_username) || !string.IsNullOrEmpty(_password);
            byte[] greeting = useAuth
                ? new byte[] { 0x05, 0x02, 0x00, 0x02 }
                : new byte[] { 0x05, 0x01, 0x00 };
            await s.WriteAsync(greeting, 0, greeting.Length, ct);
            await s.FlushAsync(ct);

            byte[] methodResp = await ReadExactAsync(s, 2, ct);
            if (methodResp[0] != 0x05) throw new IOException("SOCKS5 协议版本错误");

            if (methodResp[1] == 0x02)
            {
                byte[] uBytes = Encoding.UTF8.GetBytes(_username);
                byte[] pBytes = Encoding.UTF8.GetBytes(_password);
                byte[] authBuf = new byte[3 + uBytes.Length + pBytes.Length];
                authBuf[0] = 0x01;
                authBuf[1] = (byte)uBytes.Length;
                Buffer.BlockCopy(uBytes, 0, authBuf, 2, uBytes.Length);
                authBuf[2 + uBytes.Length] = (byte)pBytes.Length;
                Buffer.BlockCopy(pBytes, 0, authBuf, 3 + uBytes.Length, pBytes.Length);
                await s.WriteAsync(authBuf, 0, authBuf.Length, ct);
                await s.FlushAsync(ct);

                byte[] authResp = await ReadExactAsync(s, 2, ct);
                if (authResp[1] != 0x00) throw new IOException("SOCKS5 账号密码认证失败");
            }
            else if (methodResp[1] != 0x00)
            {
                throw new IOException("SOCKS5 服务器拒绝认证方式: 0x" + methodResp[1].ToString("X2"));
            }

            List<byte> req = new List<byte>();
            req.Add(0x05);
            req.Add(0x01);
            req.Add(0x00);

            IPAddress ip;
            if (!_remoteDns && IPAddress.TryParse(targetHost, out ip))
            {
                byte[] ipBytes = ip.GetAddressBytes();
                req.Add((byte)(ip.AddressFamily == AddressFamily.InterNetworkV6 ? 0x04 : 0x01));
                req.AddRange(ipBytes);
            }
            else
            {
                byte[] hostBytes = Encoding.ASCII.GetBytes(targetHost);
                if (hostBytes.Length > 255) throw new IOException("目标主机名过长");
                req.Add(0x03);
                req.Add((byte)hostBytes.Length);
                req.AddRange(hostBytes);
            }

            req.Add((byte)((targetPort >> 8) & 0xFF));
            req.Add((byte)(targetPort & 0xFF));

            byte[] reqArr = req.ToArray();
            await s.WriteAsync(reqArr, 0, reqArr.Length, ct);
            await s.FlushAsync(ct);

            byte[] head = await ReadExactAsync(s, 4, ct);
            if (head[0] != 0x05 || head[1] != 0x00)
            {
                throw new IOException("SOCKS5 CONNECT 失败，错误码: 0x" + head[1].ToString("X2"));
            }

            int atyp = head[3];
            if (atyp == 0x01) await ReadExactAsync(s, 6, ct);
            else if (atyp == 0x04) await ReadExactAsync(s, 18, ct);
            else if (atyp == 0x03)
            {
                byte[] lenBuf = await ReadExactAsync(s, 1, ct);
                await ReadExactAsync(s, lenBuf[0] + 2, ct);
            }
        }

        private static void ParseHostPort(string raw, int defaultPort, out string host, out int port)
        {
            host = raw;
            port = defaultPort;
            if (raw.StartsWith("["))
            {
                int closeIdx = raw.IndexOf(']');
                if (closeIdx > 0)
                {
                    host = raw.Substring(1, closeIdx - 1);
                    if (closeIdx + 2 < raw.Length && raw[closeIdx + 1] == ':')
                    {
                        int parsed;
                        if (int.TryParse(raw.Substring(closeIdx + 2), out parsed)) port = parsed;
                    }
                    return;
                }
            }
            int colon = raw.LastIndexOf(':');
            if (colon > 0)
            {
                int parsed;
                if (int.TryParse(raw.Substring(colon + 1), out parsed))
                {
                    host = raw.Substring(0, colon);
                    port = parsed;
                }
            }
        }

        private static async Task<string> ReadHttpHeaderAsync(NetworkStream stream, CancellationToken ct)
        {
            List<byte> buf = new List<byte>(512);
            byte[] one = new byte[1];
            int match = 0;
            while (buf.Count < 16384)
            {
                int n = await stream.ReadAsync(one, 0, 1, ct);
                if (n <= 0) return null;
                byte b = one[0];
                buf.Add(b);
                if ((match == 0 || match == 2) && b == 13) match++;
                else if ((match == 1 || match == 3) && b == 10) match++;
                else match = (b == 13 ? 1 : 0);
                if (match == 4) break;
            }
            return Encoding.ASCII.GetString(buf.ToArray());
        }

        private static async Task<byte[]> ReadExactAsync(NetworkStream stream, int count, CancellationToken ct)
        {
            byte[] buffer = new byte[count];
            int offset = 0;
            while (offset < count)
            {
                int n = await stream.ReadAsync(buffer, offset, count - offset, ct);
                if (n <= 0) throw new IOException("SOCKS5 连接意外关闭");
                offset += n;
            }
            return buffer;
        }

        private static async Task WriteSimpleErrorAsync(NetworkStream s, string status)
        {
            byte[] data = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nConnection: close\r\n\r\n");
            await s.WriteAsync(data, 0, data.Length);
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            try { if (_cts != null) _cts.Cancel(); } catch { }
            try { if (_listener != null) _listener.Stop(); } catch { }
        }
    }

    public sealed class ProxyRuntime : IDisposable
    {
        private Socks5HttpConnectBridge _bridge;
        public IWebProxy WebProxy { get; private set; }
        public string Description { get; private set; }

        public static ProxyRuntime Create(EdgeConfig cfg, Action<string, string> log)
        {
            ProxyRuntime rt = new ProxyRuntime();
            string mode = (cfg.ProxyMode ?? "system").ToLowerInvariant();

            if (mode == "direct")
            {
                rt.WebProxy = null;
                rt.Description = "直连（无代理）";
                return rt;
            }

            if (mode == "custom" && !string.IsNullOrWhiteSpace(cfg.ProxyHost) && cfg.ProxyPort > 0)
            {
                string proto = (cfg.ProxyProtocol ?? "http").ToLowerInvariant();
                if (proto == "socks5" || proto == "socks5h")
                {
                    bool remoteDns = (proto == "socks5h");
                    rt._bridge = new Socks5HttpConnectBridge(
                        cfg.ProxyHost.Trim(),
                        cfg.ProxyPort,
                        cfg.ProxyUsername,
                        cfg.ProxyPassword,
                        remoteDns,
                        log);
                    rt._bridge.Start();
                    rt.WebProxy = new WebProxy("http://127.0.0.1:" + rt._bridge.LocalPort, true);
                    rt.Description = string.Format("{0}://{1}:{2} (本地桥接 :{3})", proto, cfg.ProxyHost.Trim(), cfg.ProxyPort, rt._bridge.LocalPort);
                    return rt;
                }
                else
                {
                    WebProxy wp = new WebProxy(string.Format("http://{0}:{1}", cfg.ProxyHost.Trim(), cfg.ProxyPort), true);
                    if (!string.IsNullOrEmpty(cfg.ProxyUsername) || !string.IsNullOrEmpty(cfg.ProxyPassword))
                    {
                        wp.Credentials = new NetworkCredential(cfg.ProxyUsername ?? "", cfg.ProxyPassword ?? "");
                    }
                    rt.WebProxy = wp;
                    rt.Description = string.Format("{0}://{1}:{2}", proto, cfg.ProxyHost.Trim(), cfg.ProxyPort);
                    return rt;
                }
            }

            rt.WebProxy = WebRequest.GetSystemWebProxy();
            if (rt.WebProxy != null) rt.WebProxy.Credentials = CredentialCache.DefaultCredentials;
            rt.Description = "跟随系统代理";
            return rt;
        }

        public HttpClient CreateHttpClient(int timeoutSeconds, CookieContainer cookies = null)
        {
            HttpClientHandler handler = new HttpClientHandler();
            handler.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
            handler.AllowAutoRedirect = true;
            if (cookies != null)
            {
                handler.UseCookies = true;
                handler.CookieContainer = cookies;
            }
            else
            {
                handler.UseCookies = false;
            }
            if (WebProxy == null)
            {
                handler.UseProxy = false;
            }
            else
            {
                handler.UseProxy = true;
                handler.Proxy = WebProxy;
            }
            HttpClient client = new HttpClient(handler);
            client.Timeout = TimeSpan.FromSeconds(timeoutSeconds);
            return client;
        }

        public void Dispose()
        {
            if (_bridge != null)
            {
                _bridge.Dispose();
                _bridge = null;
            }
        }
    }

    public class V2exSigninSession
    {
        public string Once;
        public string UsernameField;
        public string PasswordField;
        public string CaptchaField;
        public string CaptchaUrl;
        public byte[] CaptchaBytes;
        public CookieContainer Cookies;
    }

    public class V2exAuthStatus
    {
        public bool CookieChecked;
        public bool CookieOk;
        public bool CookieCloudflare;
        public string CookieUsername;
        public string CookieMessage;
        public bool PatChecked;
        public bool PatOk;
        public string PatUsername;
        public string PatMessage;
    }

    public class ParsedTopicReply
    {
        public int Floor;
        public string Author;
        public string Content;
        public int Thanks;
        public string CreatedAt;
    }

    public class ParsedTopic
    {
        public string TopicId;
        public string Title;
        public string Url;
        public string Node;
        public string NodeTitle;
        public string Author;
        public string Content;
        public List<string> Supplements = new List<string>();
        public string CreatedAt;
        public int ReplyCount;
        public List<ParsedTopicReply> Replies = new List<ParsedTopicReply>();
    }

    public class ParsedFavorite
    {
        public string TopicId;
        public string Title;
        public string Url;
        public string Node;
        public string NodeTitle;
        public string Author;
        public int ReplyCount;
        public string LastReplyTime;
    }

    public class ParsedUserReply
    {
        public string ExternalId;
        public string TopicId;
        public string TopicTitle;
        public string TopicUrl;
        public string TopicAuthor;
        public string Node;
        public string NodeTitle;
        public string ReplyContent;
        public string TimeText;
        public string OccurredAt;
        public string ReplyAnchor;
    }

    public class ParsedBalanceThank
    {
        public string ExternalId;
        public string OccurredAt;
        public string ThankedAuthor;
        public string TargetKind;
        public string TopicId;
        public string TopicTitle;
        public string TopicUrl;
        public string ReplyAnchor;
        public string Amount;
        public string RawDescription;
    }

    public class V2exCollectOutput
    {
        public List<Dictionary<string, object>> Items = new List<Dictionary<string, object>>();
        public int FavCount;
        public int ReplyCount;
        public int ThankCount;
        public string Username;
        public string Cursor;
    }

    public static class V2exScraper
    {
        public const string BaseUrl = "https://www.v2ex.com";
        public const string BrowserUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

        public static string BuildCookieHeader(string rawCookie)
        {
            if (string.IsNullOrWhiteSpace(rawCookie)) return "";
            string cleaned = rawCookie.Trim();
            cleaned = Regex.Replace(cleaned, "^cookie:\\s*", "", RegexOptions.IgnoreCase).Trim();
            if (string.IsNullOrEmpty(cleaned)) return "";

            if (!cleaned.Contains(";") && !Regex.IsMatch(cleaned, "^[A-Za-z0-9_-]+=(?!$|=)"))
            {
                return "A2=" + cleaned;
            }

            string[] parts = cleaned.Split(';');
            List<string> normalized = new List<string>();
            for (int i = 0; i < parts.Length; i++)
            {
                string p = parts[i].Trim();
                if (!string.IsNullOrEmpty(p)) normalized.Add(p);
            }
            return string.Join("; ", normalized.ToArray());
        }

        /// <summary>
        /// Extracts V2EX Cookie header from raw clipboard text (cURL command, HTTP headers, cookie pairs, or bare A2 token).
        /// </summary>
        public static string ExtractCookieFromClipboard(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return "";
            string text = raw.Trim();

            // cURL -H 'cookie: ...' or -H "Cookie: ..."
            Match hMatch = Regex.Match(text, "-H\\s+[\"']cookie:\\s*([^\"']+)[\"']", RegexOptions.IgnoreCase);
            if (hMatch.Success) return BuildCookieHeader(hMatch.Groups[1].Value);

            // cURL -b '...' or --cookie "..."
            Match bMatch = Regex.Match(text, "(?:-b|--cookie)\\s+[\"']([^\"']+)[\"']", RegexOptions.IgnoreCase);
            if (bMatch.Success) return BuildCookieHeader(bMatch.Groups[1].Value);

            // Multi-line HTTP request header: Cookie: ...
            Match lineMatch = Regex.Match(text, "^\\s*cookie:\\s*(.+)$", RegexOptions.IgnoreCase | RegexOptions.Multiline);
            if (lineMatch.Success) return BuildCookieHeader(lineMatch.Groups[1].Value);

            // Direct cookie string containing A2 / A2O / PB3_SESSION
            if (Regex.IsMatch(text, "(?:^|[;\\s])(?:A2|A2O|PB3_SESSION)=", RegexOptions.IgnoreCase))
            {
                string oneLine = Regex.Replace(text, "\\r?\\n", "; ");
                return BuildCookieHeader(oneLine);
            }

            // Bare single-line A2 token
            if (!text.Contains("\n") && text.Length >= 16)
            {
                return BuildCookieHeader(text);
            }
            return "";
        }

        public static bool IsCloudflareChallenge(int status, string html)
        {
            string lower = (html ?? "").ToLowerInvariant();
            if (lower.Contains("just a moment...") ||
                lower.Contains("cf-browser-verification") ||
                lower.Contains("__cf_chl_") ||
                lower.Contains("cf_chl_opt") ||
                lower.Contains("challenges.cloudflare.com") ||
                lower.Contains("attention required! | cloudflare") ||
                lower.Contains("enable javascript and cookies to continue"))
            {
                return true;
            }
            return (status == 403 || status == 503) && lower.Contains("cloudflare") && lower.Contains("ray id");
        }

        public static string CheckResponseError(int status, string html, string finalUrl)
        {
            if (IsCloudflareChallenge(status, html))
            {
                return string.Format("被 Cloudflare 人机验证拦截（HTTP {0}）", status);
            }
            bool redirectedSignin = !string.IsNullOrEmpty(finalUrl) && Regex.IsMatch(finalUrl, "/signin(?:[?#]|$)", RegexOptions.IgnoreCase);
            bool signinForm = Regex.IsMatch(html ?? "", "<form[^>]+action=[\"']/signin[\"']", RegexOptions.IgnoreCase)
                && !Regex.IsMatch(html ?? "", "href=[\"']/signout", RegexOptions.IgnoreCase);
            if (redirectedSignin || signinForm)
            {
                return "Web Cookie 已失效或未登录（页面跳转至登录页）";
            }
            if (status == 401 || status == 403)
            {
                return string.Format("认证被拒绝（HTTP {0}）", status);
            }
            if (status >= 400)
            {
                return string.Format("请求失败（HTTP {0}）", status);
            }
            return null;
        }

        private static string DecodeHtmlEntities(string input)
        {
            if (string.IsNullOrEmpty(input)) return "";
            string s = WebUtility.HtmlDecode(input);
            return s.Replace("&rsaquo;", "›").Replace("&lsaquo;", "‹").Replace("&middot;", "·");
        }

        private static string StripTags(string html)
        {
            if (string.IsNullOrEmpty(html)) return "";
            string noTags = Regex.Replace(html, "<[^>]+>", "");
            return Regex.Replace(DecodeHtmlEntities(noTags), "\\s+", " ").Trim();
        }

        public static string HtmlToPlainText(string html)
        {
            if (string.IsNullOrEmpty(html)) return "";
            string text = Regex.Replace(html, "<script\\b[^>]*>[\\s\\S]*?</script>", "", RegexOptions.IgnoreCase);
            text = Regex.Replace(text, "<style\\b[^>]*>[\\s\\S]*?</style>", "", RegexOptions.IgnoreCase);
            text = Regex.Replace(text, "<!--[\\s\\S]*?-->", "");

            text = Regex.Replace(text, "<a\\b[^>]*href=[\"']([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>", new MatchEvaluator(delegate(Match m)
            {
                string href = DecodeHtmlEntities(m.Groups[1].Value).Trim();
                string label = DecodeHtmlEntities(Regex.Replace(m.Groups[2].Value, "<[^>]+>", "")).Trim();
                if (Regex.IsMatch(href, "^https?://", RegexOptions.IgnoreCase))
                {
                    if (string.IsNullOrEmpty(label)) return href;
                    string nh = href.TrimEnd('/');
                    string nl = label.TrimEnd('/');
                    if (nl.Contains(nh) || nh.StartsWith(nl)) return label;
                    return label + " (" + href + ")";
                }
                return label;
            }), RegexOptions.IgnoreCase);

            text = Regex.Replace(text, "<br\\s*/?>", "\n", RegexOptions.IgnoreCase);
            text = Regex.Replace(text, "</(?:p|div|li|tr|h[1-6]|pre|blockquote)>", "\n", RegexOptions.IgnoreCase);
            text = Regex.Replace(text, "<li\\b[^>]*>", "- ", RegexOptions.IgnoreCase);
            text = Regex.Replace(text, "<[^>]+>", "");
            text = DecodeHtmlEntities(text).Replace("\r\n", "\n").Replace("\r", "\n").Replace('\u00a0', ' ');
            text = Regex.Replace(text, "[ \\t]+\\n", "\n");
            text = Regex.Replace(text, "\\n[ \\t]+", "\n");
            text = Regex.Replace(text, "\\n{3,}", "\n\n");
            return text.Trim();
        }

        private class DivBlock
        {
            public string Inner;
            public int StartIndex;
            public int EndIndex;
        }

        private static DivBlock ExtractDivBlock(string html, int openIndex)
        {
            int openEnd = html.IndexOf('>', openIndex);
            if (openEnd < 0) return null;
            string openTag = html.Substring(openIndex, openEnd - openIndex + 1);
            DivBlock b = new DivBlock();
            b.StartIndex = openIndex;
            if (Regex.IsMatch(openTag, "/>\\s*$"))
            {
                b.Inner = "";
                b.EndIndex = openEnd + 1;
                return b;
            }

            Regex tokRe = new Regex("</?div\\b[^>]*>", RegexOptions.IgnoreCase);
            int depth = 1;
            Match m = tokRe.Match(html, openEnd + 1);
            while (m.Success)
            {
                string tok = m.Value;
                if (tok.StartsWith("</"))
                {
                    depth--;
                    if (depth == 0)
                    {
                        b.Inner = html.Substring(openEnd + 1, m.Index - (openEnd + 1));
                        b.EndIndex = m.Index + m.Length;
                        return b;
                    }
                }
                else if (!Regex.IsMatch(tok, "/>\\s*$"))
                {
                    depth++;
                }
                m = m.NextMatch();
            }

            b.Inner = html.Substring(openEnd + 1);
            b.EndIndex = html.Length;
            return b;
        }

        private static List<DivBlock> FindDivBlocks(string html, string openTagPattern)
        {
            List<DivBlock> list = new List<DivBlock>();
            if (string.IsNullOrEmpty(html)) return list;
            Regex re = new Regex(openTagPattern, RegexOptions.IgnoreCase);
            int pos = 0;
            while (pos < html.Length)
            {
                Match m = re.Match(html, pos);
                if (!m.Success) break;
                DivBlock b = ExtractDivBlock(html, m.Index);
                if (b == null) break;
                list.Add(b);
                pos = b.EndIndex > m.Index ? b.EndIndex : m.Index + m.Length;
            }
            return list;
        }

        private static string NormalizeTimePart(string rawTime)
        {
            if (string.IsNullOrWhiteSpace(rawTime)) return "12:00:00";
            string[] parts = rawTime.Trim().Split(':');
            int h = 0, m = 0, s = 0;
            if (parts.Length > 0) int.TryParse(parts[0], out h);
            if (parts.Length > 1) int.TryParse(parts[1], out m);
            if (parts.Length > 2) int.TryParse(parts[2], out s);
            return string.Format("{0:D2}:{1:D2}:{2:D2}", h, m, s);
        }

        public static string ParseBalanceTimestamp(string raw)
        {
            string trimmed = Regex.Replace((raw ?? "").Trim(), "\\s+", " ");
            if (string.IsNullOrEmpty(trimmed)) return DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");

            Match m = Regex.Match(trimmed, "^(\\d{4}-\\d{2}-\\d{2})[ T](\\d{2}:\\d{2}:\\d{2})(?:\\s*(Z|[+-]\\d{2}:?\\d{2}))?$", RegexOptions.IgnoreCase);
            if (m.Success)
            {
                string tz = m.Groups[3].Success ? m.Groups[3].Value : "+08:00";
                if (Regex.IsMatch(tz, "^[+-]\\d{4}$")) tz = tz.Substring(0, 3) + ":" + tz.Substring(3);
                string isoCandidate = m.Groups[1].Value + "T" + m.Groups[2].Value + tz;
                DateTimeOffset dto;
                if (DateTimeOffset.TryParse(isoCandidate, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out dto))
                {
                    return dto.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
                }
            }

            DateTimeOffset fallback;
            if (DateTimeOffset.TryParse(trimmed, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out fallback))
            {
                return fallback.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
            }
            return DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
        }

        private static string ParseRelativeOrAbsoluteTime(string text)
        {
            string trimmed = (text ?? "").Trim();
            if (string.IsNullOrEmpty(trimmed)) return DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
            if (Regex.IsMatch(trimmed, "\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}:\\d{2}"))
            {
                return ParseBalanceTimestamp(trimmed);
            }

            Match isoDate = Regex.Match(trimmed, "^(\\d{4}-\\d{2}-\\d{2})(?:\\s+(\\d{1,2}:\\d{2}(?::\\d{2})?))?$");
            if (isoDate.Success)
            {
                return ParseBalanceTimestamp(isoDate.Groups[1].Value + " " + NormalizeTimePart(isoDate.Groups[2].Value) + " +08:00");
            }

            Match slashDate = Regex.Match(trimmed, "(\\d{4})/(\\d{1,2})/(\\d{1,2})(?:\\s+(\\d{1,2}:\\d{2}(?::\\d{2})?))?");
            if (slashDate.Success)
            {
                int y, mo, d;
                if (int.TryParse(slashDate.Groups[1].Value, out y) &&
                    int.TryParse(slashDate.Groups[2].Value, out mo) &&
                    int.TryParse(slashDate.Groups[3].Value, out d))
                {
                    return ParseBalanceTimestamp(string.Format("{0:D4}-{1:D2}-{2:D2} {3} +08:00", y, mo, d, NormalizeTimePart(slashDate.Groups[4].Value)));
                }
            }

            // Chinese dates: "11 月 15 日", "2025 年 10 月 29 日" (noon +08:00 keeps calendar day identical in UTC & CST)
            Match cnDate = Regex.Match(trimmed, "(?:(\\d{4})\\s*年\\s*)?(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*日(?:\\s+(\\d{1,2}:\\d{2}(?::\\d{2})?))?");
            if (cnDate.Success)
            {
                int mo, d;
                if (int.TryParse(cnDate.Groups[2].Value, out mo) && int.TryParse(cnDate.Groups[3].Value, out d) && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)
                {
                    DateTime utcNow = DateTime.UtcNow;
                    DateTime cnNow = utcNow.AddHours(8);
                    bool hasYear = cnDate.Groups[1].Success;
                    int y = hasYear ? int.Parse(cnDate.Groups[1].Value) : cnNow.Year;
                    string time = NormalizeTimePart(cnDate.Groups[4].Value);
                    DateTimeOffset dto;
                    string candidate = string.Format("{0:D4}-{1:D2}-{2:D2}T{3}+08:00", y, mo, d, time);
                    if (DateTimeOffset.TryParse(candidate, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out dto))
                    {
                        if (!hasYear && dto.UtcDateTime > utcNow.AddDays(1))
                        {
                            candidate = string.Format("{0:D4}-{1:D2}-{2:D2}T{3}+08:00", y - 1, mo, d, time);
                            DateTimeOffset.TryParse(candidate, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out dto);
                        }
                        return dto.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
                    }
                }
            }

            if (Regex.IsMatch(trimmed, "刚刚|just now", RegexOptions.IgnoreCase))
            {
                return DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
            }

            double secs = 0;
            bool matched = false;
            Match md = Regex.Match(trimmed, "(\\d+)\\s*(?:天|days?)", RegexOptions.IgnoreCase);
            if (md.Success) { secs += double.Parse(md.Groups[1].Value) * 86400; matched = true; }
            Match mh = Regex.Match(trimmed, "(\\d+)\\s*(?:小时|hrs?|hours?)", RegexOptions.IgnoreCase);
            if (mh.Success) { secs += double.Parse(mh.Groups[1].Value) * 3600; matched = true; }
            Match mm = Regex.Match(trimmed, "(\\d+)\\s*(?:分钟|mins?|minutes?)", RegexOptions.IgnoreCase);
            if (mm.Success) { secs += double.Parse(mm.Groups[1].Value) * 60; matched = true; }
            Match ms = Regex.Match(trimmed, "(\\d+)\\s*(?:秒|secs?|seconds?)", RegexOptions.IgnoreCase);
            if (ms.Success) { secs += double.Parse(ms.Groups[1].Value); matched = true; }
            if (matched) return DateTime.UtcNow.AddSeconds(-secs).ToString("yyyy-MM-ddTHH:mm:ss.fffZ");

            return ParseBalanceTimestamp(trimmed);
        }

        private static string EpochToIso(object rawEpoch)
        {
            if (rawEpoch == null) return null;
            double secs;
            if (!double.TryParse(Convert.ToString(rawEpoch, CultureInfo.InvariantCulture), out secs) || secs <= 0) return null;
            DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            return epoch.AddSeconds(secs).ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
        }

        private static string BuildReplyExternalId(string topicId, string replyAnchor, string content)
        {
            if (!string.IsNullOrWhiteSpace(replyAnchor))
            {
                return topicId + ":" + replyAnchor.Trim();
            }
            string trimmedContent = (content ?? "").Trim();
            if (trimmedContent.Length > 80) trimmedContent = trimmedContent.Substring(0, 80);
            string raw = topicId + "||" + trimmedContent;
            using (SHA1 sha1 = SHA1.Create())
            {
                byte[] hash = sha1.ComputeHash(Encoding.UTF8.GetBytes(raw));
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < 6; i++) sb.Append(hash[i].ToString("x2"));
                return topicId + ":" + sb.ToString();
            }
        }

        public static string ExtractUsernameFromHtml(string html)
        {
            string[] patterns = new string[]
            {
                "<a\\s+[^>]*href=[\"']/member/([A-Za-z0-9_-]{1,40})[\"'][^>]*class=[\"'][^\"']*\\btop\\b[^\"']*[\"'][^>]*>\\s*\\1\\s*</a>",
                "<a\\s+[^>]*class=[\"'][^\"']*\\btop\\b[^\"']*[\"'][^>]*href=[\"']/member/([A-Za-z0-9_-]{1,40})[\"'][^>]*>\\s*\\1\\s*</a>",
                "<span\\s+class=[\"']bigger[\"']>\\s*<a\\s+href=[\"']/member/([A-Za-z0-9_-]{1,40})[\"'][^>]*>\\s*\\1\\s*</a>\\s*</span>",
                "<a\\s+href=[\"']/member/([A-Za-z0-9_-]{1,40})/replies[\"']"
            };
            HashSet<string> reserved = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                "signin", "signout", "signup", "settings", "about", "faq", "mission", "balance", "notifications", "topics"
            };
            for (int i = 0; i < patterns.Length; i++)
            {
                Match m = Regex.Match(html ?? "", patterns[i], RegexOptions.IgnoreCase);
                if (m.Success && !reserved.Contains(m.Groups[1].Value)) return m.Groups[1].Value;
            }
            return null;
        }

        public static async Task<V2exAuthStatus> CheckAuthStatusAsync(EdgeConfig cfg, Action<string, string> log)
        {
            V2exAuthStatus status = new V2exAuthStatus();
            string cookieHeader = BuildCookieHeader(cfg.V2exCookie);
            string pat = (cfg.V2exPat ?? "").Trim();

            using (ProxyRuntime proxy = ProxyRuntime.Create(cfg, log))
            using (HttpClient client = proxy.CreateHttpClient(15))
            {
                if (!string.IsNullOrEmpty(cookieHeader))
                {
                    status.CookieChecked = true;
                    try
                    {
                        string html = await FetchHtmlAsync(client, BaseUrl + "/my/topics?p=1", cookieHeader, BaseUrl + "/");
                        status.CookieOk = true;
                        status.CookieUsername = ExtractUsernameFromHtml(html) ?? cfg.V2exUsername;
                        status.CookieMessage = !string.IsNullOrEmpty(status.CookieUsername)
                            ? ("已登录 @" + status.CookieUsername)
                            : "会话有效";
                    }
                    catch (Exception ex)
                    {
                        status.CookieOk = false;
                        status.CookieCloudflare = ex.Message.Contains("Cloudflare");
                        status.CookieMessage = ex.Message;
                    }
                }
                else
                {
                    status.CookieMessage = "未配置 Cookie";
                }

                if (!string.IsNullOrEmpty(pat))
                {
                    status.PatChecked = true;
                    try
                    {
                        HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, BaseUrl + "/api/v2/member");
                        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", pat);
                        req.Headers.TryAddWithoutValidation("User-Agent", "RecallEdge-Desktop/1.0");
                        using (HttpResponseMessage res = await client.SendAsync(req))
                        {
                            string json = await res.Content.ReadAsStringAsync();
                            if (!res.IsSuccessStatusCode)
                            {
                                status.PatOk = false;
                                status.PatMessage = string.Format("无效或限流（HTTP {0}）", (int)res.StatusCode);
                            }
                            else
                            {
                                JavaScriptSerializer ser = new JavaScriptSerializer();
                                Dictionary<string, object> root = ser.Deserialize<Dictionary<string, object>>(json);
                                Dictionary<string, object> result = root != null && root.ContainsKey("result") ? root["result"] as Dictionary<string, object> : null;
                                string u = result != null && result.ContainsKey("username") ? Convert.ToString(result["username"]) : "";
                                if (!string.IsNullOrEmpty(u))
                                {
                                    status.PatOk = true;
                                    status.PatUsername = u;
                                    status.PatMessage = "有效 @" + u;
                                }
                                else
                                {
                                    status.PatOk = false;
                                    status.PatMessage = "响应未包含用户信息";
                                }
                            }
                        }
                    }
                    catch (Exception ex)
                    {
                        status.PatOk = false;
                        status.PatMessage = ex.Message;
                    }
                }
                else
                {
                    status.PatMessage = "未配置 PAT";
                }
            }

            return status;
        }

        public static async Task<V2exSigninSession> FetchSigninSessionAsync(EdgeConfig cfg, Action<string, string> log)
        {
            CookieContainer cookies = new CookieContainer();
            using (ProxyRuntime proxy = ProxyRuntime.Create(cfg, log))
            using (HttpClient client = proxy.CreateHttpClient(20, cookies))
            {
                HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, BaseUrl + "/signin");
                req.Headers.TryAddWithoutValidation("User-Agent", BrowserUserAgent);
                req.Headers.TryAddWithoutValidation("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
                using (HttpResponseMessage res = await client.SendAsync(req))
                {
                    string html = await res.Content.ReadAsStringAsync();
                    if (IsCloudflareChallenge((int)res.StatusCode, html))
                    {
                        throw new Exception("V2EX 登录页被 Cloudflare 拦截，请改用「浏览器快捷导入」或检查代理节点。");
                    }
                    if (!res.IsSuccessStatusCode)
                    {
                        throw new Exception(string.Format("获取登录页失败（HTTP {0}）", (int)res.StatusCode));
                    }

                    Match onceMatch = Regex.Match(html, "name=[\"']once[\"']\\s+value=[\"'](\\d+)[\"']", RegexOptions.IgnoreCase);
                    if (!onceMatch.Success) throw new Exception("未能解析登录页 once 令牌");

                    string userField = "";
                    string passField = "";
                    string captchaField = "";
                    foreach (Match input in Regex.Matches(html, "<input\\b[^>]*>", RegexOptions.IgnoreCase))
                    {
                        string tag = input.Value;
                        Match nm = Regex.Match(tag, "name=[\"']([^\"']+)[\"']", RegexOptions.IgnoreCase);
                        if (!nm.Success) continue;
                        string name = nm.Groups[1].Value;
                        if (name == "once" || name == "next") continue;
                        Match tm = Regex.Match(tag, "type=[\"']([^\"']+)[\"']", RegexOptions.IgnoreCase);
                        string type = tm.Success ? tm.Groups[1].Value.ToLowerInvariant() : "text";
                        Match pm = Regex.Match(tag, "placeholder=[\"']([^\"']+)[\"']", RegexOptions.IgnoreCase);
                        string placeholder = pm.Success ? pm.Groups[1].Value : "";

                        if (type == "password" && string.IsNullOrEmpty(passField)) passField = name;
                        else if (Regex.IsMatch(placeholder, "验证码|captcha|code", RegexOptions.IgnoreCase) && string.IsNullOrEmpty(captchaField)) captchaField = name;
                        else if (type == "text" && Regex.IsMatch(name, "^[a-f0-9]{32,64}$", RegexOptions.IgnoreCase))
                        {
                            if (string.IsNullOrEmpty(userField)) userField = name;
                            else if (string.IsNullOrEmpty(captchaField)) captchaField = name;
                        }
                    }

                    Match imgMatch = Regex.Match(html, "src=[\"'](/_captcha\\?once=\\d+[^\"']*)[\"']", RegexOptions.IgnoreCase);
                    string captchaUrl = imgMatch.Success ? (BaseUrl + imgMatch.Groups[1].Value) : (BaseUrl + "/_captcha?once=" + onceMatch.Groups[1].Value);
                    byte[] captchaBytes = null;
                    try
                    {
                        HttpRequestMessage imgReq = new HttpRequestMessage(HttpMethod.Get, captchaUrl);
                        imgReq.Headers.TryAddWithoutValidation("User-Agent", BrowserUserAgent);
                        imgReq.Headers.TryAddWithoutValidation("Referer", BaseUrl + "/signin");
                        using (HttpResponseMessage imgRes = await client.SendAsync(imgReq))
                        {
                            if (imgRes.IsSuccessStatusCode) captchaBytes = await imgRes.Content.ReadAsByteArrayAsync();
                        }
                    }
                    catch { }

                    V2exSigninSession sess = new V2exSigninSession();
                    sess.Once = onceMatch.Groups[1].Value;
                    sess.UsernameField = userField;
                    sess.PasswordField = passField;
                    sess.CaptchaField = captchaField;
                    sess.CaptchaUrl = captchaUrl;
                    sess.CaptchaBytes = captchaBytes;
                    sess.Cookies = cookies;
                    return sess;
                }
            }
        }

        private static string SerializeCookies(CookieContainer container)
        {
            CookieCollection coll = container.GetCookies(new Uri(BaseUrl));
            List<string> pairs = new List<string>();
            for (int i = 0; i < coll.Count; i++)
            {
                pairs.Add(coll[i].Name + "=" + coll[i].Value);
            }
            return string.Join("; ", pairs.ToArray());
        }

        public static async Task<Dictionary<string, object>> SubmitSigninAsync(
            EdgeConfig cfg,
            V2exSigninSession sess,
            string username,
            string password,
            string captcha,
            Action<string, string> log)
        {
            Dictionary<string, object> outcome = new Dictionary<string, object>();
            outcome["ok"] = false;
            outcome["needs2fa"] = false;

            using (ProxyRuntime proxy = ProxyRuntime.Create(cfg, log))
            using (HttpClient client = proxy.CreateHttpClient(25, sess.Cookies))
            {
                List<KeyValuePair<string, string>> form = new List<KeyValuePair<string, string>>();
                form.Add(new KeyValuePair<string, string>(sess.UsernameField, username));
                form.Add(new KeyValuePair<string, string>(sess.PasswordField, password));
                if (!string.IsNullOrEmpty(sess.CaptchaField))
                {
                    form.Add(new KeyValuePair<string, string>(sess.CaptchaField, captcha));
                }
                form.Add(new KeyValuePair<string, string>("once", sess.Once));
                form.Add(new KeyValuePair<string, string>("next", "/"));

                HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Post, BaseUrl + "/signin");
                req.Headers.TryAddWithoutValidation("User-Agent", BrowserUserAgent);
                req.Headers.TryAddWithoutValidation("Origin", BaseUrl);
                req.Headers.TryAddWithoutValidation("Referer", BaseUrl + "/signin");
                req.Content = new FormUrlEncodedContent(form);

                using (HttpResponseMessage res = await client.SendAsync(req))
                {
                    string html = await res.Content.ReadAsStringAsync();
                    string finalUrl = res.RequestMessage != null && res.RequestMessage.RequestUri != null
                        ? res.RequestMessage.RequestUri.ToString()
                        : "";

                    if (IsCloudflareChallenge((int)res.StatusCode, html))
                    {
                        outcome["error"] = "登录提交被 Cloudflare 拦截，请改用浏览器快捷导入。";
                        return outcome;
                    }

                    if (finalUrl.Contains("/2fa") || Regex.IsMatch(html, "action=[\"']/2fa[\"']", RegexOptions.IgnoreCase))
                    {
                        Match once2fa = Regex.Match(html, "name=[\"']once[\"']\\s+value=[\"'](\\d+)[\"']", RegexOptions.IgnoreCase);
                        if (once2fa.Success) sess.Once = once2fa.Groups[1].Value;
                        outcome["needs2fa"] = true;
                        outcome["message"] = "已通过密码验证，请输入 6 位两步验证码（2FA）";
                        return outcome;
                    }

                    string cookieStr = SerializeCookies(sess.Cookies);
                    bool hasSession = Regex.IsMatch(cookieStr, "(?:^|;\\s*)(?:A2|A2O|PB3_SESSION)=[^;\\s]+", RegexOptions.IgnoreCase);
                    if (hasSession && !finalUrl.Contains("/signin"))
                    {
                        outcome["ok"] = true;
                        outcome["cookie"] = cookieStr;
                        outcome["username"] = ExtractUsernameFromHtml(html) ?? username;
                        return outcome;
                    }

                    Match prob = Regex.Match(html, "<div\\s+class=[\"']problem[\"'][^>]*>([\\s\\S]*?)</div>", RegexOptions.IgnoreCase);
                    outcome["error"] = prob.Success ? StripTags(prob.Groups[1].Value) : "登录失败，请检查账号、密码或验证码是否正确。";
                    return outcome;
                }
            }
        }

        public static async Task<Dictionary<string, object>> Submit2faAsync(
            EdgeConfig cfg,
            V2exSigninSession sess,
            string code,
            Action<string, string> log)
        {
            Dictionary<string, object> outcome = new Dictionary<string, object>();
            outcome["ok"] = false;

            using (ProxyRuntime proxy = ProxyRuntime.Create(cfg, log))
            using (HttpClient client = proxy.CreateHttpClient(25, sess.Cookies))
            {
                List<KeyValuePair<string, string>> form = new List<KeyValuePair<string, string>>();
                form.Add(new KeyValuePair<string, string>("code", code.Trim()));
                form.Add(new KeyValuePair<string, string>("once", sess.Once));

                HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Post, BaseUrl + "/2fa");
                req.Headers.TryAddWithoutValidation("User-Agent", BrowserUserAgent);
                req.Headers.TryAddWithoutValidation("Origin", BaseUrl);
                req.Headers.TryAddWithoutValidation("Referer", BaseUrl + "/2fa");
                req.Content = new FormUrlEncodedContent(form);

                using (HttpResponseMessage res = await client.SendAsync(req))
                {
                    string html = await res.Content.ReadAsStringAsync();
                    string finalUrl = res.RequestMessage != null && res.RequestMessage.RequestUri != null
                        ? res.RequestMessage.RequestUri.ToString()
                        : "";
                    string cookieStr = SerializeCookies(sess.Cookies);
                    bool hasSession = Regex.IsMatch(cookieStr, "(?:^|;\\s*)(?:A2|A2O|PB3_SESSION)=[^;\\s]+", RegexOptions.IgnoreCase);
                    if (hasSession && !finalUrl.Contains("/2fa") && !finalUrl.Contains("/signin"))
                    {
                        outcome["ok"] = true;
                        outcome["cookie"] = cookieStr;
                        outcome["username"] = ExtractUsernameFromHtml(html) ?? "";
                        return outcome;
                    }
                    Match prob = Regex.Match(html, "<div\\s+class=[\"']problem[\"'][^>]*>([\\s\\S]*?)</div>", RegexOptions.IgnoreCase);
                    outcome["error"] = prob.Success ? StripTags(prob.Groups[1].Value) : "两步验证码错误或已过期。";
                    return outcome;
                }
            }
        }

        private static bool HasNextPage(string html, int currentPage)
        {
            int maxPage = 1;
            foreach (Match m in Regex.Matches(html ?? "", "class=[\"']page_(?:normal|current)[\"'][^>]*>(\\d+)<", RegexOptions.IgnoreCase))
            {
                int n;
                if (int.TryParse(m.Groups[1].Value, out n) && n > maxPage) maxPage = n;
            }
            foreach (Match m in Regex.Matches(html ?? "", "[?&]p=(\\d+)", RegexOptions.IgnoreCase))
            {
                int n;
                if (int.TryParse(m.Groups[1].Value, out n) && n > maxPage) maxPage = n;
            }
            return currentPage < maxPage;
        }

        private static List<ParsedFavorite> ParseFavorites(string html)
        {
            List<ParsedFavorite> list = new List<ParsedFavorite>();
            HashSet<string> seen = new HashSet<string>();
            List<DivBlock> blocks = FindDivBlocks(html, "<div\\b[^>]*class=[\"'][^\"']*\\bcell\\b[^\"']*\\bitem\\b[^\"']*[\"'][^>]*>");
            for (int i = 0; i < blocks.Count; i++)
            {
                string inner = blocks[i].Inner;
                Match tm = Regex.Match(inner, "<span\\s+class=[\"']item_title[\"'][^>]*>\\s*<a\\s+[^>]*href=[\"']/t/(\\d+)(?:#[^\"']*)?[\"'][^>]*>([\\s\\S]*?)</a>", RegexOptions.IgnoreCase);
                if (!tm.Success) continue;
                string tid = tm.Groups[1].Value;
                if (seen.Contains(tid)) continue;
                seen.Add(tid);

                Match nm = Regex.Match(inner, "<a\\s+[^>]*class=[\"']node[\"'][^>]*href=[\"']/go/([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>", RegexOptions.IgnoreCase);
                Match am = Regex.Match(inner, "<strong>\\s*<a\\s+[^>]*href=[\"']/member/([A-Za-z0-9_-]+)[\"'][^>]*>", RegexOptions.IgnoreCase);
                Match rm = Regex.Match(inner, "<a\\s+[^>]*class=[\"']count_(?:livid|orange)[\"'][^>]*>\\s*(\\d+)\\s*</a>", RegexOptions.IgnoreCase);
                Match dm = Regex.Match(inner, "<span\\s+[^>]*title=[\"'](\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}:\\d{2}[^\"']*)[\"'][^>]*>", RegexOptions.IgnoreCase);

                ParsedFavorite f = new ParsedFavorite();
                f.TopicId = tid;
                f.Title = StripTags(tm.Groups[2].Value);
                f.Url = BaseUrl + "/t/" + tid;
                f.Node = nm.Success ? nm.Groups[1].Value : null;
                f.NodeTitle = nm.Success ? StripTags(nm.Groups[2].Value) : null;
                f.Author = am.Success ? am.Groups[1].Value : null;
                int rc = 0;
                if (rm.Success) int.TryParse(rm.Groups[1].Value, out rc);
                f.ReplyCount = rc;
                f.LastReplyTime = dm.Success ? ParseBalanceTimestamp(dm.Groups[1].Value) : null;
                list.Add(f);
            }
            return list;
        }

        private static List<ParsedUserReply> ParseUserReplies(string html)
        {
            List<ParsedUserReply> list = new List<ParsedUserReply>();
            List<DivBlock> docks = FindDivBlocks(html, "<div\\b[^>]*class=[\"'][^\"']*\\bdock_area\\b[^\"']*[\"'][^>]*>");
            for (int i = 0; i < docks.Count; i++)
            {
                DivBlock dock = docks[i];
                int nextStart = (i + 1 < docks.Count) ? docks[i + 1].StartIndex : html.Length;
                string after = html.Substring(dock.EndIndex, nextStart - dock.EndIndex);

                Match tm = Regex.Match(dock.Inner, "<a\\s+[^>]*href=[\"']/t/(\\d+)(?:#(reply\\d+))?[\"'][^>]*>([\\s\\S]*?)</a>", RegexOptions.IgnoreCase);
                if (!tm.Success) continue;

                Match am = Regex.Match(dock.Inner, "(?:回复了|replied to)\\s*<a\\s+[^>]*href=[\"']/member/([A-Za-z0-9_-]+)[\"']", RegexOptions.IgnoreCase);
                Match nm = Regex.Match(dock.Inner, "<a\\s+[^>]*href=[\"']/go/([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>", RegexOptions.IgnoreCase);
                Match exactTime = Regex.Match(dock.Inner, "<span\\s+[^>]*title=[\"'](\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}:\\d{2}[^\"']*)[\"'][^>]*>", RegexOptions.IgnoreCase);
                Match fadeTime = Regex.Match(dock.Inner, "<span\\s+class=[\"']fade[\"'][^>]*>([\\s\\S]*?)</span>", RegexOptions.IgnoreCase);
                string timeText = exactTime.Success ? exactTime.Groups[1].Value.Trim() : (fadeTime.Success ? StripTags(fadeTime.Groups[1].Value) : "");

                List<DivBlock> replyDivs = FindDivBlocks(after, "<div\\b[^>]*class=[\"'][^\"']*\\breply_content\\b[^\"']*[\"'][^>]*>");
                if (replyDivs.Count == 0) continue;
                string content = HtmlToPlainText(replyDivs[0].Inner);
                if (string.IsNullOrEmpty(content)) continue;

                ParsedUserReply r = new ParsedUserReply();
                r.TopicId = tm.Groups[1].Value;
                r.ReplyAnchor = tm.Groups[2].Success ? tm.Groups[2].Value : null;
                r.TopicTitle = StripTags(tm.Groups[3].Value);
                if (string.IsNullOrEmpty(r.TopicTitle)) r.TopicTitle = "主题 #" + r.TopicId;
                r.TopicUrl = BaseUrl + "/t/" + r.TopicId;
                r.TopicAuthor = am.Success ? am.Groups[1].Value : null;
                r.Node = nm.Success ? nm.Groups[1].Value : null;
                r.NodeTitle = nm.Success ? StripTags(nm.Groups[2].Value) : null;
                r.ReplyContent = content;
                r.TimeText = timeText;
                r.OccurredAt = ParseRelativeOrAbsoluteTime(timeText);
                r.ExternalId = BuildReplyExternalId(r.TopicId, r.ReplyAnchor, content);
                list.Add(r);
            }
            return list;
        }

        private static List<ParsedBalanceThank> ParseBalanceThanks(string html)
        {
            List<ParsedBalanceThank> list = new List<ParsedBalanceThank>();
            foreach (Match row in Regex.Matches(html ?? "", "<tr\\b[^>]*>([\\s\\S]*?)</tr>", RegexOptions.IgnoreCase))
            {
                MatchCollection cells = Regex.Matches(row.Groups[1].Value, "<td\\b[^>]*>([\\s\\S]*?)</td>", RegexOptions.IgnoreCase);
                if (cells.Count < 5) continue;

                string typeText = StripTags(cells[1].Groups[1].Value);
                if (!Regex.IsMatch(typeText, "发送谢意|thanks\\s*sent", RegexOptions.IgnoreCase)) continue;

                string rawTime = StripTags(cells[0].Groups[1].Value);
                string occurredAt = ParseBalanceTimestamp(rawTime);
                string amount = StripTags(cells[2].Groups[1].Value);
                string descHtml = cells[4].Groups[1].Value;
                string rawDesc = StripTags(descHtml);

                Match memberMatch = Regex.Match(descHtml, "<a\\s+[^>]*href=[\"']/member/([A-Za-z0-9_-]+)[\"'][^>]*>", RegexOptions.IgnoreCase);
                Match topicMatch = Regex.Match(descHtml, "<a\\s+[^>]*href=[\"']/t/(\\d+)(?:#(reply\\d+))?[\"'][^>]*>([\\s\\S]*?)</a>", RegexOptions.IgnoreCase);
                if (!topicMatch.Success) continue;

                string author = memberMatch.Success ? memberMatch.Groups[1].Value : "";
                if (string.IsNullOrEmpty(author))
                {
                    Match fb = Regex.Match(rawDesc, "(?:感谢|Thanked)\\s+@?([A-Za-z0-9_-]+)", RegexOptions.IgnoreCase);
                    if (fb.Success) author = fb.Groups[1].Value;
                }
                if (string.IsNullOrEmpty(author)) continue;

                string targetKind;
                if (Regex.IsMatch(rawDesc, "的回复|'s\\s+reply|\\breply\\b", RegexOptions.IgnoreCase)) targetKind = "reply";
                else if (Regex.IsMatch(rawDesc, "的主题|'s\\s+topic|\\btopic\\b", RegexOptions.IgnoreCase)) targetKind = "topic";
                else targetKind = topicMatch.Groups[2].Success ? "reply" : "topic";

                ParsedBalanceThank t = new ParsedBalanceThank();
                t.TopicId = topicMatch.Groups[1].Value;
                t.ReplyAnchor = topicMatch.Groups[2].Success ? topicMatch.Groups[2].Value : null;
                t.TopicTitle = StripTags(topicMatch.Groups[3].Value);
                if (string.IsNullOrEmpty(t.TopicTitle)) t.TopicTitle = "主题 #" + t.TopicId;
                t.TopicUrl = BaseUrl + "/t/" + t.TopicId;
                t.ThankedAuthor = author;
                t.TargetKind = targetKind;
                t.Amount = amount;
                t.RawDescription = rawDesc;
                t.OccurredAt = occurredAt;
                t.ExternalId = t.TopicId + ":" + occurredAt + ":" + author;
                list.Add(t);
            }
            return list;
        }

        private static ParsedTopic ParseTopicHtml(string html, string topicId)
        {
            ParsedTopic topic = new ParsedTopic();
            topic.TopicId = topicId;
            topic.Url = BaseUrl + "/t/" + topicId;

            Match h1 = Regex.Match(html ?? "", "<h1\\b[^>]*>([\\s\\S]*?)</h1>", RegexOptions.IgnoreCase);
            topic.Title = h1.Success ? StripTags(h1.Groups[1].Value) : ("主题 #" + topicId);

            List<DivBlock> headers = FindDivBlocks(html, "<div\\b[^>]*class=[\"'][^\"']*\\bheader\\b[^\"']*[\"'][^>]*>");
            string headerHtml = headers.Count > 0 ? headers[0].Inner : (html.Length > 4000 ? html.Substring(0, 4000) : html);
            Match nm = Regex.Match(headerHtml, "<a\\s+[^>]*href=[\"']/go/([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>", RegexOptions.IgnoreCase);
            Match am = Regex.Match(headerHtml, "<a\\s+[^>]*href=[\"']/member/([A-Za-z0-9_-]+)[\"'][^>]*>", RegexOptions.IgnoreCase);
            Match cm = Regex.Match(headerHtml, "title=[\"'](\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}:\\d{2}[^\"']*)[\"']", RegexOptions.IgnoreCase);
            topic.Node = nm.Success ? nm.Groups[1].Value : null;
            topic.NodeTitle = nm.Success ? StripTags(nm.Groups[2].Value) : null;
            topic.Author = am.Success ? am.Groups[1].Value : null;
            topic.CreatedAt = cm.Success ? ParseBalanceTimestamp(cm.Groups[1].Value) : null;

            List<DivBlock> subtles = FindDivBlocks(html, "<div\\b[^>]*class=[\"'][^\"']*\\bsubtle\\b[^\"']*[\"'][^>]*>");
            List<DivBlock> contents = FindDivBlocks(html, "<div\\b[^>]*class=[\"'][^\"']*\\btopic_content\\b[^\"']*[\"'][^>]*>");
            for (int i = 0; i < contents.Count; i++)
            {
                bool inSubtle = false;
                for (int j = 0; j < subtles.Count; j++)
                {
                    if (contents[i].StartIndex >= subtles[j].StartIndex && contents[i].StartIndex < subtles[j].EndIndex)
                    {
                        inSubtle = true;
                        break;
                    }
                }
                if (!inSubtle)
                {
                    topic.Content = HtmlToPlainText(contents[i].Inner);
                    break;
                }
            }

            for (int i = 0; i < subtles.Count; i++)
            {
                List<DivBlock> sc = FindDivBlocks(subtles[i].Inner, "<div\\b[^>]*class=[\"'][^\"']*\\btopic_content\\b[^\"']*[\"'][^>]*>");
                string subText = sc.Count > 0 ? HtmlToPlainText(sc[0].Inner) : HtmlToPlainText(subtles[i].Inner);
                if (!string.IsNullOrEmpty(subText)) topic.Supplements.Add(subText);
            }

            List<DivBlock> replyBlocks = FindDivBlocks(html, "<div\\b[^>]*\\bid=[\"']r_(\\d+)[\"'][^>]*>");
            for (int i = 0; i < replyBlocks.Count; i++)
            {
                string inner = replyBlocks[i].Inner;
                Match ra = Regex.Match(inner, "<strong>\\s*<a\\s+[^>]*href=[\"']/member/([A-Za-z0-9_-]+)[\"'][^>]*>", RegexOptions.IgnoreCase);
                List<DivBlock> rc = FindDivBlocks(inner, "<div\\b[^>]*class=[\"'][^\"']*\\breply_content\\b[^\"']*[\"'][^>]*>");
                if (rc.Count == 0) continue;
                string rContent = HtmlToPlainText(rc[0].Inner);
                if (string.IsNullOrEmpty(rContent)) continue;

                Match fm = Regex.Match(inner, "<span\\s+class=[\"']no[\"'][^>]*>\\s*(\\d+)\\s*</span>", RegexOptions.IgnoreCase);
                int floor = i + 1;
                if (fm.Success) int.TryParse(fm.Groups[1].Value, out floor);

                int thanks = 0;
                Match thm = Regex.Match(inner, "<span\\s+class=[\"']small\\s+fade[\"'][^>]*>([\\s\\S]*?)</span>", RegexOptions.IgnoreCase);
                if (thm.Success)
                {
                    Match tn = Regex.Match(StripTags(thm.Groups[1].Value), "(\\d+)");
                    if (tn.Success) int.TryParse(tn.Groups[1].Value, out thanks);
                }

                Match rtExact = Regex.Match(inner, "<span\\s+[^>]*class=[\"']ago[\"'][^>]*title=[\"']([^\"']+)[\"']", RegexOptions.IgnoreCase);
                if (!rtExact.Success)
                {
                    rtExact = Regex.Match(inner, "<span\\s+[^>]*title=[\"'](\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}:\\d{2}[^\"']*)[\"'][^>]*class=[\"']ago[\"']", RegexOptions.IgnoreCase);
                }
                Match rtAgo = Regex.Match(inner, "<span\\s+class=[\"']ago[\"'][^>]*>([\\s\\S]*?)</span>", RegexOptions.IgnoreCase);
                string rTimeText = rtExact.Success ? rtExact.Groups[1].Value.Trim() : (rtAgo.Success ? StripTags(rtAgo.Groups[1].Value) : "");

                ParsedTopicReply pr = new ParsedTopicReply();
                pr.Floor = floor;
                pr.Author = ra.Success ? ra.Groups[1].Value : "unknown";
                pr.Content = rContent;
                pr.Thanks = thanks;
                pr.CreatedAt = !string.IsNullOrEmpty(rTimeText) ? ParseRelativeOrAbsoluteTime(rTimeText) : null;
                topic.Replies.Add(pr);
            }

            topic.ReplyCount = topic.Replies.Count;
            Match rcm = Regex.Match(html ?? "", "<span\\s+class=[\"']gray[\"'][^>]*>[^<]*?(\\d+)\\s*(?:条回复|回复|replies)", RegexOptions.IgnoreCase);
            if (rcm.Success)
            {
                int total;
                if (int.TryParse(rcm.Groups[1].Value, out total) && total > topic.ReplyCount) topic.ReplyCount = total;
            }
            return topic;
        }

        private static ParsedTopicReply FindThankedReply(ParsedTopic topic, string author, string replyAnchor)
        {
            if (topic == null || string.IsNullOrWhiteSpace(author) || topic.Replies.Count == 0) return null;
            List<ParsedTopicReply> matches = new List<ParsedTopicReply>();
            for (int i = 0; i < topic.Replies.Count; i++)
            {
                if (string.Equals(topic.Replies[i].Author, author.Trim(), StringComparison.OrdinalIgnoreCase)) matches.Add(topic.Replies[i]);
            }
            if (matches.Count == 0) return null;

            if (!string.IsNullOrEmpty(replyAnchor))
            {
                Match am = Regex.Match(replyAnchor, "reply(\\d+)", RegexOptions.IgnoreCase);
                int floor;
                if (am.Success && int.TryParse(am.Groups[1].Value, out floor))
                {
                    for (int i = 0; i < matches.Count; i++)
                    {
                        if (matches[i].Floor == floor) return matches[i];
                    }
                }
            }
            matches.Sort(delegate(ParsedTopicReply a, ParsedTopicReply b)
            {
                int cmp = b.Thanks.CompareTo(a.Thanks);
                return cmp != 0 ? cmp : a.Floor.CompareTo(b.Floor);
            });
            return matches[0];
        }

        private static ParsedTopicReply FindUserReplyInTopic(ParsedTopic topic, string username, string replyAnchor, string replyContent)
        {
            if (topic == null || topic.Replies.Count == 0) return null;
            string userLower = (username ?? "").Trim().ToLowerInvariant();
            string normPrefix = Regex.Replace((replyContent ?? "").Trim(), "\\s+", " ");
            if (normPrefix.Length > 32) normPrefix = normPrefix.Substring(0, 32);

            if (!string.IsNullOrEmpty(replyAnchor))
            {
                Match fm = Regex.Match(replyAnchor, "reply(\\d+)", RegexOptions.IgnoreCase);
                int floor;
                if (fm.Success && int.TryParse(fm.Groups[1].Value, out floor))
                {
                    for (int i = 0; i < topic.Replies.Count; i++)
                    {
                        ParsedTopicReply r = topic.Replies[i];
                        if (r.Floor == floor && (string.IsNullOrEmpty(userLower) || string.Equals(r.Author, userLower, StringComparison.OrdinalIgnoreCase)))
                        {
                            return r;
                        }
                    }
                }
            }

            List<ParsedTopicReply> byUser = new List<ParsedTopicReply>();
            for (int i = 0; i < topic.Replies.Count; i++)
            {
                if (string.IsNullOrEmpty(userLower) || string.Equals(topic.Replies[i].Author, userLower, StringComparison.OrdinalIgnoreCase))
                {
                    byUser.Add(topic.Replies[i]);
                }
            }

            if (!string.IsNullOrEmpty(normPrefix))
            {
                for (int i = 0; i < byUser.Count; i++)
                {
                    string rn = Regex.Replace((byUser[i].Content ?? "").Trim(), "\\s+", " ");
                    if (rn.StartsWith(normPrefix, StringComparison.Ordinal)) return byUser[i];
                    if (rn.Length >= 12 && normPrefix.StartsWith(rn.Substring(0, Math.Min(24, rn.Length)), StringComparison.Ordinal)) return byUser[i];
                }
            }
            if (!string.IsNullOrEmpty(userLower) && byUser.Count == 1) return byUser[0];
            return null;
        }

        private static string FormatRichContent(ParsedTopic topic, bool includeReplies)
        {
            List<string> sections = new List<string>();
            if (!string.IsNullOrWhiteSpace(topic.Content)) sections.Add(topic.Content.Trim());
            for (int i = 0; i < topic.Supplements.Count; i++)
            {
                sections.Add("附言 " + (i + 1) + "：\n" + topic.Supplements[i].Trim());
            }
            if (includeReplies && topic.Replies.Count > 0)
            {
                StringBuilder sb = new StringBuilder();
                sb.Append("精选/首屏回复：");
                for (int i = 0; i < topic.Replies.Count; i++)
                {
                    ParsedTopicReply r = topic.Replies[i];
                    string heart = r.Thanks > 0 ? (" ❤" + r.Thanks) : "";
                    sb.Append("\n[").Append(r.Floor).Append("楼 @").Append(r.Author).Append(heart).Append("]: ").Append(r.Content.Trim());
                }
                sections.Add(sb.ToString());
            }
            string joined = string.Join("\n\n", sections.ToArray()).Trim();
            if (joined.Length <= 6000) return joined;
            string sliced = joined.Substring(0, 6000);
            int nl = sliced.LastIndexOf('\n');
            return nl > 4500 ? (sliced.Substring(0, nl).Trim() + "\n...") : (sliced.Trim() + "...");
        }

        private static async Task<string> FetchHtmlAsync(HttpClient client, string url, string cookieHeader, string referer)
        {
            HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.TryAddWithoutValidation("User-Agent", BrowserUserAgent);
            req.Headers.TryAddWithoutValidation("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
            if (!string.IsNullOrEmpty(referer)) req.Headers.TryAddWithoutValidation("Referer", referer);
            if (!string.IsNullOrEmpty(cookieHeader)) req.Headers.TryAddWithoutValidation("Cookie", cookieHeader);

            using (HttpResponseMessage res = await client.SendAsync(req))
            {
                string html = await res.Content.ReadAsStringAsync();
                string finalUrl = res.RequestMessage != null && res.RequestMessage.RequestUri != null
                    ? res.RequestMessage.RequestUri.ToString()
                    : url;
                string err = CheckResponseError((int)res.StatusCode, html, finalUrl);
                if (err != null) throw new Exception(err);
                return html;
            }
        }

        private static async Task<ParsedTopic> FetchTopicViaApiAsync(HttpClient client, string pat, string topicId, bool includeReplies)
        {
            HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, BaseUrl + "/api/v2/topics/" + topicId);
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", pat.Trim());
            req.Headers.TryAddWithoutValidation("User-Agent", "RecallEdge-Desktop/1.0");

            using (HttpResponseMessage res = await client.SendAsync(req))
            {
                if (!res.IsSuccessStatusCode) return null;
                string json = await res.Content.ReadAsStringAsync();
                JavaScriptSerializer ser = new JavaScriptSerializer();
                Dictionary<string, object> root = ser.Deserialize<Dictionary<string, object>>(json);
                if (root == null || !root.ContainsKey("result")) return null;
                Dictionary<string, object> t = root["result"] as Dictionary<string, object>;
                if (t == null) return null;

                ParsedTopic topic = new ParsedTopic();
                topic.TopicId = topicId;
                topic.Url = BaseUrl + "/t/" + topicId;
                topic.Title = t.ContainsKey("title") && t["title"] != null ? Convert.ToString(t["title"]) : ("主题 #" + topicId);
                string cr = t.ContainsKey("content_rendered") && t["content_rendered"] != null ? Convert.ToString(t["content_rendered"]) : "";
                string ct = t.ContainsKey("content") && t["content"] != null ? Convert.ToString(t["content"]) : "";
                topic.Content = !string.IsNullOrEmpty(cr) ? HtmlToPlainText(cr) : ct.Trim();
                if (t.ContainsKey("created")) topic.CreatedAt = EpochToIso(t["created"]);

                if (t.ContainsKey("node") && t["node"] is Dictionary<string, object>)
                {
                    Dictionary<string, object> node = (Dictionary<string, object>)t["node"];
                    if (node.ContainsKey("name") && node["name"] != null) topic.Node = Convert.ToString(node["name"]);
                    if (node.ContainsKey("title") && node["title"] != null) topic.NodeTitle = Convert.ToString(node["title"]);
                }
                if (t.ContainsKey("member") && t["member"] is Dictionary<string, object>)
                {
                    Dictionary<string, object> mem = (Dictionary<string, object>)t["member"];
                    if (mem.ContainsKey("username") && mem["username"] != null) topic.Author = Convert.ToString(mem["username"]);
                }

                if (includeReplies)
                {
                    HttpRequestMessage rReq = new HttpRequestMessage(HttpMethod.Get, BaseUrl + "/api/v2/topics/" + topicId + "/replies?p=1");
                    rReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", pat.Trim());
                    rReq.Headers.TryAddWithoutValidation("User-Agent", "RecallEdge-Desktop/1.0");
                    using (HttpResponseMessage rRes = await client.SendAsync(rReq))
                    {
                        if (rRes.IsSuccessStatusCode)
                        {
                            string rJson = await rRes.Content.ReadAsStringAsync();
                            Dictionary<string, object> rRoot = ser.Deserialize<Dictionary<string, object>>(rJson);
                            object[] arr = rRoot != null && rRoot.ContainsKey("result") ? rRoot["result"] as object[] : null;
                            if (arr != null)
                            {
                                for (int i = 0; i < arr.Length; i++)
                                {
                                    Dictionary<string, object> ri = arr[i] as Dictionary<string, object>;
                                    if (ri == null) continue;
                                    string rcr = ri.ContainsKey("content_rendered") && ri["content_rendered"] != null ? Convert.ToString(ri["content_rendered"]) : "";
                                    string rct = ri.ContainsKey("content") && ri["content"] != null ? Convert.ToString(ri["content"]) : "";
                                    string rText = !string.IsNullOrEmpty(rcr) ? HtmlToPlainText(rcr) : rct.Trim();
                                    if (string.IsNullOrEmpty(rText)) continue;
                                    ParsedTopicReply pr = new ParsedTopicReply();
                                    pr.Floor = i + 1;
                                    pr.Content = rText;
                                    pr.Thanks = 0;
                                    pr.Author = "unknown";
                                    if (ri.ContainsKey("created")) pr.CreatedAt = EpochToIso(ri["created"]);
                                    if (ri.ContainsKey("member") && ri["member"] is Dictionary<string, object>)
                                    {
                                        Dictionary<string, object> rm = (Dictionary<string, object>)ri["member"];
                                        if (rm.ContainsKey("username") && rm["username"] != null) pr.Author = Convert.ToString(rm["username"]);
                                    }
                                    topic.Replies.Add(pr);
                                }
                            }
                        }
                    }
                }
                topic.ReplyCount = topic.Replies.Count;
                return topic;
            }
        }

        private static Dictionary<string, object> ParseCursor(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return new Dictionary<string, object>();
            try
            {
                JavaScriptSerializer ser = new JavaScriptSerializer();
                return ser.Deserialize<Dictionary<string, object>>(raw) ?? new Dictionary<string, object>();
            }
            catch
            {
                return new Dictionary<string, object>();
            }
        }

        public static async Task<V2exCollectOutput> CollectAsync(
            EdgeConfig cfg,
            bool full,
            string cursorJson,
            Action<string, string> log,
            Func<List<Dictionary<string, object>>, Task> onBatch)
        {
            V2exCollectOutput output = new V2exCollectOutput();
            string cookieHeader = BuildCookieHeader(cfg.V2exCookie);
            string pat = (cfg.V2exPat ?? "").Trim();
            string username = (cfg.V2exUsername ?? "").Trim();
            bool hasCookie = !string.IsNullOrEmpty(cookieHeader);

            if (!hasCookie && string.IsNullOrEmpty(username) && string.IsNullOrEmpty(pat))
            {
                throw new Exception("请至少配置 V2EX Web Cookie、用户名或 API v2 PAT");
            }

            Dictionary<string, object> prev = full ? new Dictionary<string, object>() : ParseCursor(cursorJson);
            string prevFav = prev.ContainsKey("favTopicId") && prev["favTopicId"] != null ? Convert.ToString(prev["favTopicId"]) : null;
            string prevReply = prev.ContainsKey("replyAnchor") && prev["replyAnchor"] != null ? Convert.ToString(prev["replyAnchor"]) : null;
            string prevThank = prev.ContainsKey("thankTimestamp") && prev["thankTimestamp"] != null ? Convert.ToString(prev["thankTimestamp"]) : null;

            string nextFav = prevFav;
            string nextReply = prevReply;
            string nextThank = prevThank;

            int maxPages = 15;
            int maxEnrich = full ? 60 : 35;
            int enriched = 0;
            Dictionary<string, ParsedTopic> topicCache = new Dictionary<string, ParsedTopic>();
            List<Dictionary<string, object>> buffer = new List<Dictionary<string, object>>();

            using (ProxyRuntime proxy = ProxyRuntime.Create(cfg, log))
            using (HttpClient client = proxy.CreateHttpClient(25))
            {
                log("SYNC", "开始采集 V2EX（模式：" + (full ? "全量" : "增量") + "，代理：" + proxy.Description + "）");

                Func<bool, Task> flush = async delegate(bool force)
                {
                    if (buffer.Count == 0) return;
                    if (!force && buffer.Count < 20) return;
                    List<Dictionary<string, object>> chunk = new List<Dictionary<string, object>>(buffer);
                    buffer.Clear();
                    if (onBatch != null) await onBatch(chunk);
                };

                Func<string, Task<ParsedTopic>> getTopic = async delegate(string tid)
                {
                    if (topicCache.ContainsKey(tid)) return topicCache[tid];
                    if (enriched >= maxEnrich) return null;
                    enriched++;
                    ParsedTopic parsed = null;
                    if (!string.IsNullOrEmpty(pat))
                    {
                        try { parsed = await FetchTopicViaApiAsync(client, pat, tid, cfg.FetchFirstPageReplies); }
                        catch { parsed = null; }
                    }
                    if (parsed == null)
                    {
                        try
                        {
                            string tHtml = await FetchHtmlAsync(client, BaseUrl + "/t/" + tid + "?p=1", cookieHeader, BaseUrl + "/");
                            parsed = ParseTopicHtml(tHtml, tid);
                        }
                        catch { parsed = null; }
                    }
                    topicCache[tid] = parsed;
                    return parsed;
                };

                if (hasCookie)
                {
                    for (int page = 1; page <= maxPages; page++)
                    {
                        log("SYNC", "抓取收藏列表 /my/topics?p=" + page);
                        string html = await FetchHtmlAsync(client, BaseUrl + "/my/topics?p=" + page, cookieHeader, BaseUrl + "/");
                        if (string.IsNullOrEmpty(username))
                        {
                            string detected = ExtractUsernameFromHtml(html);
                            if (!string.IsNullOrEmpty(detected)) username = detected;
                        }
                        List<ParsedFavorite> favs = ParseFavorites(html);
                        if (favs.Count == 0) break;

                        bool stopped = false;
                        for (int i = 0; i < favs.Count; i++)
                        {
                            ParsedFavorite f = favs[i];
                            if (page == 1 && i == 0) nextFav = f.TopicId;
                            if (!full && !string.IsNullOrEmpty(prevFav) && f.TopicId == prevFav)
                            {
                                stopped = true;
                                break;
                            }
                            ParsedTopic t = await getTopic(f.TopicId);
                            Dictionary<string, object> item = new Dictionary<string, object>();
                            item["source"] = "v2ex_favorite";
                            item["platform"] = "v2ex";
                            item["action"] = "favorited";
                            item["externalId"] = f.TopicId;
                            item["url"] = f.Url;
                            item["title"] = t != null ? t.Title : f.Title;
                            item["content"] = t != null ? FormatRichContent(t, cfg.FetchFirstPageReplies) : "";
                            item["myTrace"] = "";
                            item["counterpart"] = f.Author ?? (t != null ? t.Author : null);
                            item["occurredAt"] = (t != null && !string.IsNullOrEmpty(t.CreatedAt)) ? t.CreatedAt : (f.LastReplyTime ?? DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ"));
                            Dictionary<string, object> meta = new Dictionary<string, object>();
                            meta["topicId"] = f.TopicId;
                            meta["node"] = f.Node ?? (t != null ? t.Node : null);
                            meta["nodeTitle"] = f.NodeTitle ?? (t != null ? t.NodeTitle : null);
                            meta["replyCount"] = Math.Max(f.ReplyCount, t != null ? t.ReplyCount : 0);
                            item["rawMeta"] = meta;

                            output.Items.Add(item);
                            output.FavCount++;
                            buffer.Add(item);
                            await flush(false);
                        }
                        if (stopped || !HasNextPage(html, page)) break;
                    }
                }

                if (!string.IsNullOrEmpty(username))
                {
                    for (int page = 1; page <= maxPages; page++)
                    {
                        log("SYNC", "抓取我的回复 /member/" + username + "/replies?p=" + page);
                        string html = await FetchHtmlAsync(client, BaseUrl + "/member/" + Uri.EscapeDataString(username) + "/replies?p=" + page, cookieHeader, BaseUrl + "/");
                        List<ParsedUserReply> replies = ParseUserReplies(html);
                        if (replies.Count == 0) break;

                        bool stopped = false;
                        for (int i = 0; i < replies.Count; i++)
                        {
                            ParsedUserReply r = replies[i];
                            if (page == 1 && i == 0) nextReply = r.ExternalId;
                            if (!full && !string.IsNullOrEmpty(prevReply) && r.ExternalId == prevReply)
                            {
                                stopped = true;
                                break;
                            }
                            ParsedTopic t = await getTopic(r.TopicId);
                            ParsedTopicReply ownReply = FindUserReplyInTopic(t, username, r.ReplyAnchor, r.ReplyContent);
                            string occurredAt = (ownReply != null && !string.IsNullOrEmpty(ownReply.CreatedAt)) ? ownReply.CreatedAt : r.OccurredAt;

                            Dictionary<string, object> item = new Dictionary<string, object>();
                            item["source"] = "v2ex_reply";
                            item["platform"] = "v2ex";
                            item["action"] = "replied";
                            item["externalId"] = r.ExternalId;
                            item["url"] = r.TopicUrl;
                            item["title"] = t != null ? t.Title : r.TopicTitle;
                            item["content"] = t != null ? FormatRichContent(t, cfg.FetchFirstPageReplies) : "";
                            item["myTrace"] = r.ReplyContent;
                            item["counterpart"] = r.TopicAuthor ?? (t != null ? t.Author : null);
                            item["occurredAt"] = occurredAt;
                            Dictionary<string, object> meta = new Dictionary<string, object>();
                            meta["topicId"] = r.TopicId;
                            meta["node"] = r.Node ?? (t != null ? t.Node : null);
                            meta["timeText"] = r.TimeText;
                            meta["replyAnchor"] = r.ReplyAnchor;
                            item["rawMeta"] = meta;

                            output.Items.Add(item);
                            output.ReplyCount++;
                            buffer.Add(item);
                            await flush(false);
                        }
                        if (stopped || !HasNextPage(html, page)) break;
                    }
                }

                if (hasCookie && cfg.SyncThanks)
                {
                    for (int page = 1; page <= maxPages; page++)
                    {
                        log("SYNC", "抓取发送谢意 /balance?p=" + page);
                        string html = await FetchHtmlAsync(client, BaseUrl + "/balance?p=" + page, cookieHeader, BaseUrl + "/");
                        List<ParsedBalanceThank> thanks = ParseBalanceThanks(html);
                        bool stopped = false;

                        for (int i = 0; i < thanks.Count; i++)
                        {
                            ParsedBalanceThank th = thanks[i];
                            if (string.IsNullOrEmpty(nextThank) || string.Compare(th.OccurredAt, nextThank, StringComparison.Ordinal) > 0)
                            {
                                nextThank = th.OccurredAt;
                            }
                            if (!full && !string.IsNullOrEmpty(prevThank) && string.Compare(th.OccurredAt, prevThank, StringComparison.Ordinal) <= 0)
                            {
                                stopped = true;
                                break;
                            }
                            ParsedTopic t = await getTopic(th.TopicId);
                            string topicTitle = t != null ? t.Title : th.TopicTitle;
                            ParsedTopicReply matched = null;
                            string myTrace;
                            if (th.TargetKind == "reply")
                            {
                                matched = FindThankedReply(t, th.ThankedAuthor, th.ReplyAnchor);
                                myTrace = matched != null
                                    ? ("感谢了 @" + th.ThankedAuthor + " 的回复：\n" + matched.Content)
                                    : ("感谢了 @" + th.ThankedAuthor + " 的回复（主题：" + topicTitle + "）");
                            }
                            else
                            {
                                myTrace = "感谢了 @" + th.ThankedAuthor + " 的主题（" + topicTitle + "）";
                            }

                            Dictionary<string, object> item = new Dictionary<string, object>();
                            item["source"] = "v2ex_thank";
                            item["platform"] = "v2ex";
                            item["action"] = "thanked";
                            item["counterpart"] = th.ThankedAuthor;
                            item["externalId"] = th.ExternalId;
                            item["url"] = th.TopicUrl;
                            item["title"] = topicTitle;
                            item["content"] = t != null ? FormatRichContent(t, cfg.FetchFirstPageReplies) : "";
                            item["myTrace"] = myTrace;
                            item["occurredAt"] = th.OccurredAt;
                            Dictionary<string, object> meta = new Dictionary<string, object>();
                            meta["topicId"] = th.TopicId;
                            meta["node"] = t != null ? t.Node : null;
                            meta["thankedAuthor"] = th.ThankedAuthor;
                            meta["targetKind"] = th.TargetKind;
                            meta["amount"] = th.Amount;
                            item["rawMeta"] = meta;

                            output.Items.Add(item);
                            output.ThankCount++;
                            buffer.Add(item);
                            await flush(false);
                        }
                        if (stopped || !HasNextPage(html, page)) break;
                    }
                }

                await flush(true);
            }

            output.Username = username;
            if (!string.IsNullOrEmpty(nextFav) || !string.IsNullOrEmpty(nextReply) || !string.IsNullOrEmpty(nextThank))
            {
                Dictionary<string, object> cur = new Dictionary<string, object>();
                cur["favTopicId"] = nextFav;
                cur["replyAnchor"] = nextReply;
                cur["thankTimestamp"] = nextThank;
                output.Cursor = new JavaScriptSerializer().Serialize(cur);
            }
            return output;
        }
    }

    public class MainWindow : Window
    {
        private EdgeConfig _config;
        private ProxyRuntime _wsProxy;
        private ClientWebSocket _ws;
        private CancellationTokenSource _wsCts;
        private readonly SemaphoreSlim _wsSendLock = new SemaphoreSlim(1, 1);
        private bool _manualDisconnect;
        private bool _isSyncing;
        private bool _exiting;
        private V2exSigninSession _signinSession;
        private bool _showingToken;

        private System.Windows.Forms.NotifyIcon _trayIcon;
        private System.Drawing.Icon _appDrawingIcon;

        // Header dual status badges
        private System.Windows.Shapes.Ellipse _hubDot;
        private TextBlock _hubBadgeText;
        private System.Windows.Shapes.Ellipse _v2exDot;
        private TextBlock _v2exBadgeText;

        private readonly List<Button> _navButtons = new List<Button>();
        private readonly List<UIElement> _tabPanels = new List<UIElement>();
        private int _activeTabIndex = 0;

        // Tab 0: Hub 连接
        private TextBox _hubUrlBox;
        private PasswordBox _tokenPassBox;
        private TextBox _tokenTextBox;
        private Button _btnToggleToken;
        private TextBox _nodeNameBox;
        private Button _btnTestHub;
        private TextBlock _hubTestResult;
        private CheckBox _chkAutostart;
        private CheckBox _chkTrayClose;

        // Tab 1: V2EX 授权
        private Button _btnCheckV2ex;
        private Border _cookiePill;
        private TextBlock _cookiePillText;
        private Border _patPill;
        private TextBlock _patPillText;
        private TextBlock _v2exStatusDetail;

        private RadioButton _rbModePassword;
        private RadioButton _rbModeBrowser;
        private RadioButton _rbModeManual;
        private Border _panelPassword;
        private Border _panelBrowser;
        private Border _panelManual;

        private TextBox _loginUserBox;
        private PasswordBox _loginPassBox;
        private TextBox _loginCaptchaBox;
        private Image _captchaImage;
        private Button _btnRefreshCaptcha;
        private Button _btnLoginSubmit;
        private StackPanel _panel2fa;
        private TextBox _login2faBox;
        private Button _btn2faSubmit;
        private TextBlock _loginResultText;

        private TextBlock _importResultText;
        private PasswordBox _v2exPatBox;
        private TextBox _v2exCookieBox;
        private TextBox _v2exUserBox;
        private CheckBox _chkFirstPage;
        private CheckBox _chkThanks;

        // Tab 2: 网络代理
        private RadioButton _rbProxySystem;
        private RadioButton _rbProxyCustom;
        private RadioButton _rbProxyDirect;
        private ComboBox _proxyProtoBox;
        private TextBox _proxyHostBox;
        private TextBox _proxyPortBox;
        private TextBox _proxyUserBox;
        private PasswordBox _proxyPassBox;
        private TextBlock _proxyTestResult;
        private Button _btnTestProxy;

        // Tab 3: 实时日志
        private RichTextBox _logBox;

        // Bottom bar
        private Button _btnConnect;
        private Button _btnDisconnect;
        private Button _btnSyncInc;
        private Button _btnSyncFull;

#if EMBEDDED_HUB
        private EmbeddedHubManager _hubManager;
        private System.Windows.Shapes.Ellipse _localHubDot;
        private TextBlock _localHubBadgeText;
        private TextBlock _embeddedStateText;
        private TextBlock _embeddedPidText;
        private TextBlock _embeddedUrlText;
        private TextBlock _embeddedDataDirText;
        private TextBlock _embeddedRuntimeText;
        private TextBlock _embeddedErrorText;
        private TextBox _hubPortBox;
        private TextBox _hubDataDirBox;
        private CheckBox _chkHubAllowLan;
        private CheckBox _chkHubAutoStart;
        private CheckBox _chkHubOpenBrowser;
        private Button _btnLocalHubStart;
        private Button _btnLocalHubRestart;
        private Button _btnLocalHubStop;
#endif

        private static void FireAndForget(Task task)
        {
            // Intentionally unawaited background UI action
            if (task != null)
            {
                task.ContinueWith(delegate(Task t) { var ignored = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
            }
        }

        public MainWindow()
        {
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768;
            _config = EdgeConfig.Load();

#if EMBEDDED_HUB
            Title = "Recall Desktop · 留痕";
            Width = 940;
            Height = 740;
            MinWidth = 840;
            MinHeight = 640;
            _hubManager = new EmbeddedHubManager(AppendLog, RefreshEmbeddedHubUi);
#else
            Title = "Recall Edge · 留痕边缘助手";
            Width = 880;
            Height = 700;
            MinWidth = 780;
            MinHeight = 610;
#endif
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Background = new SolidColorBrush(Color.FromRgb(0xF7, 0xF5, 0xF2));
            FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI, sans-serif");

            ApplyWarmInputResources();
            LoadAppIcon();
            BuildUi();
            LoadConfigToUi();
            InitTray();

#if EMBEDDED_HUB
            AppendLog("INFO", "Recall Desktop 一体版启动完成。配置文件：" + EdgeConfig.GetConfigPath());
            RefreshEmbeddedHubUi();
#else
            AppendLog("INFO", "Recall Edge 启动完成。配置文件：" + EdgeConfig.GetConfigPath());
#endif

            Loaded += delegate
            {
#if EMBEDDED_HUB
                if (_config.HubAutoStart)
                {
                    FireAndForget(StartEmbeddedHubAndConnectAsync());
                }
                else if (!string.IsNullOrWhiteSpace(_config.EdgeToken))
                {
                    StartConnectLoop();
                }
#else
                if (!string.IsNullOrWhiteSpace(_config.EdgeToken))
                {
                    StartConnectLoop();
                }
#endif
                if (!string.IsNullOrWhiteSpace(_config.V2exCookie) || !string.IsNullOrWhiteSpace(_config.V2exPat))
                {
                    FireAndForget(Task.Run(delegate { return CheckV2exAuthAsync(); }));
                }
            };
            Closing += OnWindowClosing;
        }

        private void LoadAppIcon()
        {
            try
            {
                string exePath = Assembly.GetExecutingAssembly().Location;
                if (!string.IsNullOrEmpty(exePath) && File.Exists(exePath))
                {
                    _appDrawingIcon = System.Drawing.Icon.ExtractAssociatedIcon(exePath);
                    if (_appDrawingIcon != null)
                    {
                        Icon = Imaging.CreateBitmapSourceFromHIcon(
                            _appDrawingIcon.Handle,
                            Int32Rect.Empty,
                            BitmapSizeOptions.FromEmptyOptions());
                    }
                }
            }
            catch
            {
                _appDrawingIcon = null;
            }
        }

        private void ApplyWarmInputResources()
        {
            SolidColorBrush inputBorder = new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6));
            SolidColorBrush inputFocus = new SolidColorBrush(Color.FromRgb(0x0F, 0x76, 0x6E));
            SolidColorBrush inputBg = Brushes.White;
            SolidColorBrush inputFg = new SolidColorBrush(Color.FromRgb(0x1C, 0x19, 0x17));

            ControlTemplate tbTemplate = new ControlTemplate(typeof(TextBox));
            FrameworkElementFactory tbBd = new FrameworkElementFactory(typeof(Border));
            tbBd.Name = "Bd";
            tbBd.SetValue(Border.CornerRadiusProperty, new CornerRadius(7));
            tbBd.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Control.BackgroundProperty));
            tbBd.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Control.BorderBrushProperty));
            tbBd.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Control.BorderThicknessProperty));
            FrameworkElementFactory tbHost = new FrameworkElementFactory(typeof(ScrollViewer));
            tbHost.Name = "PART_ContentHost";
            tbHost.SetValue(FrameworkElement.MarginProperty, new Thickness(2, 1, 2, 1));
            tbBd.AppendChild(tbHost);
            tbTemplate.VisualTree = tbBd;
            Trigger tbFocus = new Trigger { Property = UIElement.IsKeyboardFocusedProperty, Value = true };
            tbFocus.Setters.Add(new Setter(Border.BorderBrushProperty, inputFocus, "Bd"));
            tbTemplate.Triggers.Add(tbFocus);

            Style tbStyle = new Style(typeof(TextBox));
            tbStyle.Setters.Add(new Setter(Control.BackgroundProperty, inputBg));
            tbStyle.Setters.Add(new Setter(Control.ForegroundProperty, inputFg));
            tbStyle.Setters.Add(new Setter(Control.BorderBrushProperty, inputBorder));
            tbStyle.Setters.Add(new Setter(Control.BorderThicknessProperty, new Thickness(1)));
            tbStyle.Setters.Add(new Setter(Control.PaddingProperty, new Thickness(7, 5, 7, 5)));
            tbStyle.Setters.Add(new Setter(Control.TemplateProperty, tbTemplate));
            Resources.Add(typeof(TextBox), tbStyle);

            ControlTemplate pbTemplate = new ControlTemplate(typeof(PasswordBox));
            FrameworkElementFactory pbBd = new FrameworkElementFactory(typeof(Border));
            pbBd.Name = "Bd";
            pbBd.SetValue(Border.CornerRadiusProperty, new CornerRadius(7));
            pbBd.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Control.BackgroundProperty));
            pbBd.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Control.BorderBrushProperty));
            pbBd.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Control.BorderThicknessProperty));
            FrameworkElementFactory pbHost = new FrameworkElementFactory(typeof(ScrollViewer));
            pbHost.Name = "PART_ContentHost";
            pbHost.SetValue(FrameworkElement.MarginProperty, new Thickness(2, 1, 2, 1));
            pbBd.AppendChild(pbHost);
            pbTemplate.VisualTree = pbBd;
            Trigger pbFocus = new Trigger { Property = UIElement.IsKeyboardFocusedProperty, Value = true };
            pbFocus.Setters.Add(new Setter(Border.BorderBrushProperty, inputFocus, "Bd"));
            pbTemplate.Triggers.Add(pbFocus);

            Style pbStyle = new Style(typeof(PasswordBox));
            pbStyle.Setters.Add(new Setter(Control.BackgroundProperty, inputBg));
            pbStyle.Setters.Add(new Setter(Control.ForegroundProperty, inputFg));
            pbStyle.Setters.Add(new Setter(Control.BorderBrushProperty, inputBorder));
            pbStyle.Setters.Add(new Setter(Control.BorderThicknessProperty, new Thickness(1)));
            pbStyle.Setters.Add(new Setter(Control.PaddingProperty, new Thickness(7, 5, 7, 5)));
            pbStyle.Setters.Add(new Setter(Control.TemplateProperty, pbTemplate));
            Resources.Add(typeof(PasswordBox), pbStyle);
        }

        private void SelectTab(int index)
        {
            if (index < 0 || index >= _tabPanels.Count) return;
            _activeTabIndex = index;
            for (int i = 0; i < _tabPanels.Count; i++)
            {
                _tabPanels[i].Visibility = (i == index) ? Visibility.Visible : Visibility.Collapsed;
            }
            for (int i = 0; i < _navButtons.Count; i++)
            {
                bool active = (i == index);
                Button b = _navButtons[i];
                b.Background = active ? Brushes.White : Brushes.Transparent;
                b.BorderBrush = active ? new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6)) : Brushes.Transparent;
                b.Foreground = new SolidColorBrush(active ? Color.FromRgb(0x1C, 0x19, 0x17) : Color.FromRgb(0x57, 0x53, 0x4E));
                b.FontWeight = active ? FontWeights.SemiBold : FontWeights.Medium;
            }
        }

        private void AddNavTab(StackPanel navBar, Grid hostGrid, string label, UIElement content)
        {
            int idx = _tabPanels.Count;
            Button pill = new Button
            {
                Content = label,
                Padding = new Thickness(15, 7, 15, 7),
                Margin = new Thickness(0, 0, 4, 0),
                FontSize = 12.5,
                Cursor = Cursors.Hand,
                BorderThickness = new Thickness(1),
                Background = Brushes.Transparent,
                BorderBrush = Brushes.Transparent,
                Foreground = new SolidColorBrush(Color.FromRgb(0x57, 0x53, 0x4E))
            };
            pill.Template = CreateRoundedButtonTemplate(
                new CornerRadius(7),
                new SolidColorBrush(Color.FromRgb(0xFA, 0xF9, 0xF7)),
                new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6)));
            pill.Click += delegate { SelectTab(idx); };
            _navButtons.Add(pill);
            navBar.Children.Add(pill);

            content.Visibility = Visibility.Collapsed;
            _tabPanels.Add(content);
            hostGrid.Children.Add(content);
        }

        private void BuildUi()
        {
            Grid root = new Grid();
            root.Margin = new Thickness(20, 18, 20, 18);
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            // Header with clean status badges
            Grid header = new Grid { Margin = new Thickness(0, 0, 0, 14) };
            header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel brandPanel = new StackPanel { Orientation = Orientation.Horizontal };
            Border mark = new Border
            {
                Width = 36,
                Height = 36,
                CornerRadius = new CornerRadius(9),
                Background = new SolidColorBrush(Color.FromRgb(0x1C, 0x19, 0x17)),
                Margin = new Thickness(0, 0, 11, 0)
            };
            if (Icon != null)
            {
                mark.Background = Brushes.Transparent;
                mark.Child = new Image { Source = Icon, Width = 36, Height = 36 };
            }
            else
            {
                mark.Child = new TextBlock
                {
                    Text = "R",
                    Foreground = Brushes.White,
                    FontSize = 17,
                    FontWeight = FontWeights.Bold,
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center
                };
            }

            StackPanel titleStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
#if EMBEDDED_HUB
            titleStack.Children.Add(new TextBlock
            {
                Text = "Recall Desktop · 留痕",
                FontSize = 17,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(Color.FromRgb(0x1C, 0x19, 0x17))
            });
            titleStack.Children.Add(new TextBlock
            {
                Text = "个人记忆引擎桌面一体版（内嵌 Hub 服务 + V2EX 边缘采集）",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x8A, 0x82, 0x79)),
                Margin = new Thickness(0, 1, 0, 0)
            });
#else
            titleStack.Children.Add(new TextBlock
            {
                Text = "Recall Edge · 留痕边缘助手",
                FontSize = 17,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(Color.FromRgb(0x1C, 0x19, 0x17))
            });
            titleStack.Children.Add(new TextBlock
            {
                Text = "独立 Hub 连接与 V2EX 授权管理 · 支持密码/2FA/剪贴板导入与 SOCKS5h 代理",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x8A, 0x82, 0x79)),
                Margin = new Thickness(0, 1, 0, 0)
            });
#endif
            brandPanel.Children.Add(mark);
            brandPanel.Children.Add(titleStack);
            Grid.SetColumn(brandPanel, 0);
            header.Children.Add(brandPanel);

            StackPanel badgesPanel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
#if EMBEDDED_HUB
            Border localHubBadge = CreateStatusBadge("Hub 未启动", out _localHubDot, out _localHubBadgeText);
            localHubBadge.Margin = new Thickness(0, 0, 7, 0);
            localHubBadge.MouseLeftButtonUp += delegate { SelectTab(0); };
            badgesPanel.Children.Add(localHubBadge);

            Border hubBadge = CreateStatusBadge("Edge 未连接", out _hubDot, out _hubBadgeText);
            hubBadge.Margin = new Thickness(0, 0, 7, 0);
            hubBadge.MouseLeftButtonUp += delegate { SelectTab(0); };
            badgesPanel.Children.Add(hubBadge);

            Border v2exBadge = CreateStatusBadge("V2EX 未检测", out _v2exDot, out _v2exBadgeText);
            v2exBadge.MouseLeftButtonUp += delegate { SelectTab(1); };
            badgesPanel.Children.Add(v2exBadge);
#else
            Border hubBadge = CreateStatusBadge("Hub 未连接", out _hubDot, out _hubBadgeText);
            hubBadge.Margin = new Thickness(0, 0, 7, 0);
            hubBadge.MouseLeftButtonUp += delegate { SelectTab(0); };

            Border v2exBadge = CreateStatusBadge("V2EX 未检测", out _v2exDot, out _v2exBadgeText);
            v2exBadge.MouseLeftButtonUp += delegate { SelectTab(1); };

            badgesPanel.Children.Add(hubBadge);
            badgesPanel.Children.Add(v2exBadge);
#endif
            Grid.SetColumn(badgesPanel, 1);
            header.Children.Add(badgesPanel);

            Grid.SetRow(header, 0);
            root.Children.Add(header);

            // Warm Editorial Pill Switcher Bar
            Border navCard = new Border
            {
                Background = new SolidColorBrush(Color.FromRgb(0xEF, 0xEC, 0xE6)),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(4),
                Margin = new Thickness(0, 0, 0, 12),
                HorizontalAlignment = HorizontalAlignment.Left
            };
            StackPanel navBar = new StackPanel { Orientation = Orientation.Horizontal };
            navCard.Child = navBar;
            Grid.SetRow(navCard, 1);
            root.Children.Add(navCard);

            // Content Surface Card
            Border contentCard = new Border
            {
                Background = Brushes.White,
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(14),
                ClipToBounds = true
            };
            Grid panelHost = new Grid();
            contentCard.Child = panelHost;
            Grid.SetRow(contentCard, 2);
            root.Children.Add(contentCard);

            _navButtons.Clear();
            _tabPanels.Clear();
#if EMBEDDED_HUB
            AddNavTab(navBar, panelHost, "服务总览", BuildEmbeddedHubPanel());
#else
            AddNavTab(navBar, panelHost, "Hub 连接", BuildHubPanel());
#endif
            AddNavTab(navBar, panelHost, "V2EX 授权", BuildV2exAuthPanel());
            AddNavTab(navBar, panelHost, "网络代理", BuildProxyPanel());
            AddNavTab(navBar, panelHost, "运行日志", BuildLogPanel());
            SelectTab(0);

            // Bottom action bar
            Grid bar = new Grid { Margin = new Thickness(0, 14, 0, 0) };
            bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            bar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel leftBtns = new StackPanel { Orientation = Orientation.Horizontal };
#if EMBEDDED_HUB
            Button btnBottomOpen = CreateButton("打开 Recall 主界面", true);
            btnBottomOpen.Click += delegate { OpenLocalWebUi(); };
            Button btnBottomApp = CreateButton("独立窗口打开", false);
            btnBottomApp.Margin = new Thickness(8, 0, 0, 0);
            btnBottomApp.Click += delegate { OpenLocalWebUiAppMode(); };
            leftBtns.Children.Add(btnBottomOpen);
            leftBtns.Children.Add(btnBottomApp);
#else
            _btnConnect = CreateButton("保存并连接 Hub", true);
            _btnConnect.Click += delegate
            {
                SaveUiToConfig();
                StartConnectLoop();
            };
            _btnDisconnect = CreateButton("断开连接", false);
            _btnDisconnect.Margin = new Thickness(8, 0, 0, 0);
            _btnDisconnect.Click += delegate { DisconnectHub(); };
            leftBtns.Children.Add(_btnConnect);
            leftBtns.Children.Add(_btnDisconnect);
#endif
            Grid.SetColumn(leftBtns, 0);
            bar.Children.Add(leftBtns);

            StackPanel rightBtns = new StackPanel { Orientation = Orientation.Horizontal };
            _btnSyncInc = CreateAccentButton("立即同步 V2EX（增量）");
            _btnSyncInc.Click += delegate
            {
                SaveUiToConfig();
                FireAndForget(Task.Run(delegate { return RunDirectSyncAsync(false); }));
            };
            _btnSyncFull = CreateButton("全量重新同步", false);
            _btnSyncFull.Margin = new Thickness(8, 0, 0, 0);
            _btnSyncFull.Click += delegate
            {
                SaveUiToConfig();
                FireAndForget(Task.Run(delegate { return RunDirectSyncAsync(true); }));
            };
            rightBtns.Children.Add(_btnSyncInc);
            rightBtns.Children.Add(_btnSyncFull);
            Grid.SetColumn(rightBtns, 1);
            bar.Children.Add(rightBtns);

            Grid.SetRow(bar, 3);
            root.Children.Add(bar);

            Content = root;
        }

        private static Border CreateStatusBadge(string initialText, out System.Windows.Shapes.Ellipse dot, out TextBlock textBlock)
        {
            Border b = new Border
            {
                CornerRadius = new CornerRadius(7),
                Padding = new Thickness(10, 4, 10, 4),
                Background = Brushes.White,
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6)),
                BorderThickness = new Thickness(1),
                Cursor = Cursors.Hand,
                VerticalAlignment = VerticalAlignment.Center
            };
            StackPanel sp = new StackPanel { Orientation = Orientation.Horizontal };
            dot = new System.Windows.Shapes.Ellipse
            {
                Width = 6,
                Height = 6,
                Fill = new SolidColorBrush(Color.FromRgb(0xA8, 0xA2, 0x9E)),
                Margin = new Thickness(0, 0, 6, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            textBlock = new TextBlock
            {
                Text = initialText,
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x44, 0x40, 0x3C)),
                VerticalAlignment = VerticalAlignment.Center
            };
            sp.Children.Add(dot);
            sp.Children.Add(textBlock);
            b.Child = sp;
            return b;
        }

        private UIElement BuildHubPanel()
        {
            ScrollViewer sv = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            StackPanel panel = new StackPanel { Margin = new Thickness(20) };

            panel.Children.Add(CreateSectionTitle("Recall Hub 服务连接配置"));
            _hubUrlBox = new TextBox { Padding = new Thickness(8, 6, 8, 6) };
            panel.Children.Add(CreateField("Hub 服务地址（本机 http://127.0.0.1:3456 或远程 NAS/域名）", _hubUrlBox));

            // Token with show/hide toggle
            Grid tokRow = new Grid();
            tokRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            tokRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            _tokenPassBox = new PasswordBox { Padding = new Thickness(8, 6, 8, 6) };
            _tokenTextBox = new TextBox { Padding = new Thickness(8, 6, 8, 6), Visibility = Visibility.Collapsed };
            Grid.SetColumn(_tokenPassBox, 0);
            Grid.SetColumn(_tokenTextBox, 0);
            tokRow.Children.Add(_tokenPassBox);
            tokRow.Children.Add(_tokenTextBox);
            _btnToggleToken = CreateButton("显示", false);
            _btnToggleToken.Padding = new Thickness(12, 5, 12, 5);
            _btnToggleToken.Margin = new Thickness(8, 0, 0, 0);
            _btnToggleToken.Click += delegate
            {
                _showingToken = !_showingToken;
                if (_showingToken)
                {
                    _tokenTextBox.Text = _tokenPassBox.Password;
                    _tokenPassBox.Visibility = Visibility.Collapsed;
                    _tokenTextBox.Visibility = Visibility.Visible;
                    _btnToggleToken.Content = "隐藏";
                }
                else
                {
                    _tokenPassBox.Password = _tokenTextBox.Text;
                    _tokenTextBox.Visibility = Visibility.Collapsed;
                    _tokenPassBox.Visibility = Visibility.Visible;
                    _btnToggleToken.Content = "显示";
                }
            };
            Grid.SetColumn(_btnToggleToken, 1);
            tokRow.Children.Add(_btnToggleToken);
            panel.Children.Add(CreateFieldElement("Edge Auth Token（从 Recall Web 设置页复制）", tokRow));

            _nodeNameBox = new TextBox { Padding = new Thickness(8, 6, 8, 6) };
            panel.Children.Add(CreateField("当前边缘节点名称", _nodeNameBox));

            StackPanel testRow = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 6, 0, 8) };
            _btnTestHub = CreateButton("检测 Hub 连接", false);
            _btnTestHub.Click += delegate
            {
                SaveUiToConfig();
                FireAndForget(Task.Run(delegate { return TestHubConnectionAsync(); }));
            };
            testRow.Children.Add(_btnTestHub);
            panel.Children.Add(testRow);

            Border testBox = new Border
            {
                Background = new SolidColorBrush(Color.FromRgb(0xF5, 0xF5, 0xF4)),
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xE7, 0xE5, 0xE4)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(12, 9, 12, 9),
                Margin = new Thickness(0, 0, 0, 16)
            };
            _hubTestResult = new TextBlock
            {
                Text = "点击「检测 Hub 连接」验证 /api/health 接口响应与 /ws/edge Token 握手。",
                FontSize = 12,
                TextWrapping = TextWrapping.Wrap,
                Foreground = new SolidColorBrush(Color.FromRgb(0x57, 0x53, 0x4E))
            };
            testBox.Child = _hubTestResult;
            panel.Children.Add(testBox);

            panel.Children.Add(CreateSectionTitle("桌面行为"));
            _chkAutostart = new CheckBox { Content = "开机自动启动（写入 HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run）", Margin = new Thickness(0, 4, 0, 6) };
            _chkTrayClose = new CheckBox { Content = "关闭窗口时最小化到系统托盘（后台保持长连接）", Margin = new Thickness(0, 2, 0, 4) };
            panel.Children.Add(_chkAutostart);
            panel.Children.Add(_chkTrayClose);

            sv.Content = panel;
            return sv;
        }

        private UIElement BuildV2exAuthPanel()
        {
            ScrollViewer sv = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            StackPanel panel = new StackPanel { Margin = new Thickness(20) };
#if EMBEDDED_HUB
            panel.Children.Add(new TextBlock
            {
                Text = "授权后采集的收藏、回复与发送谢意将直接写入本地 Hub 记忆库。",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x8A, 0x82, 0x79)),
                Margin = new Thickness(0, 0, 0, 10)
            });
#endif

            // Status check card
            Border statusCard = new Border
            {
                Background = new SolidColorBrush(Color.FromRgb(0xFA, 0xF9, 0xF7)),
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xE7, 0xE5, 0xE4)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(14, 12, 14, 12),
                Margin = new Thickness(0, 0, 0, 14)
            };
            Grid stGrid = new Grid();
            stGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            stGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            stGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            stGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel pills = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            _cookiePill = CreateStatusPill("Cookie 未检测", out _cookiePillText);
            _cookiePill.Margin = new Thickness(0, 0, 8, 0);
            _patPill = CreateStatusPill("PAT 未检测", out _patPillText);
            pills.Children.Add(_cookiePill);
            pills.Children.Add(_patPill);
            Grid.SetRow(pills, 0);
            Grid.SetColumn(pills, 0);
            stGrid.Children.Add(pills);

            _btnCheckV2ex = CreateButton("检测 V2EX 授权状态", false);
            _btnCheckV2ex.Padding = new Thickness(12, 5, 12, 5);
            _btnCheckV2ex.Click += delegate
            {
                SaveUiToConfig();
                FireAndForget(Task.Run(delegate { return CheckV2exAuthAsync(); }));
            };
            Grid.SetRow(_btnCheckV2ex, 0);
            Grid.SetColumn(_btnCheckV2ex, 1);
            stGrid.Children.Add(_btnCheckV2ex);

            _v2exStatusDetail = new TextBlock
            {
                Text = "Web Cookie 用于同步收藏、回复和余额「发送谢意」；API v2 PAT 可选，用于优先拉取主题详情。",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x78, 0x71, 0x6C)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 8, 0, 0)
            };
            Grid.SetRow(_v2exStatusDetail, 1);
            Grid.SetColumnSpan(_v2exStatusDetail, 2);
            stGrid.Children.Add(_v2exStatusDetail);
            statusCard.Child = stGrid;
            panel.Children.Add(statusCard);

            // Login method switcher
            panel.Children.Add(CreateSectionTitle("选择登录 / 授权方式"));
            StackPanel switcher = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 12) };
            _rbModePassword = new RadioButton { Content = "账号密码登录（验证码 + 2FA）", GroupName = "AuthMode", IsChecked = true, Margin = new Thickness(0, 0, 16, 0) };
            _rbModeBrowser = new RadioButton { Content = "浏览器快捷导入（Google/Solana/通行密钥）", GroupName = "AuthMode", Margin = new Thickness(0, 0, 16, 0) };
            _rbModeManual = new RadioButton { Content = "手动编辑 Cookie / PAT", GroupName = "AuthMode" };
            _rbModePassword.Checked += delegate { SwitchAuthPanel(0); };
            _rbModeBrowser.Checked += delegate { SwitchAuthPanel(1); };
            _rbModeManual.Checked += delegate { SwitchAuthPanel(2); };
            switcher.Children.Add(_rbModePassword);
            switcher.Children.Add(_rbModeBrowser);
            switcher.Children.Add(_rbModeManual);
            panel.Children.Add(switcher);

            // Panel 1: Username/Password + Captcha + 2FA
            _panelPassword = CreateAuthCard();
            StackPanel pw = new StackPanel();
            Grid pwRow = CreateTwoColGrid();
            _loginUserBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };
            _loginPassBox = new PasswordBox { Padding = new Thickness(7, 5, 7, 5) };
            AddLabeled(pwRow, 0, "V2EX 用户名或邮箱", _loginUserBox);
            AddLabeled(pwRow, 1, "密码", _loginPassBox);
            pw.Children.Add(pwRow);

            Grid capRow = new Grid { Margin = new Thickness(0, 8, 0, 0) };
            capRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(170) });
            capRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(180) });
            capRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            _loginCaptchaBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };
            FrameworkElement capField = (FrameworkElement)CreateField("图形验证码", _loginCaptchaBox);
            capField.Margin = new Thickness(0, 0, 10, 0);
            Grid.SetColumn(capField, 0);
            capRow.Children.Add(capField);

            Border imgBorder = new Border
            {
                Height = 40,
                Margin = new Thickness(0, 14, 10, 6),
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xD6, 0xD3, 0xD1)),
                BorderThickness = new Thickness(1),
                Background = new SolidColorBrush(Color.FromRgb(0xF5, 0xF5, 0xF4)),
                Cursor = Cursors.Hand,
                ToolTip = "点击刷新验证码"
            };
            _captchaImage = new Image { Stretch = Stretch.Uniform };
            imgBorder.Child = _captchaImage;
            imgBorder.MouseLeftButtonUp += delegate { FireAndForget(Task.Run(delegate { return LoadCaptchaAsync(); })); };
            Grid.SetColumn(imgBorder, 1);
            capRow.Children.Add(imgBorder);

            _btnRefreshCaptcha = CreateButton("获取 / 刷新验证码", false);
            _btnRefreshCaptcha.Margin = new Thickness(0, 14, 0, 6);
            _btnRefreshCaptcha.Padding = new Thickness(12, 5, 12, 5);
            _btnRefreshCaptcha.Click += delegate { FireAndForget(Task.Run(delegate { return LoadCaptchaAsync(); })); };
            Grid.SetColumn(_btnRefreshCaptcha, 2);
            capRow.Children.Add(_btnRefreshCaptcha);
            pw.Children.Add(capRow);

            StackPanel loginBtns = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 8, 0, 0) };
            _btnLoginSubmit = CreateAccentButton("登录并获取会话");
            _btnLoginSubmit.Click += delegate { FireAndForget(Task.Run(delegate { return DoPasswordLoginAsync(); })); };
            loginBtns.Children.Add(_btnLoginSubmit);
            pw.Children.Add(loginBtns);

            _panel2fa = new StackPanel { Visibility = Visibility.Collapsed, Margin = new Thickness(0, 12, 0, 0) };
            Grid tfaRow = new Grid();
            tfaRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(190) });
            tfaRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            _login2faBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };
            FrameworkElement tfaField = (FrameworkElement)CreateField("6 位两步验证码（2FA）", _login2faBox);
            tfaField.Margin = new Thickness(0, 0, 10, 0);
            Grid.SetColumn(tfaField, 0);
            tfaRow.Children.Add(tfaField);
            _btn2faSubmit = CreateAccentButton("提交 2FA 验证");
            _btn2faSubmit.Margin = new Thickness(0, 16, 0, 6);
            _btn2faSubmit.Click += delegate { FireAndForget(Task.Run(delegate { return Do2faSubmitAsync(); })); };
            Grid.SetColumn(_btn2faSubmit, 1);
            tfaRow.Children.Add(_btn2faSubmit);
            _panel2fa.Children.Add(tfaRow);
            pw.Children.Add(_panel2fa);

            _loginResultText = new TextBlock
            {
                Text = "首次登录请先点击「获取 / 刷新验证码」。若开启了两步验证会自动展开 2FA 输入框。",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x78, 0x71, 0x6C)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 10, 0, 0)
            };
            pw.Children.Add(_loginResultText);
            _panelPassword.Child = pw;
            panel.Children.Add(_panelPassword);

            // Panel 2: Browser login + Smart clipboard/cURL import
            _panelBrowser = CreateAuthCard();
            _panelBrowser.Visibility = Visibility.Collapsed;
            StackPanel br = new StackPanel();
            br.Children.Add(new TextBlock
            {
                Text = "如果你使用 Google、Solana 钱包、通行密钥登录，或直连遇到 Cloudflare 验证，请用此方式：",
                FontSize = 12,
                Foreground = new SolidColorBrush(Color.FromRgb(0x44, 0x40, 0x3C)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 0, 0, 8)
            });
            br.Children.Add(new TextBlock
            {
                Text = "1. 在浏览器登录 v2ex.com  →  2. 打开 F12「网络(Network)」右键任意请求选择「复制为 cURL」或复制 Cookie 请求头  →  3. 点击下方智能导入。",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x78, 0x71, 0x6C)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 0, 0, 12)
            });
            StackPanel brBtns = new StackPanel { Orientation = Orientation.Horizontal };
            Button btnOpenBrowser = CreateButton("打开浏览器登录 V2EX", false);
            btnOpenBrowser.Click += delegate { Process.Start("https://www.v2ex.com/signin"); };
            Button btnImport = CreateAccentButton("从剪贴板智能导入 (cURL / Header / Cookie)");
            btnImport.Margin = new Thickness(10, 0, 0, 0);
            btnImport.Click += delegate { SmartImportFromClipboard(); };
            brBtns.Children.Add(btnOpenBrowser);
            brBtns.Children.Add(btnImport);
            br.Children.Add(brBtns);
            _importResultText = new TextBlock
            {
                Text = "支持识别 cURL（-H 'cookie: ...' / -b '...'）、HTTP Cookie 行，以及裸 A2/A2O 值。",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x78, 0x71, 0x6C)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 10, 0, 0)
            };
            br.Children.Add(_importResultText);
            _panelBrowser.Child = br;
            panel.Children.Add(_panelBrowser);

            // Panel 3: Manual Cookie / PAT editing
            _panelManual = CreateAuthCard();
            _panelManual.Visibility = Visibility.Collapsed;
            StackPanel mn = new StackPanel();
            Grid patRow = new Grid();
            patRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            patRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            _v2exPatBox = new PasswordBox { Padding = new Thickness(7, 5, 7, 5) };
            Grid.SetColumn(_v2exPatBox, 0);
            patRow.Children.Add(_v2exPatBox);
            Button btnGetPat = CreateButton("获取 Token", false);
            btnGetPat.Margin = new Thickness(8, 0, 0, 0);
            btnGetPat.Padding = new Thickness(12, 5, 12, 5);
            btnGetPat.Click += delegate { Process.Start("https://www.v2ex.com/settings/tokens"); };
            Grid.SetColumn(btnGetPat, 1);
            patRow.Children.Add(btnGetPat);
            mn.Children.Add(CreateFieldElement("API v2 令牌 (PAT，可选)", patRow));

            _v2exCookieBox = new TextBox
            {
                Padding = new Thickness(7, 6, 7, 6),
                Height = 68,
                TextWrapping = TextWrapping.Wrap,
                AcceptsReturn = true,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto
            };
            mn.Children.Add(CreateField("Web Cookie（A2 / A2O / cf_clearance 或完整 Cookie 头）", _v2exCookieBox));

            _v2exUserBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };
            mn.Children.Add(CreateField("V2EX 用户名（可选，留空自动识别）", _v2exUserBox));

            Button btnSaveManual = CreateButton("保存并检测授权", true);
            btnSaveManual.HorizontalAlignment = HorizontalAlignment.Left;
            btnSaveManual.Margin = new Thickness(0, 6, 0, 0);
            btnSaveManual.Click += delegate
            {
                SaveUiToConfig();
                FireAndForget(Task.Run(delegate { return CheckV2exAuthAsync(); }));
            };
            mn.Children.Add(btnSaveManual);
            _panelManual.Child = mn;
            panel.Children.Add(_panelManual);

            // Sync options (always visible below)
            StackPanel syncOpts = new StackPanel { Margin = new Thickness(0, 12, 0, 0) };
            _chkFirstPage = new CheckBox { Content = "抓取主题详情与第 1 页回复（用于匹配感谢回复内容与精确回复时间）", Margin = new Thickness(0, 2, 0, 5) };
            _chkThanks = new CheckBox { Content = "同步余额中的「发送谢意」点赞记录", Margin = new Thickness(0, 2, 0, 4) };
            syncOpts.Children.Add(_chkFirstPage);
            syncOpts.Children.Add(_chkThanks);
            panel.Children.Add(syncOpts);

            sv.Content = panel;
            return sv;
        }

        private void SwitchAuthPanel(int idx)
        {
            if (_panelPassword == null || _panelBrowser == null || _panelManual == null) return;
            _panelPassword.Visibility = idx == 0 ? Visibility.Visible : Visibility.Collapsed;
            _panelBrowser.Visibility = idx == 1 ? Visibility.Visible : Visibility.Collapsed;
            _panelManual.Visibility = idx == 2 ? Visibility.Visible : Visibility.Collapsed;
        }

        private static Border CreateAuthCard()
        {
            return new Border
            {
                Background = Brushes.White,
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(16)
            };
        }

        private static Border CreateStatusPill(string text, out TextBlock textBlock)
        {
            Border b = new Border
            {
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(10, 4, 10, 4),
                Background = new SolidColorBrush(Color.FromRgb(0xF5, 0xF5, 0xF4)),
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xE7, 0xE5, 0xE4)),
                BorderThickness = new Thickness(1),
                VerticalAlignment = VerticalAlignment.Center
            };
            textBlock = new TextBlock
            {
                Text = text,
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x57, 0x53, 0x4E)),
                VerticalAlignment = VerticalAlignment.Center
            };
            b.Child = textBlock;
            return b;
        }

        private UIElement BuildProxyPanel()
        {
            ScrollViewer sv = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            StackPanel panel = new StackPanel { Margin = new Thickness(20) };

            panel.Children.Add(CreateSectionTitle("代理模式"));
            StackPanel radios = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 4, 0, 12) };
            _rbProxySystem = new RadioButton { Content = "跟随系统代理（默认）", GroupName = "ProxyMode", Margin = new Thickness(0, 0, 18, 0) };
            _rbProxyCustom = new RadioButton { Content = "自定义代理", GroupName = "ProxyMode", Margin = new Thickness(0, 0, 18, 0) };
            _rbProxyDirect = new RadioButton { Content = "直连", GroupName = "ProxyMode" };
            radios.Children.Add(_rbProxySystem);
            radios.Children.Add(_rbProxyCustom);
            radios.Children.Add(_rbProxyDirect);
            panel.Children.Add(radios);

            panel.Children.Add(CreateSectionTitle("自定义代理参数（HTTP / SOCKS5 / SOCKS5h + 认证）"));
            Grid pg1 = new Grid();
            pg1.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(130) });
            pg1.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            pg1.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(110) });

            _proxyProtoBox = new ComboBox { Padding = new Thickness(6, 4, 6, 4) };
            _proxyProtoBox.Items.Add("http");
            _proxyProtoBox.Items.Add("socks5");
            _proxyProtoBox.Items.Add("socks5h");
            _proxyHostBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };
            _proxyPortBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };

            FrameworkElement fProto = (FrameworkElement)CreateField("协议", _proxyProtoBox);
            fProto.Margin = new Thickness(0, 0, 10, 0);
            FrameworkElement fHost = (FrameworkElement)CreateField("主机", _proxyHostBox);
            fHost.Margin = new Thickness(0, 0, 10, 0);
            FrameworkElement fPort = (FrameworkElement)CreateField("端口", _proxyPortBox);

            Grid.SetColumn(fProto, 0);
            Grid.SetColumn(fHost, 1);
            Grid.SetColumn(fPort, 2);
            pg1.Children.Add(fProto);
            pg1.Children.Add(fHost);
            pg1.Children.Add(fPort);
            panel.Children.Add(pg1);

            Grid pg2 = CreateTwoColGrid();
            pg2.Margin = new Thickness(0, 10, 0, 0);
            _proxyUserBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };
            _proxyPassBox = new PasswordBox { Padding = new Thickness(7, 5, 7, 5) };
            AddLabeled(pg2, 0, "代理账号（可选）", _proxyUserBox);
            AddLabeled(pg2, 1, "代理密码（可选）", _proxyPassBox);
            panel.Children.Add(pg2);

            panel.Children.Add(new TextBlock
            {
                Text = "提示：选择 socks5h 时将通过内置 loopback 桥接器使用 ATYP 0x03 进行远程 DNS 解析。本机 127.0.0.1 / localhost 会自动绕过代理。",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x78, 0x71, 0x6C)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 10, 0, 14)
            });

            _btnTestProxy = CreateButton("检测代理连通性", false);
            _btnTestProxy.HorizontalAlignment = HorizontalAlignment.Left;
            _btnTestProxy.Click += delegate
            {
                SaveUiToConfig();
                FireAndForget(Task.Run(delegate { return TestProxyConnectivityAsync(); }));
            };
            panel.Children.Add(_btnTestProxy);

            _proxyTestResult = new TextBlock
            {
                Text = "",
                FontSize = 12,
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 10, 0, 0),
                Foreground = new SolidColorBrush(Color.FromRgb(0x44, 0x40, 0x3C))
            };
            panel.Children.Add(_proxyTestResult);

            sv.Content = panel;
            return sv;
        }

        private UIElement BuildLogPanel()
        {
            Grid grid = new Grid { Margin = new Thickness(18) };
            grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            Border termBorder = new Border
            {
                Background = new SolidColorBrush(Color.FromRgb(0x17, 0x18, 0x1C)),
                BorderBrush = new SolidColorBrush(Color.FromRgb(0x28, 0x2B, 0x34)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(4)
            };
            _logBox = new RichTextBox
            {
                IsReadOnly = true,
                Background = Brushes.Transparent,
                Foreground = new SolidColorBrush(Color.FromRgb(0xE4, 0xE4, 0xE7)),
                FontFamily = new FontFamily("Consolas, Cascadia Mono, Courier New"),
                FontSize = 12,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                BorderThickness = new Thickness(0),
                Padding = new Thickness(8),
                Document = new FlowDocument()
            };
            termBorder.Child = _logBox;
            Grid.SetRow(termBorder, 0);
            grid.Children.Add(termBorder);

            StackPanel tools = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 12, 0, 0) };
            Button btnCopy = CreateButton("复制日志", false);
            btnCopy.Click += delegate
            {
                TextRange range = new TextRange(_logBox.Document.ContentStart, _logBox.Document.ContentEnd);
                Clipboard.SetText(range.Text);
                AppendLog("INFO", "已复制日志到剪贴板。");
            };
            Button btnClear = CreateButton("清空日志", false);
            btnClear.Margin = new Thickness(8, 0, 0, 0);
            btnClear.Click += delegate { _logBox.Document.Blocks.Clear(); };
            Button btnOpenDir = CreateButton("打开配置目录", false);
            btnOpenDir.Margin = new Thickness(8, 0, 0, 0);
            btnOpenDir.Click += delegate
            {
                string dir = EdgeConfig.GetConfigDir();
                if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
                Process.Start("explorer.exe", dir);
            };
            tools.Children.Add(btnCopy);
            tools.Children.Add(btnClear);
            tools.Children.Add(btnOpenDir);
            Grid.SetRow(tools, 1);
            grid.Children.Add(tools);

            return grid;
        }

        private static TextBlock CreateSectionTitle(string text, double topMargin = 0)
        {
            return new TextBlock
            {
                Text = text,
                FontSize = 12.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(Color.FromRgb(0x1C, 0x19, 0x17)),
                Margin = new Thickness(0, topMargin, 0, 8)
            };
        }

        private static Grid CreateTwoColGrid()
        {
            Grid g = new Grid();
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            return g;
        }

        private static UIElement CreateField(string labelText, Control control)
        {
            return CreateFieldElement(labelText, control);
        }

        private static UIElement CreateFieldElement(string labelText, UIElement control)
        {
            StackPanel sp = new StackPanel { Margin = new Thickness(0, 0, 0, 8) };
            sp.Children.Add(new TextBlock
            {
                Text = labelText,
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x78, 0x71, 0x6C)),
                Margin = new Thickness(0, 0, 0, 3)
            });
            sp.Children.Add(control);
            return sp;
        }

        private static void AddLabeled(Grid g, int col, string labelText, Control control)
        {
            FrameworkElement fe = (FrameworkElement)CreateField(labelText, control);
            fe.Margin = col == 0 ? new Thickness(0, 0, 8, 0) : new Thickness(8, 0, 0, 0);
            Grid.SetColumn(fe, col);
            g.Children.Add(fe);
        }

        private static ControlTemplate CreateRoundedButtonTemplate(CornerRadius radius, Brush hoverBg, Brush hoverBorder)
        {
            ControlTemplate tpl = new ControlTemplate(typeof(Button));
            FrameworkElementFactory bd = new FrameworkElementFactory(typeof(Border));
            bd.Name = "Bd";
            bd.SetValue(Border.CornerRadiusProperty, radius);
            bd.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Control.BackgroundProperty));
            bd.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Control.BorderBrushProperty));
            bd.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Control.BorderThicknessProperty));
            bd.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Control.PaddingProperty));

            FrameworkElementFactory cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            cp.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            cp.SetValue(ContentPresenter.RecognizesAccessKeyProperty, true);
            bd.AppendChild(cp);

            tpl.VisualTree = bd;

            Trigger hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hover.Setters.Add(new Setter(Border.BackgroundProperty, hoverBg, "Bd"));
            hover.Setters.Add(new Setter(Border.BorderBrushProperty, hoverBorder, "Bd"));
            tpl.Triggers.Add(hover);

            Trigger disabled = new Trigger { Property = UIElement.IsEnabledProperty, Value = false };
            disabled.Setters.Add(new Setter(UIElement.OpacityProperty, 0.52));
            tpl.Triggers.Add(disabled);

            return tpl;
        }

        private static Button CreateButton(string text, bool primary)
        {
            Button b = new Button
            {
                Content = text,
                Padding = new Thickness(15, 7, 15, 7),
                FontSize = 12.5,
                FontWeight = FontWeights.Medium,
                Cursor = Cursors.Hand,
                BorderThickness = new Thickness(1)
            };
            if (primary)
            {
                SolidColorBrush bg = new SolidColorBrush(Color.FromRgb(0x1C, 0x19, 0x17));
                SolidColorBrush hoverBg = new SolidColorBrush(Color.FromRgb(0x29, 0x25, 0x24));
                b.Background = bg;
                b.Foreground = Brushes.White;
                b.BorderBrush = bg;
                b.Template = CreateRoundedButtonTemplate(new CornerRadius(8), hoverBg, hoverBg);
            }
            else
            {
                SolidColorBrush border = new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6));
                SolidColorBrush hoverBg = new SolidColorBrush(Color.FromRgb(0xF5, 0xF3, 0xEF));
                SolidColorBrush hoverBorder = new SolidColorBrush(Color.FromRgb(0xD0, 0xC8, 0xBC));
                b.Background = Brushes.White;
                b.Foreground = new SolidColorBrush(Color.FromRgb(0x1C, 0x19, 0x17));
                b.BorderBrush = border;
                b.Template = CreateRoundedButtonTemplate(new CornerRadius(8), hoverBg, hoverBorder);
            }
            return b;
        }

        private static Button CreateAccentButton(string text)
        {
            SolidColorBrush bg = new SolidColorBrush(Color.FromRgb(0x0F, 0x76, 0x6E));
            SolidColorBrush hoverBg = new SolidColorBrush(Color.FromRgb(0x0D, 0x94, 0x88));
            return new Button
            {
                Content = text,
                Padding = new Thickness(16, 7, 16, 7),
                FontSize = 12.5,
                FontWeight = FontWeights.Medium,
                Cursor = Cursors.Hand,
                Background = bg,
                Foreground = Brushes.White,
                BorderBrush = bg,
                BorderThickness = new Thickness(1),
                Template = CreateRoundedButtonTemplate(new CornerRadius(8), hoverBg, hoverBg)
            };
        }

        private void LoadConfigToUi()
        {
            _hubUrlBox.Text = _config.HubUrl;
            _tokenPassBox.Password = _config.EdgeToken ?? "";
            _tokenTextBox.Text = _config.EdgeToken ?? "";
            _nodeNameBox.Text = _config.NodeName;
            _v2exUserBox.Text = _config.V2exUsername ?? "";
            _v2exPatBox.Password = _config.V2exPat ?? "";
            _v2exCookieBox.Text = _config.V2exCookie ?? "";
            _chkFirstPage.IsChecked = _config.FetchFirstPageReplies;
            _chkThanks.IsChecked = _config.SyncThanks;
            _chkAutostart.IsChecked = _config.StartWithWindows;
            _chkTrayClose.IsChecked = _config.MinimizeToTrayOnClose;

            string pm = (_config.ProxyMode ?? "system").ToLowerInvariant();
            _rbProxySystem.IsChecked = (pm == "system");
            _rbProxyCustom.IsChecked = (pm == "custom");
            _rbProxyDirect.IsChecked = (pm == "direct");

            string pp = (_config.ProxyProtocol ?? "http").ToLowerInvariant();
            if (pp != "http" && pp != "socks5" && pp != "socks5h") pp = "http";
            _proxyProtoBox.SelectedItem = pp;
            _proxyHostBox.Text = _config.ProxyHost ?? "";
            _proxyPortBox.Text = _config.ProxyPort.ToString();
            _proxyUserBox.Text = _config.ProxyUsername ?? "";
            _proxyPassBox.Password = _config.ProxyPassword ?? "";

#if EMBEDDED_HUB
            if (_hubPortBox != null) _hubPortBox.Text = _config.HubPort.ToString();
            if (_hubDataDirBox != null) _hubDataDirBox.Text = _config.HubDataDir ?? "";
            if (_chkHubAllowLan != null) _chkHubAllowLan.IsChecked = _config.HubAllowLan;
            if (_chkHubAutoStart != null) _chkHubAutoStart.IsChecked = _config.HubAutoStart;
            if (_chkHubOpenBrowser != null) _chkHubOpenBrowser.IsChecked = _config.HubOpenBrowserOnReady;
#endif
        }

        private void SaveUiToConfig()
        {
            _config.HubUrl = (_hubUrlBox.Text ?? "").Trim();
            if (string.IsNullOrEmpty(_config.HubUrl)) _config.HubUrl = "http://127.0.0.1:3456";
            _config.EdgeToken = (_showingToken ? (_tokenTextBox.Text ?? "") : (_tokenPassBox.Password ?? "")).Trim();
            _tokenPassBox.Password = _config.EdgeToken;
            _tokenTextBox.Text = _config.EdgeToken;
            _config.NodeName = (_nodeNameBox.Text ?? "").Trim();
            if (string.IsNullOrEmpty(_config.NodeName)) _config.NodeName = Environment.MachineName;
            _config.V2exUsername = (_v2exUserBox.Text ?? "").Trim();
            _config.V2exPat = (_v2exPatBox.Password ?? "").Trim();
            _config.V2exCookie = (_v2exCookieBox.Text ?? "").Trim();
            _config.FetchFirstPageReplies = (_chkFirstPage.IsChecked == true);
            _config.SyncThanks = (_chkThanks.IsChecked == true);
            _config.StartWithWindows = (_chkAutostart.IsChecked == true);
            _config.MinimizeToTrayOnClose = (_chkTrayClose.IsChecked == true);

            if (_rbProxyCustom.IsChecked == true) _config.ProxyMode = "custom";
            else if (_rbProxyDirect.IsChecked == true) _config.ProxyMode = "direct";
            else _config.ProxyMode = "system";

            _config.ProxyProtocol = _proxyProtoBox.SelectedItem != null ? Convert.ToString(_proxyProtoBox.SelectedItem) : "http";
            _config.ProxyHost = (_proxyHostBox.Text ?? "").Trim();
            int port;
            if (!int.TryParse((_proxyPortBox.Text ?? "").Trim(), out port) || port <= 0 || port > 65535) port = 7890;
            _config.ProxyPort = port;
            _config.ProxyUsername = (_proxyUserBox.Text ?? "").Trim();
            _config.ProxyPassword = _proxyPassBox.Password ?? "";

#if EMBEDDED_HUB
            if (_hubPortBox != null)
            {
                int hPort;
                if (!int.TryParse((_hubPortBox.Text ?? "").Trim(), out hPort) || hPort <= 0 || hPort > 65535) hPort = 3456;
                _config.HubPort = hPort;
            }
            if (_hubDataDirBox != null) _config.HubDataDir = (_hubDataDirBox.Text ?? "").Trim();
            if (_chkHubAllowLan != null) _config.HubAllowLan = (_chkHubAllowLan.IsChecked == true);
            if (_chkHubAutoStart != null) _config.HubAutoStart = (_chkHubAutoStart.IsChecked == true);
            if (_chkHubOpenBrowser != null) _config.HubOpenBrowserOnReady = (_chkHubOpenBrowser.IsChecked == true);
#endif

            _config.Save();
            ApplyAutostart(_config.StartWithWindows);
        }

        private void ApplyAutostart(bool enable)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Run", true))
                {
                    if (key == null) return;
#if EMBEDDED_HUB
                    string regName = "RecallDesktop";
#else
                    string regName = "RecallEdge";
#endif
                    if (enable)
                    {
                        string exePath = Process.GetCurrentProcess().MainModule.FileName;
                        key.SetValue(regName, "\"" + exePath + "\"");
                    }
                    else if (key.GetValue(regName) != null)
                    {
                        key.DeleteValue(regName, false);
                    }
                }
            }
            catch (Exception ex)
            {
                AppendLog("WARN", "更新开机自启失败: " + ex.Message);
            }
        }

        private void InitTray()
        {
            _trayIcon = new System.Windows.Forms.NotifyIcon();
            _trayIcon.Icon = _appDrawingIcon != null ? _appDrawingIcon : System.Drawing.SystemIcons.Application;
#if EMBEDDED_HUB
            _trayIcon.Text = "Recall Desktop · 留痕桌面一体版";
#else
            _trayIcon.Text = "Recall Edge · 留痕边缘助手";
#endif
            _trayIcon.Visible = true;

            System.Windows.Forms.ContextMenuStrip menu = new System.Windows.Forms.ContextMenuStrip();
#if EMBEDDED_HUB
            menu.Items.Add("打开 Recall（独立窗口模式）", null, delegate { OpenLocalWebUiAppMode(); });
            menu.Items.Add("打开 Recall（默认浏览器）", null, delegate { OpenLocalWebUi(); });
            menu.Items.Add("打开桌面控制台", null, delegate { RestoreWindow(); });
            menu.Items.Add("重启本地 Hub", null, delegate
            {
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    SaveUiToConfig();
                    FireAndForget(RestartEmbeddedHubAndConnectAsync());
                }));
            });
            menu.Items.Add("立即同步 V2EX", null, delegate
            {
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    SaveUiToConfig();
                    FireAndForget(Task.Run(delegate { return RunDirectSyncAsync(false); }));
                }));
            });
            menu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
            menu.Items.Add("退出（停止 Hub 与 Edge）", null, delegate
            {
                _exiting = true;
                Dispatcher.BeginInvoke(new Action(delegate { Close(); }));
            });
#else
            menu.Items.Add("打开主窗口", null, delegate { RestoreWindow(); });
            menu.Items.Add("立即同步 V2EX", null, delegate
            {
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    SaveUiToConfig();
                    FireAndForget(Task.Run(delegate { return RunDirectSyncAsync(false); }));
                }));
            });
            menu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
            menu.Items.Add("退出", null, delegate
            {
                _exiting = true;
                Dispatcher.BeginInvoke(new Action(delegate { Close(); }));
            });
#endif

            _trayIcon.ContextMenuStrip = menu;
            _trayIcon.DoubleClick += delegate { RestoreWindow(); };
        }

        private void RestoreWindow()
        {
            Dispatcher.BeginInvoke(new Action(delegate
            {
                Show();
                WindowState = WindowState.Normal;
                Activate();
            }));
        }

        private void OnWindowClosing(object sender, System.ComponentModel.CancelEventArgs e)
        {
            if (!_exiting && _config.MinimizeToTrayOnClose)
            {
                e.Cancel = true;
                Hide();
                if (_trayIcon != null)
                {
#if EMBEDDED_HUB
                    _trayIcon.ShowBalloonTip(2500, "Recall Desktop", "已最小化到系统托盘，本地 Hub 与 Edge 后台继续运行。", System.Windows.Forms.ToolTipIcon.Info);
#else
                    _trayIcon.ShowBalloonTip(2500, "Recall Edge", "已最小化到系统托盘，后台保持连接。", System.Windows.Forms.ToolTipIcon.Info);
#endif
                }
                return;
            }
            DisconnectHub();
#if EMBEDDED_HUB
            if (_hubManager != null)
            {
                _hubManager.Dispose();
                _hubManager = null;
            }
#endif
            if (_trayIcon != null)
            {
                _trayIcon.Visible = false;
                _trayIcon.Dispose();
                _trayIcon = null;
            }
        }

#if EMBEDDED_HUB
        private void OpenLocalWebUi()
        {
            int port = (_hubManager != null && _hubManager.ActivePort > 0) ? _hubManager.ActivePort : _config.HubPort;
            try
            {
                Process.Start(string.Format("http://127.0.0.1:{0}", port));
            }
            catch (Exception ex)
            {
                AppendLog("ERROR", "打开浏览器失败: " + ex.Message);
            }
        }

        private void OpenLocalWebUiAppMode()
        {
            int port = (_hubManager != null && _hubManager.ActivePort > 0) ? _hubManager.ActivePort : _config.HubPort;
            string url = string.Format("http://127.0.0.1:{0}", port);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string[] browsers = new string[]
            {
                Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe")
            };
            for (int i = 0; i < browsers.Length; i++)
            {
                if (File.Exists(browsers[i]))
                {
                    try
                    {
                        ProcessStartInfo psi = new ProcessStartInfo();
                        psi.FileName = browsers[i];
                        psi.Arguments = "--app=" + url;
                        psi.UseShellExecute = true;
                        Process.Start(psi);
                        return;
                    }
                    catch { }
                }
            }
            OpenLocalWebUi();
        }

        private async Task StartEmbeddedHubAndConnectAsync()
        {
            string token = await _hubManager.StartAsync(_config.Clone());
            bool hubReady = (_hubManager.State == "running" || _hubManager.State == "external");
            if (hubReady)
            {
                string localUrl = string.Format("http://127.0.0.1:{0}", _hubManager.ActivePort);
                _config.HubUrl = localUrl;
                if (!string.IsNullOrEmpty(token)) _config.EdgeToken = token;
                _config.Save();

                Dispatcher.BeginInvoke(new Action(delegate
                {
                    _hubUrlBox.Text = localUrl;
                    _tokenPassBox.Password = _config.EdgeToken ?? "";
                    _tokenTextBox.Text = _config.EdgeToken ?? "";
                    StartConnectLoop();
                    if (_config.HubOpenBrowserOnReady)
                    {
                        OpenLocalWebUi();
                    }
                }));
            }
        }

        private async Task RestartEmbeddedHubAndConnectAsync()
        {
            DisconnectHub();
            string token = await _hubManager.RestartAsync(_config.Clone());
            bool hubReady = (_hubManager.State == "running" || _hubManager.State == "external");
            if (hubReady)
            {
                string localUrl = string.Format("http://127.0.0.1:{0}", _hubManager.ActivePort);
                _config.HubUrl = localUrl;
                if (!string.IsNullOrEmpty(token)) _config.EdgeToken = token;
                _config.Save();
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    _hubUrlBox.Text = localUrl;
                    _tokenPassBox.Password = _config.EdgeToken ?? "";
                    _tokenTextBox.Text = _config.EdgeToken ?? "";
                    StartConnectLoop();
                }));
            }
        }

        private void RefreshEmbeddedHubUi()
        {
            if (_hubManager == null) return;
            Dispatcher.BeginInvoke(new Action(delegate
            {
                string st = _hubManager.State;
                string badgeText = "本地 Hub 未启动";
                string stateLabel = "已停止";
                Color dotColor = Color.FromRgb(0xA8, 0xA2, 0x9E);

                if (st == "starting")
                {
                    badgeText = "Hub 启动中";
                    stateLabel = "启动中...";
                    dotColor = Color.FromRgb(0xD9, 0x77, 0x06);
                }
                else if (st == "running")
                {
                    badgeText = string.Format("Hub :{0}", _hubManager.ActivePort);
                    stateLabel = "运行中（托管子进程）";
                    dotColor = Color.FromRgb(0x05, 0x96, 0x69);
                }
                else if (st == "external")
                {
                    badgeText = string.Format("Hub 复用 :{0}", _hubManager.ActivePort);
                    stateLabel = "外部实例（自动复用）";
                    dotColor = Color.FromRgb(0x02, 0x84, 0xC7);
                }
                else if (st == "error")
                {
                    badgeText = "Hub 异常";
                    stateLabel = "启动失败";
                    dotColor = Color.FromRgb(0xE1, 0x1D, 0x48);
                }
                else
                {
                    badgeText = "Hub 未启动";
                }

                if (_localHubBadgeText != null) _localHubBadgeText.Text = badgeText;
                if (_localHubDot != null) _localHubDot.Fill = new SolidColorBrush(dotColor);
                if (_embeddedStateText != null) _embeddedStateText.Text = stateLabel;
                if (_embeddedPidText != null) _embeddedPidText.Text = _hubManager.ManagedPid > 0 ? _hubManager.ManagedPid.ToString() : "—";
                if (_embeddedUrlText != null) _embeddedUrlText.Text = string.Format("http://127.0.0.1:{0}", _hubManager.ActivePort > 0 ? _hubManager.ActivePort : _config.HubPort);
                if (_embeddedDataDirText != null) _embeddedDataDirText.Text = !string.IsNullOrEmpty(_hubManager.ActiveDataDir) ? _hubManager.ActiveDataDir : EmbeddedHubManager.ResolveDataDir(_config);
                if (_embeddedRuntimeText != null) _embeddedRuntimeText.Text = !string.IsNullOrEmpty(_hubManager.ActiveRuntimeInfo) ? _hubManager.ActiveRuntimeInfo : "待启动探测";
                if (_embeddedErrorText != null)
                {
                    _embeddedErrorText.Text = _hubManager.LastError ?? "";
                    _embeddedErrorText.Visibility = string.IsNullOrEmpty(_hubManager.LastError) ? Visibility.Collapsed : Visibility.Visible;
                }
                if (_btnLocalHubStart != null) _btnLocalHubStart.IsEnabled = (st == "stopped" || st == "error");
                if (_btnLocalHubStop != null) _btnLocalHubStop.IsEnabled = (st == "running");
                if (_btnLocalHubRestart != null) _btnLocalHubRestart.IsEnabled = (st != "starting");
            }));
        }

        private UIElement BuildEmbeddedHubPanel()
        {
            ScrollViewer sv = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            StackPanel panel = new StackPanel { Margin = new Thickness(20) };

            // Top Hero Card
            Border hero = new Border
            {
                Background = new SolidColorBrush(Color.FromRgb(0xF7, 0xF5, 0xF2)),
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(18, 14, 18, 14),
                Margin = new Thickness(0, 0, 0, 14)
            };
            Grid heroGrid = new Grid();
            heroGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            heroGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            TextBlock heroDesc = new TextBlock
            {
                Text = "本地记忆库、Web 界面与边缘采集器已一体化运行，日常使用直接在界面中浏览与追忆，本控制台可最小化至托盘常驻。",
                FontSize = 12,
                Foreground = new SolidColorBrush(Color.FromRgb(0x57, 0x53, 0x4E)),
                TextWrapping = TextWrapping.Wrap,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 16, 0)
            };
            Grid.SetColumn(heroDesc, 0);
            heroGrid.Children.Add(heroDesc);

            StackPanel heroBtns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            Button btnHeroWeb = CreateButton("打开 Recall 主界面", true);
            btnHeroWeb.Click += delegate { OpenLocalWebUi(); };
            Button btnHeroApp = CreateButton("独立窗口模式 (App)", false);
            btnHeroApp.Margin = new Thickness(8, 0, 0, 0);
            btnHeroApp.Click += delegate { OpenLocalWebUiAppMode(); };
            heroBtns.Children.Add(btnHeroWeb);
            heroBtns.Children.Add(btnHeroApp);
            Grid.SetColumn(heroBtns, 1);
            heroGrid.Children.Add(heroBtns);
            hero.Child = heroGrid;
            panel.Children.Add(hero);

            // Two-column Status & Controls Grid
            Grid twoCol = CreateTwoColGrid();
            twoCol.Margin = new Thickness(0, 0, 0, 14);

            // Left Card: Embedded Hub Service
            Border leftCard = new Border
            {
                Background = Brushes.White,
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(16, 14, 16, 14),
                Margin = new Thickness(0, 0, 7, 0)
            };
            StackPanel leftStack = new StackPanel();
            leftStack.Children.Add(CreateSectionTitle("内嵌 Hub 服务"));
            Grid infoGrid = new Grid();
            infoGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(68) });
            infoGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            for (int r = 0; r < 5; r++) infoGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            _embeddedStateText = AddInfoRow(infoGrid, 0, "状态", "已停止");
            _embeddedUrlText = AddInfoRow(infoGrid, 1, "访问地址", "http://127.0.0.1:3456");
            _embeddedPidText = AddInfoRow(infoGrid, 2, "托管 PID", "—");
            _embeddedDataDirText = AddInfoRow(infoGrid, 3, "数据目录", EmbeddedHubManager.ResolveDataDir(_config));
            _embeddedRuntimeText = AddInfoRow(infoGrid, 4, "运行时", "待启动探测");
            leftStack.Children.Add(infoGrid);

            _embeddedErrorText = new TextBlock
            {
                Text = "",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0xE1, 0x1D, 0x48)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 6, 0, 0),
                Visibility = Visibility.Collapsed
            };
            leftStack.Children.Add(_embeddedErrorText);

            StackPanel hubBtns = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 12, 0, 0) };
            _btnLocalHubStart = CreateButton("启动", false);
            _btnLocalHubStart.Padding = new Thickness(11, 5, 11, 5);
            _btnLocalHubStart.FontSize = 12;
            _btnLocalHubStart.Click += delegate
            {
                SaveUiToConfig();
                FireAndForget(StartEmbeddedHubAndConnectAsync());
            };
            _btnLocalHubRestart = CreateButton("重启", false);
            _btnLocalHubRestart.Padding = new Thickness(11, 5, 11, 5);
            _btnLocalHubRestart.FontSize = 12;
            _btnLocalHubRestart.Margin = new Thickness(6, 0, 0, 0);
            _btnLocalHubRestart.Click += delegate
            {
                SaveUiToConfig();
                FireAndForget(RestartEmbeddedHubAndConnectAsync());
            };
            _btnLocalHubStop = CreateButton("停止", false);
            _btnLocalHubStop.Padding = new Thickness(11, 5, 11, 5);
            _btnLocalHubStop.FontSize = 12;
            _btnLocalHubStop.Margin = new Thickness(6, 0, 0, 0);
            _btnLocalHubStop.Click += delegate { _hubManager.Stop(); };
            Button btnOpenData = CreateButton("数据目录", false);
            btnOpenData.Padding = new Thickness(11, 5, 11, 5);
            btnOpenData.FontSize = 12;
            btnOpenData.Margin = new Thickness(6, 0, 0, 0);
            btnOpenData.Click += delegate
            {
                string dir = EmbeddedHubManager.ResolveDataDir(_config);
                if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
                Process.Start("explorer.exe", dir);
            };
            hubBtns.Children.Add(_btnLocalHubStart);
            hubBtns.Children.Add(_btnLocalHubRestart);
            hubBtns.Children.Add(_btnLocalHubStop);
            hubBtns.Children.Add(btnOpenData);
            leftStack.Children.Add(hubBtns);
            leftCard.Child = leftStack;
            Grid.SetColumn(leftCard, 0);
            twoCol.Children.Add(leftCard);

            // Right Card: Built-in Edge Collector & Desktop Settings
            Border rightCard = new Border
            {
                Background = Brushes.White,
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(16, 14, 16, 14),
                Margin = new Thickness(7, 0, 0, 0)
            };
            StackPanel rightStack = new StackPanel();
            rightStack.Children.Add(CreateSectionTitle("内置边缘采集器 & 桌面设置"));

            Border pairBadge = new Border
            {
                Background = new SolidColorBrush(Color.FromRgb(0xEC, 0xFD, 0xF5)),
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xA7, 0xF3, 0xD0)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(7),
                Padding = new Thickness(10, 5, 10, 5),
                Margin = new Thickness(0, 0, 0, 10)
            };
            pairBadge.Child = new TextBlock
            {
                Text = "✓ 已自动配对本机 Hub，无需手动填写 Token",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x06, 0x5F, 0x46))
            };
            rightStack.Children.Add(pairBadge);

            _nodeNameBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };
            rightStack.Children.Add(CreateField("节点名称", _nodeNameBox));

            _chkAutostart = new CheckBox { Content = "开机自动启动", Margin = new Thickness(0, 2, 0, 5) };
            _chkTrayClose = new CheckBox { Content = "关闭窗口时最小化到系统托盘", Margin = new Thickness(0, 0, 0, 8) };
            rightStack.Children.Add(_chkAutostart);
            rightStack.Children.Add(_chkTrayClose);

            // Collapsed Advanced Expander keeping internal controls instantiated & accessible
            Expander advExp = new Expander
            {
                Header = "高级：内部通信凭证与手动诊断",
                IsExpanded = false,
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x57, 0x53, 0x4E)),
                Margin = new Thickness(0, 4, 0, 0)
            };
            StackPanel advStack = new StackPanel { Margin = new Thickness(0, 8, 0, 0) };
            _hubUrlBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };
            advStack.Children.Add(CreateField("内部 Hub 地址", _hubUrlBox));

            Grid tokRow = new Grid();
            tokRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            tokRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            _tokenPassBox = new PasswordBox { Padding = new Thickness(7, 5, 7, 5) };
            _tokenTextBox = new TextBox { Padding = new Thickness(7, 5, 7, 5), Visibility = Visibility.Collapsed };
            Grid.SetColumn(_tokenPassBox, 0);
            Grid.SetColumn(_tokenTextBox, 0);
            tokRow.Children.Add(_tokenPassBox);
            tokRow.Children.Add(_tokenTextBox);
            _btnToggleToken = CreateButton("显示", false);
            _btnToggleToken.Padding = new Thickness(10, 4, 10, 4);
            _btnToggleToken.FontSize = 11.5;
            _btnToggleToken.Margin = new Thickness(6, 0, 0, 0);
            _btnToggleToken.Click += delegate
            {
                _showingToken = !_showingToken;
                if (_showingToken)
                {
                    _tokenTextBox.Text = _tokenPassBox.Password;
                    _tokenPassBox.Visibility = Visibility.Collapsed;
                    _tokenTextBox.Visibility = Visibility.Visible;
                    _btnToggleToken.Content = "隐藏";
                }
                else
                {
                    _tokenPassBox.Password = _tokenTextBox.Text;
                    _tokenTextBox.Visibility = Visibility.Collapsed;
                    _tokenPassBox.Visibility = Visibility.Visible;
                    _btnToggleToken.Content = "显示";
                }
            };
            Grid.SetColumn(_btnToggleToken, 1);
            tokRow.Children.Add(_btnToggleToken);
            advStack.Children.Add(CreateFieldElement("内部 Edge Token", tokRow));

            _btnTestHub = CreateButton("手动检测通信", false);
            _btnTestHub.Padding = new Thickness(11, 4, 11, 4);
            _btnTestHub.FontSize = 11.5;
            _btnTestHub.HorizontalAlignment = HorizontalAlignment.Left;
            _btnTestHub.Click += delegate
            {
                SaveUiToConfig();
                FireAndForget(Task.Run(delegate { return TestHubConnectionAsync(); }));
            };
            advStack.Children.Add(_btnTestHub);

            _hubTestResult = new TextBlock
            {
                Text = "",
                FontSize = 11,
                TextWrapping = TextWrapping.Wrap,
                Foreground = new SolidColorBrush(Color.FromRgb(0x57, 0x53, 0x4E)),
                Margin = new Thickness(0, 6, 0, 0)
            };
            advStack.Children.Add(_hubTestResult);
            advExp.Content = advStack;
            rightStack.Children.Add(advExp);

            rightCard.Child = rightStack;
            Grid.SetColumn(rightCard, 1);
            twoCol.Children.Add(rightCard);
            panel.Children.Add(twoCol);

            // Bottom Card: Service Parameters
            Border paramCard = new Border
            {
                Background = Brushes.White,
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xE4, 0xDF, 0xD6)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(16, 14, 16, 14)
            };
            StackPanel paramStack = new StackPanel();
            paramStack.Children.Add(CreateSectionTitle("服务参数"));

            Grid cfgGrid = new Grid();
            cfgGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(130) });
            cfgGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            _hubPortBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };
            _hubDataDirBox = new TextBox { Padding = new Thickness(7, 5, 7, 5) };
            FrameworkElement fPort = (FrameworkElement)CreateField("本地 Hub 端口", _hubPortBox);
            fPort.Margin = new Thickness(0, 0, 12, 0);
            FrameworkElement fData = (FrameworkElement)CreateField("自定义数据目录（留空使用默认或 portable 同级 data\\）", _hubDataDirBox);
            Grid.SetColumn(fPort, 0);
            Grid.SetColumn(fData, 1);
            cfgGrid.Children.Add(fPort);
            cfgGrid.Children.Add(fData);
            paramStack.Children.Add(cfgGrid);

            StackPanel chkRow = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 6, 0, 10) };
            _chkHubAllowLan = new CheckBox { Content = "允许局域网访问 (0.0.0.0)", Margin = new Thickness(0, 0, 18, 0) };
            _chkHubAutoStart = new CheckBox { Content = "随软件自动启动本地 Hub", Margin = new Thickness(0, 0, 18, 0) };
            _chkHubOpenBrowser = new CheckBox { Content = "就绪后自动打开浏览器" };
            chkRow.Children.Add(_chkHubAllowLan);
            chkRow.Children.Add(_chkHubAutoStart);
            chkRow.Children.Add(_chkHubOpenBrowser);
            paramStack.Children.Add(chkRow);

            Button btnSaveHubCfg = CreateButton("保存参数（重启 Hub 生效）", true);
            btnSaveHubCfg.HorizontalAlignment = HorizontalAlignment.Left;
            btnSaveHubCfg.Click += delegate
            {
                SaveUiToConfig();
                AppendLog("INFO", "已保存本地 Hub 参数，点击「重启」使端口/监听/数据目录生效。");
            };
            paramStack.Children.Add(btnSaveHubCfg);
            paramCard.Child = paramStack;
            panel.Children.Add(paramCard);

            sv.Content = panel;
            return sv;
        }

        private static TextBlock AddInfoRow(Grid grid, int row, string label, string value)
        {
            TextBlock lbl = new TextBlock
            {
                Text = label,
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(0x78, 0x71, 0x6C)),
                Margin = new Thickness(0, 3, 8, 3)
            };
            TextBlock val = new TextBlock
            {
                Text = value,
                FontSize = 12,
                Foreground = new SolidColorBrush(Color.FromRgb(0x1C, 0x19, 0x17)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 3, 0, 3)
            };
            Grid.SetRow(lbl, row);
            Grid.SetColumn(lbl, 0);
            Grid.SetRow(val, row);
            Grid.SetColumn(val, 1);
            grid.Children.Add(lbl);
            grid.Children.Add(val);
            return val;
        }
#endif

        private static bool IsLocalOrPrivateHost(string host)
        {
            if (string.IsNullOrWhiteSpace(host)) return true;
            string clean = host.Trim().ToLowerInvariant().Trim('[', ']');
            if (clean == "localhost" || clean == "::1" || clean == "0.0.0.0" || clean.EndsWith(".localhost"))
            {
                return true;
            }
            IPAddress ip;
            if (IPAddress.TryParse(clean, out ip))
            {
                if (ip.AddressFamily == AddressFamily.InterNetwork)
                {
                    byte[] b = ip.GetAddressBytes();
                    if (b[0] == 127 || b[0] == 10) return true;
                    if (b[0] == 192 && b[1] == 168) return true;
                    if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return true;
                    return false;
                }
                if (IPAddress.IsLoopback(ip)) return true;
                return false;
            }
            return !clean.Contains(".") && !clean.Contains(":");
        }

        private static string FormatExceptionChain(Exception ex)
        {
            if (ex == null) return "未知错误";
            List<string> parts = new List<string>();
            HashSet<string> seen = new HashSet<string>(StringComparer.Ordinal);
            Stack<Exception> stack = new Stack<Exception>();
            stack.Push(ex);
            int depth = 0;

            while (stack.Count > 0 && depth < 10)
            {
                depth++;
                Exception cur = stack.Pop();
                if (cur == null) continue;

                AggregateException agg = cur as AggregateException;
                if (agg != null)
                {
                    for (int i = agg.InnerExceptions.Count - 1; i >= 0; i--)
                    {
                        stack.Push(agg.InnerExceptions[i]);
                    }
                    continue;
                }

                string msg = (cur.Message ?? "").Trim();
                WebException wex = cur as WebException;
                if (wex != null)
                {
                    HttpWebResponse httpResp = wex.Response as HttpWebResponse;
                    if (httpResp != null)
                    {
                        msg = string.Format("HTTP {0} {1} ({2})", (int)httpResp.StatusCode, httpResp.StatusDescription, wex.Status);
                    }
                    else
                    {
                        msg = string.Format("{0} ({1})", msg, wex.Status);
                    }
                }
                else
                {
                    SocketException sex = cur as SocketException;
                    if (sex != null)
                    {
                        msg = string.Format("{0} (SocketError: {1})", msg, sex.SocketErrorCode);
                    }
                }

                if (!string.IsNullOrEmpty(msg) && !seen.Contains(msg))
                {
                    seen.Add(msg);
                    parts.Add(msg);
                }

                if (cur.InnerException != null) stack.Push(cur.InnerException);
            }

            return parts.Count > 0 ? string.Join(" → ", parts.ToArray()) : ex.GetType().Name;
        }

        private void SetHubBadge(string text, Color dotColor)
        {
            Dispatcher.BeginInvoke(new Action(delegate
            {
#if EMBEDDED_HUB
                _hubBadgeText.Text = "Edge " + text;
#else
                _hubBadgeText.Text = "Hub " + text;
#endif
                _hubDot.Fill = new SolidColorBrush(dotColor);
            }));
        }

        private void SetV2exBadge(string text, Color dotColor)
        {
            Dispatcher.BeginInvoke(new Action(delegate
            {
                _v2exBadgeText.Text = "V2EX " + text;
                _v2exDot.Fill = new SolidColorBrush(dotColor);
            }));
        }

        private static void StylePill(Border pill, TextBlock text, string content, string tone)
        {
            text.Text = content;
            if (tone == "ok")
            {
                pill.Background = new SolidColorBrush(Color.FromRgb(0xEC, 0xFD, 0xF5));
                pill.BorderBrush = new SolidColorBrush(Color.FromRgb(0xA7, 0xF3, 0xD0));
                text.Foreground = new SolidColorBrush(Color.FromRgb(0x06, 0x5F, 0x46));
            }
            else if (tone == "warn")
            {
                pill.Background = new SolidColorBrush(Color.FromRgb(0xFF, 0xFB, 0xEB));
                pill.BorderBrush = new SolidColorBrush(Color.FromRgb(0xFC, 0xD3, 0x4D));
                text.Foreground = new SolidColorBrush(Color.FromRgb(0x92, 0x40, 0x0E));
            }
            else if (tone == "err")
            {
                pill.Background = new SolidColorBrush(Color.FromRgb(0xFF, 0xF1, 0xF2));
                pill.BorderBrush = new SolidColorBrush(Color.FromRgb(0xFE, 0xCD, 0xD3));
                text.Foreground = new SolidColorBrush(Color.FromRgb(0x9F, 0x12, 0x39));
            }
            else
            {
                pill.Background = new SolidColorBrush(Color.FromRgb(0xF5, 0xF5, 0xF4));
                pill.BorderBrush = new SolidColorBrush(Color.FromRgb(0xE7, 0xE5, 0xE4));
                text.Foreground = new SolidColorBrush(Color.FromRgb(0x57, 0x53, 0x4E));
            }
        }

        private void AppendLog(string level, string message)
        {
            Dispatcher.BeginInvoke(new Action(delegate
            {
                if (_logBox == null) return;
                string ts = DateTime.Now.ToString("HH:mm:ss");
                Color col = Color.FromRgb(0xD4, 0xD4, 0xD8);
                if (level == "SYNC") col = Color.FromRgb(0x34, 0xD3, 0x99);
                else if (level == "HUB") col = Color.FromRgb(0x38, 0xBD, 0xF8);
                else if (level == "WARN") col = Color.FromRgb(0xFB, 0xBF, 0x24);
                else if (level == "ERROR") col = Color.FromRgb(0xFB, 0x71, 0x85);
                else if (level == "INFO") col = Color.FromRgb(0x93, 0xC5, 0xFD);

                Paragraph p = new Paragraph { Margin = new Thickness(0, 1, 0, 1) };
                p.Inlines.Add(new Run("[" + ts + "] ") { Foreground = new SolidColorBrush(Color.FromRgb(0x71, 0x71, 0x7A)) });
                p.Inlines.Add(new Run("[" + level + "] ") { Foreground = new SolidColorBrush(col), FontWeight = FontWeights.Bold });
                p.Inlines.Add(new Run(message) { Foreground = new SolidColorBrush(Color.FromRgb(0xE4, 0xE4, 0xE7)) });
                _logBox.Document.Blocks.Add(p);

                while (_logBox.Document.Blocks.Count > 500)
                {
                    _logBox.Document.Blocks.Remove(_logBox.Document.Blocks.FirstBlock);
                }
                _logBox.ScrollToEnd();
            }));
        }

        private void ShowTrayError(string title, string text)
        {
            if (_trayIcon != null) _trayIcon.ShowBalloonTip(4000, title, text, System.Windows.Forms.ToolTipIcon.Error);
        }

        private void SmartImportFromClipboard()
        {
            try
            {
                string raw = Clipboard.ContainsText() ? Clipboard.GetText() : "";
                string extracted = V2exScraper.ExtractCookieFromClipboard(raw);
                if (string.IsNullOrEmpty(extracted))
                {
                    _importResultText.Text = "未在剪贴板中识别到有效的 V2EX Cookie 或 cURL 命令，请确认已复制完整请求头。";
                    _importResultText.Foreground = new SolidColorBrush(Color.FromRgb(0xE1, 0x1D, 0x48));
                    return;
                }
                _config.V2exCookie = extracted;
                _config.Save();
                _v2exCookieBox.Text = extracted;

                List<string> keys = new List<string>();
                if (Regex.IsMatch(extracted, "(?:^|;\\s*)A2=", RegexOptions.IgnoreCase)) keys.Add("A2");
                if (Regex.IsMatch(extracted, "(?:^|;\\s*)A2O=", RegexOptions.IgnoreCase)) keys.Add("A2O");
                if (Regex.IsMatch(extracted, "(?:^|;\\s*)cf_clearance=", RegexOptions.IgnoreCase)) keys.Add("cf_clearance");
                if (Regex.IsMatch(extracted, "(?:^|;\\s*)PB3_SESSION=", RegexOptions.IgnoreCase)) keys.Add("PB3_SESSION");
                string keySummary = keys.Count > 0 ? string.Join(", ", keys.ToArray()) : "自定义 Cookie";

                _importResultText.Text = "已成功导入（包含：" + keySummary + "），正在自动检测授权状态...";
                _importResultText.Foreground = new SolidColorBrush(Color.FromRgb(0x05, 0x96, 0x69));
                AppendLog("INFO", "从剪贴板智能导入 V2EX Cookie 成功（" + keySummary + "）。");
                FireAndForget(Task.Run(delegate { return CheckV2exAuthAsync(); }));
            }
            catch (Exception ex)
            {
                _importResultText.Text = "导入失败：" + ex.Message;
                _importResultText.Foreground = new SolidColorBrush(Color.FromRgb(0xE1, 0x1D, 0x48));
            }
        }

        private async Task CheckV2exAuthAsync()
        {
            SetV2exBadge("检测中", Color.FromRgb(0xD9, 0x77, 0x06));
            Dispatcher.BeginInvoke(new Action(delegate { _btnCheckV2ex.IsEnabled = false; }));
            V2exAuthStatus st = null;
            string fatalErr = null;
            try
            {
                st = await V2exScraper.CheckAuthStatusAsync(_config.Clone(), AppendLog);
            }
            catch (Exception ex)
            {
                fatalErr = FormatExceptionChain(ex);
            }
            finally
            {
                Dispatcher.BeginInvoke(new Action(delegate { _btnCheckV2ex.IsEnabled = true; }));
            }

            if (fatalErr != null)
            {
                SetV2exBadge("失效", Color.FromRgb(0xE1, 0x1D, 0x48));
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    _v2exStatusDetail.Text = "检测失败：" + fatalErr;
                }));
                AppendLog("ERROR", "检测 V2EX 授权状态失败：" + fatalErr);
                return;
            }

            string resolvedUser = !string.IsNullOrEmpty(st.CookieUsername) ? st.CookieUsername : st.PatUsername;
            if (!string.IsNullOrEmpty(resolvedUser) && string.IsNullOrEmpty(_config.V2exUsername))
            {
                _config.V2exUsername = resolvedUser;
                _config.Save();
                Dispatcher.BeginInvoke(new Action(delegate { _v2exUserBox.Text = resolvedUser; }));
            }

            if (st.CookieOk)
            {
                SetV2exBadge(!string.IsNullOrEmpty(st.CookieUsername) ? ("@" + st.CookieUsername) : "已登录", Color.FromRgb(0x05, 0x96, 0x69));
                FireAndForget(ReportEdgeAlertAsync("edge_auth_recovered", "info", "V2EX 授权已恢复", st.CookieMessage, true));
            }
            else if (st.PatOk)
            {
                SetV2exBadge("仅 PAT", Color.FromRgb(0xD9, 0x77, 0x06));
                if (st.CookieChecked)
                {
                    FireAndForget(ReportEdgeAlertAsync(
                        st.CookieCloudflare ? "edge_cloudflare_blocked" : "edge_auth_expired",
                        "warning",
                        st.CookieCloudflare ? "V2EX 触发 Cloudflare 验证" : "V2EX Web Cookie 已失效",
                        st.CookieMessage,
                        false));
                }
            }
            else if (st.CookieChecked && st.CookieCloudflare)
            {
                SetV2exBadge("CF拦截", Color.FromRgb(0xD9, 0x77, 0x06));
                FireAndForget(ReportEdgeAlertAsync("edge_cloudflare_blocked", "warning", "V2EX 触发 Cloudflare 人机验证", st.CookieMessage, false));
            }
            else if (st.CookieChecked)
            {
                SetV2exBadge("失效", Color.FromRgb(0xE1, 0x1D, 0x48));
                FireAndForget(ReportEdgeAlertAsync("edge_auth_expired", "error", "V2EX Web Cookie 已失效", st.CookieMessage, false));
            }
            else
            {
                SetV2exBadge("未检测", Color.FromRgb(0xA8, 0xA2, 0x9E));
            }

            Dispatcher.BeginInvoke(new Action(delegate
            {
                string cTone = st.CookieOk ? "ok" : (!st.CookieChecked ? "stone" : (st.CookieCloudflare ? "warn" : "err"));
                string pTone = st.PatOk ? "ok" : (!st.PatChecked ? "stone" : "err");
                string cLabel = st.CookieOk
                    ? ("Cookie 已登录" + (!string.IsNullOrEmpty(st.CookieUsername) ? (" (@" + st.CookieUsername + ")") : ""))
                    : (st.CookieChecked ? (st.CookieCloudflare ? "Cookie CF拦截" : "Cookie 已失效") : "Cookie 未配置");
                string pLabel = st.PatOk ? "PAT 有效" : (st.PatChecked ? "PAT 无效" : "PAT 未配置");
                StylePill(_cookiePill, _cookiePillText, cLabel, cTone);
                StylePill(_patPill, _patPillText, pLabel, pTone);

                List<string> notes = new List<string>();
                if (st.CookieChecked && !st.CookieOk) notes.Add("Cookie: " + st.CookieMessage);
                if (st.PatChecked && !st.PatOk) notes.Add("PAT: " + st.PatMessage);
                _v2exStatusDetail.Text = notes.Count > 0 ? string.Join("  |  ", notes.ToArray()) : "授权状态正常，可随时执行收藏 / 回复 / 感谢同步。";
            }));
        }

        private async Task LoadCaptchaAsync()
        {
            Dispatcher.BeginInvoke(new Action(delegate
            {
                _btnRefreshCaptcha.IsEnabled = false;
                _loginResultText.Text = "正在获取 V2EX 登录页与图形验证码...";
                _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0x78, 0x71, 0x6C));
            }));

            V2exSigninSession sess = null;
            string err = null;
            try
            {
                sess = await V2exScraper.FetchSigninSessionAsync(_config.Clone(), AppendLog);
            }
            catch (Exception ex)
            {
                err = ex.Message;
            }

            Dispatcher.BeginInvoke(new Action(delegate
            {
                _btnRefreshCaptcha.IsEnabled = true;
                if (err != null)
                {
                    _loginResultText.Text = "获取验证码失败：" + err;
                    _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0xE1, 0x1D, 0x48));
                    AppendLog("ERROR", "获取 V2EX 登录验证码失败：" + err);
                    return;
                }
                _signinSession = sess;
                if (sess.CaptchaBytes != null && sess.CaptchaBytes.Length > 0)
                {
                    BitmapImage bmp = new BitmapImage();
                    bmp.BeginInit();
                    bmp.CacheOption = BitmapCacheOption.OnLoad;
                    bmp.StreamSource = new MemoryStream(sess.CaptchaBytes);
                    bmp.EndInit();
                    bmp.Freeze();
                    _captchaImage.Source = bmp;
                }
                _loginResultText.Text = "验证码已刷新，请输入账号、密码与验证码后点击登录。";
                _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0x57, 0x53, 0x4E));
            }));
        }

        private async Task DoPasswordLoginAsync()
        {
            if (_signinSession == null)
            {
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    _loginResultText.Text = "请先点击「获取 / 刷新验证码」。";
                    _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0xD9, 0x77, 0x06));
                }));
                return;
            }

            string user = "", pass = "", cap = "";
            Dispatcher.Invoke(new Action(delegate
            {
                user = (_loginUserBox.Text ?? "").Trim();
                pass = _loginPassBox.Password ?? "";
                cap = (_loginCaptchaBox.Text ?? "").Trim();
                _btnLoginSubmit.IsEnabled = false;
                _loginResultText.Text = "正在提交登录...";
            }));

            Dictionary<string, object> res = null;
            string err = null;
            try
            {
                res = await V2exScraper.SubmitSigninAsync(_config.Clone(), _signinSession, user, pass, cap, AppendLog);
            }
            catch (Exception ex)
            {
                err = ex.Message;
            }

            bool ok = res != null && Convert.ToBoolean(res["ok"]);
            bool needs2fa = res != null && res.ContainsKey("needs2fa") && Convert.ToBoolean(res["needs2fa"]);

            Dispatcher.BeginInvoke(new Action(delegate
            {
                _btnLoginSubmit.IsEnabled = true;
                if (err != null)
                {
                    _loginResultText.Text = "登录异常：" + err;
                    _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0xE1, 0x1D, 0x48));
                    return;
                }
                if (needs2fa)
                {
                    _panel2fa.Visibility = Visibility.Visible;
                    _loginResultText.Text = Convert.ToString(res["message"]);
                    _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0xD9, 0x77, 0x06));
                    return;
                }
                if (ok)
                {
                    string cookieStr = Convert.ToString(res["cookie"]);
                    string uname = Convert.ToString(res["username"]);
                    _config.V2exCookie = cookieStr;
                    if (!string.IsNullOrEmpty(uname)) _config.V2exUsername = uname;
                    _config.Save();
                    _v2exCookieBox.Text = cookieStr;
                    if (!string.IsNullOrEmpty(uname)) _v2exUserBox.Text = uname;
                    _panel2fa.Visibility = Visibility.Collapsed;
                    _loginResultText.Text = "登录成功！已保存会话 Cookie，正在验证授权状态...";
                    _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0x05, 0x96, 0x69));
                    AppendLog("INFO", "V2EX 账号密码登录成功。");
                    FireAndForget(Task.Run(delegate { return CheckV2exAuthAsync(); }));
                }
                else
                {
                    _loginResultText.Text = res.ContainsKey("error") ? Convert.ToString(res["error"]) : "登录失败";
                    _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0xE1, 0x1D, 0x48));
                }
            }));
        }

        private async Task Do2faSubmitAsync()
        {
            if (_signinSession == null) return;
            string code = "";
            Dispatcher.Invoke(new Action(delegate
            {
                code = (_login2faBox.Text ?? "").Trim();
                _btn2faSubmit.IsEnabled = false;
            }));
            Dictionary<string, object> res = null;
            string err = null;
            try
            {
                res = await V2exScraper.Submit2faAsync(_config.Clone(), _signinSession, code, AppendLog);
            }
            catch (Exception ex) { err = ex.Message; }

            Dispatcher.BeginInvoke(new Action(delegate
            {
                _btn2faSubmit.IsEnabled = true;
                if (err != null)
                {
                    _loginResultText.Text = "2FA 提交异常：" + err;
                    _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0xE1, 0x1D, 0x48));
                    return;
                }
                if (res != null && Convert.ToBoolean(res["ok"]))
                {
                    string cookieStr = Convert.ToString(res["cookie"]);
                    string uname = Convert.ToString(res["username"]);
                    _config.V2exCookie = cookieStr;
                    if (!string.IsNullOrEmpty(uname)) _config.V2exUsername = uname;
                    _config.Save();
                    _v2exCookieBox.Text = cookieStr;
                    if (!string.IsNullOrEmpty(uname)) _v2exUserBox.Text = uname;
                    _panel2fa.Visibility = Visibility.Collapsed;
                    _loginResultText.Text = "2FA 验证成功！已保存会话 Cookie。";
                    _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0x05, 0x96, 0x69));
                    FireAndForget(Task.Run(delegate { return CheckV2exAuthAsync(); }));
                }
                else
                {
                    _loginResultText.Text = res != null && res.ContainsKey("error") ? Convert.ToString(res["error"]) : "2FA 验证失败";
                    _loginResultText.Foreground = new SolidColorBrush(Color.FromRgb(0xE1, 0x1D, 0x48));
                }
            }));
        }

        private async Task TestHubConnectionAsync()
        {
            Dispatcher.BeginInvoke(new Action(delegate
            {
                _btnTestHub.IsEnabled = false;
                _hubTestResult.Text = "正在检测 Hub /api/health 与 /ws/edge 握手...";
                _hubTestResult.Foreground = new SolidColorBrush(Color.FromRgb(0x78, 0x71, 0x6C));
            }));

            Stopwatch sw = Stopwatch.StartNew();
            string msg;
            bool ok = false;
            try
            {
                EdgeConfig snap = _config.Clone();
                string hubBase = NormalizeHubBase(snap.HubUrl);
                string version = "?";
                int total = 0;

                using (ProxyRuntime rt = ProxyRuntime.Create(new EdgeConfig { ProxyMode = "direct" }, null))
                using (HttpClient client = rt.CreateHttpClient(10))
                using (HttpResponseMessage res = await client.GetAsync(hubBase + "/api/health"))
                {
                    string body = await res.Content.ReadAsStringAsync();
                    if (!res.IsSuccessStatusCode) throw new Exception(string.Format("/api/health 返回 HTTP {0}", (int)res.StatusCode));
                    Dictionary<string, object> data = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(body);
                    if (data != null && data.ContainsKey("version")) version = Convert.ToString(data["version"]);
                    if (data != null && data.ContainsKey("totalMemories")) total = Convert.ToInt32(data["totalMemories"]);
                }

                string wsStatus;
                if (string.IsNullOrWhiteSpace(snap.EdgeToken))
                {
                    wsStatus = "未填写 Edge Auth Token（仅检测了 HTTP）";
                }
                else
                {
                    using (ClientWebSocket testWs = new ClientWebSocket())
                    {
                        string wsUrl = BuildWsUrl(snap.HubUrl, snap.EdgeToken);
                        Uri wsUri = new Uri(wsUrl);
                        testWs.Options.KeepAliveInterval = TimeSpan.Zero;
                        if (IsLocalOrPrivateHost(wsUri.Host)) testWs.Options.Proxy = null;
                        using (CancellationTokenSource cts = new CancellationTokenSource(TimeSpan.FromSeconds(8)))
                        {
                            await testWs.ConnectAsync(wsUri, cts.Token);
                            wsStatus = "WebSocket Token 握手成功";
                            try { await testWs.CloseAsync(WebSocketCloseStatus.NormalClosure, "test", CancellationToken.None); } catch { }
                        }
                    }
                    ok = true;
                }

                sw.Stop();
                msg = string.Format("Hub 响应正常（v{0}，现有记忆 {1} 条，{2}ms） · {3}", version, total, sw.ElapsedMilliseconds, wsStatus);
                AppendLog(ok ? "INFO" : "WARN", msg);
            }
            catch (Exception ex)
            {
                sw.Stop();
                msg = string.Format("Hub 检测失败（{0}ms）：{1}", sw.ElapsedMilliseconds, FormatExceptionChain(ex));
                AppendLog("ERROR", msg);
            }

            string finalMsg = msg;
            bool finalOk = ok;
            Dispatcher.BeginInvoke(new Action(delegate
            {
                _btnTestHub.IsEnabled = true;
                _hubTestResult.Text = finalMsg;
                _hubTestResult.Foreground = new SolidColorBrush(finalOk ? Color.FromRgb(0x05, 0x96, 0x69) : Color.FromRgb(0xE1, 0x1D, 0x48));
            }));
        }

        private static string NormalizeHubBase(string rawUrl)
        {
            string u = (rawUrl ?? "").Trim().TrimEnd('/');
            if (string.IsNullOrEmpty(u)) return "http://127.0.0.1:3456";
            if (u.StartsWith("ws://", StringComparison.OrdinalIgnoreCase)) u = "http://" + u.Substring(5);
            if (u.StartsWith("wss://", StringComparison.OrdinalIgnoreCase)) u = "https://" + u.Substring(6);
            if (u.EndsWith("/ws/edge", StringComparison.OrdinalIgnoreCase)) u = u.Substring(0, u.Length - 8);
            if (!u.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && !u.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) u = "http://" + u;
            return u.TrimEnd('/');
        }

        private static string BuildWsUrl(string hubUrl, string token)
        {
            Uri uri = new Uri(NormalizeHubBase(hubUrl));
            string wsScheme = uri.Scheme == "https" ? "wss" : "ws";
            string url = wsScheme + "://" + uri.Authority + "/ws/edge";
            if (!string.IsNullOrWhiteSpace(token)) url += "?token=" + Uri.EscapeDataString(token.Trim());
            return url;
        }

        private void StartConnectLoop()
        {
            DisconnectHub();
            _manualDisconnect = false;
            _wsCts = new CancellationTokenSource();
            EdgeConfig snapshot = _config.Clone();
            CancellationToken ct = _wsCts.Token;
            FireAndForget(Task.Run(delegate { return WsLoopAsync(snapshot, ct); }));
        }

        private void DisconnectHub()
        {
            _manualDisconnect = true;
            if (_wsCts != null) { try { _wsCts.Cancel(); } catch { } _wsCts = null; }
            if (_ws != null) { try { _ws.Dispose(); } catch { } _ws = null; }
            if (_wsProxy != null) { _wsProxy.Dispose(); _wsProxy = null; }
            SetHubBadge("未连接", Color.FromRgb(0xA8, 0xA2, 0x9E));
        }

        private async Task WsLoopAsync(EdgeConfig cfg, CancellationToken ct)
        {
            int[] delays = new int[] { 3, 6, 12, 20, 30 };
            int attempt = 0;

            while (!ct.IsCancellationRequested && !_manualDisconnect)
            {
                if (string.IsNullOrWhiteSpace(cfg.EdgeToken))
                {
                    SetHubBadge("未配置 Token", Color.FromRgb(0xA8, 0xA2, 0x9E));
                    return;
                }

                string errMsg = null;
                try
                {
                    SetHubBadge("连接中", Color.FromRgb(0xD9, 0x77, 0x06));
                    string wsUrl = BuildWsUrl(cfg.HubUrl, cfg.EdgeToken);
                    Uri hubUri = new Uri(wsUrl);
                    _ws = new ClientWebSocket();
                    _ws.Options.KeepAliveInterval = TimeSpan.Zero;

                    if (IsLocalOrPrivateHost(hubUri.Host))
                    {
                        _ws.Options.Proxy = null;
                        AppendLog("INFO", "Hub 位于本地/局域网，WebSocket 已直连（绕过代理）");
                    }
                    else
                    {
                        _wsProxy = ProxyRuntime.Create(cfg, AppendLog);
                        if (_wsProxy.WebProxy != null) _ws.Options.Proxy = _wsProxy.WebProxy;
                    }

                    await _ws.ConnectAsync(hubUri, ct);
                    attempt = 0;
                    SetHubBadge("已连接", Color.FromRgb(0x05, 0x96, 0x69));
                    AppendLog("INFO", "Hub WebSocket 已连接，注册节点：" + cfg.NodeName);

                    Dictionary<string, object> hello = new Dictionary<string, object>();
                    hello["type"] = "hello";
                    hello["nodeId"] = cfg.NodeId;
                    hello["name"] = cfg.NodeName;
                    hello["capabilities"] = new string[] { "v2ex" };
                    await SendWsJsonAsync(_ws, hello, ct);

                    CancellationTokenSource hbCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    Task hbTask = Task.Run(delegate { return HeartbeatLoopAsync(_ws, hbCts.Token); });
                    await ReceiveLoopAsync(_ws, ct);
                    hbCts.Cancel();
                    try { await hbTask; } catch { }
                }
                catch (OperationCanceledException) { break; }
                catch (Exception ex) { errMsg = FormatExceptionChain(ex); }
                finally
                {
                    if (_ws != null) { try { _ws.Dispose(); } catch { } _ws = null; }
                    if (_wsProxy != null) { _wsProxy.Dispose(); _wsProxy = null; }
                }

                if (ct.IsCancellationRequested || _manualDisconnect) break;
                int waitSec = delays[Math.Min(attempt, delays.Length - 1)];
                attempt++;
                SetHubBadge("重连中", Color.FromRgb(0xE1, 0x1D, 0x48));
                if (errMsg != null) AppendLog("ERROR", "Hub WebSocket 断开：" + errMsg);
                try { await Task.Delay(TimeSpan.FromSeconds(waitSec), ct); }
                catch (OperationCanceledException) { break; }
            }
        }

        private async Task HeartbeatLoopAsync(ClientWebSocket socket, CancellationToken ct)
        {
            while (!ct.IsCancellationRequested && socket.State == WebSocketState.Open)
            {
                await Task.Delay(TimeSpan.FromSeconds(25), ct);
                if (socket.State != WebSocketState.Open) break;
                Dictionary<string, object> hb = new Dictionary<string, object>();
                hb["type"] = "heartbeat";
                hb["ts"] = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
                await SendWsJsonAsync(socket, hb, ct);
            }
        }

        private async Task ReceiveLoopAsync(ClientWebSocket socket, CancellationToken ct)
        {
            byte[] chunk = new byte[16384];
            JavaScriptSerializer ser = new JavaScriptSerializer();
            while (!ct.IsCancellationRequested && socket.State == WebSocketState.Open)
            {
                using (MemoryStream ms = new MemoryStream())
                {
                    WebSocketReceiveResult result;
                    do
                    {
                        result = await socket.ReceiveAsync(new ArraySegment<byte>(chunk), ct);
                        if (result.MessageType == WebSocketMessageType.Close) return;
                        ms.Write(chunk, 0, result.Count);
                    } while (!result.EndOfMessage);

                    Dictionary<string, object> msg = null;
                    try { msg = ser.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(ms.ToArray())); } catch { }
                    if (msg != null && msg.ContainsKey("type"))
                    {
                        string msgType = Convert.ToString(msg["type"]);
                        if (msgType == "heartbeat_ack")
                        {
                            continue;
                        }
                        if (msgType == "sync_command")
                        {
                            Dictionary<string, object> captured = msg;
                            FireAndForget(Task.Run(delegate { return HandleSyncCommandAsync(socket, captured, ct); }));
                        }
                    }
                }
            }
        }

        private async Task SendWsJsonAsync(ClientWebSocket socket, object payload, CancellationToken ct)
        {
            if (socket == null || socket.State != WebSocketState.Open) return;
            JavaScriptSerializer ser = new JavaScriptSerializer();
            ser.MaxJsonLength = int.MaxValue;
            byte[] bytes = Encoding.UTF8.GetBytes(ser.Serialize(payload));
            await _wsSendLock.WaitAsync(ct);
            try
            {
                if (socket.State == WebSocketState.Open)
                {
                    await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, ct);
                }
            }
            finally
            {
                _wsSendLock.Release();
            }
        }

        private async Task ReportEdgeAlertAsync(string eventName, string severity, string title, string detail, bool? authValid)
        {
            try
            {
                EdgeConfig snap = _config.Clone();
                Dictionary<string, object> payload = new Dictionary<string, object>();
                payload["type"] = "edge_alert";
                payload["nodeId"] = snap.NodeId;
                payload["nodeName"] = snap.NodeName;
                payload["eventName"] = eventName;
                payload["severity"] = severity;
                payload["source"] = "edge_desktop";
                payload["title"] = title;
                payload["detail"] = detail ?? "";
                if (authValid.HasValue) payload["authValid"] = authValid.Value;

                if (_ws != null && _ws.State == WebSocketState.Open)
                {
                    await SendWsJsonAsync(_ws, payload, CancellationToken.None);
                    return;
                }

                string hubBase = NormalizeHubBase(snap.HubUrl);
                EdgeConfig rtCfg = IsLocalOrPrivateHost(new Uri(hubBase).Host)
                    ? new EdgeConfig { ProxyMode = "direct" }
                    : snap;
                using (ProxyRuntime rt = ProxyRuntime.Create(rtCfg, null))
                using (HttpClient client = rt.CreateHttpClient(8))
                {
                    if (!string.IsNullOrWhiteSpace(snap.EdgeToken))
                    {
                        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", snap.EdgeToken.Trim());
                    }
                    string json = new JavaScriptSerializer().Serialize(payload);
                    StringContent content = new StringContent(json, Encoding.UTF8, "application/json");
                    using (HttpResponseMessage ignored = await client.PostAsync(hubBase + "/api/alerts/report", content))
                    {
                        // Best-effort reporting
                    }
                }
            }
            catch
            {
                // Never break desktop UI on alert delivery failure
            }
        }

        private async Task HandleSyncCommandAsync(ClientWebSocket socket, Dictionary<string, object> cmd, CancellationToken ct)
        {
            string runId = cmd.ContainsKey("runId") ? Convert.ToString(cmd["runId"]) : "";
            string mode = cmd.ContainsKey("mode") ? Convert.ToString(cmd["mode"]) : "incremental";
            string cursor = cmd.ContainsKey("cursor") && cmd["cursor"] != null ? Convert.ToString(cmd["cursor"]) : null;
            if (_isSyncing) return;
            _isSyncing = true;
            string syncError = null;
            V2exCollectOutput result = null;
            try
            {
                result = await V2exScraper.CollectAsync(_config.Clone(), mode == "full", cursor, AppendLog, async delegate(List<Dictionary<string, object>> batch)
                {
                    Dictionary<string, object> msg = new Dictionary<string, object>();
                    msg["type"] = "sync_batch";
                    msg["runId"] = runId;
                    msg["connector"] = "v2ex";
                    msg["items"] = batch;
                    await SendWsJsonAsync(socket, msg, ct);
                });
            }
            catch (Exception ex) { syncError = FormatExceptionChain(ex); }
            finally { _isSyncing = false; }

            if (syncError != null)
            {
                AppendLog("ERROR", "V2EX 同步失败：" + syncError);
                ShowTrayError("Recall Edge 同步失败", syncError);
                bool isAuthErr = Regex.IsMatch(syncError, "Cookie|未登录|已失效|Cloudflare", RegexOptions.IgnoreCase);
                FireAndForget(ReportEdgeAlertAsync(
                    isAuthErr ? "edge_auth_expired" : "edge_sync_failed",
                    "error",
                    isAuthErr ? "RecallEdge V2EX 授权异常" : "RecallEdge V2EX 同步失败",
                    syncError,
                    isAuthErr ? (bool?)false : null));
                Dictionary<string, object> errPayload = new Dictionary<string, object>();
                errPayload["type"] = "sync_error";
                errPayload["runId"] = runId;
                errPayload["connector"] = "v2ex";
                errPayload["error"] = syncError;
                await SendWsJsonAsync(socket, errPayload, ct);
            }
            else
            {
                AppendLog("SYNC", string.Format("完成：收藏 {0} · 回复 {1} · 感谢 {2}", result.FavCount, result.ReplyCount, result.ThankCount));
                Dictionary<string, object> donePayload = new Dictionary<string, object>();
                donePayload["type"] = "sync_complete";
                donePayload["runId"] = runId;
                donePayload["connector"] = "v2ex";
                donePayload["cursor"] = result.Cursor;
                donePayload["itemsFetched"] = result.Items.Count;
                await SendWsJsonAsync(socket, donePayload, ct);
            }
        }

        private async Task RunDirectSyncAsync(bool full)
        {
            if (_isSyncing)
            {
                AppendLog("WARN", "已有同步任务正在运行，请稍候。");
                return;
            }
            _isSyncing = true;
            Dispatcher.BeginInvoke(new Action(delegate
            {
                _btnSyncInc.IsEnabled = false;
                _btnSyncFull.IsEnabled = false;
                _btnSyncInc.Content = full ? "正在全量同步..." : "正在增量同步...";
            }));

            string errMsg = null;
            bool dispatchedViaHub = false;
            try
            {
                EdgeConfig snapshot = _config.Clone();
                string hubBase = NormalizeHubBase(snapshot.HubUrl);

                // When WS is connected, prefer Hub-driven cursor sync so the Hub supplies the saved cursor and records the run
                if (_ws != null && _ws.State == WebSocketState.Open)
                {
                    try
                    {
                        using (ProxyRuntime localRt = ProxyRuntime.Create(new EdgeConfig { ProxyMode = "direct" }, null))
                        using (HttpClient hubClient = localRt.CreateHttpClient(15))
                        {
                            JavaScriptSerializer ser = new JavaScriptSerializer();
                            Dictionary<string, object> reqBody = new Dictionary<string, object>();
                            reqBody["full"] = full;
                            reqBody["preferEdge"] = true;
                            StringContent reqContent = new StringContent(ser.Serialize(reqBody), Encoding.UTF8, "application/json");
                            using (HttpResponseMessage hubRes = await hubClient.PostAsync(hubBase + "/api/sync/v2ex", reqContent))
                            {
                                string hubText = await hubRes.Content.ReadAsStringAsync();
                                if (hubRes.IsSuccessStatusCode)
                                {
                                    Dictionary<string, object> hubData = ser.Deserialize<Dictionary<string, object>>(hubText);
                                    string disp = hubData != null && hubData.ContainsKey("disposition") ? Convert.ToString(hubData["disposition"]) : "started";
                                    string hubMsg = hubData != null && hubData.ContainsKey("message") ? Convert.ToString(hubData["message"]) : "已下发同步任务";
                                    AppendLog("SYNC", string.Format("已通过 Hub 驱动游标同步（{0}）：{1}", disp, hubMsg));
                                    dispatchedViaHub = true;
                                }
                                else
                                {
                                    AppendLog("WARN", string.Format("Hub 触发接口返回 HTTP {0}，回退为本地直推同步", (int)hubRes.StatusCode));
                                }
                            }
                        }
                    }
                    catch (Exception hubEx)
                    {
                        AppendLog("WARN", "Hub 触发接口不可达，回退为本地直推同步：" + FormatExceptionChain(hubEx));
                    }
                }

                if (dispatchedViaHub)
                {
                    return;
                }

                V2exCollectOutput result = await V2exScraper.CollectAsync(snapshot, full, null, AppendLog, null);
                int inserted = 0;
                int updated = 0;

                if (result.Items.Count > 0)
                {
                    using (ProxyRuntime localRt = ProxyRuntime.Create(new EdgeConfig { ProxyMode = "direct" }, null))
                    using (HttpClient client = localRt.CreateHttpClient(30))
                    {
                        JavaScriptSerializer ser = new JavaScriptSerializer();
                        ser.MaxJsonLength = int.MaxValue;
                        for (int i = 0; i < result.Items.Count; i += 50)
                        {
                            int count = Math.Min(50, result.Items.Count - i);
                            Dictionary<string, object> bodyObj = new Dictionary<string, object>();
                            bodyObj["events"] = result.Items.GetRange(i, count);
                            StringContent content = new StringContent(ser.Serialize(bodyObj), Encoding.UTF8, "application/json");
                            using (HttpResponseMessage res = await client.PostAsync(hubBase + "/api/ingest/events", content))
                            {
                                string respText = await res.Content.ReadAsStringAsync();
                                if (!res.IsSuccessStatusCode) throw new Exception(string.Format("推送到 Hub 失败（HTTP {0}）: {1}", (int)res.StatusCode, respText));
                                Dictionary<string, object> data = ser.Deserialize<Dictionary<string, object>>(respText);
                                if (data != null && data.ContainsKey("inserted")) inserted += Convert.ToInt32(data["inserted"]);
                                if (data != null && data.ContainsKey("updated")) updated += Convert.ToInt32(data["updated"]);
                            }
                        }
                    }
                }

                if (!string.IsNullOrEmpty(result.Username) && string.IsNullOrEmpty(_config.V2exUsername))
                {
                    _config.V2exUsername = result.Username;
                    _config.Save();
                    Dispatcher.BeginInvoke(new Action(delegate { _v2exUserBox.Text = result.Username; }));
                }
                AppendLog("SYNC", string.Format("{0}同步完成：收藏 {1} / 回复 {2} / 感谢 {3}（新增 {4}，更新 {5}）", full ? "全量" : "增量", result.FavCount, result.ReplyCount, result.ThankCount, inserted, updated));
            }
            catch (Exception ex) { errMsg = FormatExceptionChain(ex); }
            finally
            {
                _isSyncing = false;
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    _btnSyncInc.IsEnabled = true;
                    _btnSyncFull.IsEnabled = true;
                    _btnSyncInc.Content = "立即同步 V2EX（增量）";
                }));
            }

            if (errMsg != null)
            {
                AppendLog("ERROR", "同步失败：" + errMsg);
                ShowTrayError("Recall Edge 同步失败", errMsg);
                bool isAuthErr = Regex.IsMatch(errMsg, "Cookie|未登录|已失效|Cloudflare", RegexOptions.IgnoreCase);
                FireAndForget(ReportEdgeAlertAsync(
                    isAuthErr ? "edge_auth_expired" : "edge_sync_failed",
                    "error",
                    isAuthErr ? "RecallEdge V2EX 授权异常" : "RecallEdge V2EX 同步失败",
                    errMsg,
                    isAuthErr ? (bool?)false : null));
            }
        }

        private async Task TestProxyConnectivityAsync()
        {
            EdgeConfig snap = _config.Clone();
            if (snap.ProxyMode == "custom" && string.IsNullOrWhiteSpace(snap.ProxyHost))
            {
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    _proxyTestResult.Text = "自定义代理模式下请先填写代理主机地址。";
                    _proxyTestResult.Foreground = new SolidColorBrush(Color.FromRgb(0xD9, 0x77, 0x06));
                }));
                return;
            }

            Dispatcher.BeginInvoke(new Action(delegate
            {
                _btnTestProxy.IsEnabled = false;
                _proxyTestResult.Text = "正在检测代理连通性...";
                _proxyTestResult.Foreground = new SolidColorBrush(Color.FromRgb(0x78, 0x71, 0x6C));
            }));

            Stopwatch sw = Stopwatch.StartNew();
            string msg;
            bool ok = false;
            try
            {
                using (ProxyRuntime proxy = ProxyRuntime.Create(snap, AppendLog))
                using (HttpClient client = proxy.CreateHttpClient(15))
                {
                    string target = !string.IsNullOrWhiteSpace(snap.V2exPat) ? "https://www.v2ex.com/api/v2/member" : "https://api.github.com/zen";
                    HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, target);
                    req.Headers.TryAddWithoutValidation("User-Agent", V2exScraper.BrowserUserAgent);
                    if (!string.IsNullOrWhiteSpace(snap.V2exPat)) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", snap.V2exPat.Trim());

                    using (HttpResponseMessage res = await client.SendAsync(req))
                    {
                        sw.Stop();
                        ok = res.IsSuccessStatusCode;
                        msg = string.Format("{0} · HTTP {1} · 延迟 {2}ms · 代理：{3}", ok ? "代理连通正常" : "目标返回非 2xx", (int)res.StatusCode, sw.ElapsedMilliseconds, proxy.Description);
                        AppendLog(ok ? "INFO" : "WARN", msg);
                    }
                }
            }
            catch (Exception ex)
            {
                sw.Stop();
                string chain = FormatExceptionChain(ex);
                msg = string.Format("连接失败（{0}ms）：{1}", sw.ElapsedMilliseconds, chain);
                AppendLog("ERROR", "代理测试失败：" + chain);
            }

            string finalMsg = msg;
            bool finalOk = ok;
            if (!finalOk)
            {
                FireAndForget(ReportEdgeAlertAsync("edge_proxy_error", "warning", "RecallEdge 代理连通性异常", finalMsg, null));
            }
            Dispatcher.BeginInvoke(new Action(delegate
            {
                _btnTestProxy.IsEnabled = true;
                _proxyTestResult.Text = finalMsg;
                _proxyTestResult.Foreground = new SolidColorBrush(finalOk ? Color.FromRgb(0x05, 0x96, 0x69) : Color.FromRgb(0xE1, 0x1D, 0x48));
            }));
        }
    }

    public static class Program
    {
        [STAThread]
        public static void Main()
        {
            Application app = new Application();
            MainWindow window = new MainWindow();
            app.Run(window);
        }
    }
}
