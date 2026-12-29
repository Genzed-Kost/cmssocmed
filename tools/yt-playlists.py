"""Isi kategori playlist video di data/ytRetention.json (untuk Top 5 retensi Podcast / Liputan).

Mengambil playlist publik + playlist Podcast tiap channel YouTube, lalu menandai setiap video
dengan ID playlist-nya (field "pl"). Jenis playlist:
  podcast = playlist bertipe Podcast di YouTube, atau judulnya mengandung "podcast" / "situation room"
  liputan = judul "Lihat Lebih Dekat" / "Iklan Layanan Masyarakat"
  lain    = selebihnya
Jalankan:  python tools/yt-playlists.py
"""
import json, re, urllib.request, pathlib

CHANNELS = {'penjaga-harapan': 'UCeTTcjSpKCg-2cWWlyu-E6A', 'jaga-asa': 'UC3MK-ye-rl9YtLyBlWwI1XQ'}
FILE = pathlib.Path(__file__).resolve().parent.parent / 'data' / 'ytRetention.json'
CTX = {'client': {'clientName': 'WEB', 'clientVersion': '2.20251201.00.00', 'hl': 'id', 'gl': 'ID'}}
LIPUTAN = re.compile(r'lihat lebih dekat|iklan layanan masyarakat', re.I)
PODCAST = re.compile(r'podcast|situation room|sitroom', re.I)


def get(url, body=None):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body else None,
                                 headers={'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'id-ID,id;q=0.9', 'Content-Type': 'application/json'})
    return urllib.request.urlopen(req, timeout=30).read().decode('utf-8')


def browse(**kw):
    return json.loads(get('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {'context': CTX, **kw}))


def walk(o, f):
    if isinstance(o, dict):
        f(o)
        for v in o.values(): walk(v, f)
    elif isinstance(o, list):
        for v in o: walk(v, f)


def paged(d, f):
    """Panggil f pada setiap node d, ikuti token lanjutan sampai habis."""
    while True:
        tok = [None]
        def g(o):
            f(o)
            ct = o.get('continuationCommand')
            if ct and ct.get('token'): tok[0] = ct['token']
        walk(d, g)
        if not tok[0]: return
        d = browse(continuation=tok[0])


def playlists(channel):
    out = {}
    for tab in ('playlists', 'podcasts'):
        for attempt in range(3):   # halaman kadang terkirim tanpa daftar playlist → ulangi
            t = get(f'https://www.youtube.com/channel/{channel}/{tab}')
            m = re.search(r'var ytInitialData = (\{.*?\});</script>', t)
            if m and 'lockupViewModel' in m.group(1): break
        if not m: continue
        def f(o):
            l = o.get('lockupViewModel')
            if l and l.get('contentType') in ('LOCKUP_CONTENT_TYPE_PLAYLIST', 'LOCKUP_CONTENT_TYPE_PODCAST'):
                title = l['metadata']['lockupMetadataViewModel']['title']['content']
                kind = 'liputan' if LIPUTAN.search(title) else 'podcast' if (l['contentType'].endswith('PODCAST') or PODCAST.search(title)) else 'lain'
                out[l['contentId']] = {'t': title, 'k': kind}
        paged(json.loads(m.group(1)), f)
    return out


def videos(pl):
    ids = []
    def f(o):
        r = o.get('playlistVideoRenderer')
        if r: ids.append(r['videoId'])
        l = o.get('lockupViewModel')
        if l and l.get('contentType') == 'LOCKUP_CONTENT_TYPE_VIDEO': ids.append(l['contentId'])
    paged(browse(browseId='VL' + pl), f)
    return list(dict.fromkeys(ids))


def dump(data):
    """Tulis ulang dengan format yang sama: satu video per baris, CRLF."""
    lines = ['{']
    accts = list(data.items())
    for ai, (acct, r) in enumerate(accts):
        lines.append(f'  {json.dumps(acct)}: {{')
        keys = [k for k in r if k != 'videos']
        for k in keys:
            lines.append(f'    {json.dumps(k)}: {json.dumps(r[k], ensure_ascii=False, separators=(",", ":"))},')
        lines.append('    "videos": [')
        vs = r.get('videos', [])
        for i, v in enumerate(vs):
            lines.append('      ' + json.dumps(v, ensure_ascii=False, separators=(',', ':')) + (',' if i < len(vs) - 1 else ''))
        lines.append('    ]')
        lines.append('  }' + (',' if ai < len(accts) - 1 else ''))
    lines.append('}')
    FILE.write_bytes(('\r\n'.join(lines) + '\r\n').encode('utf-8'))


def main():
    data = json.loads(FILE.read_text(encoding='utf-8'))
    for acct, ch in CHANNELS.items():
        if acct not in data: continue
        old = data[acct].get('playlists', {})
        old_member = {}
        for v in data[acct]['videos']:
            for pid in v.get('pl', []): old_member.setdefault(pid, []).append(v['id'])
        pls = {**old, **playlists(ch)}   # playlist yang kebetulan tak terbaca tetap dipertahankan
        member = {}
        for pid, meta in pls.items():
            try: ids = videos(pid)
            except Exception as e: ids = []; print(f'  gagal membaca {meta["t"]}: {e}')
            if not ids: ids = old_member.get(pid, [])
            for vid in ids: member.setdefault(vid, []).append(pid)
            print(f'{acct}: {meta["t"]} ({meta["k"]}) — {len(ids)} video')
        data[acct]['playlists'] = pls
        for v in data[acct]['videos']:
            v.pop('pl', None)
            if v['id'] in member: v['pl'] = member[v['id']]
        # Video yang datanya hanya ada di server (YouTube Analytics API, belum ada di file ini)
        known = {v['id'] for v in data[acct]['videos']}
        data[acct]['plx'] = {vid: p for vid, p in sorted(member.items()) if vid not in known}
        print(f'{acct}: {sum(1 for v in data[acct]["videos"] if "pl" in v)}/{len(data[acct]["videos"])} video punya playlist')
    dump(data)


if __name__ == '__main__':
    main()
