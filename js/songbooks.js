/* Songbook — songbooks
 * songbook normalisation, indexing and the active songbook
 *
 * Part of the window.SB namespace. Loaded as a classic script in the
 * order set by index.html; see js/core.js for the shared state.
 */
(function (SB) {
    'use strict';

    /* ---------------- songbook store ---------------- */

    /* `table[key]` on an object literal also finds Object.prototype members,
     * so an imported kind or metre of 'constructor', 'toString' or
     * '__proto__' passes a bare truthiness check it should fail — and then
     * yields a function where a string or a beat count is expected. Every
     * lookup keyed by untrusted data goes through this instead. The tables
     * stay plain literals so tests/strum.py can keep reading them as the
     * mirror of chordpro.py's constants. */
    function lookup(table, key) {
        return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
    }


    SB.activeSongs = function () { return SB.state.active ? SB.state.active.songs : []; }
    SB.allSongbooks = function () { return SB.state.bundled.concat(SB.state.imported); }

    /* Tempo bounds and metres, mirroring chordpro.py (BPM_MIN/BPM_MAX,
     * TIME_SIGNATURES). bpm is the felt pulse: quarter-note in simple metres,
     * dotted-quarter in 6/8. Keep the two lists in step. */
    var BPM_MIN = 20, BPM_MAX = 300;
    var TIME_SIGNATURES = ['4/4', '3/4', '6/8', '2/4'];

    /* Felt beats per bar per metre, mirroring chordpro.BEATS_PER_BAR. A grid
     * bar must sum to this many beats; 6/8 is two dotted-quarter pulses, not
     * six eighths, matching how bpm and the strum library count 6/8. */
    var BEATS_PER_BAR = { '4/4': 4, '3/4': 3, '6/8': 2, '2/4': 2 };

    /* Exposed so the ChordPro parser can reuse this one copy of the metre
     * rules instead of carrying a third mirror. `beatsPerBar` returns null
     * (not the metronome's 4/4 fallback) for an unknown metre, because a grid
     * bar cannot be expanded without a real metre. */
    SB.BPM_MIN = BPM_MIN;
    SB.BPM_MAX = BPM_MAX;
    SB.TIME_SIGNATURES = TIME_SIGNATURES;
    SB.beatsPerBar = function (time) { return lookup(BEATS_PER_BAR, time) || null; };

    /* Imported songbooks are untrusted JSON, so an out-of-range or non-numeric
     * tempo is dropped to null rather than clamped: clamping "0" to 20 would
     * invent a tempo the song never had and silently drive the metronome at a
     * fabricated speed. null means "unknown", which every consumer can handle. */
    function normalizeBpm(value) {
        if (typeof value !== 'number' || !isFinite(value)) return null;
        var bpm = Math.round(value);
        return (bpm >= BPM_MIN && bpm <= BPM_MAX) ? bpm : null;
    }

    function normalizeTime(value) {
        return TIME_SIGNATURES.indexOf(value) >= 0 ? value : null;
    }

    /* A strum is kept as a bare id string here; js/strum.js owns the pattern
     * library and resolves the id against it (and against the song's metre) at
     * open time. Keeping it a string rather than resolving here avoids a
     * load-order dependency on strum.js. Per-section patterns would be a
     * separate field; this one is the song's single documented default. */
    function normalizeStrum(value) {
        return (typeof value === 'string' && value) ? value : null;
    }

    /* Tags are free-form labels ("Christmas", "Birthday") used by the list
     * filters. They are presentation metadata, so an invalid entry is dropped
     * rather than made fatal; duplicates collapse case-insensitively while the
     * first spelling wins. An empty array is omitted by normalizeSong so
     * tag-less books do not grow a dead field. */
    function normalizeTags(value) {
        if (!Array.isArray(value)) return [];
        var out = [];
        var seen = Object.create(null);
        value.forEach(function (raw) {
            if (typeof raw !== 'string') return;
            var tag = raw.trim().replace(/\s+/g, ' ');
            if (!tag) return;
            var key = tag.toLowerCase();
            if (seen[key]) return;
            seen[key] = true;
            out.push(tag);
        });
        return out;
    }

    /* The grid is a bar/beat chart parallel to the sheet (see chordpro.py).
     * This is the untrusted-import boundary, so the whole grid is dropped to
     * null the moment anything is off — bars that do not sum to the metre, a
     * missing `time`, an empty chord — rather than letting a half-valid grid
     * reach the renderer. A build-time grid is already fully validated; this
     * only has to defend against hand-edited or hostile imported JSON. `time`
     * is the already-normalised metre (null if the song's metre was invalid).
     * Returns a clean grid array, or null to omit the field entirely. A dropped
     * grid is warned about: otherwise a hand-edited import just finds the Grid
     * button disabled with no explanation. */
    function normalizeGrid(value, time, songId) {
        function drop(reason) {
            var where = (songId == null || songId === '') ? '' : ' for song "' + songId + '"';
            console.warn('songbook: grid dropped' + where + ' — ' + reason);
            return null;
        }
        if (value === undefined || value === null) return null;
        if (!Array.isArray(value) || !value.length) return drop('grid must be a non-empty array');
        var beatsPerBar = lookup(BEATS_PER_BAR, time);
        if (!beatsPerBar) return drop('song has no valid time signature'); // a grid is meaningless without a metre
        var blocks = [];
        for (var bi = 0; bi < value.length; bi++) {
            var block = value[bi];
            if (!block || typeof block !== 'object' || !Array.isArray(block.bars) || !block.bars.length) {
                return drop('block ' + bi + ' has no bars');
            }
            var bars = [];
            for (var ri = 0; ri < block.bars.length; ri++) {
                var bar = block.bars[ri];
                if (!bar || typeof bar !== 'object' || !Array.isArray(bar.beats) || !bar.beats.length) {
                    return drop('block ' + bi + ' bar ' + ri + ' has no beats');
                }
                var beats = [];
                var total = 0;
                for (var si = 0; si < bar.beats.length; si++) {
                    var seg = bar.beats[si];
                    if (!seg || typeof seg !== 'object') return drop('bar ' + ri + ' has a malformed beat');
                    var chord = seg.chord;
                    var count = seg.beats;
                    if (typeof chord !== 'string' || !chord) return drop('bar ' + ri + ' has an empty chord');
                    if (typeof count !== 'number' || !isFinite(count) || count < 1 || count !== Math.floor(count)) {
                        return drop('bar ' + ri + ' has an invalid beat count');
                    }
                    total += count;
                    beats.push({ chord: chord, beats: count });
                }
                if (total !== beatsPerBar) {
                    return drop('bar ' + ri + ' has ' + total + ' beats, expected ' + beatsPerBar);
                }
                /* `strums` is one slot string per felt beat (bar-level strum
                 * overrides written into the grid at export). Its length must
                 * match the bar's beat total and every entry must share one
                 * subdivision; anything else drops the whole grid, matching
                 * the strict import-boundary treatment of the rest of the grid.
                 * A null/undefined `strums` is the same as absent, but any
                 * other non-array value is corrupt data and is not ignored. */
                var hasStrums = bar.strums !== undefined && bar.strums !== null;
                if (hasStrums && !Array.isArray(bar.strums)) return drop('bar ' + ri + ' strums is not an array');
                var barStrums = null;
                if (hasStrums) {
                    if (bar.strums.length !== total) {
                        return drop('bar ' + ri + ' has ' + bar.strums.length + ' strum entries, expected ' + total);
                    }
                    var barSubdiv = null;
                    for (var vi = 0; vi < bar.strums.length; vi++) {
                        var entry = bar.strums[vi];
                        if (typeof entry !== 'string' || !entry || !/^[DU-]+$/.test(entry)) {
                            return drop('bar ' + ri + ' has a malformed strum entry');
                        }
                        if (barSubdiv === null) barSubdiv = entry.length;
                        else if (entry.length !== barSubdiv) {
                            return drop('bar ' + ri + ' strum entries use different subdivisions');
                        }
                    }
                    barStrums = bar.strums.slice();
                }
                var barOut = { beats: beats };
                if (barStrums) barOut.strums = barStrums;
                bars.push(barOut);
            }
            blocks.push({
                label: (typeof block.label === 'string') ? block.label : '',
                role: normalizeGridRole(block),
                repeat: !!block.repeat,
                bars: bars
            });
        }
        return blocks;
    }

    /* A missing or invalid role is derived from the block's label via the
     * shared role model (js/sections.js), so every imported grid block carries
     * a valid role. An explicitly present, valid role is kept as authored. */
    function normalizeGridRole(block) {
        var role = block.role;
        if (typeof role === 'string' && SB.isSectionRole(role)) return role;
        var label = typeof block.label === 'string' ? block.label : '';
        return SB.sectionRole(label);
    }

    /* `sectionStrums` maps a canonical section role to a pattern id. Only
     * real roles are kept, and only with a non-empty id; the id's metre is
     * checked against the song at pattern-resolution time (in js/strum.js),
     * so here we keep the shape clean without the pattern library (which loads
     * after this module). */
    function normalizeSectionStrums(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        var out = {};
        var any = false;
        Object.keys(value).forEach(function (role) {
            if (!SB.isSectionRole(role)) return;
            var id = value[role];
            if (typeof id === 'string' && id) { out[role] = id; any = true; }
        });
        return any ? out : null;
    }

    /* `strumPatterns` are per-song custom pattern definitions (the plan's
     * customPatterns carried into the songbook). Each entry is validated with
     * the same invariant the library is built on: a real id that does not
     * shadow a built-in (that check happens at build time, since the library
     * lives in js/strum.js), a real metre, a whole-number subdivision, and a
     * slot string whose length is exactly subdivision * felt-beats-per-bar.
     * Duplicate ids collapse to the first valid definition. */
    function normalizeStrumPatterns(value) {
        if (!Array.isArray(value)) return null;
        /* Built-ins are immutable. The build also rejects a custom id that
         * shadows one; at import time strum.js may not have run yet (it loads
         * after this module), so filter only when its library is available. */
        var builtIn = {};
        if (typeof SB.strumPatterns === 'function') {
            SB.strumPatterns().forEach(function (p) { builtIn[p.id] = true; });
        }
        var out = [];
        var seen = {};
        value.forEach(function (p) {
            if (!p || typeof p !== 'object') return;
            var id = p.id, name = p.name, time = p.time, subdiv = p.subdiv, slots = p.slots;
            if (typeof id !== 'string' || !id) return;
            if (lookup(seen, id) || lookup(builtIn, id)) return;
            if (typeof name !== 'string' || !name.trim()) return;
            if (TIME_SIGNATURES.indexOf(time) < 0) return;
            if (typeof subdiv !== 'number' || !isFinite(subdiv) || subdiv < 1 || subdiv !== Math.floor(subdiv)) return;
            if (typeof slots !== 'string' || !slots || !/^[DU-]+$/.test(slots)) return;
            var expected = lookup(BEATS_PER_BAR, time) * subdiv;
            if (slots.length !== expected) return;
            seen[id] = true;
            out.push({ id: id, name: name.trim(), time: time, subdiv: subdiv, slots: slots });
        });
        return out.length ? out : null;
    }

    /* The sheet is the only imported field with a nested shape. A missing or
     * wrong-typed value used to reach the renderers and throw (or draw
     * garbage), so coerce it here: keep lines of valid [kind, text] segments
     * and drop anything else. An empty line is meaningful — a blank line in
     * the sheet — so it is preserved. */
    var SHEET_KINDS = { c: 1, x: 1, m: 1, b: 1, i: 1, y: 1, p: 1 };

    function normalizeSegment(seg) {
        if (!Array.isArray(seg) || seg.length < 2) return null;
        var kind = seg[0];
        if (typeof kind !== 'string' || !lookup(SHEET_KINDS, kind)) return null;
        var val = seg[1];
        if (val == null) return null;
        return [kind, String(val)];
    }

    function normalizeSheet(value) {
        if (!Array.isArray(value)) return [];
        return value.map(function (line) {
            if (!Array.isArray(line)) return null;
            return line.map(normalizeSegment).filter(Boolean);
        }).filter(function (line) { return line !== null; });
    }

    function normalizeSong(s, index) {
        if (!s || typeof s !== 'object') throw new Error('bad song entry');
        var time = normalizeTime(s.time);
        var grid = normalizeGrid(s.grid, time, s.id);
        var rawId = s.id;
        var id = (typeof rawId === 'string' || typeof rawId === 'number')
            ? String(rawId).trim() : '';
        if (!id) id = 'song-' + (index + 1);
        var song = {
            id: id,
            n: (typeof s.n === 'number' && isFinite(s.n)) ? s.n : (index + 1),
            title: String(s.title || 'Untitled'),
            artist: String(s.artist || ''),
            level: (s.level === 'Easy' || s.level === 'Medium' || s.level === 'Hard') ? s.level : 'Medium',
            new: !!s.new,
            key: s.key ? String(s.key) : '',
            sheetKey: s.sheetKey ? String(s.sheetKey) : '',
            capo: (typeof s.capo === 'number' && isFinite(s.capo)) ? s.capo : null,
            dur: (typeof s.dur === 'number' && isFinite(s.dur) && s.dur > 0) ? s.dur : 4,
            bpm: normalizeBpm(s.bpm),
            time: time,
            strum: normalizeStrum(s.strum),
            chords: Array.isArray(s.chords) ? s.chords.filter(function (c) {
                return typeof c === 'string' || typeof c === 'number';
            }).map(String) : [],
            sheet: normalizeSheet(s.sheet)
        };
        /* Tags are optional, so an empty list is omitted like the fields
         * below and the list filters can key straight off `song.tags`. */
        var tags = normalizeTags(s.tags);
        if (tags.length) song.tags = tags;
        /* Kept absent when there is nothing to carry, so downstream code can
         * test for the field's presence instead of special-casing null. */
        var sectionStrums = normalizeSectionStrums(s.sectionStrums);
        if (sectionStrums) song.sectionStrums = sectionStrums;
        var strumPatterns = normalizeStrumPatterns(s.strumPatterns);
        if (strumPatterns) song.strumPatterns = strumPatterns;
        if (grid) song.grid = grid;
        /* Authoring source, kept only when present so JSON-only songs do not
         * grow an empty field. It is data for the source editor, not content
         * the renderer reads; `sheet`/`grid` remain the rendered truth. */
        var chordpro = typeof s.chordpro === 'string' ? s.chordpro.trim() : '';
        if (chordpro) song.chordpro = chordpro;
        return song;
    }

    SB.normalizeSongbook = function (raw) {
        if (Array.isArray(raw)) raw = { songs: raw };
        if (!raw || typeof raw !== 'object' || !Array.isArray(raw.songs)) {
            throw new Error('not a songbook (missing "songs" array)');
        }
        var id = String(raw.id || '').trim();
        var name = String(raw.name || raw.title || '').trim();
        if (!id || !name) throw new Error('songbook needs an "id" and a "name"');
        if (!/^[a-z0-9][a-z0-9-]*$/i.test(id)) throw new Error('songbook "id" must be letters, numbers and dashes');
        return {
            id: id,
            name: name,
            description: String(raw.description || ''),
            instrument: (raw.instrument === 'guitar' || raw.instrument === 'ukulele') ? raw.instrument : 'ukulele',
            logo: String(raw.logo || ''),
            logoDark: String(raw.logoDark || ''),
            songs: raw.songs.map(normalizeSong)
        };
    }

    /* A user-created book is an ordinary imported book, so it uses the same
     * store, picker and removal path as a JSON import. The id is slugged from
     * the name and made unique against bundled books too: reusing a bundled
     * id would shadow shipped content and vanish on the next deploy. */
    function songbookSlug(name) {
        var s = String(name == null ? '' : name).normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\u0142/g, 'l')
            .toLowerCase();
        s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        return s.slice(0, 48) || 'songbook';
    }

    function uniqueSongbookId(base) {
        var taken = {};
        SB.allSongbooks().forEach(function (b) { taken[b.id] = true; });
        if (!taken[base]) return base;
        var n = 2;
        while (taken[base + '-' + n]) n += 1;
        return base + '-' + n;
    }

    function copyBook(book) {
        var next = {};
        Object.keys(book).forEach(function (key) { next[key] = book[key]; });
        return next;
    }

    /* Renumber a copy of the array, never the live song objects: a failed
     * idbPut must leave both the book in memory and its stored version on the
     * previous revision. */
    function renumbered(songs) {
        return songs.map(function (song, index) {
            var copy = {};
            Object.keys(song).forEach(function (key) { copy[key] = song[key]; });
            copy.n = index + 1;
            return copy;
        });
    }

    function songIndex(book, songId) {
        for (var i = 0; i < book.songs.length; i++) {
            if (book.songs[i].id === songId) return i;
        }
        return -1;
    }

    /* One storage write for every authoring change. Memory and the picker are
     * updated only after idbPut succeeds, so a rejected write leaves the book
     * exactly as it was. */
    function commitBook(next) {
        return SB.idbPut(next).then(function () {
            var index = -1;
            for (var i = 0; i < SB.state.imported.length; i++) {
                if (SB.state.imported[i].id === next.id) { index = i; break; }
            }
            if (index >= 0) SB.state.imported[index] = next;
            else SB.state.imported.push(next);
            SB.rebuildIndex();
            if (SB.state.active && SB.state.active.id === next.id) {
                SB.setActive(next);
                SB.renderList();
                SB.renderRecent();
            }
            return next;
        });
    }

    SB.createSongbook = function (fields) {
        fields = fields || {};
        var name = String(fields.name == null ? '' : fields.name).trim();
        if (!name) return Promise.reject(new Error('songbook name is required'));
        var raw = {
            id: uniqueSongbookId(songbookSlug(name)),
            name: name,
            description: String(fields.description == null ? '' : fields.description).trim(),
            instrument: fields.instrument === 'guitar' ? 'guitar' : 'ukulele',
            songs: []
        };
        var sb;
        try { sb = SB.normalizeSongbook(raw); }
        catch (err) { return Promise.reject(err); }
        sb.imported = true;
        return commitBook(sb).then(function () {
            SB.setActive(sb);
            SB.renderList();
            SB.renderRecent();
            return sb;
        });
    };

    /* Append already-parsed songs to an imported book. Each song goes through
     * normalizeSongbook (the single validator) before it is stored; ids are
     * de-duplicated within the book and the batch. One idbPut makes the write
     * atomic: a failure leaves both memory and storage on the previous
     * version. Positions are renumbered contiguously, the same invariant
     * remove/move maintain, so `n` always matches book order. */
    SB.addSongsToBook = function (book, songs) {
        if (!book || !book.imported) {
            return Promise.reject(new Error('only imported songbooks can be edited'));
        }
        var incoming = (songs || []).filter(function (s) {
            return s && typeof s === 'object';
        });
        if (!incoming.length) return Promise.resolve(book);

        var taken = {};
        book.songs.forEach(function (s) { taken[s.id] = true; });

        var appended = [];
        for (var i = 0; i < incoming.length; i++) {
            var normalized = SB.normalizeSongbook({
                id: book.id, name: book.name, songs: [incoming[i]]
            }).songs[0];
            var base = normalized.id || 'song';
            var id = base;
            var suffix = 2;
            while (taken[id]) {
                id = base + '-' + suffix;
                suffix += 1;
            }
            taken[id] = true;
            normalized.id = id;
            appended.push(normalized);
        }

        var next = copyBook(book);
        next.songs = renumbered(book.songs.concat(appended));
        return commitBook(next);
    };

    /* Replace one song's parsed content from its source, keeping the id and
     * position the list and export already reference. */
    SB.updateSongInBook = function (book, songId, song) {
        if (!book || !book.imported) {
            return Promise.reject(new Error('only imported songbooks can be edited'));
        }
        var index = songIndex(book, songId);
        if (index < 0) return Promise.reject(new Error('song not found: ' + songId));
        var normalized;
        try {
            normalized = SB.normalizeSongbook({
                id: book.id, name: book.name, songs: [song]
            }).songs[0];
        } catch (err) {
            return Promise.reject(err);
        }
        normalized.id = songId;
        normalized.n = book.songs[index].n;
        var songs = book.songs.slice();
        songs[index] = normalized;
        var next = copyBook(book);
        next.songs = songs;
        return commitBook(next).then(function (committed) {
            /* The local edit plan is indexed against the old structure (bar and
             * beat positions, the old grid and metre) and plan.grid outranks the
             * songbook's own grid. Keeping it would make this edit half a no-op
             * in Grid mode, so a re-parsed source drops the plan. Done after the
             * write: a rejected edit must leave local edits untouched. */
            if (SB.clearPlan) SB.clearPlan(book.id, songId);
            return committed;
        });
    };

    SB.removeSongFromBook = function (book, songId) {
        if (!book || !book.imported) {
            return Promise.reject(new Error('only imported songbooks can be edited'));
        }
        var index = songIndex(book, songId);
        if (index < 0) return Promise.reject(new Error('song not found: ' + songId));
        var songs = book.songs.filter(function (song) { return song.id !== songId; });
        var next = copyBook(book);
        next.songs = renumbered(songs);
        return commitBook(next).then(function (committed) {
            /* The song is gone, so its plan, favourite and notes must go too;
             * leaving them behind would attach them to an unrelated song that
             * later happens to reuse the id. */
            if (SB.clearSongData) SB.clearSongData(book.id, songId);
            return committed;
        });
    };

    /* Move by one slot in the book's own order, not the list's current sort:
     * `n` is the authored sequence and must stay contiguous. */
    SB.moveSongInBook = function (book, songId, delta) {
        if (!book || !book.imported) {
            return Promise.reject(new Error('only imported songbooks can be edited'));
        }
        var from = songIndex(book, songId);
        if (from < 0) return Promise.reject(new Error('song not found: ' + songId));
        var to = from + delta;
        if (to < 0 || to >= book.songs.length) return Promise.resolve(book);
        var songs = book.songs.slice();
        var moved = songs[from];
        songs[from] = songs[to];
        songs[to] = moved;
        var next = copyBook(book);
        next.songs = renumbered(songs);
        return commitBook(next);
    };

    /* A copy is always a normal imported book, so it is editable even when the
     * source was bundled. `sourceUrl` is deliberately not copied: Refresh must
     * never overwrite local edits with the original remote file. */
    SB.duplicateSongbook = function (book) {
        if (!book) return Promise.reject(new Error('no songbook to duplicate'));
        var name = String(book.name || 'Songbook').trim() + ' (copy)';
        var raw = {
            id: uniqueSongbookId(songbookSlug(name)),
            name: name,
            description: book.description || '',
            instrument: book.instrument,
            logo: book.logo || '',
            logoDark: book.logoDark || '',
            songs: JSON.parse(JSON.stringify(book.songs || []))
        };
        var sb;
        try { sb = SB.normalizeSongbook(raw); }
        catch (err) { return Promise.reject(err); }
        sb.imported = true;
        return commitBook(sb).then(function () {
            /* Carry the user's local edits across: a copy keyed by a new book
             * id would otherwise lose every grid/strum edit, favourite and
             * note, which is precisely what a bundled-book copy is for. */
            if (SB.copySongData) SB.copySongData(book.id, sb.id, sb.songs);
            SB.setActive(sb);
            SB.renderList();
            SB.renderRecent();
            return sb;
        });
    };

    SB.loadBundled = function () {
        /* An injected empty list is authoritative, not an invitation to fetch:
         * the single-file build and the test harness both use this hook to say
         * "this app has no bundled books", which is now a valid state. */
        if (Array.isArray(window.__SONGBOOKS__)) {
            return Promise.resolve(window.__SONGBOOKS__.map(SB.normalizeSongbook));
        }
        return fetch('songbooks/index.json', { cache: 'no-cache' }).then(function (r) {
            /* An absent manifest means a content-free app, not a broken one.
             * Anything else non-OK (and malformed JSON below) is still a real
             * error: a 500, or a corrupt manifest, must not be swallowed. */
            if (r.status === 404) return null;
            if (!r.ok) throw new Error('songbooks/index.json ' + r.status);
            return r.json();
        }).then(function (manifest) {
            if (!manifest) return [];
            var entries = (manifest && manifest.songbooks) || [];
            return Promise.all(entries.map(function (e) {
                return fetch('songbooks/' + e.file, { cache: 'no-cache' }).then(function (r) {
                    if (!r.ok) throw new Error(e.file + ' ' + r.status);
                    return r.json();
                });
            }));
        }).then(function (list) {
            return list.map(function (raw, i) {
                try { return SB.normalizeSongbook(raw); }
                catch (err) { throw new Error('bundled songbook ' + i + ': ' + err.message); }
            });
        });
    }

    SB.rebuildIndex = function () {
        SB.state.bySb = {};
        SB.allSongbooks().forEach(function (sb) { SB.state.bySb[sb.id] = sb; });
        buildSongbookSelect();
        SB.renderEmptyState();
    }

    SB.setActive = function (sb) {
        SB.state.active = sb;
        SB.state.byId = {};
        if (sb) sb.songs.forEach(function (s) { SB.state.byId[s.id] = s; });
        var sel = SB.$('songbookSelect');
        if (sel) sel.value = sb ? sb.id : '';
        /* Edit mode belongs to one editable book and is session-scoped.
         * Clearing the flag here rather than in the toggle means a book switch
         * can never leave the destructive row actions armed for the book you
         * land on. An authoring write calls setActive(next) with the same id,
         * so the mode survives a move/remove/edit. */
        var edit = SB.$('editBookBtn');
        if (edit) edit.hidden = !(sb && sb.imported);
        if (!sb || !sb.imported || SB.state.editingBook !== sb.id) {
            SB.state.editingBook = null;
        }
        /* Add, Duplicate and Remove are edit-mode actions (list.js owns the
         * rule); this call covers routes that never render the list. */
        if (SB.syncAuthoringBar) SB.syncAuthoringBar();
        if (SB.setAuthorStatus) SB.setAuthorStatus('');
        /* Refresh is URL-import maintenance, not song authoring, and lives in
         * the songbook overflow menu next to Export. */
        var rf = SB.$('refreshSongsBtn');
        if (rf) rf.hidden = !(sb && sb.imported && sb.sourceUrl);
        var ex = SB.$('exportSongsBtn');
        if (ex) ex.hidden = !sb;
        if (SB.syncBackingFolderButton) SB.syncBackingFolderButton();
        if (SB.applyBrand) SB.applyBrand();
    }

    function buildSongbookSelect() {
        var sel = SB.$('songbookSelect');
        if (!sel) return;
        sel.textContent = '';
        SB.allSongbooks().forEach(function (sb) {
            var opt = SB.el('option', null, sb.name + (sb.imported ? ' (imported)' : ''));
            opt.value = sb.id;
            sel.appendChild(opt);
        });
    }

    SB.defaultSongbook = function () {
        return SB.state.bundled[0] || SB.allSongbooks()[0] || null;
    }

})(window.SB = window.SB || {});
