using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

internal static class Program {
    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    private sealed class Key { public double At, Value; }
    private sealed class Track { public readonly List<Key> Keys = new List<Key>(); public string Ease = "linear"; }
    private sealed class Shape {
        public string Kind, Text;
        public readonly Dictionary<string, string> Fields = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        public readonly Dictionary<string, Track> Tracks = new Dictionary<string, Track>(StringComparer.OrdinalIgnoreCase);
        public double Number(string key, double time, double fallback = 0) {
            Track track;
            if (Tracks.TryGetValue(key, out track) && track.Keys.Count > 0) {
                if (time <= track.Keys[0].At) return track.Keys[0].Value;
                for (int i = 1; i < track.Keys.Count; i++) {
                    Key a = track.Keys[i - 1], b = track.Keys[i];
                    if (time <= b.At) {
                        double t = (time - a.At) / Math.Max(0.0000001, b.At - a.At);
                        if (track.Ease == "snap") t = 1;
                        else if (track.Ease == "inout") t = t * t * (3 - 2 * t);
                        else if (track.Ease == "outcubic") t = 1 - Math.Pow(1 - t, 3);
                        else if (track.Ease == "outback") { double p = t - 1; t = 1 + 2.70158 * p * p * p + 1.70158 * p * p; }
                        return a.Value + (b.Value - a.Value) * t;
                    }
                }
                return track.Keys[track.Keys.Count - 1].Value;
            }
            string value;
            return Fields.TryGetValue(key, out value) ? Num(value) : fallback;
        }
        public string Field(string key, string fallback = "") {
            string value; return Fields.TryGetValue(key, out value) ? value : fallback;
        }
    }
    private sealed class Scene {
        public int Width, Height, Fps, Frames;
        public double Seconds;
        public Color Background;
        public readonly List<Shape> Shapes = new List<Shape>();
    }

    private static double Num(string s) {
        double d;
        if (!double.TryParse(s, NumberStyles.Float, Inv, out d) || double.IsNaN(d) || double.IsInfinity(d)) throw new Exception("invalid number: " + s);
        return d;
    }
    private static int Int(string s) {
        int n;
        if (!int.TryParse(s, NumberStyles.Integer, Inv, out n)) throw new Exception("invalid integer: " + s);
        return n;
    }
    private static Color ParseColor(string s) {
        if (s.StartsWith("#", StringComparison.Ordinal)) {
            if (s.Length != 7) throw new Exception("only #RRGGBB colors are supported");
            return Color.FromArgb(int.Parse(s.Substring(1, 2), NumberStyles.HexNumber),
                int.Parse(s.Substring(3, 2), NumberStyles.HexNumber), int.Parse(s.Substring(5, 2), NumberStyles.HexNumber));
        }
        double gray = Num(s);
        if (gray < 0 || gray > 1) throw new Exception("gray color must be between 0 and 1");
        int b = (int)Math.Round(gray * 255);
        return Color.FromArgb(b, b, b);
    }
    private static Dictionary<string, string> Attributes(string text) {
        var attrs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (Match m in Regex.Matches(text, @"\b([a-z][a-z0-9_]*)=(\S+)", RegexOptions.IgnoreCase)) {
            if (attrs.ContainsKey(m.Groups[1].Value)) throw new Exception("duplicate property " + m.Groups[1].Value);
            attrs.Add(m.Groups[1].Value, m.Groups[2].Value);
        }
        return attrs;
    }
    private static Scene Load(string file) {
        FileInfo fi = new FileInfo(file);
        if (!fi.Exists) throw new Exception("scene does not exist: " + file);
        if (fi.Length > 131072) throw new Exception("scene exceeds 128 KiB");
        Scene scene = new Scene(); Shape active = null;
        bool header = false;
        int lineno = 0;
        foreach (string original in File.ReadAllLines(file, Encoding.UTF8)) {
            lineno++;
            string line = original.Trim();
            if (line.Length == 0 || line.StartsWith("#")) continue;
            try {
                if (!header) {
                    Match m = Regex.Match(line, @"^video\s+(\d+)x(\d+)\s+fps=(\d+)\s+duration=(\d+(?:\.\d+)?)(?:\s|$)");
                    if (!m.Success) throw new Exception("first noncomment line must be video WxH fps=N duration=S");
                    scene.Width = Int(m.Groups[1].Value); scene.Height = Int(m.Groups[2].Value);
                    scene.Fps = Int(m.Groups[3].Value); scene.Seconds = Num(m.Groups[4].Value);
                    scene.Frames = (int)Math.Ceiling(scene.Fps * scene.Seconds);
                    if (scene.Width < 1 || scene.Height < 1 || scene.Width > 1920 || scene.Height > 1920 ||
                        scene.Width * scene.Height > 1920 * 1080 || scene.Fps < 1 || scene.Fps > 60 ||
                        scene.Seconds <= 0 || scene.Frames > 1800) throw new Exception("scene outside bounded size/frame limits");
                    Dictionary<string, string> head = Attributes(line);
                    string bg;
                    scene.Background = head.TryGetValue("bg", out bg) ? ParseColor(bg) : Color.Black;
                    if (Regex.IsMatch(line, @"\bgray\b")) scene.Background = Color.Black;
                    header = true;
                    continue;
                }
                if (char.IsWhiteSpace(original[0])) {
                    if (active == null) throw new Exception("track without element");
                    string[] parts = Regex.Split(line, @"\s+");
                    if (parts.Length < 2) throw new Exception("track requires at least one time:value");
                    Track tr = new Track();
                    for (int i = 1; i < parts.Length; i++) {
                        string[] pair = parts[i].Split(':');
                        if (pair.Length == 2) tr.Keys.Add(new Key { At = Num(pair[0]), Value = Num(pair[1]) });
                        else if (parts[i] == "outback" || parts[i] == "outcubic" || parts[i] == "inout" || parts[i] == "snap" || parts[i] == "linear") tr.Ease = parts[i];
                        else throw new Exception("unsupported easing or keyframe: " + parts[i]);
                    }
                    if (tr.Keys.Count == 0) throw new Exception("empty track");
                    for (int i = 1; i < tr.Keys.Count; i++) if (tr.Keys[i].At <= tr.Keys[i - 1].At) throw new Exception("keyframes must ascend");
                    active.Tracks.Add(parts[0], tr);
                    continue;
                }
                Match kind = Regex.Match(line, @"^(circle|ring|rect|text)\b");
                if (!kind.Success) throw new Exception("unsupported element (no footage/audio/includes): " + line.Split(' ')[0]);
                active = new Shape(); active.Kind = kind.Groups[1].Value;
                if (active.Kind == "text") {
                    Match text = Regex.Match(line, "^text\\s+\"([^\"]{0,1000})\"");
                    if (!text.Success) throw new Exception("text requires quoted literal");
                    active.Text = text.Groups[1].Value;
                }
                foreach (var kv in Attributes(line)) active.Fields[kv.Key] = kv.Value;
                foreach (string key in new [] { "x", "y", "r", "w", "h", "radius", "width", "size", "scale", "sweep", "from", "to", "opacity" }) {
                    string value;
                    if (active.Fields.TryGetValue(key, out value)) Num(value);
                }
                string fill; if (active.Fields.TryGetValue("fill", out fill)) ParseColor(fill);
                scene.Shapes.Add(active);
                if (scene.Shapes.Count > 10000) throw new Exception("too many elements");
            } catch (Exception ex) { throw new Exception("line " + lineno + ": " + ex.Message); }
        }
        if (!header) throw new Exception("empty scene");
        return scene;
    }

    private static Bitmap Draw(Scene scene, double t) {
        Bitmap bmp = new Bitmap(scene.Width, scene.Height, PixelFormat.Format24bppRgb);
        using (Graphics g = Graphics.FromImage(bmp)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(scene.Background);
            foreach (Shape s in scene.Shapes) {
                if (t < s.Number("from", t, 0) || t > s.Number("to", t, scene.Seconds)) continue;
                double scale = s.Number("scale", t, 1);
                double x = s.Number("x", t, scene.Width / 2.0), y = s.Number("y", t, scene.Height / 2.0);
                double opacity = Math.Max(0, Math.Min(1, s.Number("opacity", t, 1)));
                Color baseColor = ParseColor(s.Field("fill", "#ffffff"));
                Color color = Color.FromArgb((int)Math.Round(255 * opacity), baseColor);
                using (SolidBrush brush = new SolidBrush(color)) {
                    if (s.Kind == "circle" || s.Kind == "ring") {
                        double r = s.Number("r", t, 50) * scale;
                        if (r <= 0) continue;
                        RectangleF rect = new RectangleF((float)(x - r), (float)(y - r), (float)(r * 2), (float)(r * 2));
                        if (s.Kind == "circle") g.FillEllipse(brush, rect);
                        else {
                            float width = (float)Math.Max(0.1, s.Number("width", t, 4) * Math.Max(0.1, scale));
                            using (Pen pen = new Pen(color, width)) {
                                pen.StartCap = LineCap.Flat; pen.EndCap = LineCap.Flat;
                                float sweep = (float)Math.Max(-360, Math.Min(360, s.Number("sweep", t, 360)));
                                if (Math.Abs(sweep) >= 359.999) g.DrawEllipse(pen, rect);
                                else if (Math.Abs(sweep) > 0.001) g.DrawArc(pen, rect, -90, sweep);
                            }
                        }
                    } else if (s.Kind == "rect") {
                        double w = s.Number("w", t, 100) * scale, h = s.Number("h", t, 100) * scale;
                        if (w > 0 && h > 0) g.FillRectangle(brush, (float)(x - w / 2), (float)(y - h / 2), (float)w, (float)h);
                    } else if (s.Kind == "text") {
                        float size = (float)(s.Number("size", t, 60) * scale);
                        if (size > 0 && size < 2000) {
                            using (Font font = new Font(FontFamily.GenericSansSerif, size, FontStyle.Bold, GraphicsUnit.Pixel))
                            using (StringFormat fmt = new StringFormat()) {
                                fmt.Alignment = StringAlignment.Center;
                                fmt.LineAlignment = StringAlignment.Center;
                                g.DrawString(s.Text, font, brush, new PointF((float)x, (float)y), fmt);
                            }
                        }
                    }
                }
            }
        }
        return bmp;
    }

    private static byte[] FrameRgb(Bitmap bitmap) {
        int width = bitmap.Width, height = bitmap.Height;
        byte[] rgb = new byte[width * height * 3];
        BitmapData data = bitmap.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try {
            byte[] row = new byte[width * 3];
            for (int y = 0; y < height; y++) {
                IntPtr ptr = IntPtr.Add(data.Scan0, y * data.Stride);
                Marshal.Copy(ptr, row, 0, row.Length);
                int offset = y * row.Length;
                for (int x = 0; x < row.Length; x += 3) {
                    rgb[offset + x] = row[x + 2]; rgb[offset + x + 1] = row[x + 1]; rgb[offset + x + 2] = row[x];
                }
            }
        } finally { bitmap.UnlockBits(data); }
        return rgb;
    }
    private static string Info(Scene s) {
        return "{\"width\":" + s.Width + ",\"height\":" + s.Height + ",\"fps\":" + s.Fps + ",\"frames\":" + s.Frames +
          ",\"seconds\":" + s.Seconds.ToString(Inv) + ",\"pix_fmt\":\"rgb24\",\"clips\":[],\"audio\":[],\"sfx\":0}";
    }
    private static void SavePng(Bitmap image, string dest) {
        using (FileStream f = new FileStream(dest, FileMode.CreateNew, FileAccess.Write, FileShare.None)) image.Save(f, ImageFormat.Png);
    }
    private static int Main(string[] args) {
        try {
            if (args.Length == 1 && args[0] == "--about") {
                Console.WriteLine("{\"implementation\":\"af-win-compat\",\"origin\":\"independent C#/.NET Windows prototype\",\"upstreamAndrewFrames\":false,\"subset\":[\"circle\",\"ring\",\"rect\",\"text\",\"keyframes\"]}");
                return 0;
            }
            if (args.Length < 2 || !(new List<string> { "check", "info", "still", "sheet", "render" }).Contains(args[0]))
                throw new Exception("usage: af.exe [check|info|still|sheet|render] scene.af [time/output] ...");
            Scene s = Load(args[1]);
            if (args[0] == "check") { Console.WriteLine("{\"ok\":true,\"elements\":" + s.Shapes.Count + ",\"implementation\":\"af-win-compat\"}"); return 0; }
            if (args[0] == "info") { Console.WriteLine(Info(s)); return 0; }
            if (args[0] == "still") {
                if (args.Length != 4) throw new Exception("still requires time and unused .png destination");
                double time = Num(args[2]); if (time < 0 || time > s.Seconds) throw new Exception("time out of range");
                using (Bitmap frame = Draw(s, time)) SavePng(frame, args[3]);
            } else if (args[0] == "sheet") {
                if (args.Length != 4) throw new Exception("sheet requires unused .png destination and frame count");
                int count = Int(args[3]); if (count < 1 || count > 24) throw new Exception("sheet allows 1 to 24 samples");
                int tw = Math.Min(480, s.Width), th = Math.Max(1, tw * s.Height / s.Width);
                int cols = (int)Math.Ceiling(Math.Sqrt(count)), rows = (int)Math.Ceiling((double)count / cols);
                using (Bitmap sheet = new Bitmap(tw * cols, th * rows, PixelFormat.Format24bppRgb)) {
                    using (Graphics g = Graphics.FromImage(sheet)) {
                        g.Clear(Color.Black);
                        for (int i = 0; i < count; i++) using (Bitmap frame = Draw(s, (i + 0.5) * s.Seconds / count))
                            g.DrawImage(frame, (i % cols) * tw, (i / cols) * th, tw, th);
                    }
                    SavePng(sheet, args[2]);
                }
            } else if (args[0] == "render") {
                if (args.Length != 2) throw new Exception("render outputs raw rgb24 frames on standard output");
                using (Stream output = Console.OpenStandardOutput()) {
                    for (int i = 0; i < s.Frames; i++) using (Bitmap frame = Draw(s, (double)i / s.Fps)) {
                        byte[] bytes = FrameRgb(frame);
                        output.Write(bytes, 0, bytes.Length);
                    }
                    output.Flush();
                }
            }
            return 0;
        } catch (Exception ex) {
            Console.Error.WriteLine("AF_WIN_COMPAT_FAILED: " + ex.Message);
            return 1;
        }
    }
}
