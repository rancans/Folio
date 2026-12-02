# Folio · fāze 0 (riska prototips)

Izmetamas kvalitātes, bet strādājošs prototips, lai iPhone tālrunī (iOS, instalēts uz sākuma ekrāna caur Safari) pārbaudītu riskus R1–R5. Bez būvēšanas rīkiem: tīrs HTML/CSS/JS (ES moduļi), bibliotēkas ir `vendor/`, izpildes laikā nav ārēju pieprasījumu.

## Palaišana lokāli

```sh
python3 -m http.server 8080      # vai: node tests/serve.js 8080
# atver http://localhost:8080/
```

Service worker darbojas tikai uz `localhost` vai HTTPS. Uz iPhone vajag HTTPS (piem. GitHub Pages: `https://<lietotājs>.github.io/folio/`) – visi ceļi ir relatīvi.

Testi (Chromium, Playwright): `node tests/run.js` (vai `node tests/run.js epub` – tikai atbilstošie). Testa faili (MP3, EPUB) tiek ģenerēti `tests/.fixtures/`. Tests ar īstu grāmatu izmanto `FOLIO_REAL_EPUB=/ceļš/uz/grāmatu.epub` un tiek izlaists, ja faila nav (grāmatu nekad nepievieno repozitorijam).

Krātuves aizmuguri testēšanai var piespiest ar `?backend=opfs-writable|opfs-worker|idb` (piem. `test-audio.html?backend=idb`).

Jaunai versijai: nomaini `VERSION` gan `sw.js`, gan `js/version.js` (tests pārbauda, ka sakrīt), un pievieno jaunus failus `FILES` sarakstā `sw.js`.

## Lapas

- `index.html` – saites uz testiem, build versija, SW statuss.
- `test-audio.html` – R1, R3: audio glabāšana OPFS, atskaņošana, Media Session, piezīmes, notikumu žurnāls.
- `test-epub.html` – R2: lasītājs ar **foliate-js** (epub.js ir izņemts 0.0.4). Iezīmēšana → piezīme ar CFI. Galvenē redzama versija. Poga “🖼” slēpj Internet Archive lapu skenējumus (`alt="Picture #N"`, lapas formas attēli).
  - **Saturs** – apakšējā lapa ar ligzdotu satura rādītāju (pašreizējā nodaļa iekrāsota, pieskāriens pārlec). “Pāriet uz lapu” izmanto grāmatas drukas lappušu sarakstu (`page-list`); statusā “lpp. 42 no 300” (vai “lpp. 42–43”, ja ekrānā ir lappuses robeža). Ja grāmatai lappušu saraksta nav – slīdnis “Pāriet uz vietu” (%).
  - **Augšējā josla** pārklāj grāmatu (lapas netiek pārkārtotas) un darbojas kā nolaižams atvilktnis: sākumā redzama, pēc pirmās lapas pāršķiršanas paslēpjas. Paslēptai joslai augšā redzams rokturis (pelēka svītriņa, ~44 px augsta pieskāriena zona): pavelc uz leju (vai pieskaries tam), lai atvērtu; atvērtu joslu pavelc uz augšu (vai pieskaries rokturim zem tās), lai aizvērtu. Vertikāla vilkšana citur virs grāmatas neko nedara, pieskāriens vidū arī ne. Stāvoklis netiek atcerēts.
- `test-share.html` – R4, R5: Markdown eksports un `#open=…&at=…` saites.
- `test-info.html` – ierīces atbalsts (OPFS, createWritable, persist, Media Session, SW).

## iPhone pārbaudes saraksts

Pirms sākuma: Safari → atver lapu → Kopīgot → “Pievienot sākuma ekrānam”. Visus testus dari **instalētajā lietotnē**, ja nav norādīts citādi. Pēc katra testa atver “Audio” → “Kopēt žurnālu” / “Ierīce” → “Kopēt” un saglabā rezultātu.

**R1 – fona atskaņošana**
- [ ] Pievieno 3 failus (.mp3/.m4a/.m4b). Atskaņo, bloķē ekrānu, klausies 30 min. Atbloķē: vai skan? Žurnālā – vai ir `stalled`/`error`/`pause`, ko neizraisīji?
- [ ] Pāreja starp failiem bloķētā ekrānā: pārtin 1. failu ~20 s pirms beigām, bloķē ekrānu; vai 2. un 3. fails sākas paši? (žurnālā `ended` → `src · auto → …` → `play`).
- [ ] Bloķēšanas ekrāna un austiņu vadība: play/pause, ±15/30 s, iepriekšējais/nākamais, slīdnis (seekto). Vai rāda nosaukumu un ikonu?
- [ ] Ienākošs zvans (vai Siri/modinātājs) atskaņošanas laikā: vai pēc zvana var turpināt (no bloķēšanas ekrāna)? Ko rāda žurnāls?
- [ ] Piezīme: “Piezīme” poga aptur, laiks HH:MM:SS, saglabā; pieskaroties piezīmei – pārlec uz laiku.

**R2 – EPUB lasītājs un iezīmēšana (foliate-js)**
- [ ] Atver .epub, lapo: pieskāriens labajā/kreisajā malā (~30 % platuma), švīka pa kreisi/pa labi; A−/A+. Pieskāriens vidū un pieskāriens, kas noņem iezīmējumu, lapu nešķir.
- [ ] Ar attēliem bagāta grāmata (piem. Gutenberg “Pride and Prejudice” ar ilustrācijām): vai teksts un attēli nav izkropļoti? Ja ir – ekrānuzņēmums + “Ierīce” → “Kopēt”.
- [ ] Josla: pēc pirmās pāršķiršanas paslēpjas? Rokturis augšā redzams un netraucē lasīt? Pavelc no augšas uz leju – vai josla seko pirkstam un atveras; pavelc uz augšu – aizveras? Vertikāla švīka grāmatas vidū joslu neatver un iezīmēšanu netraucē?
- [ ] “Saturs”: vai nodaļu saraksts ir pareizs un pārlec uz nodaļu? “Pāriet uz lapu” (grāmatai ar drukas lappusēm, piem. Ignition!): ievadi 100 → vai statusā “lpp. 100 no …” un teksts atbilst?
- [ ] Iezīmē teikumu: vai mūsu poga “Piezīme” parādās zem iezīmējuma un nav aizsegta ar iOS izvēlni? Saglabā ar komentāru.
- [ ] Vai iezīmējums paliek dzeltens? Aizver lietotni pilnībā, atver vēlreiz: vai atver to pašu vietu, vai piezīme un iezīmējums saglabājušies?
- [ ] Pāršķir dažas lapas, “Piezīmes” → pieskaries piezīmei: vai pārlec uz pareizo vietu?

**R3 – lieli faili**
- [ ] Pievieno lielāko .m4b (500 MB–1 GB). Vai progress iet līdz 100 %, cik ilgi? Vai lietotne neaizveras (atmiņa)?
- [ ] Pieraksti “Krātuve”: aizmugure (`opfs-writable` / `opfs-worker` / `idb`), izmantots/kvota, “persisted”. Nospied “Pieprasīt pastāvīgu krātuvi”.
- [ ] Aizver lietotni (pavelc prom no lietotņu pārslēdzēja), atver vēlreiz: vai fails sarakstā, vai turpina no saglabātās pozīcijas?
- [ ] Pārtin uz vidu (slīdnis) – vai sāk skanēt ātri?
- [ ] Pēc dažām dienām: vai fails joprojām ir (iOS var dzēst neizmantotu datu krātuvi)?

**R4 – eksports uz Obsidian**
- [ ] “Eksports” → a) Kopīgot .md → Saglabāt failos → OneDrive/Max/00_Inbox. Vai fails nonāk ar `.md` paplašinājumu un pareizu saturu (garumzīmes)?
- [ ] Ja a) nestrādā: b) .txt, c) lejupielāde, d) kopēšana, e) `obsidian://` saite. Pieraksti, kas strādā un kāds rezultāts parādās laukā “Rezultāts”.
- [ ] Obsidian: vai frontmatter, virsraksti, `^f-xxxx` bloku ID un saites izskatās pareizi?

**R5 – saites atpakaļ uz lietotni**
- [ ] Obsidian telefonā pieskaries laika saitei (`[00:12:34](…#open=test-0001&at=754)`): vai atveras instalētā lietotne vai Safari? Lapā “Konteksts” rāda LIETOTNE/PĀRLŪKS un `open`/`at`.
- [ ] Salīdzini “Krātuves marķieri” un “Saglabātie faili” Safari un lietotnē – vai krātuve ir kopīga?
- [ ] Tas pats no Obsidian datorā (atvērsies datora pārlūkā – pārbaudi, ka lapa atveras un parsē saiti).

## Licences (vendor/)

- foliate-js – MIT (`vendor/foliate-js/LICENSE`, commit `vendor/foliate-js/COMMIT`)

Tikai testiem (netiek piegādāts lietotnē, nav SW kešā): JSZip 3.10.2 – MIT vai GPLv3 (`tests/vendor/jszip/LICENSE.markdown`), ar to ģenerē testa EPUB failus.
