#!/usr/bin/env python3
"""Build an idempotent SQL file for the D1 database bad-d-music-brain from the verifier's visual-set files.
Usage: build_brain_sql.py out.sql <visualset_dir>
Inputs: index_data.json (image tags, songs, lines, rubric), index.json (scores from rank_index.py),
accepted_map.json (local key -> Suno asset id). Song titles are hashed (sha256[:8]) and never written out.
Assets and tags use INSERT OR REPLACE (re-runs update them); scores are deleted and rebuilt per rubric version."""
import json, sys, hashlib, os

def q(v):
    if v is None: return 'NULL'
    if isinstance(v, (int, float)) and not isinstance(v, bool): return repr(v)
    return "'" + str(v).replace("'", "''") + "'"

def skey(title): return hashlib.sha256(title.strip().lower().encode()).hexdigest()[:8]

def main():
    out, V = sys.argv[1], sys.argv[2]
    data = json.load(open(os.path.join(V, 'index_data.json')))
    idx = json.load(open(os.path.join(V, 'index.json')))
    amap = json.load(open(os.path.join(V, 'accepted_map.json')))
    RIGHTS = ("Suno Visuals, Pro plan. Suno ToS (checked 2026-12-21): Pro subscribers are assigned Suno's rights in Output; "
              "commercial use needs a permitted download via an approved channel; no warranty that copyright vests.")
    ver = 'v2'
    L = []
    w = {k: data['rubric'][k] for k in ('literal', 'meaning', 'energy', 'world', 'covered_at', 'weak_at')}
    L.append(f"INSERT OR REPLACE INTO rubric(version,weights_json,notes,adopted_on) VALUES ({q(ver)},{q(json.dumps(w))},{q(data['rubric'].get('notes'))},'2026-12-21');")
    key2id = {}
    for k, im in data['images'].items():
        if k.startswith('SC_'):
            aid, src, status, rights, dl, c2pa, batch = k, 'suno-visuals (Snake Country project)', 'reference', 'see Music Video Brain Snake Country table', None, 0, None
        else:
            a = amap[k]; aid, src, status, rights, dl, c2pa, batch = a['asset_id'], 'suno-visuals', 'accepted', RIGHTS, 'suno visuals-download', 1, a['batch']
        key2id[k] = aid
        L.append("INSERT OR REPLACE INTO assets(asset_id,local_key,description,source_tool,model,generation_id,batch,created_on,width,height,"
                 f"rights_note,downloaded_via,c2pa,qa,status) VALUES ({q(aid)},{q(k)},{q(im['desc'])},{q(src)},"
                 f"{q('image-1 (Fast)' if status=='accepted' else None)},NULL,{q(batch)},{q('2026-12-21' if status=='accepted' else None)},"
                 f"{1360 if status=='accepted' else 'NULL'},{768 if status=='accepted' else 'NULL'},{q(rights)},{q(dl)},{c2pa},'OK',{q(status)});")
        L.append(f"DELETE FROM asset_tags WHERE asset_id={q(aid)};")
        for kind in ('lit', 'mean', 'energy', 'world'):
            for t in im[kind]:
                L.append(f"INSERT OR IGNORE INTO asset_tags(asset_id,kind,tag) VALUES ({q(aid)},{q(kind)},{q(t)});")
    for title, song in data['songs'].items():
        sk = skey(title)
        L.append(f"INSERT OR REPLACE INTO lyric_songs(song_key,suno_song_id,world) VALUES ({q(sk)},NULL,{q(json.dumps(song['world']))});")
        for i, ln in enumerate(song['lines'], 1):
            lid = f'{sk}-{i:02d}'
            L.append(f"INSERT OR REPLACE INTO lyric_lines(line_id,song_key,ordinal,section,text,key_subject) VALUES "
                     f"({q(lid)},{q(sk)},{i},{q(ln['s'])},{q(ln['t'])},{q(ln['lit'][0] if ln['lit'] else None)});")
            L.append(f"DELETE FROM line_tags WHERE line_id={q(lid)};")
            for kind in ('lit', 'mean'):
                for t in ln[kind]:
                    L.append(f"INSERT OR IGNORE INTO line_tags(line_id,kind,tag) VALUES ({q(lid)},{q(kind)},{q(t)});")
            row = idx['index'][title][i - 1]
            assert row['line'] == ln['t'], 'index.json is stale: re-run rank_index.py first'
            L.append(f"DELETE FROM line_scores WHERE line_id={q(lid)} AND rubric_version={q(ver)};")
            for r, t in enumerate(row['top'], 1):
                L.append(f"INSERT INTO line_scores(line_id,asset_id,rubric_version,score,why,rank) VALUES "
                         f"({q(lid)},{q(key2id[t['image']])},{q(ver)},{t['score']},{q('; '.join(t['why']))},{r});")
    open(out, 'w').write('\n'.join(L) + '\n')
    print(f"{out}: {len(data['images'])} assets, {len(data['songs'])} songs, {sum(len(s['lines']) for s in data['songs'].values())} lines, {len(L)} statements")

if __name__ == '__main__':
    main()
