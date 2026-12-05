#!/usr/bin/env python3
"""CDP test for matching a folder of Backline exports to a songbook.

Usage:
    python3 -m http.server 8777 &
    python3 tests/backing_folder.py http://localhost:8777
"""
import json
import sys
import time

from cdp import launch_chrome, new_tab, CDP
from fixture import inject_fixtures

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8777'
PORT = 9337


def wav_expr(seconds=1.0):
    """A tiny valid mono WAV as an ArrayBuffer expression."""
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
  return buffer;
})()
""" % seconds


def file_expr(path, content, mime, raw=False):
    """A File expression with a synthetic webkitRelativePath."""
    body = content if raw else json.dumps(content)
    name = path.rsplit('/', 1)[-1]
    return "__bf(%s, %s, %s)" % (json.dumps(path), body, json.dumps(mime))


def metadata(title, audio, duration):
    return json.dumps({
        "format": "backline.songbook",
        "version": 1,
        "title": title,
        "audio": audio,
        "duration": duration,
        "vocalStart": 2.0,
        "vocalEnd": duration - 2.0,
        "vocalConfidence": 0.8,
    })


MATCH_FILES = [
    file_expr('Batch/Harbour Lights/Harbour Lights - backing (Remove vocals).mp3',
              "'x'", 'audio/mpeg', raw=True),
    file_expr('Batch/Harbour Lights/Harbour Lights - songbook (Remove vocals).json',
              metadata('Harbour Lights',
                       'Harbour Lights - backing (Remove vocals).mp3', 200),
              'application/json'),
    file_expr('Batch/Simon & Garfunkel - The Sound Of Silence (music video 1966)/'
              'Simon & Garfunkel - The Sound Of Silence (music video 1966) - backing '
              '(Remove vocals and guitar).mp3', "'x'", 'audio/mpeg', raw=True),
    file_expr('Batch/Simon & Garfunkel - The Sound Of Silence (music video 1966)/'
              'Simon & Garfunkel - The Sound Of Silence (music video 1966) - songbook '
              '(Remove vocals and guitar).json',
              metadata('Simon & Garfunkel - The Sound Of Silence (music video 1966)',
                       'Simon & Garfunkel - The Sound Of Silence (music video 1966) - '
                       'backing (Remove vocals and guitar).mp3', 210),
              'application/json'),
    file_expr('Batch/Marek Grechuta Ocalić od zapomnienia/'
              'Marek Grechuta Ocalić od zapomnienia - backing (Remove guitar).mp3',
              "'x'", 'audio/mpeg', raw=True),
    file_expr('Batch/Marek Grechuta Ocalić od zapomnienia/'
              'Marek Grechuta Ocalić od zapomnienia - songbook (Remove guitar).json',
              metadata('Marek Grechuta Ocalić od zapomnienia',
                       'Marek Grechuta Ocalić od zapomnienia - backing (Remove guitar).mp3',
                       180), 'application/json'),
    file_expr('Batch/Lovesong (Remastered)/Lovesong (Remastered) - backing '
              '(Remove vocals).mp3', "'x'", 'audio/mpeg', raw=True),
    file_expr('Batch/Lovesong (Remastered)/Lovesong (Remastered) - songbook '
              '(Remove vocals).json',
              metadata('Lovesong (Remastered)',
                       'Lovesong (Remastered) - backing (Remove vocals).mp3', 150),
              'application/json'),
    file_expr('Batch/Unrelated/Completely Different.mp3', "'x'", 'audio/mpeg',
              raw=True),
]

MATCH_SONGS = [
    {"id": "h", "title": "Harbour Lights", "artist": "Demo Artist"},
    {"id": "s", "title": "The Sound of Silence", "artist": "Simon & Garfunkel"},
    {"id": "o", "title": "Ocalić od zapomnienia", "artist": "Marek Grechuta"},
    {"id": "l", "title": "Lovesong", "artist": "The Cure"},
    {"id": "x", "title": "No Such Track", "artist": "Nobody"},
]

ATTACH_FILES = [
    file_expr('Batch/Harbour Lights/Harbour Lights - backing (Remove vocals).mp3',
              wav_expr(1.0), 'audio/wav', raw=True),
    file_expr('Batch/Harbour Lights/Harbour Lights - songbook (Remove vocals).json',
              metadata('Harbour Lights',
                       'Harbour Lights - backing (Remove vocals).mp3', 200),
              'application/json'),
    file_expr('Batch/Nirvana - All Apologies (MTV Unplugged)/'
              'Nirvana - All Apologies (MTV Unplugged) - backing '
              '(Remove vocals and guitar).mp3', wav_expr(1.0), 'audio/wav', raw=True),
    file_expr('Batch/Nirvana - All Apologies (MTV Unplugged)/'
              'Nirvana - All Apologies (MTV Unplugged) - songbook '
              '(Remove vocals and guitar).json',
              metadata('Nirvana - All Apologies (MTV Unplugged)',
                       'Nirvana - All Apologies (MTV Unplugged) - backing '
                       '(Remove vocals and guitar).mp3', 180),
              'application/json'),
]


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

        cdp.eval("""
window.__bf = function (path, content, type) {
  var name = path.split('/').pop();
  var file = new File([content], name, { type: type });
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
};
""")

        # --- the control exists and is wired --------------------------
        ok('folder button is in the songbook menu',
           cdp.eval("!!document.getElementById('backingFolderBtn')") is True)
        ok('folder input accepts directories',
           cdp.eval("document.getElementById('backingFolder')"
                    ".hasAttribute('webkitdirectory')") is True)
        ok('the progress panel starts hidden',
           cdp.eval("document.getElementById('busyOverlay').hidden") is True)
        cdp.eval("location.hash = '#/krakow-ukulele'")
        cdp.wait_js("document.getElementById('songList').children.length === 15",
                    timeout=10)
        ok('folder button is visible with a songbook',
           cdp.eval("document.getElementById('backingFolderBtn').hidden") is False)

        # --- matching, without writing anything -----------------------
        match = cdp.eval("""
(function () {
  return songbookTest.matchBackingFolder([%s], %s).then(function (r) {
    return {
      matches: r.matches.map(function (m) {
        return { song: m.song.title, label: m.group.label,
                 score: Math.round(m.score * 1000) / 1000 };
      }),
      unmatched: r.unmatchedSongs.map(function (s) { return s.title; }),
      unused: r.unusedGroups.map(function (g) { return g.label; })
    };
  });
})()
""" % (', '.join(MATCH_FILES), json.dumps(MATCH_SONGS)))
        matched = {m['song']: m for m in match['matches']}
        ok('folder matching finds four songs', len(match['matches']) == 4,
           [m['song'] for m in match['matches']])
        ok('artist prefix and brackets do not stop a match',
           'The Sound of Silence' in matched, matched.keys())
        ok('artist-prefixed folder without a dash matches',
           'Ocalić od zapomnienia' in matched, matched.keys())
        ok('metadata title and remaster tag match',
           'Lovesong' in matched, matched.keys())
        ok('unrelated audio stays unmatched',
           match['unmatched'] == ['No Such Track'], match['unmatched'])
        ok('unused audio is reported', len(match['unused']) == 1, match['unused'])

        typo = cdp.eval("""
(function () {
  return songbookTest.matchBackingFolder(
    [__bf('Harbor Lights - backing.mp3', 'x', 'audio/mpeg')],
    [{ id: 'h', title: 'Harbour Lights', artist: '' }]
  ).then(function (r) { return r.matches.length; });
})()
""")
        ok('small spelling differences still match', typo == 1, typo)

        weak = cdp.eval("""
(function () {
  return songbookTest.matchBackingFolder(
    [__bf('The Time Of My Life.mp3', 'x', 'audio/mpeg'),
     __bf('Love Story.mp3', 'x', 'audio/mpeg')],
    [{ id: 't', title: 'Time', artist: '' },
     { id: 'l', title: 'Love', artist: '' }]
  ).then(function (r) { return r.matches.length; });
})()
""")
        ok('one-word titles do not match unrelated longer titles', weak == 0, weak)

        weak_artist = cdp.eval("""
(function () {
  return songbookTest.matchBackingFolder(
    [__bf('The Beatles - Love Story.mp3', 'x', 'audio/mpeg')],
    [{ id: 'l', title: 'Love', artist: 'The Beatles' }]
  ).then(function (r) { return r.matches.length; });
})()
""")
        ok('a matching artist cannot fabricate a longer title',
           weak_artist == 0, weak_artist)

        # --- applying the matches stores per-song records -------------
        attach = cdp.eval("""
(function () {
  window.confirm = function () { return true; };
  var promise = songbookTest.attachBackingFolderFiles([%s]);
  var panel = document.getElementById('busyOverlay');
  var shownAtStart = !panel.hidden;
  var titleAtStart = document.getElementById('busyTitle').textContent;
  var messageAtStart = document.getElementById('busyMessage').textContent;
  return promise.then(function (r) {
    return { saved: r.saved,
             matched: r.matches.map(function (m) { return m.song.title; }),
             status: document.getElementById('authorStatus').textContent,
             shownAtStart: shownAtStart,
             titleAtStart: titleAtStart,
             messageAtStart: messageAtStart,
             hiddenAfter: panel.hidden,
             bodyBusyAfter: document.body.classList.contains('busy-open'),
             progressShown: !document.getElementById('busyProgress').hidden,
             countAfter: document.getElementById('busyCount').textContent };
  });
})()
""" % ', '.join(ATTACH_FILES))
        ok('two folder tracks are saved', attach['saved'] == 2, attach)
        ok('a progress panel appears while the folder loads',
           attach['shownAtStart'] is True, attach)
        ok('the panel says what is happening and to keep the tab open',
           'Reading backing files' in attach['titleAtStart'] and
           'Keep this tab open' in attach['messageAtStart'],
           [attach['titleAtStart'], attach['messageAtStart']])
        ok('the panel reports per-track progress while saving',
           attach['progressShown'] is True, attach)
        ok('the panel closes when loading finishes',
           attach['hiddenAfter'] is True and attach['bodyBusyAfter'] is False,
           attach)
        ok('save summary reaches the author status',
           'Loaded 2 backing tracks' in attach['status'], attach['status'])

        cdp.eval("location.hash = '#/krakow-ukulele/harbour-lights'")
        cdp.wait_js("songbookTest.trackTiming() !== null", timeout=10)
        timing = cdp.eval('songbookTest.trackTiming()')
        ok('matched metadata is attached to the song',
           timing['start'] == 2 and timing['duration'] == 200, timing)
        ok('matched audio makes the song ready',
           cdp.eval("document.getElementById('backingStatus').textContent") == 'Ready')

        cdp.eval("location.hash = '#/krakow-ukulele/all-apologies'")
        cdp.wait_js("songbookTest.trackTiming() !== null", timeout=10)
        timing = cdp.eval('songbookTest.trackTiming()')
        ok('a title match survives an artist mismatch',
           timing['duration'] == 180, timing)

        # --- persistence ---------------------------------------------
        cdp.send('Page.reload', {'ignoreCache': True})
        cdp.wait_js('!!(window.songbookTest && songbookTest.getActive())', timeout=30)
        cdp.eval("location.hash = '#/krakow-ukulele/harbour-lights'")
        cdp.wait_js("songbookTest.trackTiming() !== null", timeout=10)
        ok('folder-loaded track survives reload',
           cdp.eval('songbookTest.trackTiming().duration') == 200)

        ok('no page errors', cdp.eval('window.__songbookErrors || 0') == 0)
    finally:
        proc.kill()
        proc.wait()

    passed = sum(1 for _, cond, _ in results if cond)
    for name, cond, detail in results:
        print(('PASS ' if cond else 'FAIL ') + name +
              ((' | ' + str(detail)) if detail else ''))
    print('%d/%d passed' % (passed, len(results)))
    if passed != len(results):
        sys.exit(1)


if __name__ == '__main__':
    main()
