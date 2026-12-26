# Family Allergy Checker

## What this is
A web app (installable to the iPhone home screen as a PWA) that checks a grocery item's ingredients against three family members' allergies. It shows a result for each person (Safe, Avoid or Unsure) with the exact ingredients behind it, plus an overall line such as "Mom can't have it, Dad might not, Brandon can have it."

A working prototype (paste-in ingredient list only) lives at https://claude.ai/artifact/Q6oBpHYb3jNYwmhR4swcm9. Its look is the target aesthetic: dark iPhone-widget tiles over a sage topographic wallpaper, big condensed numerals (Barlow Condensed), green/orange/red status colors.

## Files in this folder
- `rules.json`: all allergy rules, per-person settings and the heads-up list. Edit this to change behavior. No code change needed.
- `analyze.mjs`: the pure rule engine (no DOM, no network). `createEngine(rules)(text)` returns per-person status and findings.
- `web/`: the app around the engine.
  - `index.html`, `app.css`, `app.js`: the page. `app.js` only draws; it never decides a status.
  - `sw.js`: the service worker. Keeps one complete saved copy of the app for offline use.
  - `updates.js`: decides when a downloaded update takes over.
  - `barcode.js`: checks and converts barcode numbers. `lookup.js`: finds ingredient lists. `scanner.js`: camera and barcode photos.
  - `cropper.js`: choosing the part of a label photo. `ocr.js`: reads the words. `label.js`: turns them into an ingredient list.
  - `vendor/tesseract/`: the text reader (tesseract.js 7.0.0, about 7 MB). It runs on the phone, works offline, and never uploads the photo.
  - `vendor/zxing/`: the barcode reader (zxing-wasm 3.1.9), kept in the app so nothing loads from a third party.
  - `manifest.webmanifest`, `icons/`, `fonts/`: home screen name, icons and the bundled Barlow Condensed font.
- `functions/usda.js`: a small Cloudflare function that adds the private USDA key to lookups.
- `scripts/`: `build.mjs` makes `dist/`, `serve.mjs` previews it, `icons.mjs` redraws the icons.
- `tests/`: 226 logic tests and 27 browser tests. Keep them green. Add a case for every rule change.
- `dist/`: generated. This is the only folder that goes online. Never edit it by hand.

## Commands (Node 22 or newer, no packages to install)
- `npm test`: engine, barcode, lookup and label tests.
- `npm run build`: the same tests, then `dist/`. A failing test stops the build.
- `npm start`: build, then preview at http://localhost:8080
- `npm run test:app`: browser tests. Needs Playwright.

## How updates reach the phone
1. The build hashes every file into one version and writes it into `sw.js`. Any edit, even one word in `rules.json`, makes a new version.
2. The app looks for a changed `sw.js` when it opens and each time it returns to the front.
3. The new version downloads completely in the background, and each file is checked against its hash. If anything is missing or mismatched, the old version stays.
4. It takes over right away, or on the next press of Check if someone is typing. The text is kept and checked again.

A phone with no signal uses the last version it saved. The version is shown at the bottom of the app.

## How a scan works
1. The camera must read the same number twice, and its check digit must be right. Store labels and coupons are refused, because stores reuse those numbers.
2. Open Food Facts is asked first, then USDA. Only the barcode number is sent. A reply counts only if its barcode matches.
3. A list that looks whole is checked right away. One that looks cut off, unfinished or not in English is shown but not checked until someone presses Check.
4. Open Food Facts allergen and "may contain" tags are added to the list. Its gluten tag counts as uncertain, because it is often a guess made from oats.
5. The databases often leave out "may contain" lines, so every looked-up product says to compare it with the package.

## How a label photo works
1. Someone picks a photo and drags a box around the ingredient list.
2. The app evens out shadows, then reads the picture twice in two different ways. One reading can drop whole lines without a sign, so words only the other reading saw are listed as "Maybe missed".
3. Text that is not part of the list is left out and named. A line that mentions an allergen warning is never left out.
4. **Nothing is checked until someone compares the text with the photo and presses Check.** Keep it that way.

### USDA key
Get a free key at https://fdc.nal.usda.gov/api-key-signup and add it in Cloudflare under Settings > Variables and Secrets as a secret named `USDA_KEY`, then redeploy. Never put it in a file here. Without it, the app uses USDA's shared demo key, which often runs out.

## Hosting
Suggested: a private GitHub repository connected to Cloudflare Pages, so every push builds and goes live. Any static HTTPS host works, at the top of an address or in a subfolder. Build command `npm run build`, output folder `dist`. The host must not rewrite `.js`, `.mjs`, `.css` or `.json` files, because changed files fail the hash check and updates stop arriving. The site is public to anyone with the address, and it names family members and their allergies.

## The people and their rules
- **Mom:** potato, tapioca/cassava (latex-linked, but latex-linked fruits are fine), corn, nuts (peanuts and tree nuts; coconut and nutmeg are fine), peas (other legumes are fine), gluten, pears. Only Red Star yeast is safe, so any other yeast is Unsure. Caramel color or coloring is Avoid (corn). Plain caramel is Unsure (corn).
- **Dad:** dairy, gluten. Strict: anything uncertain about gluten makes him Unsure.
- **Brandon:** dairy, gluten. Listed gluten ingredients are Avoid. Oats are ignored entirely. Other uncertain gluten items and "may contain wheat" lines are shown as notes and do not change his result.
- **Everyone:** coloring with no named source is Unsure. Named colors such as Red 40 stay in the heads-up list.

## Result logic (do not change without asking)
- **Avoid:** a listed ingredient matches an allergy.
- **Unsure:** a hidden or ambiguous source (unnamed starch, dextrose, citric acid, and so on) or a "may contain" / shared-facility line.
- **Safe:** nothing flagged. This never means confirmed safe. Always show the reminder to read the label.
- **Labeled gluten free:** bread, crackers, cookies, cake, tortillas and similar foods (the `cleared` list in `rules.json`) do not count as gluten when "gluten free" comes just before them. They show as a note. The claim clears only that food, so wheat or another flagged ingredient beside it still counts. This includes oats, soy sauce and unnamed starch. Unnamed starch is still Unsure for Mom, because it can be corn, potato or tapioca.
- **Not recognized:** an ingredient on neither the allergy lists nor the known-harmless list is Unsure for everyone. The lists are under `unknown` in `rules.json`. Heads-up items count as known. A heading such as "Filling (sugar, salt)" is judged by its contents.
- **Heads-up tile:** natural flavors, spices, seed oils and similar "bad for you" items show separately and never change a result.
- A wrong "Safe" is the worst failure. When in doubt, Unsure.

## What to build next, in order
1. **Installable web app (PWA)** (built; not hosted yet, not yet tried on a real iPhone)**:** manifest, icons, offline shell. Host it somewhere with HTTPS. The page must update when the code is redeployed.
2. **Barcode scanning with the camera** (built; not yet tried on a real iPhone)**:** use a JS library (ZXing or html5-qrcode). iOS Safari has no BarcodeDetector.
3. **Ingredient lookup by barcode** (built; both databases tested live)**:** Open Food Facts first, USDA FoodData Central branded foods as a second source. Show which source the list came from and its last-updated date. If a product isn't found or the list looks incomplete, say so and fall back to pasting the list.
4. **Photo of the ingredient label** (built; tested on 12 real package photos, not yet on a real iPhone)**:** text recognition as a fallback.
5. **Edit rules in the app:** let Brandon add or remove terms and see the change applied, without a new release.

## Rules for working on this
- The rule engine stays pure and keeps passing its tests.
- Every flagged ingredient shows the reason and where the rule came from. The rule list is a draft from general allergen-guide knowledge and has not been checked against sources. Note this in the UI until it is.
- Do not add a live web search on each scan. Use the product databases for ingredient lists and the fixed rules for decisions.
