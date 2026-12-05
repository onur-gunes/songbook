#!/usr/bin/env python3
"""CDP test for per-song backing tracks and Backline metadata.

Usage:
    python3 -m http.server 8777 &
    python3 tests/backing.py http://localhost:8777
"""
import json
import sys
import time

from cdp import launch_chrome, new_tab, CDP
from fixture import inject_fixtures

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8777'
PORT = 9336

METADATA = {
    "format": "backline.songbook",
    "version": 1,
    "title": "Harbour Lights",
    "audio": "backing.wav",
    "duration": 200.0,
    "vocalStart": 8.0,
    "vocalEnd": 190.0,
    "vocalConfidence": 0.8,
    "sampleRate": 44100,
    "model": "htdemucs_6s",
}

SHORT_METADATA = {
    "format": "backline.songbook",
    "version": 1,
    "title": "Harbour Lights",
    "duration": 1.2,
    "vocalStart": 0.2,
    "vocalEnd": 1.0,
}


def attach_js(files):
    """Build a file-input dispatch for (name, content, mime[, raw]) tuples.

    ``raw`` marks ``content`` as a JS expression instead of a JSON value; the
    WAV helper below is such an expression.
    """
    parts = []
    for item in files:
        name, content, mime = item[:3]
        raw = len(item) > 3 and item[3]
        body = content if raw else json.dumps(content)
        parts.append(
            "dt.items.add(new File([%s], %s, { type: %s }));"
            % (body, json.dumps(name), json.dumps(mime)))
    items = ''.join(parts)
    return """
(function () {
  var input = document.getElementById('backingFile');
  var dt = new DataTransfer();
  %s
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()
""" % items


def wav_file_js(seconds=1.0):
    """Create a tiny valid mono WAV File in the page."""
    return """
(function () {
  var rate = 8000, frames = Math.round(%s * rate), dataSize = frames * 2;
  var buffer = new ArrayBuffer(44 + dataSize);
  var view = new DataView(buffer);
  function text(offset, value) {
    for (var i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  }
  text(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true);
  view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, dataSize, true);
  return new File([buffer], 'backing.wav', { type: 'audio/wav' });
})()
""" % seconds


def main():
    proc, _ = launch_chrome(PORT)
    results = []

    def ok(name, cond, detail=''):
        results.append((name, bool(cond), detail))

    try:
        target = new_tab(PORT, 'about:blank')
        cdp = CDP(target['webSocketDebuggerUrl'])
        cdp.enable()
        inject_fixtures(cdp)
        cdp.send('Page.navigate', {'url': BASE + '/index.html?nosw'})
        cdp.wait_js('!!(window.songbookTest && songbookTest.getActive())', timeout=30)

        cdp.eval("location.hash = '#/krakow-ukulele/harbour-lights'")
        cdp.wait_js("document.getElementById('songTitle').textContent === 'Harbour Lights'",
                    timeout=10)

        ok('backing block is present',
           cdp.eval("!!document.getElementById('backingBlock')") is True)
        ok('backing starts optional',
           cdp.eval("document.getElementById('backingStatus').textContent") == 'Optional')
        ok('transport hidden without audio',
           cdp.eval("document.getElementById('backingTransport').hidden") is True)

        # --- metadata validation -------------------------------------
        ok('metadata normalises vocal timing',
           cdp.eval("(function(){var m=songbookTest.normalizeTrackMetadata(%s);"
                    "return m && m.duration===200 && m.vocalStart===8 && "
                    "m.vocalEnd===190 && m.hasVocals===true;})()" % json.dumps(METADATA)))
        ok('metadata accepts snake_case',
           cdp.eval("(function(){var m=songbookTest.normalizeTrackMetadata({"
                    "duration:120, vocal_start:5, vocal_end:100});"
                    "return m && m.vocalStart===5 && m.vocalEnd===100;})()"))
        ok('metadata without vocals keeps start 0',
           cdp.eval("(function(){var m=songbookTest.normalizeTrackMetadata({"
                    "duration:120, vocalStart:null});"
                    "return m && m.vocalStart===0 && m.hasVocals===false;})()"))
        ok('metadata without duration is rejected',
           cdp.eval("songbookTest.normalizeTrackMetadata({title:'x'}) === null"))

        # --- attach metadata only ------------------------------------
        cdp.eval(attach_js([('harbour.json', json.dumps(METADATA), 'application/json')]))
        cdp.wait_js('songbookTest.trackTiming() !== null', timeout=10)
        timing = cdp.eval('songbookTest.trackTiming()')
        ok('metadata timing applied',
           timing['start'] == 8 and timing['duration'] == 200 and timing['end'] == 190,
           timing)
        ok('timing-only status',
           cdp.eval("document.getElementById('backingStatus').textContent") == 'Timing only')
        ok('timing-only transport stays hidden',
           cdp.eval("document.getElementById('backingTransport').hidden") is True)
        ok('timing line names the vocal span',
           'vocals 0:08' in cdp.eval("document.getElementById('backingTiming').textContent"))
        ok('scroll duration comes from metadata',
           cdp.eval('songbookTest.scrollDurationMs()') == 192000,
           cdp.eval('songbookTest.scrollDurationMs()'))

        # --- timing-only scroll waits for the vocal entry -------------
        cdp.eval("document.getElementById('sheet').style.paddingBottom = '1400px'")
        cdp.eval(attach_js([('short.json', json.dumps(SHORT_METADATA), 'application/json')]))
        cdp.wait_js('songbookTest.trackTiming().start === 0.2', timeout=10)
        cdp.eval('window.scrollTo(0, 0)')
        cdp.eval("document.getElementById('scrollBtn').click()")
        y_start = cdp.eval('window.pageYOffset')
        time.sleep(0.08)
        y_during_intro = cdp.eval('window.pageYOffset')
        time.sleep(0.45)
        y_after_intro = cdp.eval('window.pageYOffset')
        ok('timing-only scroll holds through the intro',
           abs(y_during_intro - y_start) < 5, '%s -> %s' % (y_start, y_during_intro))
        ok('timing-only scroll starts after the intro', y_after_intro > y_during_intro + 20,
           '%s -> %s' % (y_during_intro, y_after_intro))
        deadline = time.time() + 4
        while time.time() < deadline and cdp.eval('songbookTest.scrollState.playing') is True:
            time.sleep(0.1)
        timing_end = cdp.eval('songbookTest.scrollEndY()')
        timing_page = cdp.eval('songbookTest.scrollBounds()')
        y_timing_end = cdp.eval('window.pageYOffset')
        ok('timing-only scroll finishes at the sheet end',
           abs(y_timing_end - timing_end) <= 2,
           'y=%s end=%s' % (y_timing_end, timing_end))
        ok('timing-only scroll stops above the page bottom',
           y_timing_end < timing_page - 500,
           'y=%s page=%s' % (y_timing_end, timing_page))
        cdp.eval("document.getElementById('scrollReset').click()")
        cdp.eval("document.getElementById('sheet').style.paddingBottom = ''")

        # --- attach audio alongside metadata -------------------------
        cdp.eval(attach_js([
            ('harbour.json', json.dumps(METADATA), 'application/json'),
            ('backing.wav', wav_file_js(1.0), 'audio/wav', True),
        ]))
        cdp.wait_js("document.getElementById('backingStatus').textContent === 'Ready'",
                    timeout=10)
        ok('audio transport appears',
           cdp.eval("document.getElementById('backingTransport').hidden") is False)
        ok('audio is stored as a blob url',
           str(cdp.eval("document.getElementById('backingAudio').src")).startswith('blob:'))
        ok('speed controls disabled with audio',
           cdp.eval("document.getElementById('speedUp').disabled") is True)
        ok('timing survives the audio attach',
           cdp.eval('songbookTest.trackTiming().start') == 8)

        # --- persistence ---------------------------------------------
        cdp.send('Page.reload', {'ignoreCache': True})
        cdp.wait_js('!!(window.songbookTest && songbookTest.getActive())', timeout=30)
        cdp.eval("location.hash = '#/krakow-ukulele/harbour-lights'")
        cdp.wait_js("document.getElementById('songTitle').textContent === 'Harbour Lights'",
                    timeout=10)
        cdp.wait_js('songbookTest.trackTiming() !== null', timeout=10)
        ok('backing record survives reload',
           cdp.eval('songbookTest.trackTiming().duration') == 200)

        # --- the audio clock drives the page --------------------------
        sync_meta = dict(METADATA, duration=2.0, vocalStart=0.5, vocalEnd=1.8)
        cdp.eval("document.getElementById('sheet').style.paddingBottom = '1400px'")
        cdp.eval(attach_js([
            ('sync.json', json.dumps(sync_meta), 'application/json'),
            ('backing.wav', wav_file_js(2.0), 'audio/wav', True),
        ]))
        cdp.wait_js("document.getElementById('backingStatus').textContent === 'Ready'",
                    timeout=10)
        cdp.wait_js('songbookTest.trackTiming().duration === 2', timeout=10)
        cdp.wait_js("document.getElementById('backingAudio').duration > 1.9", timeout=10)
        cdp.eval('window.scrollTo(0, 0)')
        cdp.eval("document.getElementById('scrollBtn').click()")
        time.sleep(0.06)
        y_intro_a = cdp.eval('window.pageYOffset')
        time.sleep(0.2)
        y_intro_b = cdp.eval('window.pageYOffset')
        time.sleep(0.85)
        y_mid = cdp.eval('window.pageYOffset')
        ok('scroll starts the audio', cdp.eval('songbookTest.backingPlaying()') is True)
        ok('audio scroll holds the intro position',
           y_intro_a > 0 and abs(y_intro_b - y_intro_a) < 5,
           '%s -> %s' % (y_intro_a, y_intro_b))
        ok('audio scroll advances with the clock', y_mid > y_intro_b + 20,
           '%s -> %s' % (y_intro_b, y_mid))
        cdp.eval("document.getElementById('scrollBtn').click()")
        time.sleep(0.2)
        ok('pausing the scroll pauses the audio',
           cdp.eval('songbookTest.backingPlaying()') is False)

        # --- pause and resume continues from the same position -----------
        cdp.eval("document.getElementById('scrollBtn').click()")  # resume
        time.sleep(0.08)
        y_resume_start = cdp.eval('window.pageYOffset')
        time.sleep(0.2)
        y_resume_mid = cdp.eval('window.pageYOffset')
        ok('resume continues from pause position (does not reset to top)',
           y_resume_mid > y_resume_start + 10,
           'resume %s -> %s' % (y_resume_start, y_resume_mid))
        cdp.eval("document.getElementById('scrollBtn').click()")  # pause again
        time.sleep(0.1)
        ok('second pause stops audio', cdp.eval('songbookTest.backingPlaying()') is False)

        # --- the audio clock stops at the last lyric line, not the page end --
        cdp.eval("document.getElementById('scrollBtn').click()")  # resume
        cdp.eval("document.getElementById('backingAudio').currentTime = 1.85")
        deadline = time.time() + 4
        while time.time() < deadline and cdp.eval('songbookTest.backingPlaying()') is True:
            time.sleep(0.1)
        time.sleep(0.1)
        sheet_end = cdp.eval('songbookTest.scrollEndY()')
        page_max = cdp.eval('songbookTest.scrollBounds()')
        y_end = cdp.eval('window.pageYOffset')
        ok('audio scroll finishes at the sheet end',
           abs(y_end - sheet_end) <= 2, 'y=%s end=%s' % (y_end, sheet_end))
        ok('audio scroll stops above the page bottom',
           y_end < page_max - 500, 'y=%s page=%s' % (y_end, page_max))

        # --- audio still plays when the sheet fits on screen (no scroll) -----
        cdp.eval("document.getElementById('scrollReset').click()")
        cdp.eval("document.getElementById('sheet').style.display = 'none'")
        time.sleep(0.05)
        cdp.eval("document.getElementById('scrollBtn').click()")
        time.sleep(0.2)
        ok('backing audio starts with no page distance to scroll',
           cdp.eval('songbookTest.backingPlaying()') is True)
        cdp.eval("document.getElementById('scrollBtn').click()")
        time.sleep(0.1)
        cdp.eval("document.getElementById('scrollReset').click()")
        cdp.eval("document.getElementById('sheet').style.display = ''")

        # --- a track left paused mid-song starts the scroll at the top -----
        cdp.eval("document.getElementById('sheet').style.paddingBottom = '1400px'")
        cdp.eval("window.scrollTo(0, 0)")
        cdp.eval("document.getElementById('scrollBtn').click()")
        time.sleep(0.08)
        y_fresh = cdp.eval('window.pageYOffset')
        cdp.eval("document.getElementById('scrollBtn').click()")
        time.sleep(0.1)
        cdp.eval("document.getElementById('scrollReset').click()")
        # Simulate a backing track left paused part-way through the song.
        cdp.eval("document.getElementById('backingAudio').currentTime = 1.0")
        cdp.eval("window.scrollTo(0, 0)")
        cdp.eval("document.getElementById('scrollBtn').click()")
        time.sleep(0.08)
        y_midtrack = cdp.eval('window.pageYOffset')
        ok('mid-track scroll starts at the top of the song',
           abs(y_midtrack - y_fresh) < 10,
           'mid-track %s vs fresh top %s' % (y_midtrack, y_fresh))
        cdp.eval("document.getElementById('scrollBtn').click()")
        cdp.eval("document.getElementById('scrollReset').click()")
        cdp.eval("document.getElementById('sheet').style.paddingBottom = ''")
        prev_duration = cdp.eval('songbookTest.trackTiming().duration')

        # --- invalid metadata ----------------------------------------
        cdp.eval(attach_js([('bad.json', json.dumps({'title': 'no duration'}),
                             'application/json')]))
        time.sleep(0.4)
        ok('invalid metadata reports an error',
           cdp.eval("document.getElementById('backingStatus').textContent") == 'Error')
        ok('invalid metadata leaves the previous timing',
           cdp.eval('songbookTest.trackTiming().duration') == prev_duration)

        # --- remove --------------------------------------------------
        cdp.eval("document.getElementById('backingRemove').click()")
        cdp.wait_js('songbookTest.trackTiming() === null', timeout=10)
        ok('remove clears the timing', cdp.eval('songbookTest.trackTiming()') is None)
        ok('remove restores optional status',
           cdp.eval("document.getElementById('backingStatus').textContent") == 'Optional')
        ok('remove re-enables speed controls',
           cdp.eval("document.getElementById('speedUp').disabled") is False)

        ok('no page errors', cdp.eval('window.__songbookErrors || 0') == 0)
    finally:
        proc.kill()
        proc.wait()

    passed = sum(1 for _, cond, _ in results if cond)
    for name, cond, detail in results:
        print(('PASS ' if cond else 'FAIL ') + name + ((' | ' + str(detail)) if detail else ''))
    print('%d/%d passed' % (passed, len(results)))
    if passed != len(results):
        sys.exit(1)


if __name__ == '__main__':
    main()
