// Claude Bridge for Premiere Pro - the ExtendScript half of claude-ae's Premiere support.
//
// The CEP panel (pr/js/bridge.js) reads <id>.cmd.json files from <root>/.spool/pr and calls
// ClaudePR.run(op, args) through evalScript; the string returned is the JSON response.
// The manifest loads this file when the panel opens; pr_reload_bridge loads it again.
//
// ExtendScript is ES3: no let/const/arrows/JSON/Array#indexOf, and reserved words such as
// `in`, `delete` and `export` cannot be used as dotted property names.
// Keep this file ASCII-only: ExtendScript may read it in the system code page.

(function () {
    var G = $.global;
    var VERSION = "0.1.0";
    var TICKS = 254016000000; // Premiere ticks per second
    var OPS = {};

    // ------------------------------------------------------------------ JSON

    // Everything outside printable ASCII is escaped, as in ae/ClaudeBridge.jsx.
    function quote(s) {
        s = String(s);
        var out = '"';
        for (var i = 0; i < s.length; i++) {
            var c = s.charAt(i), n = s.charCodeAt(i);
            if (c === '"') out += '\\"';
            else if (c === "\\") out += "\\\\";
            else if (n < 32 || n > 126) out += "\\u" + ("0000" + n.toString(16)).slice(-4);
            else out += c;
        }
        return out + '"';
    }

    function ser(v, depth) {
        if (v === null || v === undefined) return "null";
        var t = typeof v;
        if (t === "number") return isFinite(v) ? String(roundNum(v)) : "null";
        if (t === "boolean") return v ? "true" : "false";
        if (t === "string") return quote(v);
        if (t === "function") return "null";
        if (depth > 40) return '"[too deep]"';
        var parts = [], i;
        if (v instanceof Array) {
            for (i = 0; i < v.length; i++) parts.push(ser(v[i], depth + 1));
            return "[" + parts.join(",") + "]";
        }
        // Host objects (sequences, clips, ...) are not walkable; describe them instead.
        if (v.constructor !== Object) return quote(String(v));
        for (var k in v) {
            if (!v.hasOwnProperty(k)) continue;
            var x = v[k];
            if (x === undefined || typeof x === "function") continue;
            parts.push(quote(k) + ":" + ser(x, depth + 1));
        }
        return "{" + parts.join(",") + "}";
    }

    function roundNum(n) {
        return Math.abs(n) < 1e9 ? Math.round(n * 10000) / 10000 : n;
    }

    // ----------------------------------------------------------------- utils

    function has(o, k) { return o !== null && o !== undefined && o[k] !== undefined && o[k] !== null; }
    function isArr(v) { return v instanceof Array; }
    function num(v, d) { return (typeof v === "number" && !isNaN(v)) ? v : d; }
    // Our own validation errors; their line numbers point into this file, not the caller's input.
    function fail(msg) {
        var e = new Error(msg);
        e.bridge = true;
        throw e;
    }
    function errText(e) {
        var s = (e && e.message) ? e.message : String(e);
        if (e && e.line && !e.bridge) s += " (line " + e.line + ")";
        return s;
    }
    function attempt(fn, fallback) {
        try { return fn(); } catch (e) { return fallback; }
    }
    function r(v) { return roundNum(v); }

    function secs(t) { return t ? Number(t.seconds) : 0; }
    function toTime(s) {
        var t = new Time();
        t.seconds = s;
        return t;
    }

    // Values read from component params: numbers, arrays, booleans or host objects.
    function plain(v) {
        if (v === null || v === undefined) return null;
        var t = typeof v;
        if (t === "number" || t === "boolean" || t === "string") return v;
        if (isArr(v)) {
            var o = [];
            for (var i = 0; i < v.length; i++) o.push(plain(v[i]));
            return o;
        }
        return String(v);
    }

    // ------------------------------------------------------------- sequences

    function fpsOf(s) {
        var tb = Number(s.timebase);
        return tb > 0 ? TICKS / tb : 30;
    }

    function seqSummary(s) {
        var st = s.getSettings();
        return {
            name: s.name,
            id: s.sequenceID,
            width: st.videoFrameWidth,
            height: st.videoFrameHeight,
            fps: r(fpsOf(s)),
            duration: r(Number(s.end) / TICKS),
            videoTracks: s.videoTracks.numTracks,
            audioTracks: s.audioTracks.numTracks
        };
    }

    function findSequence(ref) {
        var p = app.project;
        if (ref === undefined || ref === null || ref === "") {
            if (p.activeSequence) return p.activeSequence;
            fail("No active sequence. Pass `sequence` (name or id), or create one with pr_create_sequence.");
        }
        for (var i = 0; i < p.sequences.numSequences; i++) {
            var s = p.sequences[i];
            if (s.name === ref || String(s.sequenceID) === String(ref)) return s;
        }
        fail("No sequence named \"" + ref + "\"");
    }

    function activate(s) {
        if (!app.project.activeSequence || app.project.activeSequence.sequenceID !== s.sequenceID) {
            app.project.openSequence(s.sequenceID);
        }
    }

    // ---------------------------------------------------------- project items

    function walk(item, fn, depth) {
        for (var i = 0; i < item.children.numItems; i++) {
            var c = item.children[i];
            if (fn(c, depth) === false) return false;
            if (c.type === ProjectItemType.BIN && walk(c, fn, depth + 1) === false) return false;
        }
        return true;
    }

    function itemType(c) {
        if (c.type === ProjectItemType.BIN) return "bin";
        if (attempt(function () { return c.isSequence(); }, false)) return "sequence";
        if (c.type === ProjectItemType.CLIP) return "clip";
        if (c.type === ProjectItemType.FILE) return "file";
        return "item";
    }

    function findItem(ref) {
        var found = null;
        walk(app.project.rootItem, function (c) {
            if (c.nodeId === String(ref) || c.name === ref || c.treePath === ref) {
                found = c;
                return false;
            }
            return true;
        }, 0);
        if (!found) fail("No project item \"" + ref + "\". Use pr_project to list them.");
        return found;
    }

    function findOrCreateBin(name) {
        var root = app.project.rootItem;
        for (var i = 0; i < root.children.numItems; i++) {
            var c = root.children[i];
            if (c.type === ProjectItemType.BIN && c.name === name) return c;
        }
        root.createBin(name);
        for (var j = 0; j < root.children.numItems; j++) {
            var b = root.children[j];
            if (b.type === ProjectItemType.BIN && b.name === name) return b;
        }
        fail("Could not create bin \"" + name + "\"");
    }

    // ---------------------------------------------------------- tracks, clips

    // "V1", "A2", ...: video/audio track, 1-based.
    function findTrack(s, ref) {
        var m = /^([VvAa])(\d+)$/.exec(String(ref || "V1"));
        if (!m) fail("Pass `track` as V1, V2, ... or A1, A2, ...");
        var kind = m[1].toUpperCase(), list = kind === "V" ? s.videoTracks : s.audioTracks, i = parseInt(m[2], 10) - 1;
        if (i < 0 || i >= list.numTracks) fail("Track " + kind + (i + 1) + " does not exist (" + list.numTracks + " " + (kind === "V" ? "video" : "audio") + " tracks)");
        return { track: list[i], kind: kind, index: i, ref: kind + (i + 1) };
    }

    // 1-based index in time order, or an exact clip name.
    function findClip(tr, ref) {
        var clips = tr.track.clips;
        if (typeof ref === "number") {
            if (ref < 1 || ref > clips.numItems) fail("Clip " + ref + " is out of range 1.." + clips.numItems + " on " + tr.ref);
            return { clip: clips[ref - 1], index: ref - 1 };
        }
        for (var i = 0; i < clips.numItems; i++) {
            if (clips[i].name === ref) return { clip: clips[i], index: i };
        }
        fail("No clip named \"" + ref + "\" on " + tr.ref + ". Use pr_timeline to list clips.");
    }

    function clipInfo(c, i, withComponents, s) {
        var o = {
            index: i + 1,
            name: c.name,
            start: r(secs(c.start)),
            end: r(secs(c.end)),
            "in": r(secs(c.inPoint)),
            out: r(secs(c.outPoint)),
            disabled: attempt(function () { return !!c.disabled; }, false)
        };
        var it = attempt(function () { return c.projectItem; }, null);
        if (it) o.item = it.nodeId;
        if (withComponents) {
            var comps = [];
            for (var k = 0; k < c.components.numItems; k++) {
                var cp = c.components[k], params = [];
                for (var j = 0; j < cp.properties.numItems; j++) {
                    var p = cp.properties[j];
                    params.push({
                        index: j + 1,
                        name: p.displayName,
                        value: fromParam({ matchName: cp.matchName, index: j }, attempt(function () { return p.getValue(); }, null), s),
                        animated: attempt(function () { return p.isTimeVarying(); }, false)
                    });
                }
                comps.push({ name: cp.displayName, matchName: cp.matchName, params: params });
            }
            o.components = comps;
        }
        return o;
    }

    function trackList(s, withComponents) {
        var out = [];
        function add(list, kind) {
            for (var i = 0; i < list.numTracks; i++) {
                var t = list[i], clips = [];
                for (var j = 0; j < t.clips.numItems; j++) clips.push(clipInfo(t.clips[j], j, withComponents, s));
                out.push({
                    track: kind + (i + 1),
                    name: t.name,
                    muted: attempt(function () { return t.isMuted(); }, false),
                    locked: attempt(function () { return t.isLocked(); }, false),
                    clips: clips
                });
            }
        }
        add(s.videoTracks, "V");
        add(s.audioTracks, "A");
        return out;
    }

    function markerList(s) {
        var out = [], m = s.markers.getFirstMarker();
        while (m) {
            out.push({ time: r(secs(m.start)), end: r(secs(m.end)), name: m.name, comment: m.comments, type: m.type });
            m = s.markers.getNextMarker(m);
        }
        return out;
    }

    // Display names follow Premiere's UI language and params have no matchName, so the built-in
    // components also answer to English names, mapped to their matchName and param order.
    var COMPONENTS = { "Motion": "AE.ADBE Motion", "Opacity": "AE.ADBE Opacity" };
    var PARAMS = {
        "AE.ADBE Motion": {
            "Position": 0, "Scale": 1, "Scale Width": 2, "Uniform Scale": 3, "Rotation": 4, "Anchor Point": 5,
            "Anti-flicker Filter": 6, "Crop Left": 7, "Crop Top": 8, "Crop Right": 9, "Crop Bottom": 10
        },
        "AE.ADBE Opacity": { "Opacity": 0, "Blend Mode": 1 }
    };

    // "Component/Param": the component by display name, matchName or English alias; the param by
    // display name, English alias (Motion, Opacity) or "#n" (1-based position in the component).
    function findParam(c, path) {
        var parts = String(path).split("/");
        if (parts.length !== 2) fail("Param paths are \"Component/Param\", e.g. \"Motion/Position\", \"Opacity/Opacity\" or \"AE.ADBE Gaussian Blur 2/#1\"");
        var want = COMPONENTS.hasOwnProperty(parts[0]) ? COMPONENTS[parts[0]] : parts[0];
        var names = [];
        for (var k = 0; k < c.components.numItems; k++) {
            var cp = c.components[k];
            names.push(cp.displayName + " (" + cp.matchName + ")");
            if (cp.displayName !== parts[0] && cp.matchName !== want) continue;
            var alias = PARAMS[cp.matchName], idx = -1, pnames = [];
            if (/^#\d+$/.test(parts[1])) idx = parseInt(parts[1].slice(1), 10) - 1;
            else if (alias && alias.hasOwnProperty(parts[1])) idx = alias[parts[1]];
            for (var j = 0; j < cp.properties.numItems; j++) {
                var p = cp.properties[j];
                pnames.push("#" + (j + 1) + " " + p.displayName);
                if (j === idx || (idx < 0 && p.displayName === parts[1])) {
                    return { param: p, matchName: cp.matchName, index: j, component: cp.displayName, name: p.displayName };
                }
            }
            fail("\"" + parts[0] + "\" has no param \"" + parts[1] + "\" (has " + pnames.join(", ") + ")");
        }
        fail("Clip \"" + c.name + "\" has no component \"" + parts[0] + "\" (has " + names.join(", ") + ")");
    }

    // Motion's Position and Anchor Point are stored as fractions of the frame; callers use pixels.
    function isNormalizedPoint(found) {
        return found.matchName === "AE.ADBE Motion" && (found.index === 0 || found.index === 5);
    }
    function toParam(found, v, s) {
        if (!isNormalizedPoint(found) || !isArr(v)) return v;
        var st = s.getSettings();
        return [v[0] / st.videoFrameWidth, v[1] / st.videoFrameHeight];
    }
    function fromParam(found, v, s) {
        if (!isNormalizedPoint(found) || !isArr(v)) return plain(v);
        var st = s.getSettings();
        return [r(v[0] * st.videoFrameWidth), r(v[1] * st.videoFrameHeight)];
    }

    // ---------------------------------------------------------------- ops

    OPS.status = function () {
        var p = app.project, seqs = [];
        for (var i = 0; i < p.sequences.numSequences; i++) seqs.push(seqSummary(p.sequences[i]));
        return {
            bridge: VERSION,
            premiere: app.version,
            project: p.path || null,
            projectName: p.name,
            sequences: seqs,
            active: p.activeSequence ? p.activeSequence.name : null
        };
    };

    OPS.project = function () {
        var items = [];
        walk(app.project.rootItem, function (c, depth) {
            var o = { id: c.nodeId, name: c.name, type: itemType(c), depth: depth };
            var mp = attempt(function () { return c.getMediaPath(); }, "");
            if (mp) o.path = mp;
            items.push(o);
            return true;
        }, 0);
        return { project: app.project.path || null, items: items };
    };

    OPS.timeline = function (a) {
        var s = findSequence(a.sequence), out = seqSummary(s);
        out.playhead = r(secs(s.getPlayerPosition()));
        out.tracks = trackList(s, !!a.components);
        out.markers = markerList(s);
        return out;
    };

    OPS.create_sequence = function (a) {
        if (!a.name) fail("Pass `name`");
        var s = null, i;
        if (a.clips && a.clips.length) {
            var items = [];
            for (i = 0; i < a.clips.length; i++) items.push(findItem(a.clips[i]));
            s = app.project.createNewSequenceFromClips(a.name, items, app.project.getInsertionBin());
        } else {
            if (!a.preset) fail("Pass `preset` (a .sqpreset file) or `clips`");
            app.enableQE();
            var before = {};
            for (i = 0; i < app.project.sequences.numSequences; i++) before[app.project.sequences[i].sequenceID] = true;
            qe.project.newSequence(a.name, a.preset);
            for (i = 0; i < app.project.sequences.numSequences; i++) {
                var c = app.project.sequences[i];
                if (!before[c.sequenceID]) s = c;
            }
        }
        if (!s) fail("Premiere did not create the sequence");
        if (has(a, "width") || has(a, "height") || has(a, "fps")) {
            var st = s.getSettings();
            if (has(a, "width")) st.videoFrameWidth = a.width;
            if (has(a, "height")) st.videoFrameHeight = a.height;
            if (has(a, "fps")) st.videoFrameRate = toTime(1 / a.fps);
            s.setSettings(st);
        }
        activate(s);
        return seqSummary(s);
    };

    OPS.open_sequence = function (a) {
        var s = findSequence(a.sequence);
        activate(s);
        if (has(a, "time")) s.setPlayerPosition(String(Math.round(a.time * TICKS)));
        var out = seqSummary(s);
        out.playhead = r(secs(s.getPlayerPosition()));
        return out;
    };

    OPS.import_files = function (a) {
        var paths = a.paths || (a.path ? [a.path] : null);
        if (!paths || !paths.length) fail("Pass `paths`: absolute file paths");
        for (var i = 0; i < paths.length; i++) {
            if (!new File(paths[i]).exists) fail("File not found: " + paths[i]);
        }
        var bin = a.bin ? findOrCreateBin(a.bin) : app.project.getInsertionBin();
        var before = {};
        walk(app.project.rootItem, function (c) { before[c.nodeId] = true; return true; }, 0);
        app.project.importFiles(paths, true, bin, !!a.numberedStills);
        var added = [];
        walk(app.project.rootItem, function (c) {
            if (!before[c.nodeId]) added.push({ id: c.nodeId, name: c.name, type: itemType(c), path: attempt(function () { return c.getMediaPath(); }, "") });
            return true;
        }, 0);
        if (!added.length) fail("Premiere imported nothing. Check the paths and formats.");
        return { imported: added };
    };

    OPS.place = function (a) {
        var s = findSequence(a.sequence), item = findItem(a.item), tr = findTrack(s, a.track || "V1");
        var t = num(a.time, secs(s.getPlayerPosition()));
        var trimmed = has(a, "in") || has(a, "out");
        if (has(a, "in")) item.setInPoint(a["in"], 4);
        if (has(a, "out")) item.setOutPoint(a.out, 4);
        try {
            if (a.mode === "insert") tr.track.insertClip(item, t);
            else tr.track.overwriteClip(item, t);
        } finally {
            if (trimmed) {
                attempt(function () { item.clearInPoint(); return true; }, false);
                attempt(function () { item.clearOutPoint(); return true; }, false);
            }
        }
        var half = 0.5 / fpsOf(s), clips = tr.track.clips;
        for (var i = 0; i < clips.numItems; i++) {
            if (Math.abs(secs(clips[i].start) - t) < half) return { sequence: s.name, track: tr.ref, clip: clipInfo(clips[i], i, false) };
        }
        return { sequence: s.name, track: tr.ref, clip: null, note: "Placed, but no clip starts exactly at " + t + " s; see pr_timeline." };
    };

    OPS.edit_clip = function (a) {
        var s = findSequence(a.sequence), tr = findTrack(s, a.track || "V1"), f = findClip(tr, a.clip), c = f.clip;
        if (a.remove) {
            var name = c.name;
            c.remove(!!a.ripple, true);
            return { removed: name, track: tr.ref, ripple: !!a.ripple };
        }
        if (has(a, "start")) c.move(toTime(a.start - secs(c.start)));
        if (has(a, "move")) c.move(toTime(a.move));
        // Premiere does not link a clip's source points to its timeline points, so every trim
        // sets both sides (a lone outPoint or end leaves them disagreeing).
        var speed = attempt(function () { return c.getSpeed(); }, 1) || 1;
        if (has(a, "in")) {
            var start = secs(c.start) + (a["in"] - secs(c.inPoint)) / speed;
            c.inPoint = toTime(a["in"]);
            c.start = toTime(start);
        }
        if (has(a, "out")) {
            var end = secs(c.end) + (a.out - secs(c.outPoint)) / speed;
            c.outPoint = toTime(a.out);
            c.end = toTime(end);
        }
        if (has(a, "end")) {
            var out = secs(c.outPoint) + (a.end - secs(c.end)) * speed;
            c.outPoint = toTime(out);
            c.end = toTime(a.end);
        }
        if (has(a, "disabled")) c.disabled = !!a.disabled;
        if (has(a, "name")) c.name = a.name;
        return clipInfo(c, f.index, false);
    };

    OPS.set_props = function (a) {
        var s = findSequence(a.sequence), tr = findTrack(s, a.track || "V1"), c = findClip(tr, a.clip).clip;
        if (!a.props) fail("Pass `props`: {\"Component/Param\": value}");
        var done = {};
        for (var k in a.props) {
            if (!a.props.hasOwnProperty(k)) continue;
            var found = findParam(c, k);
            if (attempt(function () { return found.param.isTimeVarying(); }, false)) {
                fail("\"" + k + "\" is keyframed; use pr_set_keyframes, or pass clear=true there to remove its keys first");
            }
            found.param.setValue(toParam(found, a.props[k], s), true);
            done[k] = fromParam(found, found.param.getValue(), s);
        }
        return { clip: c.name, values: done };
    };

    // Keyframe times are sequence seconds; Premiere stores them in the clip's media time.
    OPS.set_keyframes = function (a) {
        var s = findSequence(a.sequence), tr = findTrack(s, a.track || "V1"), c = findClip(tr, a.clip).clip;
        var found = findParam(c, a.param), p = found.param;
        if (!a.keys || !a.keys.length) fail("Pass `keys`: [{t, v}]");
        var offset = secs(c.inPoint) - secs(c.start);
        var modes = { linear: 0, hold: 4, bezier: 5, ease: 5 };
        var mode = modes[a.interpolation || "bezier"];
        if (mode === undefined) fail("interpolation is linear, bezier (eased) or hold");
        if (a.clear && attempt(function () { return p.isTimeVarying(); }, false)) p.setTimeVarying(false);
        if (!p.isTimeVarying()) p.setTimeVarying(true);
        var keys = [];
        for (var i = 0; i < a.keys.length; i++) {
            var key = a.keys[i], kt = key.t + offset;
            p.addKey(kt);
            p.setValueAtKey(kt, toParam(found, key.v, s), true);
            var m = has(key, "interpolation") ? modes[key.interpolation] : mode;
            attempt(function () { p.setInterpolationTypeAtKey(kt, m, true); return true; }, false);
            keys.push({ t: key.t, v: fromParam(found, p.getValueAtKey(kt), s) });
        }
        return { clip: c.name, param: a.param, keys: keys };
    };

    // QE (Premiere's unofficial DOM) is needed for effects, transitions and frame export.
    function qeItem(s, tr, index) {
        app.enableQE();
        activate(s);
        var qs = qe.project.getActiveSequence();
        var qt = tr.kind === "V" ? qs.getVideoTrackAt(tr.index) : qs.getAudioTrackAt(tr.index);
        var n = -1;
        for (var i = 0; i < qt.numItems; i++) {
            var it = qt.getItemAt(i);
            if (it.type === "Empty") continue;
            n++;
            if (n === index) return it;
        }
        fail("Premiere's QE layer has no clip " + (index + 1) + " on " + tr.ref);
    }

    function timecode(seconds, fps) {
        var f = Math.round(seconds * fps), fr = Math.round(fps);
        function two(n) { return (n < 10 ? "0" : "") + n; }
        var ff = f % fr, ss = Math.floor(f / fr) % 60, mm = Math.floor(f / fr / 60) % 60, hh = Math.floor(f / fr / 3600);
        return two(hh) + ":" + two(mm) + ":" + two(ss) + ":" + two(ff);
    }

    OPS.effect = function (a) {
        app.enableQE();
        if (a.list) {
            // No chained ?: here: ExtendScript groups `a ? b : c ? d : e` from the left.
            var all;
            if (a.list === "audio") all = qe.project.getAudioEffectList();
            else if (a.list === "transitions") all = qe.project.getVideoTransitionList();
            else if (a.list === "audio_transitions") all = qe.project.getAudioTransitionList();
            else all = qe.project.getVideoEffectList();
            var out = [], q = a.query ? String(a.query).toLowerCase() : null;
            for (var i = 0; i < all.length; i++) {
                if (!q || String(all[i]).toLowerCase().indexOf(q) >= 0) out.push(String(all[i]));
            }
            return { list: a.list, names: out };
        }
        var s = findSequence(a.sequence), tr = findTrack(s, a.track || "V1"), f = findClip(tr, a.clip);
        var it = qeItem(s, tr, f.index);
        if (a.effect) {
            if (tr.kind === "V") {
                var vfx = qe.project.getVideoEffectByName(a.effect);
                if (!vfx) fail("No video effect named \"" + a.effect + "\". List them with list=\"video\".");
                it.addVideoEffect(vfx);
            } else {
                var afx = qe.project.getAudioEffectByName(a.effect);
                if (!afx) fail("No audio effect named \"" + a.effect + "\". List them with list=\"audio\".");
                it.addAudioEffect(afx);
            }
        }
        if (a.transition) {
            var tx = tr.kind === "V" ? qe.project.getVideoTransitionByName(a.transition) : qe.project.getAudioTransitionByName(a.transition);
            if (!tx) fail("No transition named \"" + a.transition + "\". List them with list=\"transitions\".");
            it.addTransition(tx, a.at !== "end", timecode(num(a.duration, 1), fpsOf(s)));
        }
        return clipInfo(findTrack(s, tr.ref).track.clips[f.index], f.index, true, s);
    };

    OPS.markers = function (a) {
        var s = findSequence(a.sequence);
        if (a.add) {
            for (var i = 0; i < a.add.length; i++) {
                var m = a.add[i], mk = s.markers.createMarker(num(m.time, 0));
                if (has(m, "name")) mk.name = m.name;
                if (has(m, "comment")) mk.comments = m.comment;
                if (has(m, "duration")) mk.end = num(m.time, 0) + m.duration;
                if (has(m, "color")) attempt(function () { mk.setColorByIndex(m.color, 0); return true; }, false);
            }
        }
        return { sequence: s.name, markers: markerList(s) };
    };

    // Frames go to `dir` (the server's spool/frames) as <tag>_<n>.png.
    OPS.render_frames = function (a) {
        var s = findSequence(a.sequence), fps = fpsOf(s), dur = Number(s.end) / TICKS, times = [], i;
        if (a.times) times = a.times;
        else if (a.current) times = [secs(s.getPlayerPosition())];
        else {
            var n = Math.max(1, num(a.count, 9)), t0 = num(a.start, 0), t1 = num(a.end, Math.max(t0, dur - 1 / fps));
            for (i = 0; i < n; i++) times.push(n === 1 ? t0 : t0 + (t1 - t0) * i / (n - 1));
        }
        app.enableQE();
        activate(s);
        var qs = qe.project.getActiveSequence(), keep = s.getPlayerPosition().ticks, frames = [], tb = Number(s.timebase);
        // exportFramePNG fails on forward slashes and appends ".png" to the name it is given.
        var dir = String(a.dir).replace(/\//g, "\\");
        try {
            for (i = 0; i < times.length; i++) {
                var fr = Math.round(times[i] * fps), base = dir + "\\" + a.tag + "_" + i;
                s.setPlayerPosition(String(Math.round(fr * tb)));
                qs.exportFramePNG(qs.CTI.timecode, base);
                frames.push({ path: base + ".png", t: r(fr / fps), frame: fr });
            }
        } finally {
            s.setPlayerPosition(keep);
        }
        var st = s.getSettings();
        return { sequence: s.name, width: st.videoFrameWidth, height: st.videoFrameHeight, fps: r(fps), frames: frames };
    };

    OPS.export_media = function (a) {
        var s = findSequence(a.sequence);
        if (!a.path) fail("Pass `path`");
        if (!a.preset || !new File(a.preset).exists) fail("Export preset not found: " + a.preset);
        var range = app.encoder.ENCODE_ENTIRE;
        if (a.range === "inout") range = app.encoder.ENCODE_IN_TO_OUT;
        else if (a.range === "workarea") range = app.encoder.ENCODE_WORKAREA;
        var res = s.exportAsMediaDirect(a.path, a.preset, range);
        var f = new File(a.path);
        if (!f.exists) fail("Premiere wrote no file" + (res ? ": " + res : ""));
        return { sequence: s.name, path: f.fsName, bytes: f.length, result: res ? String(res) : "" };
    };

    OPS.save = function (a) {
        if (a.path) app.project.saveAs(a.path);
        else app.project.save();
        return { saved: app.project.path };
    };

    OPS["eval"] = function (a) {
        var src = String(a.script || "");
        // A body with `return` runs as a function; otherwise the last expression's value is returned.
        var v = /(^|[^\w$.])return\b/.test(src) ? (new Function(src))() : eval(src);
        return plain(v);
    };

    // ------------------------------------------------------------- dispatch

    G.ClaudePR = {
        version: VERSION,
        projectPath: function () {
            return attempt(function () { return app.project ? (app.project.path || "") : ""; }, "");
        },
        run: function (op, args) {
            try {
                if (!OPS.hasOwnProperty(op)) fail("Unknown op `" + op + "`");
                if (op !== "eval" && op !== "effect" && !app.project) fail("No project is open in Premiere Pro");
                return ser({ ok: true, result: OPS[op](args || {}) }, 0);
            } catch (e) {
                return ser({ ok: false, error: errText(e) }, 0);
            }
        }
    };
})();
