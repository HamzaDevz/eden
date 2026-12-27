// "Qui joue ?" on a PC: tells the group which game runs here. The app gives the file its name,
// QuiJoue-<code>.exe, and the code pairs the PC with whoever downloaded it: nothing to type.
// Sends the game's name and nothing else. Built by build.sh with the compiler Windows ships.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Qui joue ?")]
[assembly: AssemblyProduct("Qui joue ?")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Games {
    // Steam "games" that stay open next to the real one
    static readonly HashSet<int> Tools = new HashSet<int> { 228980, 431960, 250820, 993090, 1905180, 365670 };
    static readonly string[] NotGames = {
        "chrome", "msedge", "firefox", "brave", "opera", "steam", "steamwebhelper", "epicgameslauncher", "discord",
        "explorer", "vlc", "obs64", "spotify", "code", "devenv", "wallpaper32", "wallpaper64", "applicationframehost",
    };
    static readonly string[] Emulators = {
        "eden", "yuzu", "citron", "ryujinx", "dolphin", "cemu", "pcsx2-qt", "rpcs3", "duckstation-qt-x64-releaseltcg",
        "ppssppwindows64", "ppssppwindows", "xemu", "azahar", "citra-qt", "shadps4", "vita3k", "flycast", "melonds",
    };

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref int size);

    // Process.MainModule is refused for elevated and protected games, this is not
    static string PathOf(Process process) {
        IntPtr handle = OpenProcess(0x1000, false, process.Id);
        if (handle == IntPtr.Zero) return null;
        try {
            var path = new StringBuilder(1024);
            int size = path.Capacity;
            return QueryFullProcessImageName(handle, 0, path, ref size) ? path.ToString() : null;
        } finally {
            CloseHandle(handle);
        }
    }

    static object Read(string key, string value) {
        using (var k = Registry.CurrentUser.OpenSubKey(key)) return k == null ? null : k.GetValue(value);
    }

    public static int SteamId() {
        int id = Convert.ToInt32(Read(@"Software\Valve\Steam", "RunningAppID") ?? 0);
        return Tools.Contains(id) ? 0 : id;
    }

    // Steam keeps the pictures of its library here, in one more folder for some games: kind is cover or scene
    public static string Picture(int id, string kind) {
        var steam = Read(@"Software\Valve\Steam", "SteamPath") as string;
        if (id == 0 || steam == null) return null;
        var folder = Path.Combine(steam, @"appcache\librarycache\" + id);
        if (!Directory.Exists(folder)) return null;
        return Directory.GetFiles(folder, (kind == "cover" ? "library_600x900" : "library_hero") + "*.jpg", SearchOption.AllDirectories)
            .FirstOrDefault(f => !f.Contains("_blur") && new FileInfo(f).Length < 1900000);
    }

    static string Steam() {
        int id = SteamId();
        if (id == 0) return null;
        var name = Read(@"Software\Valve\Steam\Apps\" + id, "Name") as string;
        if (!string.IsNullOrEmpty(name)) return name;
        var steam = Read(@"Software\Valve\Steam", "SteamPath") as string;
        if (steam == null) return null;
        var libraries = new List<string> { steam };
        var list = Path.Combine(steam, @"steamapps\libraryfolders.vdf");
        if (File.Exists(list)) {
            foreach (Match m in Regex.Matches(File.ReadAllText(list), "\"path\"\\s+\"([^\"]+)\"")) libraries.Add(m.Groups[1].Value.Replace(@"\\", @"\"));
        }
        foreach (var library in libraries) {
            var manifest = Path.Combine(library, @"steamapps\appmanifest_" + id + ".acf");
            if (!File.Exists(manifest)) continue;
            var found = Regex.Match(File.ReadAllText(manifest), "\"name\"\\s+\"([^\"]+)\"");
            if (found.Success) return found.Groups[1].Value;
        }
        return null;
    }

    // What Windows itself took for a game, for the Game Bar: every store and none
    static HashSet<string> Known() {
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        using (var store = Registry.CurrentUser.OpenSubKey(@"System\GameConfigStore\Children")) {
            if (store == null) return paths;
            foreach (var child in store.GetSubKeyNames()) {
                using (var k = store.OpenSubKey(child)) {
                    var path = k.GetValue("MatchedExeFullPath") as string;
                    if (!string.IsNullOrEmpty(path)) paths.Add(path);
                }
            }
        }
        return paths;
    }

    // C:\Games\Mafia - The Old Country\...\MafiaTheOldCountry.exe: the folder is what a person would say
    public static string NameOf(string path, string product) {
        var folder = Regex.Match(path, @"\\(?:steamapps\\common|Epic Games|XboxGames|GOG Games|GOG Galaxy\\Games|Games|Jeux|EA Games|Ubisoft Game Launcher\\games|Riot Games)\\([^\\]+)\\", RegexOptions.IgnoreCase);
        if (folder.Success) return folder.Groups[1].Value;
        if (!string.IsNullOrWhiteSpace(product)) return product.Trim();
        var exe = Path.GetFileNameWithoutExtension(path);
        return exe == "retroarch" ? "RetroArch" : exe;
    }

    // The game in an emulator's window title, null on its game list
    public static string InTitle(string title, string emulator) {
        if (emulator == "rpcs3" && !title.Contains("FPS:")) return null; // its own window names its branch
        title = Regex.Replace(title, @"\[[^\]]*\]|\((?:[^)]*\d[^)]*|64-bit|32-bit)\)|FPS: *[\d.,]+|\bv?\d+(?:\.\d+)+\S*", " ");
        var own = Regex.Match(emulator, "^[a-z]+(?:3|4|2)?", RegexOptions.IgnoreCase).Value;
        foreach (var part in Regex.Split(title, @"\s+[|:]\s+|\s+-\s+|\s{3,}")) {
            var name = part.Trim(' ', '-', '|', ':');
            if (name.Length < 2 || Regex.IsMatch(name, @"^(?:" + Regex.Escape(own) + @"|Ryubing|PPSSPP|PCSX2|DuckStation|JIT\w*|HLE|LLE|Vulkan|OpenGL|Direct3D|D3D|NVIDIA|AMD|Intel|Radeon|GeForce|Alpha|Beta|[A-Z]{4}\d{5}$)", RegexOptions.IgnoreCase)) continue;
            return name;
        }
        return null;
    }

    static string Running() {
        uint front;
        GetWindowThreadProcessId(GetForegroundWindow(), out front);
        var known = Known();
        string game = null;
        foreach (var process in Process.GetProcesses()) {
            using (process) {
                try {
                    if (process.MainWindowHandle == IntPtr.Zero) continue;
                    var exe = process.ProcessName.ToLowerInvariant();
                    if (NotGames.Contains(exe)) continue;
                    string name = null;
                    if (Emulators.Contains(exe)) {
                        name = InTitle(process.MainWindowTitle, exe);
                    } else {
                        var path = PathOf(process);
                        if (path != null && known.Contains(path)) name = NameOf(path, FileVersionInfo.GetVersionInfo(path).ProductName);
                    }
                    if (name == null) continue;
                    game = name;
                    if (process.Id == front) return name;
                } catch (InvalidOperationException) {
                    // It just closed
                } catch (FileNotFoundException) {
                }
            }
        }
        return game;
    }

    public static string Playing() {
        return Steam() ?? Running();
    }
}

class QuiJoue : ApplicationContext {
    const string Origin = "@ORIGIN@";
    static readonly string Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "QuiJoue");
    static readonly string Installed = Path.Combine(Folder, "QuiJoue.exe");
    static readonly string Pairing = Path.Combine(Folder, "pairing.json");
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

    readonly NotifyIcon icon = new NotifyIcon();
    readonly MenuItem now = new MenuItem("Aucun jeu en cours") { Enabled = false };
    readonly MenuItem hide = new MenuItem("Me cacher");
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 10000 };
    readonly string token, app;
    string told = "", hung;
    DateTime sent = DateTime.MinValue;
    bool sending;

    static Dictionary<string, object> Post(string path, object body, string token) {
        return Send(path, "application/json", Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(body)), token);
    }

    static Dictionary<string, object> Send(string path, string type, byte[] bytes, string token) {
        var request = (HttpWebRequest)WebRequest.Create(Origin + "/api/" + path);
        request.Method = "POST";
        request.ContentType = type;
        request.Timeout = 30000;
        // Behind some VPNs IPv6 leads nowhere, and .NET would wait for it before it tries IPv4
        request.ServicePoint.BindIPEndPointDelegate = (point, remote, retries) => {
            if (remote.AddressFamily == AddressFamily.InterNetworkV6) throw new SocketException((int)SocketError.NetworkUnreachable);
            return null;
        };
        if (token != null) request.Headers["Authorization"] = "Bearer " + token;
        using (var stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
        using (var response = request.GetResponse())
        using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
            return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
    }

    static void Say(string text, MessageBoxIcon kind) {
        MessageBox.Show(text, "Qui joue ?", MessageBoxButtons.OK, kind);
    }

    QuiJoue(bool welcome) {
        var pairing = new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(File.ReadAllText(Pairing));
        token = pairing["token"];
        app = pairing["app"];
        hide.Click += delegate {
            hide.Checked = !hide.Checked;
            Look();
        };
        icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        icon.Text = "Qui joue ?";
        icon.ContextMenu = new ContextMenu(new[] {
            now,
            new MenuItem("Ouvrir Qui joue ?", delegate { Process.Start(app); }) { DefaultItem = true },
            hide,
            new MenuItem("-"),
            new MenuItem("Retirer de ce PC", delegate { Remove(); }),
        });
        icon.DoubleClick += delegate { Process.Start(app); };
        icon.Visible = true;
        if (welcome) icon.ShowBalloonTip(8000, "Ce PC est ajouté", "Les autres voient maintenant à quoi tu joues ici. Clic droit sur cette icône pour te cacher.", ToolTipIcon.None);
        timer.Tick += delegate { Look(); };
        timer.Start();
        Look();
    }

    void Look() {
        if (sending) return;
        var game = hide.Checked ? null : Games.Playing();
        now.Text = game == null ? "Aucun jeu en cours" : "Tu joues à " + game.Replace("&", "&&");
        // Hidden is silent: said once that nothing runs, then nothing at all
        if (game == told && (hide.Checked || DateTime.UtcNow - sent < TimeSpan.FromSeconds(55))) return;
        sending = true;
        ThreadPool.QueueUserWorkItem(delegate {
            try {
                var answer = Post("presence", new { game = game, system = "PC" }, token);
                told = game;
                sent = DateTime.UtcNow;
                if (game == hung || !true.Equals(answer["art"])) return;
                hung = game;
                foreach (var kind in new[] { "cover", "scene" }) {
                    var picture = Games.Picture(Games.SteamId(), kind);
                    if (picture != null) Send("art?kind=" + kind, "image/jpeg", File.ReadAllBytes(picture), token);
                }
            } catch (WebException) {
                // No network: tried again in 10 s
            } finally {
                sending = false;
            }
        });
    }

    void Remove() {
        using (var run = Registry.CurrentUser.OpenSubKey(RunKey, true)) run.DeleteValue("QuiJoue", false);
        File.Delete(Pairing);
        try {
            Post("leave", new { }, token);
        } catch (WebException) {
            // Offline: this PC only stays in the list, as away
        }
        icon.Visible = false;
        Say("« Qui joue ? » ne démarre plus avec ce PC.", MessageBoxIcon.Information);
        ExitThread();
    }

    // Pairs with the code in the file's name, then installs itself for this user and starts from there
    static int Install() {
        var code = Regex.Match(Path.GetFileName(Application.ExecutablePath), "QuiJoue-([A-Z2-9]{8})");
        if (!code.Success) {
            Say("Télécharge ce fichier depuis « Qui joue ? », avec le bouton « Ajouter ce PC ».", MessageBoxIcon.Warning);
            return 1;
        }
        try {
            var pairing = Post("pair", new { code = code.Groups[1].Value }, null);
            Directory.CreateDirectory(Folder);
            foreach (var old in Process.GetProcessesByName("QuiJoue")) {
                old.Kill();
                old.WaitForExit(5000);
            }
            File.WriteAllText(Pairing, new JavaScriptSerializer().Serialize(pairing));
            File.Copy(Application.ExecutablePath, Installed, true);
        } catch (WebException error) {
            var refused = error.Response as HttpWebResponse;
            Say(refused != null && refused.StatusCode == HttpStatusCode.Forbidden
                ? "Ce fichier a déjà servi ou il a plus d'une heure. Reprends-en un avec le bouton « Ajouter ce PC »."
                : "Pas de connexion à « Qui joue ? ». Vérifie Internet, puis rouvre ce fichier.", MessageBoxIcon.Warning);
            return 1;
        }
        using (var run = Registry.CurrentUser.CreateSubKey(RunKey)) run.SetValue("QuiJoue", "\"" + Installed + "\"");
        Process.Start(Installed, "--welcome");
        return 0;
    }

    [STAThread]
    static int Main(string[] args) {
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        Application.EnableVisualStyles();
        if (args.Length == 1 && args[0] == "--game") {
            // For tests: writes what it sees next to itself, a windowed program has no console
            File.WriteAllText(Path.ChangeExtension(Application.ExecutablePath, ".txt"), Games.Playing() ?? "(rien)");
            return 0;
        }
        if (!string.Equals(Application.ExecutablePath, Installed, StringComparison.OrdinalIgnoreCase) || !File.Exists(Pairing)) return Install();
        bool first;
        using (new Mutex(true, "QuiJoue", out first)) {
            if (!first) return 0;
            Application.Run(new QuiJoue(args.Contains("--welcome")));
        }
        return 0;
    }
}
