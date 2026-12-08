#!/usr/bin/env python3
# Generates CUE_TEST_CARDS_A60.md and cards.json from one list, so the two never disagree.
import json, sys
BUILD = "test-copies/prototype-all/BAD-D_PROTO_A60.html"
CUST = "test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html"
ID = "3d4c22e5d2c5"
BASE = f"node cue-tests/a60/a60_bot_suite.cjs --build {BUILD} --customer {CUST} --id {ID}"

cards = [
 dict(id="CUE-A60-IDENTITY", title="Is it the right build, and is the customer copy safe?", kind="node", effort="S (5 minutes)",
  purpose="Check that the A60 file is really A60, and that the customer copy cannot switch on the new test features (STYLE DNA and the detector pack).",
  why="Customers must never get half-built test features. A saved setting on a customer's phone must not be able to turn them on.",
  run=[f"{BASE} --only T01,T02,T03 --out result.json"],
  expect=["PASS T01 ...", "PASS T02 ...", "PASS T02b ...", "PASS T02c ...", "PASS T03 ...", "SUMMARY pass=5 fail=0 fyi=0"],
  fail_means="A FAIL here is serious: a test feature could reach customers. Report it first and say which line failed.",
  prove=[("Use the OLDER build (A59). It has no STYLE DNA, so T03 must FAIL.", f"node cue-tests/a60/a60_bot_suite.cjs --build test-copies/prototype-all/BAD-D_PROTO_A59.html --id {ID} --only T01,T02,T03", "FAIL T01, FAIL T02c and FAIL T03"),
         ("Break a COPY of the customer file on purpose (never the real one). T02 and T02b must FAIL.", f"sed 's/\"detPackLab\", \"styleDnaLab\"\\]/\"detPackLab\"]/' {CUST} > /tmp/cust_broken.html ; node cue-tests/a60/a60_bot_suite.cjs --build {BUILD} --customer /tmp/cust_broken.html --id {ID} --only T02", "FAIL T02 and FAIL T02b")],
  where=[f"grep -c {ID} {BUILD}   (must print 1)", f"grep -o 'forced off\\*/.*' {CUST} | head -c 1500   (the list must end with \"detPackLab\", \"styleDnaLab\")"]),
 dict(id="CUE-A60-DNA-SAVE", title="Does STYLE DNA save what the person picked, and say so when it cannot?", kind="node", effort="M (20 minutes)",
  purpose="Test the SAVE button of STYLE DNA: a normal save, picking many styles, and a phone with no room left.",
  why="Daniel labels songs by hand to teach the machine. If a label is lost without a word, he loses his time and the machine learns from wrong data.",
  run=[f"{BASE} --only T04,T05,T06 --out result.json"],
  expect=["PASS T04 ...", "FAIL T05 ...  (picked 10, kept 8)", "FAIL T06 ...  (returned undefined, threw false)", "FAIL T06b ...  (1 row(s) written: style_dna)", "PASS T06c ...", "SUMMARY pass=2 fail=3 fyi=0"],
  fail_means="These 3 FAILs are KNOWN problems the verifier found in A60 (8 Dec). They are real problems in the build, not in your setup. Your job is to confirm them, point to the exact code, and describe the smallest fix. Do NOT edit the real build.",
  prove=[("Make a COPY of the build with the three problems fixed. All three must turn into PASS (the verifier's own fixed copy passed 18 of 18 checks). Only edit the COPY in /tmp.", "cp " + BUILD + " /tmp/A60_fixed.html   then edit /tmp/A60_fixed.html (see WHERE TO LOOK), then: node cue-tests/a60/a60_bot_suite.cjs --build /tmp/A60_fixed.html --only T04,T05,T06", "PASS for T04, T05, T06, T06b, T06c")],
  where=[f"grep -n 'function dnaSave' {BUILD}   (the SAVE code; look at the line that says fam.slice(0, 8) and the line that calls dnaWrite(o))",
         f"grep -n 'const dnaWrite' {BUILD}   (it returns false when the phone is full, but dnaSave never looks at that answer)"],
  hint=["T05: the line `r.fam = fam.slice(0, 8)` silently drops the 9th pick onwards. Either keep up to 28, or stop the person at the limit in the sheet and tell them.",
        "T06 and T06b: `dnaWrite(o);` in dnaSave ignores the answer `false`. Make dnaSave stop and `return false` when the write fails, BEFORE it writes the decision row, so no row says a song was labelled when it was not. The sheet should then show a message such as \"Could not save: the phone is full\" (the app already says \"device storage full\" elsewhere, for songs)."]),
 dict(id="CUE-A60-DNA-SWITCHUP", title="Does SWITCH-UP mark the right moments, and only once each?", kind="node", effort="M (20 minutes)",
  purpose="Test the SWITCH-UP button (the person taps it where a song changes style): marks in order, nothing kept while stopped, the 64-mark limit, and accidental double taps.",
  why="Daniel counts how many times a song switches style. The machine reads these marks, so duplicate or lost marks make the count wrong.",
  run=[f"{BASE} --only T07 --out result.json"],
  expect=["PASS T07 ...", "PASS T07b ...", "FYI  T07c ...  (kept 64 of 70)", "FAIL T07d ...  (kept 2 marks)", "SUMMARY pass=2 fail=1 fyi=1"],
  fail_means="T07d is a KNOWN problem: two taps 0.06 seconds apart (an accidental double tap) create two marks. Confirm it, find the code, and describe the smallest fix (for example: ignore a tap that is less than half a second after the last one). T07c is information only: say what happens to the oldest marks after 64.",
  prove=[("In a COPY of the build, add the fix from your description. T07d must turn into PASS and T07, T07b must stay PASS.", "cp " + BUILD + " /tmp/A60_fixed.html   then edit /tmp/A60_fixed.html, then: node cue-tests/a60/a60_bot_suite.cjs --build /tmp/A60_fixed.html --only T07", "PASS for T07, T07b and T07d")],
  where=[f"grep -n 'function dnaMark' {BUILD}   (the SWITCH-UP code; note .slice(-64))"],
  hint=["T07d: before adding a mark, look at the last mark. If its time is less than 0.5 seconds before this tap, return without adding another."]),
 dict(id="CUE-A60-DNA-KEYS-TEXT", title="Are labels stored under the right name, shown right, and safe to display?", kind="node", effort="S (10 minutes)",
  purpose="Check how a label is filed (song name plus a fingerprint), that the deck and the song list agree, that a hostile song name cannot do harm, that the words and times on screen read right, and that all 28 styles are there.",
  why="A label filed under the wrong key looks lost. A song name is typed by someone else, so it must never be able to run code.",
  run=[f"{BASE} --only T08,T09,T10,T11,T12 --out result.json"],
  expect=["FYI  T08 ...", "PASS T08b ...", "FYI  T08c ...", "PASS T09 ...", "FYI  T09b ...", "PASS T10 ...", "PASS T10b ...", "PASS T11 ...", "PASS T11b ...", "FYI  T12 ...", "SUMMARY pass=6 fail=0 fyi=4"],
  fail_means="A FAIL on T09 (text safety) is serious. FYI lines are facts to report: T08 and T08c are about keys that are shared or change; T12 lists what leaves the phone (the song FILE NAME and the typed Suno words). Say in plain words whether each one could surprise Daniel.",
  prove=[("A COPY with the escaper broken must FAIL T09.", f"python3 -c \"s=open('{BUILD}',encoding='utf-8').read(); i=s.index('const dnaEsc'); j=s.index(chr(10),i); open('/tmp/A60_bad.html','w',encoding='utf-8').write(s[:i]+'const dnaEsc = t => String(t == null ? \\\"\\\" : t);'+s[j:])\" ; node cue-tests/a60/a60_bot_suite.cjs --build /tmp/A60_bad.html --only T09", "FAIL T09")],
  where=[f"grep -n 'const dnaKeyOfDeck' {BUILD}", f"grep -n 'const dnaEsc' {BUILD}"]),
 dict(id="CUE-A60-DET5-CARDS", title="Do the five new detectors give the right answers, and did the old ones stay the same?", kind="node", effort="S (10 minutes, mostly waiting)",
  purpose="Run the builder's own known-answer cards for detector pack 5 (does the tempo fit the drums, sub-bass, key clarity, clashing notes, loudness range) and check packs 1 to 4 give exactly the numbers they gave before.",
  why="The new detectors only help if they read made-up songs with known answers correctly. If adding them changed the old ones, something broke.",
  run=[f"{BASE} --only T13,T14 --out result.json"],
  expect=["PASS T13 ...", "PASS T13b ...", "PASS T14 ...", "SUMMARY pass=3 fail=0 fyi=0"],
  fail_means="A FAIL means a detector reads a made-up song wrongly, or an old detector changed. Copy the failing detector name and its numbers into RESULT.md.",
  prove=[("Run the cards of the OLD pack alone and the NEW pack alone to see the two sets separately.", "node tools/detectors/score.cjs --pack4   then   node tools/detectors/score.cjs --pack5", "'=== detector score cards: ALL PASS' at the end of each")],
  where=["ls tools/detectors   (score.cjs, same_answers.cjs, testset.cjs)"]),
 dict(id="CUE-A60-RECHECK", title="Run all of the above again on the next build", kind="node", effort="S (10 minutes)",
  purpose="When the builder sends a newer build (A61 or later) run the same suite on it and say what changed: what is fixed, what is still failing, and anything new.",
  why="A fix only counts when the test that found the problem now passes, and nothing that used to pass has started failing.",
  run=["node cue-tests/a60/a60_bot_suite.cjs --build <NEW BUILD FILE> --customer <NEW CUSTOMER FILE> --id <NEW BUILD ID> --out result_new.json"],
  expect=["a table: each check, its status on A60, its status on the new build"],
  fail_means="Any check that was PASS on A60 and is FAIL now is a regression: report it first.",
  prove=[("Run the same suite on A60 again: the answers must be identical to your earlier result.json (no times or dates are written into it).", f"{BASE} --out result_again.json ; diff result.json result_again.json", "no output from diff")],
  where=[]),
 dict(id="CUE-A60-BROWSER-PROBE", title="(browser) Try STYLE DNA like a person would: a full phone, many styles, a big library", kind="browser", effort="M (30 minutes)",
  purpose="In a real browser (a phone-sized window), label songs and press SWITCH-UP the way a person would, and look at the awkward cases: a phone with no room left, ten styles picked, 70 quick taps, a renamed song, the Escape key, a library of up to 2,000 songs, and the customer copy.",
  why="The Node cards test the code. This tests what a person sees. The worst case is a label that looks saved and is not.",
  run=[f"node cue-tests/a60/a60_verifier_probe.cjs {BUILD} {CUST} . --out probe.json"],
  expect=["OK      V1 early label survives the app finishing the song",
          "PROBLEM V7 Escape closes the sheet   {\"sheetStillOpenAfterEscape\":true}",
          "PROBLEM V3 ten styles picked ...   {\"picked\":10,\"kept\":8 ...}",
          "PROBLEM V5 the same song under a new name keeps its label   (the renamed copy shows DNA, not DNA ✓)",
          "PROBLEM V6 70 SWITCH-UP taps ...   {\"taps\":70,\"kept\":64, ... \"closestTwoMarksSec\":0}",
          "PROBLEM V2 storage full ...   {\"storageReallyFull\":true, ... \"newLabelStored\":false}",
          "OK      V4 customer copy: switches saved as ON by hand still do nothing",
          "PROBLEM V8 ...   percentages grow faster than the library: about 0.4% at 200 songs, 2% at 500, 5% at 1000, 20% at 2000 (your numbers will differ with your machine; the SHAPE is what matters)",
          "OK      E page errors during the probe",
          "6 problem(s) found of 9"],
  fail_means="Each PROBLEM is a real finding, and each OK is a worry that was checked and ruled out. They are not equally serious: V2 (a save that looks fine and is lost) is the serious one. For each PROBLEM write what a person would see, how likely it is, and the smallest fix. If your run shows MORE or FEWER problems than the list above, say so and paste the extra lines.",
  prove=[("Run the probe on the OLDER build A59, which has no STYLE DNA button. It must NOT pretend all is well.", "node cue-tests/a60/a60_verifier_probe.cjs test-copies/prototype-all/BAD-D_PROTO_A59.html test-copies/prototype-all/BAD-D_DJ_MASTER_A59_CUSTOMER.html . --out probe_a59.json", "PROBLEM V1 (\"STYLE DNA button never turned on\") and PROBLEM V2/V3/V5/V6/V7 (an error: no button to click). V4, V8 and E read OK, because there is nothing to leak or repaint. The last line says \"2 problem(s) found of 5\".")],
  where=[f"grep -n 'function dnaSave' {BUILD}   (V2 and V3)", f"grep -n 'setInterval(dnaPaintAll' {BUILD}   (V8: it repaints every second, and for every song row it searches the whole library)", f"grep -n 'function dnaPaintList' {BUILD}   (V8)"],
  hint=["V2: check whether `dnaWrite(o)` worked before closing the sheet, and show a message when it did not.", "V8: build a lookup table of the library once per repaint (instead of searching it for every row), and repaint only when something changed, not every second.", "V5: a label is filed under the song's fingerprint PLUS its file name. If you want a renamed copy to share the label, file it under the fingerprint alone (decide with Daniel: two different songs can share a name, and some people want separate labels per file)."]),
]
# browser cards 2 and 3 are filled in by fill_browser_expect.py after the verifier's own run

def md():
    o = []
    o.append("# A60 test cards for the Cue bots\n")
    o.append("Written 8 Dec 2026 by the verifier (Claude) at Daniel's request: *\"build an array of tests for the bots ... make sure they can comprehend it\"*.\n")
    o.append("## Read this first (2 minutes)\n")
    o.append("1. **What you are testing.** Build A60 of Daniel's DJ app has two new things: **STYLE DNA** (Daniel labels each song's style, and taps SWITCH-UP where it changes) and **detector pack 5** (five new measurements of a song). Both only log or label: they change no sound.")
    o.append("2. **What you need.** A copy of the repository `bad_d_meomory` at commit `8a704539` or newer, and **Node** (version 20 or newer; check with `node -v`). The Node cards need **no browser and no install**.")
    o.append("3. **One setup step.** Save the attached file `a60_bot_suite.cjs` into the repo as `cue-tests/a60/a60_bot_suite.cjs` (make the folder if it is missing). Do not change it.")
    o.append("4. **How to read the answers.** Each line starts with a word:")
    o.append("   - `PASS` = the build does the right thing.")
    o.append("   - `FAIL` = a **real problem in the build**, not in your setup. Copy the whole line into RESULT.md.")
    o.append("   - `FYI` = a fact to report. It is neither good nor bad until you say what it means for Daniel.")
    o.append("5. **Do not edit the real build files.** If a card says to try a fix, copy the file to `/tmp` first and edit the copy.")
    o.append("6. **Never use Daniel's songs.** The tests use made-up songs and made-up phones. Nothing here needs any music from Daniel.")
    o.append("7. **If something does not match the card,** do not guess. Write down what you ran, what you saw, and what you expected, and email Daniel's address.\n")
    o.append("## How to hand in a card (the usual Cue rules)\n")
    o.append("- Work on a private branch `cue/<card id in lower case>` (for example `cue/cue-a60-dna-save`).")
    o.append("- Hand in three files: `RESULT.md` (what you ran, what you saw, what it means, in plain words), `result.json` (the file the command wrote), and **ONE re-run command** the verifier can paste to get the same answer.")
    o.append("- Then post `CUE RESULT <card id>` on issue #138. Claude re-runs every result. A PASS with no re-run command scores 0.")
    o.append("- **A card that ends in FAIL is not a failed job.** Finding and explaining a real problem is exactly the job. A card that you cannot run is only a problem if you do not say why.\n")
    o.append("## RESULT.md template (copy it)\n")
    o.append("```\nCard: <card id>\nBuild: A60 (3d4c22e5d2c5) at commit <the commit you used>\nCommand I ran: <paste>\nWhat I saw: <paste the lines that start with PASS, FAIL or FYI>\nIn plain words: <2 to 4 sentences: what is wrong or right, and who it matters to>\nWhere in the build: <file, line number, a copy of the line>   (only for FAIL)\nSmallest fix I would suggest: <one or two sentences>   (only for FAIL)\nProof my test works: <the 'prove it' check you ran and what it showed>\nRe-run command: <ONE command>\n```\n")
    o.append("## The cards\n")
    for c in cards:
        o.append(f"### {c['id']}: {c['title']}\n")
        o.append(f"- **Needs:** {'Node only (no browser)' if c['kind']=='node' else 'a browser (Playwright with Chromium); only bots that confirmed a browser'}   **Effort:** {c['effort']}")
        o.append(f"- **What this checks:** {c['purpose']}")
        o.append(f"- **Why Daniel cares:** {c['why']}\n")
        o.append("**Run** (from the repo root):\n")
        for r in c['run']: o.append(f"```\n{r}\n```")
        o.append("**You should see (on A60 today):**\n")
        o.append("```\n" + "\n".join(c['expect']) + "\n```")
        o.append(f"**If you see FAIL:** {c['fail_means']}\n")
        o.append("**Prove your test works (do this once, put the answer in RESULT.md):**\n")
        for (what, cmd, exp) in c['prove']:
            o.append(f"- {what}\n  ```\n  {cmd}\n  ```\n  Expected: {exp}")
        if c['where']:
            o.append("\n**Where to look in the build:**\n")
            for w in c['where']: o.append(f"- `{w}`")
        if c.get('hint'):
            o.append("\n**Hint (read it only after you have tried yourself):**\n")
            for h in c['hint']: o.append(f"- {h}")
        o.append("")
    return "\n".join(o)

open("CUE_TEST_CARDS_A60.md", "w", encoding="utf-8").write(md() + "\n")
json.dump({"suite": "a60", "build": {"id": ID, "file": BUILD, "customer": CUST}, "cards": cards}, open("cards.json", "w"), indent=2)
print("cards:", len(cards))
