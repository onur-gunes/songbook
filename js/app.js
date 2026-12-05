/* Songbook — app
 * entry point: init, service worker, test export
 *
 * Part of the window.SB namespace. Loaded as a classic script in the
 * order set by index.html; see js/core.js for the shared state.
 */
(function (SB) {
    'use strict';

    /* ---------------- data-uri demo helper (kept for tests) ---------------- */

    function chordSvg(chordName) {
        var v = SB.chosenVoicing(chordName);
        return v ? ChordKit.dataUri(SB.state.instrument, v) : null;
    }

    /* ---------------- init ---------------- */

    function showFatal(msg) {
        var b = SB.$('bootMsg');
        b.hidden = false;
        b.classList.add('boot-error');
        b.textContent = msg;
    }

    function registerServiceWorker() {
        if (!('serviceWorker' in navigator)) return;
        if (location.search.indexOf('nosw') !== -1) return;
        if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;

        /* The first load after a deploy can run new markup against old code.
         * Navigations are network-first, so index.html comes from the network
         * immediately, but every other asset is stale-while-revalidate and is
         * still served by the OUTGOING worker out of its old cache. The page
         * therefore boots with the new HTML and the previous release's
         * js/*.js: controls that exist in the markup but whose handlers are
         * not in the loaded script do nothing at all until a later visit.
         *
         * The new worker calls skipWaiting() in install, so it activates and
         * claims this client a moment after the document has already run. That
         * claim is the signal that the cache now matches the deploy the markup
         * came from, so reload once to put markup and code back in step.
         *
         * Guarded twice. Only when the page started under a controller: a
         * first-ever registration also fires controllerchange, and there is no
         * mismatch to repair then. And only once per page, so a worker that
         * claims repeatedly can never drive a reload loop. */
        var hadController = !!navigator.serviceWorker.controller;
        var reloading = false;
        navigator.serviceWorker.addEventListener('controllerchange', function () {
            if (!hadController || reloading) return;
            reloading = true;
            location.reload();
        });

        window.addEventListener('load', function () {
            navigator.serviceWorker.register('sw.js').catch(function () { /* offline-only nicety */ });
        });
    }

    function init() {
        SB.initTheme();
        if (SB.initUi) SB.initUi();
        SB.$('themeToggle').addEventListener('click', function () {
            var cur = document.documentElement.getAttribute('data-theme');
            SB.applyTheme(cur === 'dark' ? 'light' : 'dark');
        });
        Array.prototype.forEach.call(document.querySelectorAll('.instrument-btn'), function (b) {
            b.addEventListener('click', function () { SB.setInstrument(b.dataset.instrument); });
        });

        var tunerBtn = SB.$('tunerBtn');
        if (tunerBtn && window.SongbookTuner) {
            tunerBtn.addEventListener('click', function () {
                window.SongbookTuner.open({
                    getInstrument: function () { return SB.state.instrument; },
                    setInstrument: SB.setInstrument
                });
            });
        }

        SB.bindListControls();
        if (SB.bindBackingLibrary) SB.bindBackingLibrary();
        SB.bindSongControls();
        if (SB.bindExportControls) SB.bindExportControls();
        if (SB.bindAuthorControls) SB.bindAuthorControls();
        SB.bindKeyboard();
        SB.updateSpeedLabel();

        /* Structure editing (Step 6): Edit toggle and Reset button. */
        var editBtn = SB.$('editBtn');
        if (editBtn) editBtn.addEventListener('click', SB.toggleEdit);
        var resetBtn = SB.$('resetBtn');
        if (resetBtn) resetBtn.addEventListener('click', function () {
            SB.resetStructure();
        });

        SB.updateEditUi();

        registerServiceWorker();
        window.addEventListener('hashchange', SB.route);

        Promise.all([SB.loadBundled(), SB.idbAll().catch(function () { return []; })]).then(function (res) {
            SB.state.bundled = res[0];
            SB.state.imported = res[1].map(function (raw) {
                try {
                    var sb = SB.normalizeSongbook(raw);
                    sb.imported = true;
                    /* sourceUrl is storage bookkeeping, not songbook content,
                     * so normalisation drops it; carry it over by hand. */
                    if (typeof raw.sourceUrl === 'string' && raw.sourceUrl) sb.sourceUrl = raw.sourceUrl;
                    return sb;
                }
                catch (e) { return null; }
            }).filter(Boolean);
            /* Zero songbooks is a supported first-run state, not a fatal one:
             * keep booting, bind every control, and let the list view show the
             * empty state with its Import call to action. */
            if (!SB.state.bundled.length && !SB.state.imported.length) SB.renderEmptyState();
            if (!SB.state.instrument) SB.state.instrument = (SB.defaultSongbook() && SB.defaultSongbook().instrument) || 'ukulele';
            SB.applyInstrumentUi();
            SB.rebuildIndex();
            SB.$('bootMsg').hidden = true;
            SB.route();
        }).catch(function (err) {
            var hint = location.protocol === 'file:'
                ? ' Open the single-file build, or serve the folder (python3 -m http.server).'
                : '';
            showFatal('Could not load songbooks: ' + err.message + '.' + hint);
        });
    }

    init();

    /* exposed for tests */
    window.songbookTest = {
        ChordKit: ChordKit,
        transposeChordValue: SB.transposeChordValue,
        transposeToken: SB.transposeToken,
        transposeNote: SB.transposeNote,
        transposeChartName: SB.transposeChartName,
        displayChord: SB.displayChord,
        noteNode: SB.noteNode,
        stripSortPrefix: SB.stripSortPrefix,
        filteredSongs: SB.filteredSongs,
        state: SB.state.state,
        favorites: SB.state.favorites,
        activeSongs: SB.activeSongs,
        allSongbooks: SB.allSongbooks,
        normalizeSongbook: SB.normalizeSongbook,
        songbookJSON: SB.songbookJSON,
        effectiveSong: SB.effectiveSong,
        effectiveSongbook: SB.effectiveSongbook,
        effectiveSongJSON: SB.effectiveSongJSON,
        effectiveSongbookJSON: SB.effectiveSongbookJSON,
        exportFilename: SB.exportFilename,
        exportTimestamp: SB.exportTimestamp,
        getActive: function () { return SB.state.active; },
        getSong: function (id) { return SB.state.byId[id]; },
        setInstrument: SB.setInstrument,
        getInstrument: function () { return SB.state.instrument; },
        setSongToolsOpen: function (on) { if (SB.setSongToolsOpen) SB.setSongToolsOpen(on); },
        isSongToolsOpen: function () { return !!(SB.state && SB.state.toolsOpen); },
        getChordMode: function () { return SB.state.chordMode; },
        isGridMode: SB.isGridMode,
        setChordMode: SB.setChordMode,
        chordLabelWidth: SB.chordLabelWidth,
        chosenVoicing: SB.chosenVoicing,
        explorerState: SB.explorerState,
        renderExplorer: function () { if (SB.renderExplorer) SB.renderExplorer(); },
        openExplorer: function () { if (SB.openExplorer) SB.openExplorer(); },
        isExplorerVisible: function () { return !!(SB.explorerVisible && SB.explorerVisible()); },
        gridInfo: SB.gridInfo,
        gridBeatAt: SB.gridBeatAt,
        gridSystemAt: SB.gridSystemAt,
        gridDurationMs: SB.gridDurationMs,
        gridScrollRemainingMs: SB.gridScrollRemainingMs,
        songHasGrid: SB.songHasGrid,
        chordSvg: chordSvg,
        scrollState: SB.state.scrollState,
        scrollBounds: SB.scrollBounds,
        scrollEndY: SB.scrollEndY,
        targetVel: SB.targetVel,
        scrollDurationMs: SB.scrollDurationMs,
        trackTiming: function () { return SB.trackTiming ? SB.trackTiming() : null; },
        normalizeTrackMetadata: SB.normalizeTrackMetadata,
        attachBackingFiles: SB.attachBackingFiles,
        matchBackingFolder: SB.matchBackingFolder,
        saveBackingMatches: SB.saveBackingMatches,
        attachBackingFolderFiles: SB.attachBackingFolderFiles,
        removeBackingTrack: SB.removeBackingTrack,
        backingMeta: function () { return SB.backingMeta ? SB.backingMeta() : null; },
        backingPlaying: function () { return SB.backingPlaying ? SB.backingPlaying() : false; },
        metronome: SB.state.metronome,
        defaultBpm: SB.DEFAULT_BPM,
        defaultTime: SB.DEFAULT_TIME,
        tempoProvenance: SB.tempoProvenance,
        metronomeBeatsPerBar: SB.metronomeBeatsPerBar,
        metronomeLog: function () { return SB.metronomeLog.slice(); },
        clearMetronomeLog: function () { SB.metronomeLog.length = 0; },
        setBpm: SB.setBpm,
        resetBpm: SB.resetBpmForSong,
        metronomePosition: function () { return SB.metronomePosition(); },
        strum: SB.state.strum,
        strumPatterns: SB.strumPatterns,
        strumPatternsFor: SB.strumPatternsFor,
        strumPatternsForSong: SB.strumPatternsForSong,
        strumPlanFor: SB.strumPlanFor,
        mainStrumFor: SB.mainStrumFor,
        sectionStrumFor: SB.sectionStrumFor,
        strumProvenance: SB.strumProvenance,
        resetStrum: SB.resetStrumForSong,
        songSectionRoles: SB.songSectionRoles,
        toggleStrumSections: SB.toggleStrumSections,
        validateCustomPattern: SB.validateCustomPattern,
        openPatternEditor: SB.openPatternEditor,
        closePatternEditor: SB.closePatternEditor,
        setStrum: SB.setStrum,
        toggleStrumNotation: SB.toggleStrumNotation,
        planKey: SB.planKey,
        planBarKey: SB.planBarKey,
        planBeatKey: SB.planBeatKey,
        emptyPlan: SB.emptyPlan,
        normalizePlan: SB.normalizePlan,
        loadPlan: SB.loadPlan,
        savePlan: SB.savePlan,
        clearPlan: SB.clearPlan,
        hasLocalEdits: SB.hasLocalEdits,
        resolveStrumAt: SB.resolveStrumAt,
        // Read through functions: these are numbers/booleans, so unlike the
        // strum object above they cannot be exported by reference.
        getStrumSize: function () { return SB.state.strumSize; },
        getStrumPin: function () { return SB.state.strumPin; },
        setStrumSize: SB.setStrumSize,
        toggleStrumPin: SB.toggleStrumPin
    };

})(window.SB = window.SB || {});
