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
