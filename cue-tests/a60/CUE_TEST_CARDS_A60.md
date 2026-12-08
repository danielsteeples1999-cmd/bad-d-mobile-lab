# A60 test cards for the Cue bots

Written 8 Dec 2026 by the verifier (Claude) at Daniel's request: *"build an array of tests for the bots ... make sure they can comprehend it"*.

## Read this first (2 minutes)

1. **What you are testing.** Build A60 of Daniel's DJ app has two new things: **STYLE DNA** (Daniel labels each song's style, and taps SWITCH-UP where it changes) and **detector pack 5** (five new measurements of a song). Both only log or label: they change no sound.
2. **What you need.** A copy of the repository `bad_d_meomory` at commit `8a704539` or newer, and **Node** (version 20 or newer; check with `node -v`). The Node cards need **no browser and no install**.
3. **One setup step.** Save the attached file `a60_bot_suite.cjs` into the repo as `cue-tests/a60/a60_bot_suite.cjs` (make the folder if it is missing). Do not change it.
4. **How to read the answers.** Each line starts with a word:
   - `PASS` = the build does the right thing.
   - `FAIL` = a **real problem in the build**, not in your setup. Copy the whole line into RESULT.md.
   - `FYI` = a fact to report. It is neither good nor bad until you say what it means for Daniel.
5. **Do not edit the real build files.** If a card says to try a fix, copy the file to `/tmp` first and edit the copy.
6. **Never use Daniel's songs.** The tests use made-up songs and made-up phones. Nothing here needs any music from Daniel.
7. **If something does not match the card,** do not guess. Write down what you ran, what you saw, and what you expected, and email Daniel's address.

## How to hand in a card (the usual Cue rules)

- Work on a private branch `cue/<card id in lower case>` (for example `cue/cue-a60-dna-save`).
- Hand in three files: `RESULT.md` (what you ran, what you saw, what it means, in plain words), `result.json` (the file the command wrote), and **ONE re-run command** the verifier can paste to get the same answer.
- Then post `CUE RESULT <card id>` on issue #138. Claude re-runs every result. A PASS with no re-run command scores 0.
- **A card that ends in FAIL is not a failed job.** Finding and explaining a real problem is exactly the job. A card that you cannot run is only a problem if you do not say why.

## RESULT.md template (copy it)

```
Card: <card id>
Build: A60 (3d4c22e5d2c5) at commit <the commit you used>
Command I ran: <paste>
What I saw: <paste the lines that start with PASS, FAIL or FYI>
In plain words: <2 to 4 sentences: what is wrong or right, and who it matters to>
Where in the build: <file, line number, a copy of the line>   (only for FAIL)
Smallest fix I would suggest: <one or two sentences>   (only for FAIL)
Proof my test works: <the 'prove it' check you ran and what it showed>
Re-run command: <ONE command>
```

## The cards

### CUE-A60-IDENTITY: Is it the right build, and is the customer copy safe?

- **Needs:** Node only (no browser)   **Effort:** S (5 minutes)
- **What this checks:** Check that the A60 file is really A60, and that the customer copy cannot switch on the new test features (STYLE DNA and the detector pack).
- **Why Daniel cares:** Customers must never get half-built test features. A saved setting on a customer's phone must not be able to turn them on.

**Run** (from the repo root):

```
node cue-tests/a60/a60_bot_suite.cjs --build test-copies/prototype-all/BAD-D_PROTO_A60.html --customer test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html --id 3d4c22e5d2c5 --only T01,T02,T03 --out result.json
```
**You should see (on A60 today):**

```
PASS T01 ...
PASS T02 ...
PASS T02b ...
PASS T02c ...
PASS T03 ...
SUMMARY pass=5 fail=0 fyi=0
```
**If you see FAIL:** A FAIL here is serious: a test feature could reach customers. Report it first and say which line failed.

**Prove your test works (do this once, put the answer in RESULT.md):**

- Use the OLDER build (A59). It has no STYLE DNA, so T03 must FAIL.
  ```
  node cue-tests/a60/a60_bot_suite.cjs --build test-copies/prototype-all/BAD-D_PROTO_A59.html --id 3d4c22e5d2c5 --only T01,T02,T03
  ```
  Expected: FAIL T01, FAIL T02c and FAIL T03
- Break a COPY of the customer file on purpose (never the real one). T02 and T02b must FAIL.
  ```
  sed 's/"detPackLab", "styleDnaLab"\]/"detPackLab"]/' test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html > /tmp/cust_broken.html ; node cue-tests/a60/a60_bot_suite.cjs --build test-copies/prototype-all/BAD-D_PROTO_A60.html --customer /tmp/cust_broken.html --id 3d4c22e5d2c5 --only T02
  ```
  Expected: FAIL T02 and FAIL T02b

**Where to look in the build:**

- `grep -c 3d4c22e5d2c5 test-copies/prototype-all/BAD-D_PROTO_A60.html   (must print 1)`
- `grep -o 'forced off\*/.*' test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html | head -c 1500   (the list must end with "detPackLab", "styleDnaLab")`

### CUE-A60-DNA-SAVE: Does STYLE DNA save what the person picked, and say so when it cannot?

- **Needs:** Node only (no browser)   **Effort:** M (20 minutes)
- **What this checks:** Test the SAVE button of STYLE DNA: a normal save, picking many styles, and a phone with no room left.
- **Why Daniel cares:** Daniel labels songs by hand to teach the machine. If a label is lost without a word, he loses his time and the machine learns from wrong data.

**Run** (from the repo root):

```
node cue-tests/a60/a60_bot_suite.cjs --build test-copies/prototype-all/BAD-D_PROTO_A60.html --customer test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html --id 3d4c22e5d2c5 --only T04,T05,T06 --out result.json
```
**You should see (on A60 today):**

```
PASS T04 ...
FAIL T05 ...  (picked 10, kept 8)
FAIL T06 ...  (returned undefined, threw false)
FAIL T06b ...  (1 row(s) written: style_dna)
PASS T06c ...
SUMMARY pass=2 fail=3 fyi=0
```
**If you see FAIL:** These 3 FAILs are KNOWN problems the verifier found in A60 (8 Dec). They are real problems in the build, not in your setup. Your job is to confirm them, point to the exact code, and describe the smallest fix. Do NOT edit the real build.

**Prove your test works (do this once, put the answer in RESULT.md):**

- Make a COPY of the build with the three problems fixed. All three must turn into PASS (the verifier's own fixed copy passed 18 of 18 checks). Only edit the COPY in /tmp.
  ```
  cp test-copies/prototype-all/BAD-D_PROTO_A60.html /tmp/A60_fixed.html   then edit /tmp/A60_fixed.html (see WHERE TO LOOK), then: node cue-tests/a60/a60_bot_suite.cjs --build /tmp/A60_fixed.html --only T04,T05,T06
  ```
  Expected: PASS for T04, T05, T06, T06b, T06c

**Where to look in the build:**

- `grep -n 'function dnaSave' test-copies/prototype-all/BAD-D_PROTO_A60.html   (the SAVE code; look at the line that says fam.slice(0, 8) and the line that calls dnaWrite(o))`
- `grep -n 'const dnaWrite' test-copies/prototype-all/BAD-D_PROTO_A60.html   (it returns false when the phone is full, but dnaSave never looks at that answer)`

**Hint (read it only after you have tried yourself):**

- T05: the line `r.fam = fam.slice(0, 8)` silently drops the 9th pick onwards. Either keep up to 28, or stop the person at the limit in the sheet and tell them.
- T06 and T06b: `dnaWrite(o);` in dnaSave ignores the answer `false`. Make dnaSave stop and `return false` when the write fails, BEFORE it writes the decision row, so no row says a song was labelled when it was not. The sheet should then show a message such as "Could not save: the phone is full" (the app already says "device storage full" elsewhere, for songs).

### CUE-A60-DNA-SWITCHUP: Does SWITCH-UP mark the right moments, and only once each?

- **Needs:** Node only (no browser)   **Effort:** M (20 minutes)
- **What this checks:** Test the SWITCH-UP button (the person taps it where a song changes style): marks in order, nothing kept while stopped, the 64-mark limit, and accidental double taps.
- **Why Daniel cares:** Daniel counts how many times a song switches style. The machine reads these marks, so duplicate or lost marks make the count wrong.

**Run** (from the repo root):

```
node cue-tests/a60/a60_bot_suite.cjs --build test-copies/prototype-all/BAD-D_PROTO_A60.html --customer test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html --id 3d4c22e5d2c5 --only T07 --out result.json
```
**You should see (on A60 today):**

```
PASS T07 ...
PASS T07b ...
FYI  T07c ...  (kept 64 of 70)
FAIL T07d ...  (kept 2 marks)
SUMMARY pass=2 fail=1 fyi=1
```
**If you see FAIL:** T07d is a KNOWN problem: two taps 0.06 seconds apart (an accidental double tap) create two marks. Confirm it, find the code, and describe the smallest fix (for example: ignore a tap that is less than half a second after the last one). T07c is information only: say what happens to the oldest marks after 64.

**Prove your test works (do this once, put the answer in RESULT.md):**

- In a COPY of the build, add the fix from your description. T07d must turn into PASS and T07, T07b must stay PASS.
  ```
  cp test-copies/prototype-all/BAD-D_PROTO_A60.html /tmp/A60_fixed.html   then edit /tmp/A60_fixed.html, then: node cue-tests/a60/a60_bot_suite.cjs --build /tmp/A60_fixed.html --only T07
  ```
  Expected: PASS for T07, T07b and T07d

**Where to look in the build:**

- `grep -n 'function dnaMark' test-copies/prototype-all/BAD-D_PROTO_A60.html   (the SWITCH-UP code; note .slice(-64))`

**Hint (read it only after you have tried yourself):**

- T07d: before adding a mark, look at the last mark. If its time is less than 0.5 seconds before this tap, return without adding another.

### CUE-A60-DNA-KEYS-TEXT: Are labels stored under the right name, shown right, and safe to display?

- **Needs:** Node only (no browser)   **Effort:** S (10 minutes)
- **What this checks:** Check how a label is filed (song name plus a fingerprint), that the deck and the song list agree, that a hostile song name cannot do harm, that the words and times on screen read right, and that all 28 styles are there.
- **Why Daniel cares:** A label filed under the wrong key looks lost. A song name is typed by someone else, so it must never be able to run code.

**Run** (from the repo root):

```
node cue-tests/a60/a60_bot_suite.cjs --build test-copies/prototype-all/BAD-D_PROTO_A60.html --customer test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html --id 3d4c22e5d2c5 --only T08,T09,T10,T11,T12 --out result.json
```
**You should see (on A60 today):**

```
FYI  T08 ...
PASS T08b ...
FYI  T08c ...
PASS T09 ...
FYI  T09b ...
PASS T10 ...
PASS T10b ...
PASS T11 ...
PASS T11b ...
FYI  T12 ...
SUMMARY pass=6 fail=0 fyi=4
```
**If you see FAIL:** A FAIL on T09 (text safety) is serious. FYI lines are facts to report: T08 and T08c are about keys that are shared or change; T12 lists what leaves the phone (the song FILE NAME and the typed Suno words). Say in plain words whether each one could surprise Daniel.

**Prove your test works (do this once, put the answer in RESULT.md):**

- A COPY with the escaper broken must FAIL T09.
  ```
  python3 -c "s=open('test-copies/prototype-all/BAD-D_PROTO_A60.html',encoding='utf-8').read(); i=s.index('const dnaEsc'); j=s.index(chr(10),i); open('/tmp/A60_bad.html','w',encoding='utf-8').write(s[:i]+'const dnaEsc = t => String(t == null ? \"\" : t);'+s[j:])" ; node cue-tests/a60/a60_bot_suite.cjs --build /tmp/A60_bad.html --only T09
  ```
  Expected: FAIL T09

**Where to look in the build:**

- `grep -n 'const dnaKeyOfDeck' test-copies/prototype-all/BAD-D_PROTO_A60.html`
- `grep -n 'const dnaEsc' test-copies/prototype-all/BAD-D_PROTO_A60.html`

### CUE-A60-DET5-CARDS: Do the five new detectors give the right answers, and did the old ones stay the same?

- **Needs:** Node only (no browser)   **Effort:** S (10 minutes, mostly waiting)
- **What this checks:** Run the builder's own known-answer cards for detector pack 5 (does the tempo fit the drums, sub-bass, key clarity, clashing notes, loudness range) and check packs 1 to 4 give exactly the numbers they gave before.
- **Why Daniel cares:** The new detectors only help if they read made-up songs with known answers correctly. If adding them changed the old ones, something broke.

**Run** (from the repo root):

```
node cue-tests/a60/a60_bot_suite.cjs --build test-copies/prototype-all/BAD-D_PROTO_A60.html --customer test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html --id 3d4c22e5d2c5 --only T13,T14 --out result.json
```
**You should see (on A60 today):**

```
PASS T13 ...
PASS T13b ...
PASS T14 ...
SUMMARY pass=3 fail=0 fyi=0
```
**If you see FAIL:** A FAIL means a detector reads a made-up song wrongly, or an old detector changed. Copy the failing detector name and its numbers into RESULT.md.

**Prove your test works (do this once, put the answer in RESULT.md):**

- Run the cards of the OLD pack alone and the NEW pack alone to see the two sets separately.
  ```
  node tools/detectors/score.cjs --pack4   then   node tools/detectors/score.cjs --pack5
  ```
  Expected: '=== detector score cards: ALL PASS' at the end of each

**Where to look in the build:**

- `ls tools/detectors   (score.cjs, same_answers.cjs, testset.cjs)`

### CUE-A60-RECHECK: Run all of the above again on the next build

- **Needs:** Node only (no browser)   **Effort:** S (10 minutes)
- **What this checks:** When the builder sends a newer build (A61 or later) run the same suite on it and say what changed: what is fixed, what is still failing, and anything new.
- **Why Daniel cares:** A fix only counts when the test that found the problem now passes, and nothing that used to pass has started failing.

**Run** (from the repo root):

```
node cue-tests/a60/a60_bot_suite.cjs --build <NEW BUILD FILE> --customer <NEW CUSTOMER FILE> --id <NEW BUILD ID> --out result_new.json
```
**You should see (on A60 today):**

```
a table: each check, its status on A60, its status on the new build
```
**If you see FAIL:** Any check that was PASS on A60 and is FAIL now is a regression: report it first.

**Prove your test works (do this once, put the answer in RESULT.md):**

- Run the same suite on A60 again: the answers must be identical to your earlier result.json (no times or dates are written into it).
  ```
  node cue-tests/a60/a60_bot_suite.cjs --build test-copies/prototype-all/BAD-D_PROTO_A60.html --customer test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html --id 3d4c22e5d2c5 --out result_again.json ; diff result.json result_again.json
  ```
  Expected: no output from diff

### CUE-A60-BROWSER-PROBE: (browser) Try STYLE DNA like a person would: a full phone, many styles, a big library

- **Needs:** a browser (Playwright with Chromium); only bots that confirmed a browser   **Effort:** M (30 minutes)
- **What this checks:** In a real browser (a phone-sized window), label songs and press SWITCH-UP the way a person would, and look at the awkward cases: a phone with no room left, ten styles picked, 70 quick taps, a renamed song, the Escape key, a library of up to 2,000 songs, and the customer copy.
- **Why Daniel cares:** The Node cards test the code. This tests what a person sees. The worst case is a label that looks saved and is not.

**Run** (from the repo root):

```
node cue-tests/a60/a60_verifier_probe.cjs test-copies/prototype-all/BAD-D_PROTO_A60.html test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html . --out probe.json
```
**You should see (on A60 today):**

```
OK      V1 early label survives the app finishing the song
PROBLEM V7 Escape closes the sheet   {"sheetStillOpenAfterEscape":true}
PROBLEM V3 ten styles picked ...   {"picked":10,"kept":8 ...}
PROBLEM V5 the same song under a new name keeps its label   (the renamed copy shows DNA, not DNA ✓)
PROBLEM V6 70 SWITCH-UP taps ...   {"taps":70,"kept":64, ... "closestTwoMarksSec":0}
PROBLEM V2 storage full ...   {"storageReallyFull":true, ... "newLabelStored":false}
OK      V4 customer copy: switches saved as ON by hand still do nothing
PROBLEM V8 ...   percentages grow faster than the library: about 0.4% at 200 songs, 2% at 500, 5% at 1000, 20% at 2000 (your numbers will differ with your machine; the SHAPE is what matters)
OK      E page errors during the probe
6 problem(s) found of 9
```
**If you see FAIL:** Each PROBLEM is a real finding, and each OK is a worry that was checked and ruled out. They are not equally serious: V2 (a save that looks fine and is lost) is the serious one. For each PROBLEM write what a person would see, how likely it is, and the smallest fix. If your run shows MORE or FEWER problems than the list above, say so and paste the extra lines.

**Prove your test works (do this once, put the answer in RESULT.md):**

- Run the probe on the OLDER build A59, which has no STYLE DNA button. It must NOT pretend all is well.
  ```
  node cue-tests/a60/a60_verifier_probe.cjs test-copies/prototype-all/BAD-D_PROTO_A59.html test-copies/prototype-all/BAD-D_DJ_MASTER_A59_CUSTOMER.html . --out probe_a59.json
  ```
  Expected: PROBLEM V1 ("STYLE DNA button never turned on") and PROBLEM V2/V3/V5/V6/V7 (an error: no button to click). V4, V8 and E read OK, because there is nothing to leak or repaint. The last line says "2 problem(s) found of 5".

**Where to look in the build:**

- `grep -n 'function dnaSave' test-copies/prototype-all/BAD-D_PROTO_A60.html   (V2 and V3)`
- `grep -n 'setInterval(dnaPaintAll' test-copies/prototype-all/BAD-D_PROTO_A60.html   (V8: it repaints every second, and for every song row it searches the whole library)`
- `grep -n 'function dnaPaintList' test-copies/prototype-all/BAD-D_PROTO_A60.html   (V8)`

**Hint (read it only after you have tried yourself):**

- V2: check whether `dnaWrite(o)` worked before closing the sheet, and show a message when it did not.
- V8: build a lookup table of the library once per repaint (instead of searching it for every row), and repaint only when something changed, not every second.
- V5: a label is filed under the song's fingerprint PLUS its file name. If you want a renamed copy to share the label, file it under the fingerprint alone (decide with Daniel: two different songs can share a name, and some people want separate labels per file).

