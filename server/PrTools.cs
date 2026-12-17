using System.Text.Json.Nodes;

namespace ClaudeAE;

// Premiere Pro tools (pr_*): the same spool protocol as After Effects, answered by the CEP panel in
// pr/ (pr/js/bridge.js running pr/jsx/PremiereBridge.jsx) from <root>/.spool/pr.
internal sealed partial class Tools
{
    void RegisterPremiere()
    {
        AddPr("pr_status",
            "Check that Premiere Pro and its Claude Bridge panel are running; returns the Premiere version, project path, " +
            "sequences (size, fps, duration, tracks) and the active sequence. Call this first.",
            Obj(), PrStatus);

        AddPr("pr_project",
            "List every project item (bins, clips, sequences, files) with its id, type, depth in the bin tree and media path.",
            Obj(), PrFwd("project"));

        AddPr("pr_timeline",
            "Describe a sequence: size, fps, duration, playhead, markers and every track (V1.., A1..) with its clips in time order " +
            "(index, name, start/end on the timeline, in/out in the source, project item id). components=true adds each clip's " +
            "effects and their parameter values.",
            Obj(("sequence", Seq(), false), ("components", Bool("Include each clip's components and params."), false)),
            PrFwd("timeline"));

        AddPr("pr_create_sequence",
            "Create a sequence and make it active: from `clips` (it takes their settings) or from a preset (default: Premiere's " +
            "HD 1080p preset nearest `fps`), then optionally set width, height and fps.",
            Obj(("name", Str("Sequence name."), true),
                ("clips", Arr(Ref("Project item id or name."), "Project items to build it from."), false),
                ("width", Num("Frame width px."), false), ("height", Num("Frame height px."), false),
                ("fps", Num("Frame rate."), false),
                ("preset", Str("A .sqpreset file instead of the default."), false)),
            PrCreateSequence, mutates: true);

        AddPr("pr_open_sequence",
            "Make a sequence active in the Timeline and optionally move the playhead.",
            Obj(("sequence", Seq(), true), ("time", Num("Playhead time (s)."), false)),
            PrFwd("open_sequence"));

        AddPr("pr_import",
            "Import files into the project, optionally into a bin at the project root (created if missing). Returns the new items' ids.",
            Obj(("paths", Arr(Str("Absolute file path."), "Files to import."), true),
                ("bin", Str("Bin name."), false),
                ("numberedStills", Bool("Import numbered stills as one image sequence."), false)),
            PrFwd("import_files"), mutates: true);

        AddPr("pr_place",
            "Put a project item on a track at `time`: overwrite (default) or insert (pushes later clips right). Video items bring " +
            "their linked audio. `in`/`out` trim the source first (seconds of the source).",
            Obj(("sequence", Seq(), false), ("item", Ref("Project item id or name."), true), ("track", Track(), false),
                ("time", Num("Timeline time (s); default the playhead."), false),
                ("mode", Enum("Edit type.", "overwrite", "insert"), false),
                ("in", Num("Source in point (s)."), false), ("out", Num("Source out point (s)."), false)),
            PrFwd("place"), mutates: true);

        AddPr("pr_edit_clip",
            "Change a clip on a track: move it (`start` absolute or `move` relative, seconds), trim it (`in`/`out` in the source, " +
            "`end` on the timeline), disable/enable, rename, or remove it (ripple=true closes the gap).",
            Obj(("sequence", Seq(), false), ("track", Track(), false), ("clip", ClipRef(), true),
                ("start", Num("New start on the timeline (s)."), false), ("move", Num("Shift by this many seconds."), false),
                ("in", Num("Source in point (s)."), false), ("out", Num("Source out point (s)."), false),
                ("end", Num("New end on the timeline (s)."), false),
                ("disabled", Bool("Disable (true) or enable (false)."), false), ("name", Str("New name."), false),
                ("remove", Bool("Remove the clip."), false), ("ripple", Bool("With remove: close the gap."), false)),
            PrFwd("edit_clip"), mutates: true);

        AddPr("pr_set_props",
            "Set clip parameters by \"Component/Param\", e.g. {\"Motion/Position\": [960, 540], \"Motion/Scale\": 80, " +
            "\"Motion/Rotation\": 10, \"Opacity/Opacity\": 50}. Display names follow Premiere's UI language, so a component also " +
            "matches by matchName, and a param by \"#n\" (its 1-based place, e.g. \"AE.ADBE Gaussian Blur 2/#1\"). Motion and " +
            "Opacity take English names in every language: Position, Scale, Scale Width, Uniform Scale, Rotation, Anchor Point, " +
            "Anti-flicker Filter, Crop Left/Top/Right/Bottom; Opacity, Blend Mode. Motion Position and Anchor Point are in " +
            "sequence pixels. pr_timeline with components=true lists every component and param. Keyframed params need " +
            "pr_set_keyframes.",
            Obj(("sequence", Seq(), false), ("track", Track(), false), ("clip", ClipRef(), true),
                ("props", new JsonObject { ["type"] = "object", ["description"] = "{\"Component/Param\": value}" }, true)),
            PrFwd("set_props"), mutates: true);

        AddPr("pr_set_keyframes",
            "Keyframe one clip parameter (\"Component/Param\", e.g. \"Motion/Scale\"); key times are timeline seconds. Premiere's " +
            "scripting offers linear, bezier (Premiere's own smooth curve) or hold interpolation, per call or per key. For exact " +
            "custom easing, design the motion in After Effects (ae_*) instead.",
            Obj(("sequence", Seq(), false), ("track", Track(), false), ("clip", ClipRef(), true),
                ("param", Str("\"Component/Param\" as in pr_set_props, e.g. \"Motion/Scale\"."), true),
                ("keys", Arr(new JsonObject
                {
                    ["type"] = "object",
                    ["properties"] = new JsonObject
                    {
                        ["t"] = Num("Timeline time (s)."),
                        ["v"] = Any("Value (pixels for Position / Anchor Point)."),
                        ["interpolation"] = Enum("Override for this key.", "linear", "bezier", "hold"),
                    },
                    ["required"] = new JsonArray("t", "v"),
                }, "Keyframes."), true),
                ("interpolation", Enum("Default bezier.", "linear", "bezier", "hold"), false),
                ("clear", Bool("Remove the param's existing keys first."), false)),
            PrFwd("set_keyframes"), mutates: true);

        AddPr("pr_effect",
            "Add a video/audio effect or a transition to a clip by the name Premiere shows, which follows its UI language " +
            "(\"Gaussian Blur\" in English is 高斯模糊 in Chinese, \"Cross Dissolve\" is 交叉溶解), or list the available names " +
            "with list=video|audio|transitions|audio_transitions and an optional query: list first rather than guess.",
            Obj(("sequence", Seq(), false), ("track", Track(), false), ("clip", ClipRef(), false),
                ("effect", Str("Effect name."), false), ("transition", Str("Transition name."), false),
                ("at", Enum("Transition at the clip's start (default) or end.", "start", "end"), false),
                ("duration", Num("Transition length in seconds (default 1)."), false),
                ("list", Enum("List names instead of adding.", "video", "audio", "transitions", "audio_transitions"), false),
                ("query", Str("Filter for list."), false)),
            PrFwd("effect"), mutates: true);

        AddPr("pr_markers",
            "List a sequence's markers, adding some first if `add` is given.",
            Obj(("sequence", Seq(), false),
                ("add", Arr(new JsonObject
                {
                    ["type"] = "object",
                    ["properties"] = new JsonObject
                    {
                        ["time"] = Num("Seconds."),
                        ["name"] = Str("Name."),
                        ["comment"] = Str("Comment."),
                        ["duration"] = Num("Seconds (default 0)."),
                        ["color"] = Num("Color index 0-7."),
                    },
                    ["required"] = new JsonArray("time"),
                }, "Markers to add."), false)),
            PrFwd("markers"), mutates: true);

        AddPr("pr_render_frame",
            "Render one frame of a sequence and show it to you. Look after every change, as with ae_render_frame.",
            Obj(("sequence", Seq(), false), ("time", Num("Seconds (default: the playhead)."), false),
                ("maxWidth", Num("Downscale to this width (default 1280)."), false),
                ("region", Arr(Num("px"), "Zoom: [x, y, width, height] in sequence pixels, shown magnified up to 4x."), false)),
            PrRenderFrame);

        AddPr("pr_contact_sheet",
            "Render several frames of a sequence into one labeled grid: the fastest way to judge an edit's flow. Give `times`, or " +
            "`count` frames spread over start..end (default 9 over the sequence).",
            Obj(("sequence", Seq(), false), ("times", Arr(Num("s"), "Exact times."), false),
                ("count", Num("Frames to sample (default 9, max 48)."), false),
                ("start", Num("Seconds."), false), ("end", Num("Seconds."), false),
                ("columns", Num("Grid columns."), false), ("cellWidth", Num("Cell width px."), false)),
            PrContactSheet);

        AddPr("pr_export",
            "Export a sequence to a file with Premiere's encoder; Premiere is blocked until it finishes. The default preset is " +
            "Premiere's H264 Match Source - High bitrate.",
            Obj(("sequence", Seq(), false), ("path", Str("Output file (.mp4 for the default preset)."), true),
                ("preset", Str("An .epr export preset instead of the default."), false),
                ("range", Enum("What to export (default entire).", "entire", "inout", "workarea"), false)),
            PrExport);

        AddPr("pr_save",
            "Save the project (to `path` if given). Premiere has no scripted undo, so save at milestones.",
            Obj(("path", Str("Save-as path (.prproj)."), false)),
            PrFwd("save"));

        AddPr("pr_reload_bridge",
            "Reload pr/jsx/PremiereBridge.jsx inside Premiere after it was edited; the panel stays open.",
            Obj(), PrFwd("reload"));

        AddPr("pr_eval",
            "Run ExtendScript (ES3) inside Premiere Pro. Use only when no other pr_ tool fits. A body containing `return` runs as a " +
            "function, otherwise the last expression's value is returned. app.enableQE() exposes the unofficial QE DOM (qe.project).",
            Obj(("script", Str("ExtendScript source."), true)),
            PrFwd("eval", TimeSpan.FromMinutes(5)), mutates: true);
    }

    // ------------------------------------------------------------- handlers

    Func<JsonObject, Task<JsonArray>> PrFwd(string op, TimeSpan? timeout = null) =>
        async a => new JsonArray(Text(Json(await _pr!.Call(op, a, timeout ?? Normal))));

    async Task<JsonArray> PrStatus(JsonObject a)
    {
        var hb = _pr!.Heartbeat();
        if (!Bridge.IsAlive(hb))
        {
            var why = hb == null
                ? "The Premiere panel has never run on this machine. If install.ps1 has not been run since Premiere support was added, run it first."
                : $"Last heartbeat {Bridge.AgeSeconds(hb):0}s ago{(hb["busy"]?.GetValue<bool>() == true ? $" while running `{hb["op"]}`" : "")}.";
            return new JsonArray(Text(
                $"Premiere Pro bridge: OFFLINE. {why}\n" +
                "Ask the user to open Premiere Pro, then Window > Extensions > Claude Bridge (the panel should say Running; " +
                "Premiere reopens it with the workspace after that).\n" +
                $"Spool folder: {_pr.Spool}"));
        }
        return new JsonArray(Text(Json(await _pr.Call("status", new JsonObject(), TimeSpan.FromSeconds(20)))));
    }

    async Task<JsonArray> PrCreateSequence(JsonObject a)
    {
        if (a["clips"] is not JsonArray { Count: > 0 } && a["preset"] == null)
        {
            var fps = a["fps"]?.GetValue<double>() ?? 29.97;
            var name = new[] { 23.976, 25, 29.97, 50, 59.94 }.OrderBy(f => Math.Abs(f - fps)).First()
                .ToString(System.Globalization.CultureInfo.InvariantCulture);
            a["preset"] = PremiereFile(Path.Combine("Settings", "SequencePresets"), $"HD 1080p {name} fps.sqpreset")
                ?? throw new BridgeException("No HD 1080p sequence preset found under Premiere's install folder; pass `preset`.");
        }
        return new JsonArray(Text(Json(await _pr!.Call("create_sequence", a, Normal))));
    }

    async Task<JsonArray> PrRenderFrame(JsonObject a)
    {
        var req = new JsonObject { ["sequence"] = a["sequence"]?.DeepClone(), ["tag"] = Tag(), ["dir"] = FramesDir() };
        if (a["time"] is JsonNode t) req["times"] = new JsonArray(t.DeepClone());
        else req["current"] = true;
        var r = await _pr!.Call("render_frames", req, TimeSpan.FromSeconds(120));
        var frames = await Frames(r);
        try
        {
            var region = a["region"] is JsonArray reg && reg.Count == 4
                ? reg.Select(x => (int)Math.Round(x!.GetValue<double>())).ToArray()
                : null;
            var png = Imaging.Fit(frames[0].Path, Int(a, "maxWidth", 1280), region);
            var zoom = region != null ? $", region [{string.Join(", ", region)}]" : "";
            return new JsonArray(Image(png),
                Text($"{r?["sequence"]} at {frames[0].Time:0.###}s (frame {frames[0].Index}), {r?["width"]}x{r?["height"]}{zoom}"));
        }
        finally
        {
            Cleanup(frames);
        }
    }

    async Task<JsonArray> PrContactSheet(JsonObject a)
    {
        var req = new JsonObject { ["sequence"] = a["sequence"]?.DeepClone(), ["tag"] = Tag(), ["dir"] = FramesDir() };
        foreach (var k in new[] { "times", "count", "start", "end" })
            if (a[k] != null) req[k] = a[k]!.DeepClone();
        if (req["count"] is JsonValue cv && cv.TryGetValue<double>(out var c) && c > 48) req["count"] = 48;
        var r = await _pr!.Call("render_frames", req, TimeSpan.FromMinutes(5));
        var frames = await Frames(r);
        try
        {
            var n = frames.Count;
            var cols = Int(a, "columns", n <= 4 ? 2 : n <= 9 ? 3 : 4);
            var cell = Int(a, "cellWidth", 1560 / Math.Min(cols, n));
            var png = Imaging.Sheet(frames, cols, cell, $"{r?["sequence"]}   {r?["width"]}x{r?["height"]}");
            var times = string.Join(", ", frames.Select((f, i) => $"#{i + 1} {f.Time:0.00}s"));
            return new JsonArray(Image(png), Text($"{r?["sequence"]}: {times}"));
        }
        finally
        {
            Cleanup(frames);
        }
    }

    async Task<JsonArray> PrExport(JsonObject a)
    {
        a["preset"] ??= PremiereFile(Path.Combine("MediaIO", "systempresets"), "H264 Match Source - High bitrate.epr")
            ?? throw new BridgeException("No H264 Match Source preset found under Premiere's install folder; pass `preset`.");
        var path = a["path"]?.GetValue<string>() ?? throw new BridgeException("Pass `path`");
        var dir = Path.GetDirectoryName(Path.GetFullPath(path));
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        return new JsonArray(Text(Json(await _pr!.Call("export_media", a, TimeSpan.FromHours(4)))));
    }

    // --------------------------------------------------------------- helpers

    void AddPr(string name, string description, JsonObject schema, Func<JsonObject, Task<JsonArray>> run, bool mutates = false) =>
        _tools[name] = new Tool(name, description, schema, run, mutates, _pr!);

    string FramesDir() => Path.Combine(_pr!.Spool, "frames").Replace('\\', '/');

    // A file shipped with the newest Premiere Pro under Program Files\Adobe, found by name below `relativeDir`.
    static string? PremiereFile(string relativeDir, string fileName)
    {
        var adobe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Adobe");
        if (!Directory.Exists(adobe)) return null;
        foreach (var install in Directory.GetDirectories(adobe, "Adobe Premiere Pro*").OrderByDescending(d => d))
        {
            var dir = Path.Combine(install, relativeDir);
            if (!Directory.Exists(dir)) continue;
            var hit = Directory.EnumerateFiles(dir, fileName, SearchOption.AllDirectories).FirstOrDefault();
            if (hit != null) return hit;
        }
        return null;
    }

    static JsonObject Seq() => Ref("Sequence name or id. Omit for the active sequence.");
    static JsonObject Track() => Str("Track: V1, V2, ... or A1, A2, ... (default V1).");
    static JsonObject ClipRef() => Ref("Clip on the track: 1-based index in time order (see pr_timeline) or exact name.");
}
