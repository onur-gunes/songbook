/* Songbook — autoscroll
 * auto-scroll, text/chord sizing and pinch zoom
 *
 * Part of the window.SB namespace. Loaded as a classic script in the
 * order set by index.html; see js/core.js for the shared state.
 */
(function (SB) {
    'use strict';

    /* ---------------- auto-scroll ---------------- */

    try { SB.state.showNumbers = window.localStorage.getItem(SB.NS + ':numbers') === '1'; } catch (e) { /* ignore */ }
    try {
        var _cs = parseFloat(window.localStorage.getItem(SB.NS + ':chordSize'));
        if (_cs >= 0.6 && _cs <= 1.5) SB.state.chordSize = Math.round(_cs * 10) / 10;
    } catch (e) { /* ignore */ }
    try { SB.state.chordPin = window.localStorage.getItem(SB.NS + ':chordPin') !== '0'; } catch (e) { /* ignore */ }
    try {
        var _cm = window.localStorage.getItem(SB.NS + ':chordMode');
        if (_cm === 'inline' || _cm === 'above' || _cm === 'grid' || _cm === 'animate') {
            SB.state.chordMode = _cm;
        }
    } catch (e) { /* ignore */ }

    SB.applyChordSettings = function () {
        document.documentElement.style.setProperty('--chord-size', SB.state.chordSize);
        SB.$('chordSizeValue').textContent = Math.round(SB.state.chordSize * 100) + '%';
        var p = SB.$('chordPinBtn');
        p.setAttribute('aria-pressed', SB.state.chordPin ? 'true' : 'false');
        p.textContent = SB.state.chordPin ? '📌' : '📍';
        p.setAttribute('aria-label', SB.state.chordPin
            ? 'Chord strip pinned to the top — click to let it scroll with the lyrics'
            : 'Chord strip scrolls — click to keep it pinned to the top');
        p.title = SB.state.chordPin
            ? 'Pinned — click to let the chord strip scroll'
            : 'Not pinned — click to keep the chord strip at the top';
        SB.$('chordStrip').classList.toggle('is-static', !SB.state.chordPin);
        /* The strum row pins directly beneath the strip, so its offset is a
         * function of the strip's height and pin state. Re-apply after any
         * change here, or the row would overlap the strip (bigger diagrams) or
         * float below it (smaller, or the strip unpinned). */
        if (SB.applyStrumSettings) SB.applyStrumSettings();
    }

    SB.setChordSize = function (v) {
        SB.state.chordSize = Math.min(1.5, Math.max(0.6, Math.round(v * 10) / 10));
        SB.applyChordSettings();
        try { window.localStorage.setItem(SB.NS + ':chordSize', String(SB.state.chordSize)); } catch (e) { /* ignore */ }
        // Diagram size changes the column widths in a grid, so the layout has
        // to be measured again rather than merely restyled.
        if (SB.isGridMode() && SB.state.currentSong) SB.renderSheet(SB.state.currentSong);
    }

    /* The mode is a global, persisted preference, but a grid is per song. The
     * button stays in the group (so the layout does not jump between songs)
     * and is disabled with an explanation when the current song has none.
     * renderSheet still falls back to the inline sheet in that case, so the
     * user is never stranded in an empty view. */
    SB.updateGridModeUi = function () {
        var song = SB.state.currentSong;
        // Authored grid or one derived from the sheet's chord changes.
        var has = SB.songHasGrid ? SB.songHasGrid(song) : !!(song && song.grid && song.grid.length);

        var grid = document.querySelector('.chord-mode-btn[data-chord-mode="grid"]');
        if (grid) {
            grid.disabled = !has;
            var gridLabel = has ? 'Grid chord chart' : 'This song has no grid chart';
            grid.setAttribute('aria-label', gridLabel);
            grid.title = has
                ? 'Show the play-along chord chart'
                : 'This song has no grid chart';
        }

        var anim = document.querySelector('.chord-mode-btn[data-chord-mode="animate"]');
        if (anim) {
            anim.disabled = !has;
            var animLabel = has
                ? 'Animated chord view — lyrics change in place'
                : 'This song has no grid chart';
            anim.setAttribute('aria-label', animLabel);
            anim.title = has
                ? 'Animated chord view: lyrics and diagrams change in place with the metronome'
                : 'This song has no grid chart';
        }

        // The auto-scroll control is meaningless in the animated view, but a
        // no-grid song falls back to the inline sheet even when that mode is
        // still selected — so it must come back for that song.
        var sc = SB.$('scrollControl');
        if (sc) sc.hidden = has && SB.state.chordMode === 'animate';
    }

    SB.applyChordMode = function () {
        SB.$('sheet').classList.toggle('chords-above', SB.state.chordMode === 'above');
        Array.prototype.forEach.call(document.querySelectorAll('.chord-mode-btn[data-chord-mode]'), function (b) {
            var on = b.dataset.chordMode === SB.state.chordMode;
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        // The animated view is driven by the metronome and never moves the
        // page. Stop any page scroll that was already running rather than
        // leaving it to idle invisibly behind the stage.
        if (SB.state.chordMode === 'animate' && SB.state.scrollState.playing) {
            SB.toggleAutoScroll();
        }
        SB.updateGridModeUi();
    }

    SB.applyNumbers = function () {
        var btn = SB.$('numbersBtn');
        if (!btn) return;
        btn.classList.toggle('active', SB.state.showNumbers);
        btn.setAttribute('aria-pressed', SB.state.showNumbers ? 'true' : 'false');
        btn.title = SB.state.showNumbers
            ? 'Scale degrees shown instead of chord names — click for names'
            : 'Show scale degrees (I, IV, V) instead of chord names';
        btn.setAttribute('aria-label', SB.state.showNumbers
            ? 'Show chord names instead of scale degrees'
            : 'Show scale degrees instead of chord names');
        SB.$('sheet').classList.toggle('show-degrees', SB.state.showNumbers);
    }

    SB.setChordMode = function (mode) {
        if (mode !== 'inline' && mode !== 'above' && mode !== 'grid' && mode !== 'animate') return;
        if (mode === SB.state.chordMode) return;
        SB.state.chordMode = mode;
        try { window.localStorage.setItem(SB.NS + ':chordMode', SB.state.chordMode); } catch (e) { /* ignore */ }
        SB.applyChordMode();
        if (SB.state.currentSong) SB.renderSheet(SB.state.currentSong);
    }

    var pinch = { pts: {}, active: false, base: 0 };
    function pinchDistance(a, b) {
        var dx = a.clientX - b.clientX, dy = a.clientY - b.clientY;
        return Math.sqrt(dx * dx + dy * dy);
    }
    SB.sheetPointerDown = function (e) {
        if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
        try { e.target.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        pinch.pts[e.pointerId] = e;
        var ids = Object.keys(pinch.pts);
        if (ids.length === 2) {
            pinch.active = true;
            pinch.base = pinchDistance(pinch.pts[ids[0]], pinch.pts[ids[1]]) || 1;
        }
    }
    SB.sheetPointerMove = function (e) {
        if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
        if (!pinch.pts[e.pointerId]) return;
        pinch.pts[e.pointerId] = e;
        if (!pinch.active || Object.keys(pinch.pts).length !== 2) return;
        var ids = Object.keys(pinch.pts);
        var d = pinchDistance(pinch.pts[ids[0]], pinch.pts[ids[1]]);
        if (d < 8) return;
        var ratio = d / pinch.base;
        if (ratio >= 1.15) { SB.setTextSize(SB.state.textSize + 0.1); pinch.base = d; }
        else if (ratio <= 1 / 1.15) { SB.setTextSize(SB.state.textSize - 0.1); pinch.base = d; }
    }
    SB.sheetPointerEnd = function (e) {
        if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
        delete pinch.pts[e.pointerId];
        if (Object.keys(pinch.pts).length < 2) { pinch.active = false; pinch.base = 0; }
    }

    SB.loadSpeedForSong = function (sbId, id) {
        var v = 1;
        try {
            var s = parseFloat(window.localStorage.getItem(SB.speedKey(sbId, id)));
            if (s >= 0.2 && s <= 3) v = Math.round(s * 10) / 10;
        } catch (e) { /* ignore */ }
        return v;
    }
    SB.updateSpeedLabel = function () { SB.$('speedValue').textContent = SB.state.scrollSpeed.toFixed(1) + '×'; }

    SB.loadTextSizeForSong = function (sbId, id) {
        var v = 1;
        try {
            var s = parseFloat(window.localStorage.getItem(SB.sizeKey(sbId, id)));
            if (s >= 0.7 && s <= 1.5) v = Math.round(s * 10) / 10;
        } catch (e) { /* ignore */ }
        return v;
    }
    SB.applyTextSize = function () {
        SB.$('sheet').style.setProperty('--sheet-size', SB.state.textSize);
        SB.$('sizeValue').textContent = Math.round(SB.state.textSize * 100) + '%';
    }
    SB.setTextSize = function (v) {
        v = Math.min(1.5, Math.max(0.7, Math.round(v * 10) / 10));
        if (v === SB.state.textSize) { SB.applyTextSize(); return; }
        SB.state.textSize = v;
        SB.applyTextSize();
        if ((SB.state.chordMode === 'above' || SB.isGridMode()) && SB.state.currentSong) {
            SB.renderSheet(SB.state.currentSong);
        }
        if (SB.state.active && SB.state.currentSong) {
            try { window.localStorage.setItem(SB.sizeKey(SB.state.active.id, SB.state.currentSong.id), String(SB.state.textSize)); } catch (e) { /* ignore */ }
        }
    }
    SB.setSpeed = function (v) {
        v = Math.min(3, Math.max(0.2, Math.round(v * 10) / 10));
        if (v === SB.state.scrollSpeed) { SB.updateSpeedLabel(); return; }
        SB.state.scrollSpeed = v;
        SB.updateSpeedLabel();
        if (SB.state.active && SB.state.currentSong) {
            try { window.localStorage.setItem(SB.speedKey(SB.state.active.id, SB.state.currentSong.id), String(SB.state.scrollSpeed)); } catch (e) { /* ignore */ }
        }
    }
    var ABOVE_SCROLL_FACTOR = 1.75;

    function trackTiming() {
        return SB.trackTiming ? SB.trackTiming() : null;
    }
    function trackAudio() {
        return SB.backingAudio ? SB.backingAudio() : null;
    }
    function nowMs() {
        return (window.performance && window.performance.now)
            ? window.performance.now()
            : Date.now();
    }

    function scrollDurationMs() {
        // A grid carries its own beat count and tempo, so its transport is
        // derived from that rather than from the song's dur estimate. This is
        // also why grid mode needs no third layout fudge factor: the layout
        // and the clock agree on how long the chart is.
        if (SB.state.chordMode === 'grid' && SB.gridDurationMs) {
            var gd = SB.gridDurationMs();
            if (gd > 0) return gd / SB.state.scrollSpeed;
        }
        // A Backline metadata file replaces the song's estimated dur with the
        // exact recording length and delays the start until the vocal entry.
        // When the audio is attached the rAF loop reads the audio clock, so
        // the speed multiplier must not stretch that relationship.
        var t = trackTiming();
        if (t) {
            var span = Math.max(0.001, t.duration - t.start);
            var speed = trackAudio() ? 1 : SB.state.scrollSpeed;
            return (span * 1000) / speed;
        }
        var d = ((SB.state.currentSong && SB.state.currentSong.dur ? SB.state.currentSong.dur : 4) * 60 * 1000) / SB.state.scrollSpeed;
        return SB.state.chordMode === 'above' ? d * ABOVE_SCROLL_FACTOR : d;
    }
    SB.scrollDurationMs = scrollDurationMs;
    // Pixels per millisecond from the top of the page to the end of the sheet
    // at the current speed. Independent of the current position.
    SB.targetVel = function () {
        // The animated view changes content in place; moving the page would
        // defeat the whole point (and hide the stage).
        if (SB.state.chordMode === 'animate') return 0;
        var b = SB.scrollEndY();
        if (b <= 0) return 0;
        var t = trackTiming();
        // With an audio backing track the page position is derived from the
        // audio clock in stepScroll(), not integrated from a velocity.
        if (t && trackAudio()) return 0;
        // In grid mode the metronome is the transport: recompute the speed
        // from the audio clock every frame so a dropped frame or a tempo
        // change cannot leave the scroll behind the clicks. -1 is the
        // count-in, where the chart should hold still.
        if (SB.state.chordMode === 'grid' && SB.gridScrollRemainingMs) {
            var rem = SB.gridScrollRemainingMs();
            if (rem === -1) return 0;
            if (rem !== null) {
                var left = Math.max(0, b - SB.state.scrollState.pos);
                return rem > 0 ? left / rem : b;
            }
        }
        var d = scrollDurationMs();
        if (d <= 0) return 0;
        // Metadata-only backing waits at the sheet top through the intro, so
        // its remaining distance is shorter than the whole page-to-sheet-end
        // range; use that distance or it would finish before the track does.
        var from = t ? (SB.state.scrollState.trackStartY || 0) : 0;
        return Math.max(0, b - from) / d;
    }
    SB.scrollBounds = function () {
        var doc = document.documentElement;
        return Math.max(0, doc.scrollHeight - window.innerHeight);
    }
    /* Where auto-scroll stops: the bottom of the sheet, not the bottom of the
     * page. The backing-track, notes and export panels sit below the sheet, so
     * scrolling to the document end leaves the last lyric line far above the
     * viewport and parks the page on empty space. */
    var SHEET_END_GAP = 16;
    function sheetEndGap() {
        // Leave room for the floating scroll control as well: it is fixed to
        // the bottom-right, and a last line flush with the viewport bottom
        // would sit behind it.
        var control = SB.$('scrollControl');
        if (control && !control.hidden && control.getClientRects().length) {
            var top = control.getBoundingClientRect().top;
            return Math.max(SHEET_END_GAP, window.innerHeight - top + SHEET_END_GAP);
        }
        return SHEET_END_GAP;
    }
    SB.scrollEndY = function () {
        var sheet = SB.$('sheet');
        if (!sheet) return SB.scrollBounds();
        var sheetBottom = sheet.getBoundingClientRect().bottom + window.pageYOffset;
        var end = sheetBottom + sheetEndGap() - window.innerHeight;
        return Math.min(SB.scrollBounds(), Math.max(0, end));
    }
    function sheetStartY() {
        var sheet = SB.$('sheet');
        if (!sheet) return 0;
        var offsetTop = sheet.getBoundingClientRect().top + window.pageYOffset;

        // Account for fixed/pinned elements at the top of the viewport so the
        // first lyric line starts just below them.
        // Topbar is fixed at 56px (--topbar-h).
        var pinnedH = 56;
        // Pinned chord strip sits below the topbar.
        var strip = SB.$('chordStrip');
        if (strip && SB.state.chordPin && !strip.hidden) {
            pinnedH += Math.round(strip.getBoundingClientRect().height);
        }
        // Pinned strum row sits below the chord strip (or topbar if no strip).
        var row = SB.$('strumRow');
        if (row && SB.state.strumPin && !row.hidden) {
            pinnedH += Math.round(row.getBoundingClientRect().height);
        }

        var top = offsetTop - pinnedH;
        return Math.min(Math.max(0, top), SB.scrollEndY());
    }
    function freshScrollAnchor() {
        SB.state.scrollState.pos = Math.min(Math.max(window.pageYOffset, 0), SB.scrollEndY());
        SB.state.scrollState.started = true;
        SB.state.scrollState.finished = false;
    }
    function startScroll() {
        if (!SB.state.currentSong) return;
        var t = trackTiming();
        var a = trackAudio();
        // A backing track can still play when the sheet fits entirely on
        // screen and there is no page distance to scroll.
        if (SB.scrollEndY() <= 0 && !(t && a)) return;
        var isFreshStart = !SB.state.scrollState.started || SB.state.scrollState.finished;
        if (isFreshStart) freshScrollAnchor();
        else SB.state.scrollState.pos = Math.min(Math.max(window.pageYOffset, 0), SB.scrollEndY());

        SB.state.scrollState.delayUntil = 0;
        SB.state.scrollState.trackStartY = 0;

        if (t) {
            if (a) {
                // The audio clock is the transport; the page follows it in
                // stepScroll. On a fresh start, reset the track so the scroll
                // begins at the top of the song rather than jumping to wherever
                // a previously-played track was left paused. On resume (pause/
                // continue), keep the current position.
                if (isFreshStart) a.currentTime = 0;
                if (SB.startBackingPlayback) SB.startBackingPlayback();
            } else {
                // Timing-only metadata: hold at the sheet start through the
                // intro, then scroll for the remaining track duration.
                var startY = sheetStartY();
                SB.state.scrollState.trackStartY = startY;
                SB.state.scrollState.delayUntil = nowMs() + (t.start * 1000);
                if (window.pageYOffset < startY) {
                    window.scrollTo(0, startY);
                    SB.state.scrollState.pos = startY;
                }
            }
        }

        SB.state.scrollState.playing = true;
        SB.state.scrollState.last = 0;
        SB.state.scrollState.lastY = window.pageYOffset;
        SB.state.scrollState.raf = requestAnimationFrame(stepScroll);
        updateScrollBtn();
    }
    function finishScroll() {
        SB.state.scrollState.playing = false;
        SB.state.scrollState.finished = true;
        if (SB.state.scrollState.raf) cancelAnimationFrame(SB.state.scrollState.raf);
        SB.state.scrollState.raf = null;
        SB.state.scrollState.last = 0;
        SB.state.scrollState.lastY = null;
        SB.state.scrollState.delayUntil = 0;
        var max = SB.scrollEndY();
        SB.state.scrollState.pos = max;
        window.scrollTo(0, max);
        updateScrollBtn();
    }
    SB.finishAutoScroll = finishScroll;
    function stepScroll(ts) {
        if (!SB.state.scrollState.playing) return;

        var t = trackTiming();
        var a = trackAudio();
        if (t && a) {
            var maxTrack = SB.scrollEndY();
            var startY = Math.min(sheetStartY(), maxTrack);
            var time = a.currentTime || 0;
            var progress = 0;
            if (time >= t.duration) progress = 1;
            else if (time > t.start) {
                progress = (time - t.start) / Math.max(0.001, t.duration - t.start);
            }
            var target = startY + progress * Math.max(0, maxTrack - startY);
            SB.state.scrollState.pos = target;
            window.scrollTo(0, target);
            SB.state.scrollState.lastY = window.pageYOffset;
            if (progress >= 1) {
                finishScroll();
                return;
            }
            SB.state.scrollState.raf = requestAnimationFrame(stepScroll);
            return;
        }

        // Timing-only metadata holds the sheet still until the vocal entry.
        if (SB.state.scrollState.delayUntil) {
            if (ts < SB.state.scrollState.delayUntil) {
                var delayY = SB.state.scrollState.trackStartY || sheetStartY();
                SB.state.scrollState.pos = delayY;
                window.scrollTo(0, delayY);
                SB.state.scrollState.lastY = window.pageYOffset;
                SB.state.scrollState.last = ts;
                SB.state.scrollState.raf = requestAnimationFrame(stepScroll);
                return;
            }
            SB.state.scrollState.delayUntil = 0;
        }

        // If the user scrolled manually since the last frame, follow them —
        // resync pos to the real offset, no velocity recomputation needed.
        if (SB.state.scrollState.lastY !== null && Math.abs(window.pageYOffset - SB.state.scrollState.lastY) > 2) {
            SB.state.scrollState.pos = window.pageYOffset;
        }
        if (!SB.state.scrollState.last) SB.state.scrollState.last = ts;
        var dt = Math.min(ts - SB.state.scrollState.last, 100);
        SB.state.scrollState.last = ts;

        var max = SB.scrollEndY();
        SB.state.scrollState.pos += SB.targetVel() * dt;
        if (SB.state.scrollState.pos > max) SB.state.scrollState.pos = max;
        var y = SB.state.scrollState.pos;
        window.scrollTo(0, y);
        SB.state.scrollState.lastY = window.pageYOffset;

        // The end target is measured from the sheet and can be fractional,
        // while scrollTo lands on a whole pixel. Treat the last pixel as the
        // end or the loop would keep re-requesting frames without advancing.
        if (y >= max - 1) {
            finishScroll();
            return;
        }
        SB.state.scrollState.raf = requestAnimationFrame(stepScroll);
    }
    function pauseScroll() {
        SB.state.scrollState.playing = false;
        if (SB.state.scrollState.raf) cancelAnimationFrame(SB.state.scrollState.raf);
        SB.state.scrollState.raf = null;
        SB.state.scrollState.last = 0;
        SB.state.scrollState.lastY = null;
        SB.state.scrollState.delayUntil = 0;
        updateScrollBtn();
    }
    SB.pauseAutoScroll = pauseScroll;
    SB.startAutoScroll = startScroll;
    SB.resetScroll = function (keepPosition) {
        SB.state.scrollState.playing = false;
        if (SB.state.scrollState.raf) cancelAnimationFrame(SB.state.scrollState.raf);
        SB.state.scrollState.raf = null;
        SB.state.scrollState.last = 0;
        SB.state.scrollState.lastY = null;
        SB.state.scrollState.delayUntil = 0;
        SB.state.scrollState.trackStartY = 0;
        SB.state.scrollState.started = false;
        SB.state.scrollState.finished = false;
        if (SB.resetBacking) SB.resetBacking();
        if (!keepPosition) window.scrollTo(0, sheetStartY());
        SB.state.scrollState.pos = Math.min(Math.max(window.pageYOffset, 0), SB.scrollEndY());
        updateScrollBtn();
    }
    SB.toggleAutoScroll = function () {
        // The animated view has no page scroll to start, but pausing one that
        // was already running is still useful (and applyChordMode does it
        // when the mode switches).
        if (SB.state.chordMode === 'animate' && !SB.state.scrollState.playing) return;
        if (SB.state.scrollState.playing) {
            pauseScroll();
            if (SB.pauseBacking) SB.pauseBacking();
        } else {
            startScroll();
        }
    }
    function updateScrollBtn() {
        var btn = SB.$('scrollBtn');
        if (SB.state.scrollState.playing) {
            btn.textContent = '⏸';
            btn.setAttribute('aria-label', 'Pause auto-scroll');
        } else if (SB.state.scrollState.started && !SB.state.scrollState.finished) {
            btn.textContent = '▶';
            btn.setAttribute('aria-label', 'Resume auto-scroll');
        } else {
            btn.textContent = '▶';
            btn.setAttribute('aria-label', 'Start auto-scroll');
        }
        btn.title = btn.getAttribute('aria-label') + ' (Space)';
        btn.classList.toggle('playing', SB.state.scrollState.playing);
    }

})(window.SB = window.SB || {});
