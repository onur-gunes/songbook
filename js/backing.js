/* Songbook — backing
 * Optional per-song backing track and Backline metadata
 *
 * Part of the window.SB namespace. Loaded as a classic script in the
 * order set by index.html; see js/core.js for the shared state.
 *
 * The audio and its Backline metadata JSON are stored together in IndexedDB,
 * keyed by the same "songbook\0song" id used for favourites and notes. The
 * metadata is what makes the auto-scroll musical: it says where the vocals
 * first enter and how long the track really is.
 */
(function (SB) {
    'use strict';

    var track = null;       // the stored record for the open song
    var meta = null;        // normalised metadata, or a runtime duration from audio
    var audio = null;       // the hidden <audio> element
    var objectUrl = null;
    var loadToken = 0;
    var bound = false;
    var lastError = '';
    var current = null;     // { sbId, songId }

    function finite(value) {
        if (typeof value === 'number') return isFinite(value) ? value : null;
        if (typeof value === 'string' && value.trim() !== '') {
            var n = parseFloat(value);
            return isFinite(n) ? n : null;
        }
        return null;
    }

    function clock(seconds) {
        var total = Math.max(0, Math.round(finite(seconds) || 0));
        var m = Math.floor(total / 60);
        var s = total % 60;
        return m + ':' + (s < 10 ? '0' : '') + s;
    }

    function ids() {
        if (!SB.state.active || !SB.state.currentSong) return null;
        return { sbId: SB.state.active.id, songId: SB.state.currentSong.id };
    }

    function trackKey(sbId, songId) {
        return SB.compositeId(sbId, songId);
    }

    /* Accept the Backline sidecar as written, and be forgiving about older or
     * hand-made files that use snake_case. A file with no usable duration is
     * not timing data, so it is rejected rather than silently applied. */
    SB.normalizeTrackMetadata = function (raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        var duration = finite(raw.duration);
        if (duration == null || duration <= 0) return null;

        var start = finite(raw.vocalStart);
        if (start == null) start = finite(raw.vocal_start);
        var hasVocals = start != null;
        if (start == null) start = 0;

        var end = finite(raw.vocalEnd);
        if (end == null) end = finite(raw.vocal_end);

        if (start < 0 || start >= duration) { start = 0; hasVocals = false; }
        if (end == null || end <= start || end > duration) end = duration;

        var confidence = finite(raw.vocalConfidence);
        if (confidence == null) confidence = finite(raw.vocal_confidence);
        if (confidence == null) confidence = 0;
        confidence = Math.max(0, Math.min(1, confidence));

        return {
            format: typeof raw.format === 'string' ? raw.format : 'backline.songbook',
            version: finite(raw.version) || 1,
            title: typeof raw.title === 'string' ? raw.title : '',
            audio: typeof raw.audio === 'string' ? raw.audio : '',
            duration: duration,
            vocalStart: start,
            vocalEnd: end,
            hasVocals: hasVocals,
            vocalConfidence: confidence,
            sampleRate: finite(raw.sampleRate),
            model: typeof raw.model === 'string' ? raw.model : '',
            createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : ''
        };
    };

    function timingFromMeta(value) {
        if (!value) return null;
        var duration = finite(value.duration);
        if (duration == null || duration <= 0) return null;
        var start = finite(value.vocalStart);
        if (start == null || start < 0 || start >= duration) start = 0;
        var end = finite(value.vocalEnd);
        if (end == null || end <= start || end > duration) end = duration;
        return { start: start, end: end, duration: duration };
    }

    SB.trackTiming = function () {
        return timingFromMeta(meta);
    };

    SB.backingAudio = function () {
        return audio;
    };

    SB.backingMeta = function () {
        return meta;
    };

    SB.backingPlaying = function () {
        return !!(audio && !audio.paused && !audio.ended);
    };

    function setStatus(text, isError) {
        var status = SB.$('backingStatus');
        if (!status) return;
        status.textContent = text;
        status.classList.toggle('is-error', !!isError);
        status.classList.toggle('is-ready', !isError && text !== 'Optional' && text !== 'Loading…');
    }

    function setHint(text) {
        var hint = SB.$('backingHint');
        if (hint) hint.textContent = text;
    }

    function updateUi() {
        var block = SB.$('backingBlock');
        if (!block) return;

        var hasMeta = !!meta;
        var hasAudio = !!audio;
        var timing = timingFromMeta(meta);

        if (lastError) {
            setStatus('Error', true);
            setHint(lastError);
        } else if (!track) {
            setStatus('Optional', false);
            setHint('Load a Backline mix and its metadata JSON. The JSON sets the vocal entry and exact duration.');
        } else if (hasMeta && hasAudio) {
            setStatus('Ready', false);
            setHint('The scroll follows this track. Speed controls are fixed to the recording.');
        } else if (hasMeta) {
            setStatus('Timing only', false);
            setHint('Timing loaded. Add the matching audio file to play along.');
        } else if (hasAudio) {
            setStatus('Audio only', false);
            setHint('Audio loaded. Add the Backline JSON to start at the vocal entry.');
        } else {
            setStatus('Optional', false);
            setHint('Load a Backline mix and its metadata JSON.');
        }

        var timingLine = SB.$('backingTiming');
        if (timingLine) {
            if (timing) {
                var text = clock(timing.duration);
                if (meta && meta.hasVocals && !meta.runtime) {
                    text += ' · vocals ' + clock(timing.start) + '–' + clock(timing.end);
                } else if (meta && meta.runtime) {
                    text += ' · duration from audio';
                } else {
                    text += ' · no vocal entry';
                }
                timingLine.textContent = text;
                timingLine.hidden = false;
            } else {
                timingLine.textContent = '';
                timingLine.hidden = true;
            }
        }

        var transport = SB.$('backingTransport');
        if (transport) transport.hidden = !hasAudio;

        var play = SB.$('backingPlay');
        if (play) {
            var playing = SB.backingPlaying();
            play.textContent = playing ? '⏸' : '▶';
            play.setAttribute('aria-label', playing ? 'Pause backing track' : 'Play backing track');
            play.disabled = !hasAudio;
        }

        var remove = SB.$('backingRemove');
        if (remove) remove.hidden = !track;

        var load = SB.$('backingLoad');
        if (load) load.textContent = track ? 'Replace files' : 'Load files';

        // The recording is the clock. A scroll-speed multiplier would move the
        // sheet away from the audio, so those controls are disabled while an
        // audio track is attached.
        var speedDown = SB.$('speedDown');
        var speedUp = SB.$('speedUp');
        if (speedDown) speedDown.disabled = hasAudio;
        if (speedUp) speedUp.disabled = hasAudio;
        var speedValue = SB.$('speedValue');
        if (speedValue) {
            speedValue.title = hasAudio
                ? 'Scroll speed follows the backing track'
                : '';
        }

        updateTime();
    }

    function updateTime() {
        var time = SB.$('backingTime');
        var seek = SB.$('backingSeek');
        if (!time) return;
        var duration = audio && isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : (meta ? meta.duration : 0);
        var currentTime = audio ? audio.currentTime : 0;
        time.textContent = clock(currentTime) + ' / ' + clock(duration);
        if (seek) {
            var fraction = duration > 0 ? Math.min(1, currentTime / duration) : 0;
            if (document.activeElement !== seek) seek.value = String(Math.round(fraction * 1000));
        }
    }

    function resetAudio() {
        if (audio) {
            try { audio.pause(); } catch (e) { /* ignore */ }
            try { audio.removeAttribute('src'); audio.load(); } catch (e) { /* ignore */ }
        }
        if (objectUrl) {
            try { URL.revokeObjectURL(objectUrl); } catch (e) { /* ignore */ }
            objectUrl = null;
        }
    }

    function applyRecord(record) {
        resetAudio();
        track = record || null;
        meta = track && track.meta ? track.meta : null;
        lastError = '';

        if (track && track.audio) {
            audio = SB.$('backingAudio');
            if (audio) {
                try {
                    objectUrl = URL.createObjectURL(track.audio);
                    audio.src = objectUrl;
                    audio.load();
                } catch (e) {
                    lastError = 'This audio file could not be opened.';
                    audio = null;
                }
            }
        } else {
            audio = null;
        }
        updateUi();
    }

    function loadForSong(song) {
        var token = ++loadToken;
        var keyIds = ids();
        resetAudio();
        track = null;
        meta = null;
        audio = null;
        lastError = '';
        current = keyIds;
        updateUi();

        if (!keyIds || !song) return Promise.resolve(null);

        return SB.idbTrackGet(trackKey(keyIds.sbId, keyIds.songId)).then(function (record) {
            if (token !== loadToken) return null;
            applyRecord(record || null);
            return record || null;
        }).catch(function (err) {
            if (token !== loadToken) return null;
            lastError = 'Could not load the backing track: ' + err.message;
            updateUi();
            return null;
        });
    }

    SB.loadBackingForSong = loadForSong;

    SB.stopBacking = function () {
        loadToken++;
        resetAudio();
        audio = null;
        track = null;
        meta = null;
        current = null;
        lastError = '';
        updateUi();
    };

    SB.startBackingPlayback = function () {
        if (!audio) return;
        var duration = isFinite(audio.duration) ? audio.duration : 0;
        if (audio.ended || (duration > 0 && audio.currentTime >= duration - 0.05)) {
            audio.currentTime = 0;
        }
        var promise = audio.play();
        if (promise && promise.catch) {
            promise.catch(function () {
                lastError = 'The browser blocked playback. Tap play again.';
                updateUi();
            });
        }
    };

    SB.pauseBacking = function () {
        if (audio) {
            try { audio.pause(); } catch (e) { /* ignore */ }
        }
    };

    SB.resetBacking = function () {
        if (audio) {
            try { audio.pause(); audio.currentTime = 0; } catch (e) { /* ignore */ }
        }
        updateUi();
    };

    function readJson(file) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () { resolve(String(reader.result || '')); };
            reader.onerror = function () { reject(new Error('could not read ' + file.name)); };
            reader.readAsText(file);
        });
    }

    function isJson(file) {
        return file.type === 'application/json' || /\.json$/i.test(file.name);
    }

    function isAudio(file) {
        return /^audio\//.test(file.type || '') ||
            /\.(mp3|wav|wave|flac|m4a|aac|ogg|oga|opus|aiff?)$/i.test(file.name);
    }

    /* ---------------- backing folders ----------------
     *
     * Backline names each export "<title> - backing (<mix>).<ext>" and writes
     * "<title> - songbook (<mix>).json" beside it. Batch output puts both in a
     * per-song folder titled after the song. The title in the filename is the
     * source file's title (often a YouTube title with artist, "Official Video",
     * remaster tags and so on), which is why a folder cannot simply be matched
     * by exact string equality against the songbook.
     *
     * The matcher below folds case, accents and punctuation, strips file
     * decorations, and then compares whole-title containment plus an edit
     * similarity. The artist is only a bonus: the backing track may come from
     * a cover, and many folders only carry the title. Assignment is greedy over
     * all song/group pairs so two songs can never claim the same audio file.
     */

    function relativePath(file) {
        var path = file && file.webkitRelativePath;
        if (!path) path = file && file.name ? file.name : '';
        return String(path).replace(/\\/g, '/');
    }

    function pathBase(path) {
        var parts = String(path || '').split('/');
        return parts[parts.length - 1] || '';
    }

    function pathDir(path) {
        var parts = String(path || '').split('/');
        parts.pop();
        return parts.join('/');
    }

    function withoutExtension(name) {
        return String(name || '').replace(/\.[a-z0-9]{1,6}$/i, '');
    }

    function stripTrackSuffix(name) {
        var s = withoutExtension(pathBase(name));
        /* Drop Backline's export tail, not an arbitrary dash in the title. */
        return s.replace(/\s+[-\u2013\u2014]\s+(?:backing|songbook)\b[\s\S]*$/i, '');
    }

    var FOLD_SPECIAL = {
        '\u0142': 'l', '\u0141': 'l', '\u00f8': 'o', '\u00d8': 'o',
        '\u0111': 'd', '\u00d0': 'd', '\u00df': 'ss', '\u00e6': 'ae',
        '\u00c6': 'ae', '\u0153': 'oe', '\u0152': 'oe'
    };

    function foldBackingText(value) {
        var s = String(value == null ? '' : value);
        var out = '';
        for (var i = 0; i < s.length; i++) {
            var ch = s.charAt(i);
            out += FOLD_SPECIAL[ch] || ch;
        }
        if (out.normalize) {
            out = out.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
        }
        return out.toLowerCase()
            .replace(/&/g, ' and ')
            .replace(/['\u2019`]/g, '')
            .replace(/[^a-z0-9]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    /* Words that describe an upload rather than the song. They are dropped in
     * one variant only, so a title that legitimately contains one (say "Video
     * Games") still has its untouched form to match against. */
    var TRACK_NOISE = {
        official: 1, remaster: 1, remastered: 1, hd: 1, hq: 1,
        '4k': 1, '8k': 1, '1080p': 1, '720p': 1, '480p': 1,
        mv: 1, topic: 1, visualizer: 1, teledysk: 1, oficjalny: 1,
        napisy: 1, lyrics: 1, lyric: 1, subtitles: 1, subtitle: 1,
        subtitulado: 1
    };

    function stripBracketed(value) {
        return String(value || '').replace(/[\(\[\{][^\)\]\}]*[\)\]\}]/g, ' ');
    }

    function dropNoiseWords(value) {
        return foldBackingText(value).split(' ').filter(Boolean).filter(function (token) {
            return TRACK_NOISE[token] !== 1;
        }).join(' ');
    }

    function dropLeadingThe(value) {
        var s = foldBackingText(value);
        return s.indexOf('the ') === 0 ? s.slice(4) : s;
    }

    function addVariant(out, seen, value) {
        var v = foldBackingText(value);
        if (!v) return;
        if (!seen[v]) { seen[v] = true; out.push(v); }
        var t = dropLeadingThe(v);
        if (t && !seen[t]) { seen[t] = true; out.push(t); }
    }

    function nameVariants(name) {
        var out = [];
        var seen = Object.create(null);
        var base = stripTrackSuffix(name);
        addVariant(out, seen, base);
        addVariant(out, seen, stripBracketed(base));
        addVariant(out, seen, dropNoiseWords(stripBracketed(base)));
        addVariant(out, seen, dropNoiseWords(base));
        /* Backline's batch folders commonly read "Artist - Title ...". The
         * right side is the title without the artist prefix. */
        var dash = base.match(/^(.+?)\s+[-\u2013\u2014]\s+(.+)$/);
        if (dash) {
            addVariant(out, seen, dash[2]);
            addVariant(out, seen, stripBracketed(dash[2]));
            addVariant(out, seen, dropNoiseWords(stripBracketed(dash[2])));
        }
        var lastDash = base.lastIndexOf(' - ');
        if (lastDash > 0) addVariant(out, seen, base.slice(0, lastDash));
        return out;
    }

    function artistFromName(name) {
        var base = stripTrackSuffix(name);
        var m = base.match(/^(.+?)\s+[-\u2013\u2014]\s+(.+)$/);
        return m ? m[1] : '';
    }

    function tokens(value) {
        return value ? String(value).split(' ').filter(Boolean) : [];
    }

    function containsSequence(haystack, needle) {
        if (!needle.length || needle.length > haystack.length) return false;
        for (var i = 0; i <= haystack.length - needle.length; i++) {
            var ok = true;
            for (var j = 0; j < needle.length; j++) {
                if (haystack[i + j] !== needle[j]) { ok = false; break; }
            }
            if (ok) return true;
        }
        return false;
    }

    function editDistance(a, b) {
        if (a === b) return 0;
        var la = a.length, lb = b.length;
        if (!la) return lb;
        if (!lb) return la;
        var prev = new Array(lb + 1);
        var cur = new Array(lb + 1);
        for (var j = 0; j <= lb; j++) prev[j] = j;
        for (var i = 1; i <= la; i++) {
            cur[0] = i;
            var ca = a.charCodeAt(i - 1);
            for (var k = 1; k <= lb; k++) {
                var cost = ca === b.charCodeAt(k - 1) ? 0 : 1;
                var min = prev[k] + 1;
                if (cur[k - 1] + 1 < min) min = cur[k - 1] + 1;
                if (prev[k - 1] + cost < min) min = prev[k - 1] + cost;
                cur[k] = min;
            }
            var swap = prev; prev = cur; cur = swap;
        }
        return prev[lb];
    }

    function textSimilarity(a, b) {
        if (!a || !b) return 0;
        if (a === b) return 1;
        var max = Math.max(a.length, b.length);
        return max ? 1 - editDistance(a, b) / max : 0;
    }

    function titleSimilarity(a, b) {
        if (!a || !b) return 0;
        if (a === b) return 1;
        var at = tokens(a), bt = tokens(b);
        if (containsSequence(bt, at)) {
            /* A one-word title inside a longer name is weak evidence ("Time"
             * against "The Time of My Life"). scoreGroupForSong below keeps it
             * only when the leftover words are decorations or the artist. */
            return at.length === 1 && bt.length > 1 ? 0.8 : 0.97;
        }
        if (containsSequence(at, bt)) {
            return bt.length === 1 && at.length > 1 ? 0.8 : 0.94;
        }
        var edit = textSimilarity(a, b);
        var compact = textSimilarity(a.replace(/ /g, ''), b.replace(/ /g, ''));
        var best = Math.max(edit, compact);
        if (at.length && bt.length) {
            var seen = Object.create(null);
            var common = 0;
            at.forEach(function (t) {
                if (seen[t]) return;
                seen[t] = true;
                if (bt.indexOf(t) >= 0) common++;
            });
            var union = Object.create(null);
            at.forEach(function (t) { union[t] = true; });
            bt.forEach(function (t) { union[t] = true; });
            var coverage = common / at.length;
            var jaccard = common / Object.keys(union).length;
            best = Math.max(best, 0.55 * coverage + 0.25 * jaccard + 0.20 * edit);
        }
        return best;
    }

    function addGroupName(group, name) {
        var value = String(name || '').trim();
        if (value && group.names.indexOf(value) < 0) group.names.push(value);
    }

    function prepareGroup(group) {
        var seen = Object.create(null);
        var artists = Object.create(null);
        group.names.forEach(function (name) {
            nameVariants(name).forEach(function (variant) {
                if (!seen[variant]) { seen[variant] = true; group.titleVariants.push(variant); }
            });
            var artist = artistFromName(name);
            var folded = foldBackingText(artist);
            if (folded && !artists[folded]) {
                artists[folded] = true;
                group.artistNames.push(folded);
            }
        });
        group.foldedNames = group.names.map(foldBackingText).filter(Boolean);
    }

    function findAudioForJson(entry, dir, audioItems) {
        var sameDir = audioItems.filter(function (item) {
            return !item.used && pathDir(relativePath(item.file)) === dir;
        });
        if (!sameDir.length) return null;

        var audioName = entry.raw && typeof entry.raw.audio === 'string' ? pathBase(entry.raw.audio) : '';
        if (audioName) {
            var exact = sameDir.filter(function (item) {
                return pathBase(item.file.name).toLowerCase() === audioName.toLowerCase();
            })[0];
            if (exact) return exact;

            var target = foldBackingText(stripTrackSuffix(audioName));
            var byName = sameDir.filter(function (item) {
                return foldBackingText(stripTrackSuffix(item.file.name)) === target;
            })[0];
            if (byName) return byName;
        }

        var jsonStem = foldBackingText(stripTrackSuffix(entry.file.name));
        var byStem = sameDir.filter(function (item) {
            return foldBackingText(stripTrackSuffix(item.file.name)) === jsonStem;
        })[0];
        if (byStem) return byStem;
        if (sameDir.length === 1) return sameDir[0];
        return null;
    }

    function buildBackingGroups(files, entries) {
        var audioItems = [];
        files.forEach(function (file) {
            if (isAudio(file)) audioItems.push({ file: file, used: false });
        });

        var groups = [];
        entries.forEach(function (entry) {
            var jsonPath = relativePath(entry.file);
            var dir = pathDir(jsonPath);
            var group = {
                dir: dir,
                meta: entry.meta,
                audio: null,
                audioName: '',
                audioType: '',
                label: '',
                names: [],
                titleVariants: [],
                artistNames: []
            };

            /* The directory title, the sidecar's own title and (best of all)
             * the metadata title are all hints for the same song. */
            addGroupName(group, pathBase(dir));
            addGroupName(group, stripTrackSuffix(entry.file.name));
            if (entry.raw && typeof entry.raw.title === 'string') addGroupName(group, entry.raw.title);

            var paired = findAudioForJson(entry, dir, audioItems);
            if (paired) {
                paired.used = true;
                group.audio = paired.file;
                group.audioName = pathBase(paired.file.name);
                group.audioType = paired.file.type || '';
                addGroupName(group, stripTrackSuffix(paired.file.name));
            }

            group.label = group.audioName ||
                (entry.raw && typeof entry.raw.title === 'string' ? entry.raw.title : '') ||
                pathBase(dir) || entry.file.name;
            groups.push(group);
        });

        /* Audio with no sidecar still carries its own title in the filename or
         * folder name, so it is a valid audio-only track. */
        audioItems.forEach(function (item) {
            if (item.used) return;
            var audioPath = relativePath(item.file);
            var dir = pathDir(audioPath);
            var group = {
                dir: dir,
                meta: null,
                audio: item.file,
                audioName: pathBase(item.file.name),
                audioType: item.file.type || '',
                label: pathBase(item.file.name),
                names: [],
                titleVariants: [],
                artistNames: []
            };
            addGroupName(group, pathBase(dir));
            addGroupName(group, stripTrackSuffix(item.file.name));
            groups.push(group);
        });

        groups.forEach(prepareGroup);
        return groups;
    }

    function readFolderJson(files) {
        var entries = [];
        var errors = [];
        var jsonFiles = files.filter(isJson);
        var chain = Promise.resolve();
        jsonFiles.forEach(function (file) {
            chain = chain.then(function () {
                return readJson(file).then(function (text) {
                    var raw;
                    try { raw = JSON.parse(text); }
                    catch (e) {
                        errors.push({ name: file.name, reason: 'not valid JSON' });
                        return;
                    }
                    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                        errors.push({ name: file.name, reason: 'not a metadata object' });
                        return;
                    }
                    var normalised = SB.normalizeTrackMetadata(raw);
                    if (!normalised) return; /* unrelated JSON, or no duration */
                    entries.push({ file: file, raw: raw, meta: normalised });
                }, function (err) {
                    errors.push({ name: file.name, reason: err.message });
                });
            });
        });
        return chain.then(function () {
            return { entries: entries, errors: errors };
        });
    }

    var TITLE_MIN = 0.75;
    var MATCH_MIN = 0.82;

    /* Words that can follow a title without changing which song it is. Used
     * only to check the leftover tokens when a one-word title sits inside a
     * longer candidate name, so "Creep" may match "Radiohead Creep Official
     * Video" but "Love" does not match "The Beatles - Love Story". */
    var TRACK_DECORATORS = {
        video: 1, music: 1, audio: 1, official: 1, live: 1, version: 1,
        remix: 1, remixed: 1, cover: 1, lyric: 1, lyrics: 1, mv: 1,
        hd: 1, hq: 1, '4k': 1, '8k': 1, edit: 1, radio: 1, session: 1,
        sessions: 1, unplugged: 1, acoustic: 1
    };

    function hasOnlyDecorations(remaining) {
        for (var i = 0; i < remaining.length; i++) {
            if (TRACK_NOISE[remaining[i]] !== 1 && TRACK_DECORATORS[remaining[i]] !== 1) return false;
        }
        return true;
    }

    function shortTitleResidualScore(songTitle, songArtist, group) {
        var titleTokens = tokens(songTitle);
        var artistTokens = tokens(songArtist);
        var best = 0;
        group.foldedNames.forEach(function (name) {
            var nameTokens = tokens(name);
            if (!containsSequence(nameTokens, titleTokens)) return;
            var remaining = nameTokens.filter(function (token) {
                return titleTokens.indexOf(token) < 0 && artistTokens.indexOf(token) < 0;
            });
            best = Math.max(best, hasOnlyDecorations(remaining) ? 0.82 : 0.6);
        });
        return best;
    }

    function scoreGroupForSong(song, group) {
        var songTitle = foldBackingText(song.title || '');
        var titleScore = 0;
        group.titleVariants.forEach(function (candidate) {
            var score = titleSimilarity(songTitle, candidate);
            if (score > titleScore) titleScore = score;
        });

        var songArtist = foldBackingText(song.artist || '');
        var artistScore = 0;
        /* Never let a generic one-token artist ("the", "and") turn a weak
         * title overlap into a match, but do allow real one-word names
         * ("Radiohead", "U2") to break a tie. */
        var artistUsable = songArtist.length >= 2 &&
            ['the', 'and', 'a', 'an', 'of'].indexOf(songArtist) < 0;
        if (artistUsable) {
            group.artistNames.forEach(function (candidate) {
                var score;
                if (candidate === songArtist) score = 1;
                else if (containsSequence(tokens(candidate), tokens(songArtist))) score = 0.98;
                else score = textSimilarity(candidate, songArtist);
                if (score > artistScore) artistScore = score;
            });
            var artistTokens = tokens(songArtist);
            group.foldedNames.forEach(function (name) {
                if (containsSequence(tokens(name), artistTokens) && artistScore < 0.97) {
                    artistScore = 0.97;
                }
            });
        }

        /* A one-word title is a weak containment match. Keep it only when the
         * rest of the name is decoration (or the artist), never when another
         * meaningful title word remains. */
        if (titleScore === 0.8) {
            titleScore = shortTitleResidualScore(songTitle, songArtist, group);
        }

        return {
            titleScore: titleScore,
            artistScore: artistScore,
            score: titleScore + 0.18 * artistScore
        };
    }

    /* Match the files in a chosen folder to a list of songs without writing
     * anything. Exposed separately so the matching can be tested and previewed.
     * Returns { matches, unmatchedSongs, unusedGroups, jsonErrors }. */
    SB.matchBackingFolder = function (files, songs) {
        var list = Array.prototype.slice.call(files || []);
        var targets = songs || SB.activeSongs();
        return readFolderJson(list).then(function (parsed) {
            var groups = buildBackingGroups(list, parsed.entries);
            var pairs = [];

            targets.forEach(function (song, songIndex) {
                groups.forEach(function (group, groupIndex) {
                    var result = scoreGroupForSong(song, group);
                    if (result.titleScore < TITLE_MIN || result.score < MATCH_MIN) return;
                    pairs.push({
                        song: song,
                        group: group,
                        score: result.score,
                        titleScore: result.titleScore,
                        artistScore: result.artistScore,
                        songIndex: songIndex,
                        groupIndex: groupIndex
                    });
                });
            });

            /* Highest-confidence pair wins first, then each song and each
             * group is removed from the pool. That keeps a folder with one
             * file from populating two similar songs. */
            pairs.sort(function (a, b) {
                if (b.score !== a.score) return b.score - a.score;
                return a.songIndex - b.songIndex || a.groupIndex - b.groupIndex;
            });

            var songTaken = Object.create(null);
            var groupTaken = Object.create(null);
            var matches = [];
            pairs.forEach(function (pair) {
                if (songTaken[pair.songIndex] || groupTaken[pair.groupIndex]) return;
                songTaken[pair.songIndex] = true;
                groupTaken[pair.groupIndex] = true;
                matches.push(pair);
            });
            matches.sort(function (a, b) { return a.songIndex - b.songIndex; });

            return {
                matches: matches,
                unmatchedSongs: targets.filter(function (_, index) { return !songTaken[index]; }),
                unusedGroups: groups.filter(function (_, index) { return !groupTaken[index]; }),
                jsonErrors: parsed.errors
            };
        });
    };

    /* Persist an already-matched set. Kept separate from the picker so the
     * write path has no confirm/alert side effects. options.onProgress(done,
     * total) is optional and fires after each blob is stored. */
    SB.saveBackingMatches = function (matches, bookId, options) {
        var id = bookId || (SB.state.active && SB.state.active.id);
        if (!id) return Promise.reject(new Error('Open a songbook first'));
        var opts = options || {};
        var list = (matches || []).filter(function (match) {
            return match && match.song && match.group &&
                (match.group.audio || match.group.meta);
        });
        var total = list.length;
        var done = 0;
        if (opts.onProgress) opts.onProgress(done, total);

        var chain = Promise.resolve();
        list.forEach(function (match) {
            var group = match.group;
            var record = {
                key: trackKey(id, match.song.id),
                sb: id,
                song: match.song.id,
                meta: group.meta || null,
                audio: group.audio || null,
                audioName: group.audio ? (group.audioName || pathBase(group.audio.name)) : '',
                audioType: group.audio ? (group.audioType || group.audio.type || '') : '',
                updatedAt: Date.now()
            };
            chain = chain.then(function () {
                return SB.idbTrackPut(record).then(function () {
                    done += 1;
                    if (opts.onProgress) opts.onProgress(done, total);
                });
            });
        });

        return chain.then(function () {
            var current = SB.state.currentSong;
            if (current && SB.state.active && SB.state.active.id === id) {
                for (var i = 0; i < list.length; i++) {
                    if (list[i].song.id === current.id) {
                        if (SB.loadBackingForSong) SB.loadBackingForSong(current);
                        break;
                    }
                }
            }
            return list.length;
        });
    };

    function titleList(items, limit) {
        var names = items.map(function (item) {
            return item.title || item.name || '';
        }).filter(Boolean);
        var shown = names.slice(0, limit);
        if (names.length > shown.length) shown.push('…');
        return shown.join(', ');
    }

    function matchPrompt(result, book) {
        var lines = [
            'Load ' + result.matches.length + ' backing track' +
                (result.matches.length === 1 ? '' : 's') +
                ' into “' + book.name + '”?',
            ''
        ];
        result.matches.slice(0, 10).forEach(function (match) {
            lines.push('• ' + match.song.title + ' — ' + match.group.label);
        });
        if (result.matches.length > 10) {
            lines.push('…and ' + (result.matches.length - 10) + ' more');
        }
        if (result.unmatchedSongs.length) {
            lines.push('');
            lines.push('No match for ' + result.unmatchedSongs.length + ' song' +
                (result.unmatchedSongs.length === 1 ? '' : 's') + ': ' +
                titleList(result.unmatchedSongs, 8));
        }
        if (result.jsonErrors.length) {
            lines.push('');
            lines.push('Ignored ' + result.jsonErrors.length + ' metadata file' +
                (result.jsonErrors.length === 1 ? '' : 's') + ': ' +
                titleList(result.jsonErrors, 4));
        }
        lines.push('');
        lines.push('Existing backing tracks for these songs will be replaced.');
        return lines.join('\n');
    }

    var busyEls = null;

    function busyParts() {
        if (busyEls) return busyEls;
        var overlay = SB.$('busyOverlay');
        if (!overlay) return null;
        busyEls = {
            overlay: overlay,
            title: SB.$('busyTitle'),
            message: SB.$('busyMessage'),
            progress: SB.$('busyProgress'),
            bar: SB.$('busyBar'),
            count: SB.$('busyCount')
        };
        return busyEls;
    }

    /* A folder import reads every sidecar and then writes one IndexedDB record
     * per song. On a large book that is long enough for the page to look hung,
     * so the whole operation is wrapped in a blocking panel with a spinner and
     * a determinate save counter. Nothing else in the app can be clicked until
     * it closes, and bindBackingLibrary adds a beforeunload guard. */
    SB.showBusy = function (title, message) {
        var els = busyParts();
        if (!els) return;
        if (els.title) els.title.textContent = title || 'Working…';
        if (els.message) els.message.textContent = message || '';
        if (els.progress) els.progress.hidden = true;
        if (els.bar) els.bar.style.width = '0%';
        if (els.count) els.count.textContent = '';
        els.overlay.hidden = false;
        document.body.classList.add('busy-open');
    };

    SB.setBusyProgress = function (done, total, label) {
        var els = busyParts();
        if (!els) return;
        if (els.progress) els.progress.hidden = false;
        var pct = total ? Math.round(done / total * 100) : 0;
        if (els.bar) els.bar.style.width = Math.max(0, Math.min(100, pct)) + '%';
        if (els.count) {
            els.count.textContent = label ||
                ('Track ' + done + ' of ' + total);
        }
    };

    SB.hideBusy = function () {
        var els = busyParts();
        if (!els) return;
        els.overlay.hidden = true;
        document.body.classList.remove('busy-open');
    };

    SB.isBusy = function () {
        var els = busyParts();
        return !!(els && !els.overlay.hidden);
    };

    SB.attachBackingFolderFiles = function (files) {
        var book = SB.state.active;
        if (!book) return Promise.reject(new Error('Open a songbook first'));
        var list = Array.prototype.slice.call(files || []);
        if (!list.length) return Promise.resolve(null);

        if (SB.setAuthorStatus) {
            SB.setAuthorStatus('Matching backing tracks in “' + book.name + '”…', false, true);
        }
        SB.showBusy(
            'Reading backing files…',
            'Matching audio and Backline metadata to “' + book.name +
            '”. Keep this tab open — this can take a minute for a large folder.');

        return SB.matchBackingFolder(list, book.songs).then(function (result) {
            if (!result.matches.length) {
                SB.hideBusy();
                var none = 'No backing tracks matched the songs in “' + book.name + '”.';
                if (result.unmatchedSongs.length) {
                    none += ' ' + result.unmatchedSongs.length + ' song' +
                        (result.unmatchedSongs.length === 1 ? '' : 's') + ' had no match.';
                }
                if (result.jsonErrors.length) {
                    none += ' ' + result.jsonErrors.length + ' metadata file' +
                        (result.jsonErrors.length === 1 ? '' : 's') + ' could not be read.';
                }
                if (SB.setAuthorStatus) SB.setAuthorStatus(none, true);
                return result;
            }

            /* The native confirm sits above the page, so drop the panel first;
             * matching is finished and nothing is being written yet. */
            SB.hideBusy();
            if (!window.confirm(matchPrompt(result, book))) {
                result.cancelled = true;
                if (SB.setAuthorStatus) SB.setAuthorStatus('Backing folder cancelled.', false, true);
                return result;
            }

            var total = result.matches.length;
            SB.showBusy(
                'Loading backing tracks…',
                'Saving ' + total + ' track' + (total === 1 ? '' : 's') +
                ' into this browser. Keep this tab open.');
            SB.setBusyProgress(0, total, 'Starting…');
            if (SB.setAuthorStatus) SB.setAuthorStatus('Loading backing tracks…', false, true);

            return SB.saveBackingMatches(result.matches, book.id, {
                onProgress: function (done, all) {
                    SB.setBusyProgress(done, all,
                        done >= all ? 'Finishing…' : 'Track ' + done + ' of ' + all);
                }
            }).then(function (saved) {
                SB.hideBusy();
                result.saved = saved;
                var summary = 'Loaded ' + saved + ' backing track' +
                    (saved === 1 ? '' : 's') + ' into “' + book.name + '”';
                if (result.unmatchedSongs.length) {
                    summary += ' · ' + result.unmatchedSongs.length + ' without a match';
                }
                if (result.jsonErrors.length) {
                    summary += ' · ' + result.jsonErrors.length + ' metadata file' +
                        (result.jsonErrors.length === 1 ? '' : 's') + ' ignored';
                }
                if (SB.setAuthorStatus) SB.setAuthorStatus(summary + '.');
                return result;
            }, function (err) {
                SB.hideBusy();
                throw err;
            });
        }, function (err) {
            SB.hideBusy();
            throw err;
        });
    };

    var libraryBound = false;

    SB.syncBackingFolderButton = function () {
        var button = SB.$('backingFolderBtn');
        if (button) button.hidden = !SB.state.active;
    };

    SB.bindBackingLibrary = function () {
        if (libraryBound) return;
        var button = SB.$('backingFolderBtn');
        var input = SB.$('backingFolder');
        if (!button || !input) return;
        libraryBound = true;

        button.addEventListener('click', function () { input.click(); });
        input.addEventListener('change', function () {
            var files = Array.prototype.slice.call(input.files || []);
            input.value = '';
            if (!files.length) return;
            SB.attachBackingFolderFiles(files).catch(function (err) {
                SB.hideBusy();
                if (SB.setAuthorStatus) {
                    SB.setAuthorStatus('Could not load the backing folder: ' + err.message, true);
                }
            });
        });

        /* A half-written import leaves songs with new metadata but no audio,
         * so closing or reloading mid-save gets the browser's leave prompt. */
        window.addEventListener('beforeunload', function (event) {
            if (!SB.isBusy()) return;
            event.preventDefault();
            event.returnValue = '';
        });
    };

    SB.attachBackingFiles = function (files) {
        var keyIds = ids();
        if (!keyIds) return Promise.reject(new Error('Open a song first'));
        var list = Array.prototype.slice.call(files || []);
        if (!list.length) return Promise.reject(new Error('Choose files first'));

        var jsonFile = null;
        var audioFile = null;
        for (var i = 0; i < list.length; i++) {
            if (!jsonFile && isJson(list[i])) jsonFile = list[i];
            else if (!audioFile && isAudio(list[i])) audioFile = list[i];
        }
        if (!jsonFile && !audioFile) {
            return Promise.reject(new Error('Choose an audio file, a metadata JSON, or both'));
        }

        var next = {
            key: trackKey(keyIds.sbId, keyIds.songId),
            sb: keyIds.sbId,
            song: keyIds.songId,
            meta: track && track.meta ? track.meta : null,
            audio: track && track.audio ? track.audio : null,
            audioName: track && track.audioName ? track.audioName : '',
            audioType: track && track.audioType ? track.audioType : '',
            updatedAt: Date.now()
        };

        var read = jsonFile
            ? readJson(jsonFile).then(function (text) {
                var parsed;
                try { parsed = JSON.parse(text); }
                catch (e) { throw new Error(jsonFile.name + ' is not valid JSON'); }
                var normalised = SB.normalizeTrackMetadata(parsed);
                if (!normalised) throw new Error(jsonFile.name + ' has no usable duration');
                next.meta = normalised;
            })
            : Promise.resolve();

        return read.then(function () {
            if (audioFile) {
                next.audio = audioFile;
                next.audioName = audioFile.name;
                next.audioType = audioFile.type || '';
            }
            return SB.idbTrackPut(next);
        }).then(function () {
            applyRecord(next);
            return next;
        }).catch(function (err) {
            lastError = err.message;
            updateUi();
            throw err;
        });
    };

    SB.removeBackingTrack = function () {
        var keyIds = ids();
        if (!keyIds) return Promise.resolve();
        loadToken++;
        var key = trackKey(keyIds.sbId, keyIds.songId);
        return SB.idbTrackDelete(key).then(function () {
            resetAudio();
            audio = null;
            track = null;
            meta = null;
            lastError = '';
            updateUi();
        });
    };

    function togglePlay() {
        // In the animated view there is no page scroll, but the track should
        // still be playable.
        if (SB.state.chordMode === 'animate' && !SB.state.scrollState.playing) {
            if (SB.backingPlaying()) SB.pauseBacking();
            else SB.startBackingPlayback();
            updateUi();
            return;
        }
        SB.toggleAutoScroll();
    }

    SB.bindBacking = function () {
        if (bound) return;
        var block = SB.$('backingBlock');
        var load = SB.$('backingLoad');
        var input = SB.$('backingFile');
        if (!block || !load || !input) return;
        bound = true;

        audio = SB.$('backingAudio');

        load.addEventListener('click', function () { input.click(); });
        input.addEventListener('change', function () {
            var files = input.files;
            if (files && files.length) {
                SB.attachBackingFiles(files).catch(function () { /* status is set */ });
            }
            input.value = '';
        });

        var remove = SB.$('backingRemove');
        if (remove) {
            remove.addEventListener('click', function () {
                SB.removeBackingTrack().catch(function (err) {
                    lastError = err.message;
                    updateUi();
                });
            });
        }

        var play = SB.$('backingPlay');
        if (play) play.addEventListener('click', togglePlay);

        var seek = SB.$('backingSeek');
        if (seek) {
            seek.addEventListener('input', function () {
                if (!audio) return;
                var duration = isFinite(audio.duration) ? audio.duration : (meta ? meta.duration : 0);
                if (duration > 0) audio.currentTime = (Number(seek.value) / 1000) * duration;
                updateTime();
            });
        }

        var volume = SB.$('backingVolume');
        if (volume) {
            volume.addEventListener('input', function () {
                if (audio) audio.volume = Number(volume.value) / 100;
            });
        }

        if (audio) {
            audio.addEventListener('play', updateUi);
            audio.addEventListener('pause', function () {
                updateUi();
                if (SB.state.scrollState.playing && SB.pauseAutoScroll) SB.pauseAutoScroll();
            });
            audio.addEventListener('timeupdate', updateTime);
            audio.addEventListener('loadedmetadata', function () {
                // Without metadata, use the audio's own length so the scroll can
                // still follow the recording. This is runtime-only and is not
                // written back over a real metadata file.
                if (!meta && audio && isFinite(audio.duration) && audio.duration > 0) {
                    meta = {
                        duration: audio.duration,
                        vocalStart: 0,
                        vocalEnd: audio.duration,
                        runtime: true
                    };
                }
                updateUi();
            });
            audio.addEventListener('ended', function () {
                updateUi();
                if (SB.finishAutoScroll) SB.finishAutoScroll();
            });
            audio.addEventListener('error', function () {
                if (!audio.getAttribute('src')) return;
                lastError = 'This audio file could not be played.';
                updateUi();
            });
        }

        ['dragenter', 'dragover'].forEach(function (type) {
            block.addEventListener(type, function (event) {
                event.preventDefault();
                block.classList.add('dragover');
            });
        });
        ['dragleave', 'drop'].forEach(function (type) {
            block.addEventListener(type, function (event) {
                event.preventDefault();
                block.classList.remove('dragover');
            });
        });
        block.addEventListener('drop', function (event) {
            var files = event.dataTransfer && event.dataTransfer.files;
            if (files && files.length) {
                SB.attachBackingFiles(files).catch(function () { /* status is set */ });
            }
        });
    };

})(window.SB = window.SB || {});
