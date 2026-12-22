#!/usr/bin/env python3
"""Turn saved ArtifactData "decisions" documents (JSON files from ArtifactData out_dir) into an idempotent SQL file
for the D1 database bad-d-decisions.  Usage: build_decisions_sql.py out.sql <dir-with-json> [...]
Re-running is safe: documents already imported are skipped (INSERT OR IGNORE on doc_id / (doc_id, idx))."""
import json, sys, glob, os, hashlib, re

# Daniel's rule: no song names leave the phone in clear. Every string under these keys is replaced by
# "h:" + sha256(exact string)[:8] before anything is written (data, ctx and extra fields).
NAME_KEYS = {"song", "name", "fromName", "toName", "title", "file", "fileName", "track", "trackName", "first", "tracks", "songs"}
AUDIO = re.compile(r"\.(mp3|wav|m4a|aac|flac|ogg|aiff?|opus|webm)\b", re.I)  # any value naming an audio file, under any key

def scrub(v, key=None):
    if isinstance(v, dict): return {k: scrub(x, k) for k, x in v.items()}
    if isinstance(v, list): return [scrub(x, key) for x in v]
    if isinstance(v, str) and (key in NAME_KEYS or AUDIO.search(v)): return "h:" + hashlib.sha256(v.encode()).hexdigest()[:8]
    return v

def q(v):
    if v is None: return 'NULL'
    if isinstance(v, (int, float)) and not isinstance(v, bool): return repr(v)
    return "'" + str(v).replace("'", "''") + "'"

def main():
    out, dirs = sys.argv[1], sys.argv[2:]
    files = sorted({f for d in dirs for f in glob.glob(os.path.join(d, '**', '*.json'), recursive=True)})
    n_docs = n_rows = 0
    with open(out, 'w') as o:
        for f in files:
            d = json.load(open(f))
            rows = d.get('rows') or []
            if isinstance(rows, str):
                try: rows = json.loads(rows)
                except Exception: rows = []
            doc_id = os.path.splitext(os.path.basename(f))[0]
            if not d.get('session') or not d.get('sentAt'): continue
            o.write(f"INSERT OR IGNORE INTO log_docs(doc_id,session_id,build,seq,sent_at,row_count) VALUES "
                    f"({q(doc_id)},{q(d['session'])},{q(d.get('build'))},{q(int(d['seq']) if str(d.get('seq','')).isdigit() else None)},"
                    f"{q(d['sentAt'])},{len(rows)});\n")
            n_docs += 1
            for i, r in enumerate(rows):
                r = scrub(r)
                extra = {k: v for k, v in r.items() if k not in ('ctx', 'data', 'kind', 'session', 't', 'type')}
                o.write(f"INSERT OR IGNORE INTO log_rows(doc_id,idx,session_id,build,t,kind,type,data_json,ctx_json,extra_json) VALUES "
                        f"({q(doc_id)},{i},{q(r.get('session') or d['session'])},{q(d.get('build'))},{q(r.get('t'))},{q(r.get('kind'))},"
                        f"{q(r.get('type') or (r.get('data') or {}).get('type'))},{q(json.dumps(r.get('data'), separators=(',', ':')))},"
                        f"{q(json.dumps(r.get('ctx'), separators=(',', ':')))},{q(json.dumps(extra, separators=(',', ':')) if extra else None)});\n")
                n_rows += 1
    print(f'{out}: {n_docs} documents, {n_rows} rows')

if __name__ == '__main__':
    main()
