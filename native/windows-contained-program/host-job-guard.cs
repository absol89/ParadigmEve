using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32.SafeHandles;

static class EveHostJobGuard {
    const uint CREATE_SUSPENDED = 4, EXTENDED_STARTUPINFO_PRESENT = 0x80000, CREATE_NO_WINDOW = 0x08000000;
    const uint KILL_ON_JOB_CLOSE = 0x2000, STARTF_USESTDHANDLES = 0x100;
    const uint OPEN_EXISTING = 3, BACKUP_SEMANTICS = 0x02000000, OPEN_REPARSE_POINT = 0x00200000;
    static readonly IntPtr JOB_LIST = new IntPtr(0x0002000D), HANDLE_LIST = new IntPtr(0x00020002);
    [StructLayout(LayoutKind.Sequential)] struct Info {
        public uint attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME creation, access, write;
        public uint volume, sizeHi, sizeLo, links, inodeHi, inodeLo;
    }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long processTime, jobTime;
        public uint flags;
        public UIntPtr minSet, maxSet;
        public uint activeLimit;
        public UIntPtr affinity;
        public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public BasicLimits basic;
        public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)] struct JobAccounting {
        public long userTime, kernelTime, periodUserTime, periodKernelTime;
        public uint faults, total, active, terminated;
    }
    [StructLayout(LayoutKind.Sequential)] struct Startup {
        public uint size;
        public IntPtr reserved, desktop, title;
        public uint x, y, xsize, ysize, xchars, ychars, fill, flags;
        public ushort show, reservedBytes;
        public IntPtr reserved2, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)] struct StartupEx { public Startup si; public IntPtr list; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle h, StringBuilder name, uint size, uint flags);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle h, out Info i);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateJobObjectW(IntPtr attrs, string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits value, uint size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool QueryInformationJobObject(IntPtr job, int kind, out JobAccounting value, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr bytes);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr key, IntPtr value, UIntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")]
    static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcessW(string executable, StringBuilder command, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref StartupEx startup, out ProcessInfo pi);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool DuplicateHandle(IntPtr src, IntPtr handle, IntPtr dst, out IntPtr duplicate, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool waitAll, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint exit);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr h);

    static void Check(bool success, string stage) {
        if (!success) throw new Win32Exception(Marshal.GetLastWin32Error(), stage);
    }
    static bool Equal(string a, string b) { return String.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
    static string Canonical(string path) {
        if (path.Length < 3 || !Char.IsLetter(path[0]) || path[1] != ':' || path[2] != '\\' ||
            !Equal(Path.GetFullPath(path), path)) throw new IOException("Expected a canonical local path");
        return path;
    }
    static string Quote(string value) {
        var b = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { slashes++; continue; }
            b.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            b.Append(c); slashes = 0;
        }
        return b.Append('\\', slashes * 2).Append('"').ToString();
    }
    static IntPtr Duplicate(IntPtr handle) {
        IntPtr clone, self = GetCurrentProcess();
        Check(handle != IntPtr.Zero && handle != new IntPtr(-1), "Invalid standard stream");
        Check(DuplicateHandle(self, handle, self, out clone, 0, true, 2), "Duplicate standard stream");
        return clone;
    }
    static SafeFileHandle Pin(string path, bool directory, uint? links = 1) {
        var h = CreateFileW(Canonical(path), directory ? 0x80u : 0x80000000u, directory ? 3u : 1u,
            IntPtr.Zero, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT, IntPtr.Zero);
        try {
            Check(!h.IsInvalid, "Open verified path");
            Info i;
            Check(GetFileInformationByHandle(h, out i), "Inspect verified path");
            if ((i.attributes & 0x400) != 0 || ((i.attributes & 0x10) != 0) != directory ||
                (!directory && (i.links == 0 || (links.HasValue && i.links != links.Value))))
                throw new IOException("Unexpected file type, reparse point or links");
            var name = new StringBuilder(32768);
            uint len = GetFinalPathNameByHandleW(h, name, (uint)name.Capacity, 0);
            if (len == 0 || len >= name.Capacity || !Equal(name.ToString(), @"\\?\" + path))
                throw new IOException("Path identity changed");
            return h;
        } catch { h.Dispose(); throw; }
    }
    static void PinDirectory(string path, IDictionary<string, SafeFileHandle> directories) {
        path = Canonical(path);
        string parent = Path.GetDirectoryName(path);
        if (parent == null || directories.ContainsKey(path)) return;
        PinDirectory(parent, directories);
        directories.Add(path, Pin(path, true));
    }
    static void PinContent(string path, string expected, long cap, IDictionary<string, SafeFileHandle> directories, ICollection<FileStream> files, uint? links = 1) {
        if (expected.Length != 64) throw new IOException("Missing content identity");
        PinDirectory(Path.GetDirectoryName(path), directories);
        SafeFileHandle handle = Pin(path, false, links);
        FileStream stream = null;
        try {
            stream = new FileStream(handle, FileAccess.Read);
            if (stream.Length > cap) throw new IOException("Pinned file exceeded size limit");
            using (var sha = SHA256.Create()) {
                string hash = BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "");
                if (!Equal(hash, expected)) throw new IOException("Pinned file contents changed");
            }
            files.Add(stream);
        } catch {
            if (stream != null) stream.Dispose(); else handle.Dispose();
            throw;
        }
    }

    static uint? RunJob(string exe, string cwd, string[] args, int scriptIndex, uint waitMs, EventWaitHandle cancelled, bool cmd) {
        IntPtr job = IntPtr.Zero, list = IntPtr.Zero, jobs = IntPtr.Zero, handles = IntPtr.Zero;
        IntPtr input = IntPtr.Zero, output = IntPtr.Zero, error = IntPtr.Zero;
        bool initialized = false;
        ProcessInfo pi = new ProcessInfo();
        try {
            job = CreateJobObjectW(IntPtr.Zero, null);
            Check(job != IntPtr.Zero, "Create job");
            var limits = new ExtendedLimits();
            limits.basic.flags = KILL_ON_JOB_CLOSE;
            Check(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))), "Set job lifetime");

            using (var nul = CreateFileW("NUL", 0x80000000u, 3, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero)) {
                Check(!nul.IsInvalid, "Open null input");
                input = Duplicate(nul.DangerousGetHandle());
            }
            output = Duplicate(GetStdHandle(-11)); error = Duplicate(GetStdHandle(-12));
            IntPtr bytes = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref bytes);
            Check(bytes != IntPtr.Zero, "Size process attributes");
            list = Marshal.AllocHGlobal(bytes);
            Check(InitializeProcThreadAttributeList(list, 2, 0, ref bytes), "Initialize process attributes");
            initialized = true;
            jobs = Marshal.AllocHGlobal(IntPtr.Size);
            Marshal.WriteIntPtr(jobs, job);
            handles = Marshal.AllocHGlobal(3 * IntPtr.Size);
            Marshal.WriteIntPtr(handles, 0, input);
            Marshal.WriteIntPtr(handles, IntPtr.Size, output);
            Marshal.WriteIntPtr(handles, 2 * IntPtr.Size, error);
            Check(UpdateProcThreadAttribute(list, 0, JOB_LIST, jobs, new UIntPtr((uint)IntPtr.Size), IntPtr.Zero, IntPtr.Zero), "Set job attribute");
            Check(UpdateProcThreadAttribute(list, 0, HANDLE_LIST, handles, new UIntPtr((uint)(3 * IntPtr.Size)), IntPtr.Zero, IntPtr.Zero), "Set stream attributes");

            var startup = new StartupEx();
            startup.list = list;
            startup.si.size = (uint)Marshal.SizeOf(typeof(StartupEx));
            startup.si.flags = STARTF_USESTDHANDLES;
            startup.si.stdin = input; startup.si.stdout = output; startup.si.stderr = error;
            var command = new StringBuilder(Quote(exe));
            if (cmd) {
                command.Append(" /d /s /c \"").Append(args[scriptIndex + 3]).Append('"');
            } else {
                for (int i = scriptIndex; i < args.Length; i++) command.Append(' ').Append(Quote(args[i]));
            }
            if (command.Length >= 32767 || cancelled.WaitOne(0)) return null;
            Check(CreateProcessW(exe, command, IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED |
                EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW, IntPtr.Zero, cwd, ref startup, out pi), "Create process in job");
            if (cancelled.WaitOne(0)) return null;
            Check(ResumeThread(pi.thread) == 1, "Resume job process");
            uint result = WaitForMultipleObjects(2, new[] {pi.process, cancelled.SafeWaitHandle.DangerousGetHandle()}, false, waitMs);
            uint? exitCode = null;
            if (result == 0) {
                uint code;
                Check(GetExitCodeProcess(pi.process, out code), "Read child exit status");
                exitCode = code;
            }
            else if (result != 1 && result != 258) Check(false, "Wait for job process");
            Check(TerminateJobObject(job, 252), "Stop job descendants");
            var deadline = System.Diagnostics.Stopwatch.StartNew();
            for (;;) {
                JobAccounting state;
                Check(QueryInformationJobObject(job, 1, out state, (uint)Marshal.SizeOf(typeof(JobAccounting)), IntPtr.Zero), "Inspect job membership");
                if (state.active == 0) break;
                if (deadline.ElapsedMilliseconds >= 1000) throw new IOException("Job cleanup did not settle");
                Thread.Sleep(10);
            }
            return exitCode;
        } finally {
            if (job != IntPtr.Zero) CloseHandle(job);
            if (pi.thread != IntPtr.Zero) CloseHandle(pi.thread);
            if (pi.process != IntPtr.Zero) CloseHandle(pi.process);
            if (input != IntPtr.Zero) CloseHandle(input);
            if (output != IntPtr.Zero) CloseHandle(output);
            if (error != IntPtr.Zero) CloseHandle(error);
            if (initialized) DeleteProcThreadAttributeList(list);
            if (list != IntPtr.Zero) Marshal.FreeHGlobal(list);
            if (jobs != IntPtr.Zero) Marshal.FreeHGlobal(jobs);
            if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
        }
    }

    static bool GitCommand(string[] a) {
        if (a.Length < 12 || a[7] != "--no-pager" || a[8] != "--literal-pathspecs" ||
            a[9] != "--git-dir=.git" || a[10] != "--work-tree=.") return false;
        int n = a.Length - 12;
        switch (a[11]) {
            case "status": return n == 0 || (n == 1 && a[12] == "--short");
            case "diff": return n == 0 || (n == 1 && (a[12] == "--cached" || a[12] == "--stat")) ||
                (n == 2 && a[12] == "--cached" && a[13] == "--stat");
            case "commit": return n == 2 && a[12] == "-m" && !String.IsNullOrWhiteSpace(a[13]) &&
                Regex.IsMatch(a[13], @"\A[^\x00-\x1f\x7f]{1,240}\z");
            case "add":
                if (n < 2 || n > 9 || a[12] != "--") return false;
                for (int i = 13; i < a.Length; ++i) {
                    if (a[i].Length > 180) return false;
                    foreach (string part in a[i].Split('/'))
                        if (!Regex.IsMatch(part, @"\A[A-Za-z0-9_][A-Za-z0-9_. -]*\z") ||
                            part.EndsWith(".") || part.EndsWith(" ") ||
                            Regex.IsMatch(part, @"\A(aux|prn|con|nul|com\d|lpt\d)(\.|\z)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
                            return false;
                }
                return true;
            default: return false;
        }
    }

    static bool NpmCommand(string[] a) {
        if (a.Length < 11 || !Equal(a[8], @"C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js") || a[9] != "run") return false;
        if (a.Length == 11) return a[10] == "build" || a[10] == "test" || a[10] == "typecheck" || a[10] == "verify:privacy";
        return a.Length == 13 && a[10] == "candidate" && a[11] == "--" && Regex.IsMatch(a[12], @"\Ac[1-9][0-9]{0,3}\z");
    }

    static int Main(string[] args) {
        var directories = new Dictionary<string, SafeFileHandle>(StringComparer.OrdinalIgnoreCase);
        var files = new List<FileStream>();
        try {
            if (args.Length < 8) throw new ArgumentException("Missing host program arguments");
            bool git = args[4] == "git-v1", npm = args[4] == "npm-v1";
            bool bash = args[4] == "bash-v1";
            bool powershell = args[4] == "powershell-v1", cmd = args[4] == "cmd-v1";
            bool shell = bash || powershell || cmd;
            int inputCount = shell ? 0 : 1; uint timeout;
            if (!UInt32.TryParse(args[2], out timeout) || timeout == 0 || timeout > (npm || shell ? 3600000 : 60000) ||
                (!git && !npm && !shell && !Int32.TryParse(args[4], out inputCount)) ||
                inputCount < (shell ? 0 : 1) || inputCount > 48 || args.Length <= 5 + 2 * inputCount)
                throw new ArgumentException("Invalid host program request");
            var cwd = Canonical(args[1]);
            var exe = Canonical(args[0]);
            if (shell) {
                if (args.Length != 9 || String.IsNullOrWhiteSpace(args[8]) || args[8].Length > 2048 ||
                    Regex.IsMatch(args[8], @"[\x00-\x1f\x7f-\x9f]"))
                    throw new ArgumentException("Invalid shell command");
                if (bash && (!Equal(exe, @"C:\Program Files\Git\usr\bin\bash.exe") ||
                    args[5] != "--noprofile" || args[6] != "--norc" || args[7] != "-c"))
                    throw new ArgumentException("Invalid Bash command");
                if (powershell && (!Equal(exe, Path.Combine(Environment.SystemDirectory,
                    @"WindowsPowerShell\v1.0\powershell.exe")) ||
                    args[5] != "-NoProfile" || args[6] != "-NonInteractive" || args[7] != "-Command"))
                    throw new ArgumentException("Invalid PowerShell command");
                if (cmd && (!Equal(exe, Path.Combine(Environment.SystemDirectory, "cmd.exe")) ||
                    args[5] != "/d" || args[6] != "/s" || args[7] != "/c"))
                    throw new ArgumentException("Invalid cmd command");
            }
            if (git && (!Equal(exe, @"C:\Program Files\Git\mingw64\bin\git.exe") ||
                !Equal(args[5], Path.Combine(cwd, @".git\config")) || !GitCommand(args)))
                throw new ArgumentException("Invalid Git command");
            if (npm && (!Equal(exe, @"C:\Program Files\nodejs\node.exe") ||
                !Equal(args[5], Path.Combine(cwd, "package.json")) || !NpmCommand(args)))
                throw new ArgumentException("Invalid npm command");
            int first = npm ? 8 : 5 + 2 * inputCount;
            PinDirectory(cwd, directories);
            uint? imageLinks = powershell || cmd ? (uint?)null : git ? 4u : 1u;
            PinContent(exe, args[3], 200000000, directories, files, imageLinks);
            if (npm) PinContent(args[first], args[7], 2000000, directories, files);
            var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var cwdPrefix = cwd.TrimEnd('\\') + "\\";
            for (int i = 0; i < inputCount; i++) {
                string input = Canonical(args[5 + 2 * i]);
                if (!input.StartsWith(cwdPrefix, StringComparison.OrdinalIgnoreCase) || !visited.Add(input))
                    throw new IOException("Invalid project input");
                PinContent(input, args[6 + 2 * i], 2000000, directories, files);
            }
            if (!git && !npm && !shell && !visited.Contains(Canonical(args[first]))) throw new IOException("Script was not verified");
            var control = Console.OpenStandardInput();
            var nonce = new StringBuilder(32);
            for (int i = 0; i < 32; i++) {
                int next = control.ReadByte();
                if (!((next >= '0' && next <= '9') || (next >= 'a' && next <= 'f'))) return 253;
                nonce.Append((char)next);
            }
            using (var cancelled = new EventWaitHandle(false, EventResetMode.ManualReset)) {
                var watch = new Thread(() => {
                    try { control.ReadByte(); }
                    catch (IOException) {}
                    finally { try { cancelled.Set(); } catch (ObjectDisposedException) {} }
                });
                watch.IsBackground = true;
                watch.Start();
                uint? code = RunJob(exe, cwd, args, first, timeout, cancelled, cmd);
                if (!code.HasValue || cancelled.WaitOne(0)) return 252;
                Console.Error.Write("\nEVE_HOST_JOB_DONE:" + nonce + ":" + code.Value.ToString(System.Globalization.CultureInfo.InvariantCulture) + "\n");
                Console.Error.Flush();
                return 0;
            }
        } catch (Exception e) {
            Console.Error.WriteLine("EVE_HOST_JOB_GUARD: " + e.Message);
            return 253;
        } finally {
            foreach (var stream in files) stream.Dispose();
            foreach (var handle in directories.Values) handle.Dispose();
        }
    }
}
