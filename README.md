# Folio · 0.7.0

Personīga lasīšanas un klausīšanās lietotne iPhone tālrunim (PWA, instalē caur Safari → “Pievienot sākuma ekrānam”). Bez būvēšanas rīkiem: tīrs HTML/CSS/JS (ES moduļi), bibliotēkas ir `vendor/`, izpildes laikā nav ārēju pieprasījumu, darbojas bezsaistē.

## Palaišana lokāli

```sh
python3 -m http.server 8080      # vai: node tests/serve.js 8080
# atver http://localhost:8080/
```

Service worker darbojas tikai uz `localhost` vai HTTPS (piem. GitHub Pages) – visi ceļi ir relatīvi.

Testi (Chromium, Playwright, iPhone 15 emulācija): `node tests/run.js` (vai `node tests/run.js library` – tikai atbilstošie). Testa faili tiek ģenerēti `tests/.fixtures/` (vajag `ffmpeg`). Tests ar īstu grāmatu izmanto `FOLIO_REAL_EPUB=/ceļš/uz/grāmatu.epub` un tiek izlaists, ja faila nav (grāmatu nekad nepievieno repozitorijam). Krātuves aizmuguri var piespiest ar `?backend=opfs-writable|opfs-worker|idb`.

Jaunai versijai: nomaini `VERSION` gan `sw.js`, gan `js/version.js` (tests pārbauda, ka sakrīt) un pievieno jaunus failus `FILES` sarakstā `sw.js` (tests pārbauda, ka nekas nav aizmirsts). Atvērtā lietotne parāda “Pieejama jauna versija” → “Pārlādēt”.

## Uzbūve

- `index.html` + `js/app.js` – viena lapa ar maršrutiem: `#/library`, `#/book/<id>`, `#/audio/<id>`, `#/notes/<id>`, `#/settings` (piezīmes saitē var būt `?at=<cfi>` vai `?at=<fails>:<sek>`).
- `js/db.js` – IndexedDB `folio-app` (shēma 1): `sources`, `files`, `annotations`, `settings` (+ `blobs` – rezerves vieta failu baitiem). Lauku apraksts faila sākumā.
- `js/store.js` – failu baiti OPFS (vai IndexedDB), rakstīti 4 MB gabalos.
- `js/import.js` – “+”: katrs PDF → PDF avots (nosaukums/autors no PDF metadatiem, citādi faila nosaukums; vāks = 1. lappuse); katrs EPUB → grāmata (nosaukums, autors, vāks no grāmatas); visi kopā izvēlētie audio faili → viena audiogrāmata (kārtoti pēc nosaukuma; nosaukums/autors/vāks no ID3 vai MP4 birkām, citādi no failu nosaukumiem un krāsains vāks).
- `js/audio-engine.js` – viens `<audio>` visai lietotnei (atskaņošana turpinās, pārejot starp ekrāniem), nodaļas, ātrums, miega taimeris, Media Session, pozīcijas saglabāšana (ik 5 s, pauzē, aizverot/paslēpjot lietotni).
- `js/furthest.js` – “tālākās vietas” noteikums: vieta kļūst par tālāko tikai pēc ≥ 60 s (iestatījums `furthestThresholdSec`) nepārtrauktas klausīšanās; pārlēcieni, nodaļu maiņa un ātruma maiņa sāk skaitīšanu no jauna, bet tālāko vietu nekustina. Laiks skaitīts audio sekundēs (60 s pie 2× = 30 s pulksteņa laika); pauze skaitīšanu nepārtrauc.
- `js/screens/` – bibliotēka, lasītājs (makets Reader: nolaižamā josla ar “Aa”, Saturs ar “Pāriet uz lapu”, statuss apakšā, iezīmējuma poga “Izcelt | Piezīme”), atskaņotājs, piezīmes (makets Notes), iestatījumi, mini atskaņotājs.
- `js/note-sheet.js` – kopīgās piezīmes lapas daļas: birkas (#ideja #citāts #darbam + “+ cita”), grāmatas piezīmes lapa (citāts, komentārs, birkas, dzēst), darbību lapa.
- `js/drafts.js` – nepabeigtu piezīmju melnraksti (iestatījumos `noteDrafts`, tikai šajā ierīcē, rezerves kopijā nenonāk): saglabāti ≤ 300 ms pēc rakstīšanas un, lietotni paslēpjot/aizverot; atslēga = grāmata (jauna audio piezīme), grāmata + vieta (jauna grāmatas piezīme) vai piezīmes id (labošana).
- `js/export.js` – vienas grāmatas piezīmju eksports: Obsidian Markdown (`Autors – Nosaukums.md` mapē `50_Lasisana/…`, frontmatter, nodaļas, saites atpakaļ uz vietu, bloku id `^f-xxxx`), JSON, `obsidian://new` saite, kopīgošana (iOS kopīgošanas lapa) vai lejupielāde.
- `js/backup.js` – pilna rezerves kopija (viens JSON: avoti bez failiem, visas piezīmes arī dzēstās, iestatījumi), imports ar apvienošanu (jaunākā versija uzvar, atkārtots imports neko nemaina), “trūkst faila” ieraksti un to piesaiste, kad grāmatu pievieno vēlreiz, atgādinājuma loģika.
- `js/theme.js` – lietotnes tēma Auto/Gaiša/Tumša (`<html data-theme>`, statusa joslas krāsa `theme-color`; izvēle arī `localStorage`, lai pirmais kadrs jau ir pareizā krāsā).
- `js/pdf-book.js` – PDF kā foliate-js grāmata (fiksēts izkārtojums, viena lappuse ekrānā) ar pdf.js: fails tiek lasīts pa gabaliem (100+ MB PDF netiek nolasīts viss), lappuses zīmē tikai, kad tās parādās, pdf.js darbs notiek worker; teksta slānis iezīmēšanai, izcēlumi kā taisnstūri lappuses daļās. Saturs = PDF grāmatzīmes (outline).
- `js/epub-foliate.js` – foliate-js adapteris: tēmas (Gaiša/Sēpija/Tumša), rindstarpa, malas, izcēlumi, lapu pāršķiršana (īsa pāršķiršanas laikā pieskāriens tiek ielikts rindā; lielas nodaļas ielādes laikā – nē, statusā “Ielādē…”).
- `icons/` – ikonas: `icon-192/512` (any), `icon-maskable-192/512` (Android/Chromium, attēls drošajā 80 % aplī), `apple-touch-icon` 180/167/152/120 (iPhone/iPad), `favicon-32`.
- `lab/` – fāzes 0 riska testi (R1–R5) ar savu datu bāzi un YouTube prototips (`youtube.html`, `youtube-api.html`, `js/youtube.js`); nav kešatmiņā (tikai tiešsaistē), saite no iestatījumiem.

Dizains: `makets/project` (apstiprināts). Gaišais un tumšais režīms pēc sistēmas iestatījuma vai Iestatījumi → Izskats. Pieejamība: katrai pogai ir nosaukums, pieskāriena laukums ≥ 44 × 44 px (šaurākām pogām – neredzams paplašinājums), teksta kontrasts ≥ 4,5:1 abās tēmās (tāpēc zilā/sarkanā ir nedaudz tumšāka nekā iOS noklusējuma), redzams fokusa rāmis, “Samazināt kustību” atslēdz animācijas. Tests `accessibility:` to pārbauda visos ekrānos un lapās.

## Lietošana

- **Pievienot**: “+” bibliotēkā. Pirmajā reizē lietotne lūdz pastāvīgu krātuvi.
- **PDF**: lasītājs tas pats (josla ar rokturi, pieskāriens malās / pavilkšana / tastatūra šķir lappuses, Saturs no PDF grāmatzīmēm, “Pāriet uz lapu”). “Aa” → mērogs “Visa lapa” / “Pēc platuma”; ap lappusi – lietotnes tēma. Teksta PDF: iezīmē → “Izcelt” / “Piezīme” ar citātu. Skenētam PDF (bez teksta) – zīmuļa poga joslā (vai N) → “Piezīme lapai”. Saite `#/book/<id>?page=N` atver lappusi N; eksportā `### [lpp. N](saite)`, mape `50_Lasisana/PDF/`.
- **Tastatūra** (iPad/Mac/PC): lasītājā ←/→, ↑/↓, PageUp/PageDown, atstarpe (Shift+atstarpe – atpakaļ) šķir lapas, N – piezīme (iezīmētajam tekstam vai šai lapai); atskaņotājā atstarpe – atskaņot/pauze, ← 15 s atpakaļ, → 30 s uz priekšu, N – piezīme; Esc aizver jebkuru lapu.
- **Kļūdas**: ja krātuve pilna vai fails nav nolasāms, bibliotēkā paliek kartīte “Neizdevās pievienot” (citi faili tiek pievienoti, pusē palikušais izdzēsts); ja grāmatas fails pazudis (iOS to izdzēsa), lasītājs/atskaņotājs rāda “Fails nav atrasts” ar saiti uz piezīmēm. Iestatījumos aizņemtā vieta ar % un brīdinājums no 80 %.
- **Dzēst**: ilgi turi vāku (datorā – labā poga) → “Dzēst”. Piezīmes paliek, ja vien neatzīmē “Dzēst arī piezīmes”.
- **Meklēt/filtrēt**: meklē nosaukumos un autoros, kā arī piezīmēs (komentārs, citāts, `#birka`) – bez garumzīmēm un reģistra; sadaļa “Piezīmes” ved uz vietu grāmatā vai atskaņotājā. Visi/Grāmatas/Audio/Video.
- **Eksports**: piezīmju ekrāns → “Eksportēt uz Obsidian” (kopīgošanas lapa → “Saglabāt failos”), “JSON”, “Atvērt Obsidian” (krātuves nosaukums iestatījumos, noklusēti `Max`; ja saite > 60 KB – piedāvā kopīgot failu), “Kopēt”.
- **Rezerves kopija**: Iestatījumi → “Eksportēt visu” / “Importēt rezervi”. Failu baiti kopijā nav – trūkstošās grāmatas redzamas kā “Trūkst fails: …”, piezīmes saglabātas un pievienojas, kad grāmatu (ar to pašu nosaukumu un autoru) pievieno vēlreiz. Bibliotēkā atgādinājums, ja kopš kopijas piezīmes mainījušās un ir pagājušas ≥ 7 dienas vai mainītas ≥ 10 piezīmes (✕ paslēpj uz 3 dienām).

## 0.7.0 (audita labojumi)

- **Piezīmju melnraksti**: ierakstītais teksts, birkas un (audio) uztvertais laiks pēc −10 s tiek glabāti, līdz piezīmi saglabā vai atmet. Pieskāriens fonam vai Esc, kamēr ir teksts, lapu neaizver (tā pakustas); “Atcelt” ar tekstu jautā “Atmest piezīmi?” (Atmest / Turpināt rakstīt). Ja lietotne tika aizvērta, bibliotēkā kartīte “Nepabeigta piezīme · grāmata · vieta” → “Turpināt” (atver vietu un lapu; EPUB citāts no saglabātā CFI, atskaņošana netiek palaista) vai “Atmest”; atverot to pašu grāmatu – paziņojums ar “Turpināt”.
- **Neeksportētās piezīmes**: uz vāka un “Turpināt” kartītē “N jaunas”; piezīmju ekrānā “N neeksportētas piezīmes”. Bibliotēkā rinda “N piezīmes nav eksportētas · Eksportēt visu jauno” – visi faili vienā kopīgošanas lapā (ja kopīgot failus nevar – lejupielādes pa vienam); atcelšana neko neatzīmē.
- **Saites no eksporta** satur arī `&l=<vieta>&s=<nosaukums>`: ierīcē bez šīs grāmatas (vai pārlūkā, nevis instalētajā lietotnē) ekrāns “Šīs grāmatas nav šajā ierīcē” parāda grāmatu un vietu.
- EPUB lasītāja joslā zīmulis “Piezīme lapai”; izdzēstu piezīmi 5 s var “Atsaukt”; paziņojumi rindā (katrs ≥ 2,2 s); neatbalstīti faili – kartītē, nevis paziņojumā; miega taimeris iPhone nesola pakāpenisku apklušanu (skaļumu tur maina tikai pogas); meklēšana vairs nepārzīmē meklēšanas lauku.

### 10 minūšu pārbaude iPhone (0.7.0)

1. [ ] Iestatījumi: “Pastāvīga krātuve” = Jā, “Režīms” = instalēta lietotne.
2. [ ] Audio piezīme: tastatūra neaizsedz komentāra lauku un “Saglabāt”.
3. [ ] Bloķē ekrānu uz 2 min – atskaņošana turpinās un pāriet uz nākamo failu.
4. [ ] EPUB: iezīmē teikumu → “Piezīme” poga parādās zem iezīmējuma.
5. [ ] Pāršķir 20 lapas ar pieskārienu un pavilkšanu.
6. [ ] Lielākais PDF: pāršķir 20 lappuses.
7. [ ] Bibliotēka → “Eksportēt visu jauno” → OneDrive; datorā atver Obsidian un pārbaudi failus.
8. [ ] Telefonā pieskaries saitei eksportētajā failā – pieraksti, kur tā atveras (instalētā lietotne vai Safari).
9. [ ] Sāc piezīmi, ieraksti tekstu, pārslēdzies uz citu lietotni uz minūti / aizver Folio piespiedu kārtā, atver vēlreiz → “Nepabeigta piezīme” → “Turpināt” atjauno tekstu.

## Fāze 1 – pārbaude iPhone

- [ ] Instalē (Safari → Kopīgot → “Pievienot sākuma ekrānam”), atver no sākuma ekrāna.
- [ ] “+” → izvēlies EPUB: vai parādās vāks, nosaukums, autors? Pievieno 3 MP3 vienā reizē: vai tā ir viena audiogrāmata pareizā secībā? (Ja .m4b ir pelēks failu izvēlē – pieraksti.)
- [ ] Atver grāmatu un audiogrāmatu, palasi/paklausies, atgriezies: vai “Turpināt” un procenti pareizi? Mini atskaņotājs bibliotēkā?
- [ ] Aizver lietotni pilnībā, atver vēlreiz: vai viss saglabājies (faili, pozīcijas, piezīmes)?
- [ ] Lidmašīnas režīmā: vai lietotne atveras, grāmata atveras, audio skan?
- [ ] Iestatījumi: “Pastāvīga krātuve” – Jā/Nē? Tumšais režīms (sistēmas iestatījums) izskatās labi?

## YouTube prototips (Y0, `lab/`) – pārbaude iPhone

Izmēģinājuma lapa, nevis lietotnes daļa: lietotnes ekrāni, datu modelis un CSP nav mainīti. Iestatījumi → Laboratorija → “▶️ YouTube prototips”. Darbojas tikai tiešsaistē; piezīmes glabājas tikai šīs lapas `localStorage`.

- **A · Bez YouTube skripta** (`lab/youtube.html`): mūsu pašu iframe `youtube-nocookie.com/embed/…?enablejsapi=1&playsinline=1&origin=…`, sarunājas ar postMessage (`listening` → `infoDelivery`/`onStateChange`/`onError`; komandas `playVideo`, `pauseVideo`, `seekTo`, `setPlaybackRate`). Lapas CSP neļauj nevienu YouTube skriptu.
- **B · Oficiālais skripts** (`lab/youtube-api.html`): tā pati saskarne caur `YT.Player`; tikai šīs lapas CSP papildus atļauj `script-src https://www.youtube.com`.
- Saite: “Ielīmēt saiti” (starpliktuve) vai ielīmē pats; saprot `watch?v=`, `youtu.be/`, `shorts/`, `live/`, `embed/` un `t=`/`start=` (`90`, `1m30s`, `1h2m3s`).
- Rādījumi: laiks (aprēķināts no pēdējā ziņotā), ilgums, stāvoklis, ātrums, nosaukums, kanāls, ziņojumi sekundē, kļūdas kods latviski. “Piezīme šajā vietā” saglabā laiku piesitot un 1 s pēc pauzes.
- “Kopēt žurnālu” – pēdējie 30 notikumi un reklāmas pazīmes (ilguma maiņa, laika lēcieni vai stāvēšana pirmajās 30 s). Nosūti to pēc katra testa.

Pārbaude (abos režīmos, lapā ir tas pats saraksts):
- [ ] **Y1** Video atskaņojas lapā (ne pilnekrānā), laiks skrien.
- [ ] **Y2** Režīmā A darbojas pauze, −15/+30, “Uz sākumu” un ātrumi 1–2×.
- [ ] **Y3** Piezīmes laiks ir pareizs (±1 s); pieskāriens piezīmei atskaņo no tās vietas.
- [ ] **Y4** Parādās nosaukums (no atskaņotāja un oEmbed) un sīktēls.
- [ ] **Y5** Reklāma: kas notiek ar laiku un ilgumu (žurnāls).
- [ ] **Y6** Ainavā: video pa kreisi, vadība pa labi.

## Fāze 6b (PDF) – pārbaude iPhone

- [ ] “+” → izvēlies PDF (no Faili/OneDrive): vai bibliotēkā ir vāks (1. lappuse), nosaukums, “PDF”? Filtrs “Grāmatas” to rāda.
- [ ] Atver: lappuse ietilpst ekrānā, josla “Saturs · lpp. N no M · %”. Pieskaries labajai/kreisajai malai, pavelc pa kreisi/labi – lappuses šķiras. Liela PDF (100+ MB, ja ir) atveras dažās sekundēs un nesalūzt.
- [ ] Saturs: PDF grāmatzīmes (ja failā ir), “Pāriet uz lapu” ar numuru. “Aa” → “Pēc platuma”: lappuse platumā, var ritināt uz leju; izvēle paliek šim PDF.
- [ ] Teksta PDF: ilgi turi tekstu, iezīmē rindu → “Izcelt” (dzeltens) un “Piezīme” (citāts redzams). Pieskaries izcēlumam – atveras piezīme. Pēc aizvēršanas/atvēršanas izcēlums ir vietā arī pie cita mēroga.
- [ ] Skenēts PDF: iezīmēt nevar; zīmuļa poga joslā → “Piezīme lapai” ar “lpp. N”.
- [ ] Piezīmes → “Eksportēt uz Obsidian”: fails mapē `50_Lasisana/PDF/`, virsraksti `### [lpp. N]`; saite Obsidian atver PDF pareizajā lappusē.
- [ ] Aizver lietotni, atver: tā pati lappuse. Lidmašīnas režīmā PDF atveras.
- [ ] Iestatījumi → “Eksportēt visu” un “Importēt rezervi” ar PDF piezīmēm; dzēsts un atkal pievienots PDF atgūst piezīmes.
- Piezīme: pdf.js 5 vajag iOS 17.4 vai jaunāku. Saites PDF iekšienē (uz citām lappusēm/tīmekli) netiek atvērtas.

## Fāze 6 (pulēšana) – pārbaude iPhone

- [ ] Izdzēs Folio no sākuma ekrāna un instalē no jauna: vai ikona ir asa (bez melnām malām), nosaukums “Folio”? (iPad, ja ir: arī tur.)
- [ ] Iestatījumi → Izskats: Gaiša / Tumša / Auto. Vai visi ekrāni (bibliotēka, piezīmes, atskaņotājs, iestatījumi, lapas no apakšas) maina krāsas un statusa josla augšā arī? Aizver lietotni pilnībā un atver: vai izvēle paliek un nav balta/melna uzzibsnījuma? Grāmatas lapas krāsa (Aa) paliek sava.
- [ ] Auto + iPhone Vadības centrā pārslēdz tumšo režīmu, lietotnei esot atvērtai: vai pārslēdzas uzreiz?
- [ ] Ja ir Bluetooth tastatūra vai iPad ar tastatūru: lasītājā bultas/atstarpe/PageDown šķir lapas, N atver piezīmi, Esc aizver; atskaņotājā atstarpe, ←/→. Tab rāda zilu fokusa rāmi.
- [ ] Iestatījumi → Pieejamība → Kustība → “Samazināt kustību”: lapas no apakšas parādās bez slīdēšanas.
- [ ] Iestatījumi → Pieejamība → Teksta lielums (lielāks): vai teksts nekur netiek nogriezts?
- [ ] VoiceOver (ja vēlies): bibliotēkā pogas nolasa saprotami (“Pievienot failus”, “Iestatījumi…”, vāki ar nosaukumiem).
- [ ] Iestatījumi → Krātuve: “Izmantots … no … · N %” un josla; “Pastāvīga krātuve” Jā/Nē.
- [ ] Mēģini pievienot nederīgu failu (piem. PDF vai bojātu EPUB): saprotams paziņojums latviski.

## Fāze 5 (eksports, rezerves kopija) – pārbaude iPhone

- [ ] Grāmatai ar dažām piezīmēm (citāts + komentārs + birkas, arī viens tīrs izcēlums) un audiogrāmatai: piezīmes → “Eksportēt uz Obsidian” → kopīgošanas lapā “Saglabāt failos” → OneDrive / `Max/50_Lasisana/Gramatas` (audio: `…/Audiogramatas`). Vai faila nosaukums ir `Autors – Nosaukums.md`? Zem joslas parādās “Eksportēts: šodien HH:MM”.
- [ ] Datorā atver failu Obsidian: frontmatter (status, progress), nodaļu virsraksti, citāti, birkas kā Obsidian birkas, `^f-…` bloku id (saite `[[Fails#^f-xxxx]]` strādā).
- [ ] Pieskaries vietas saitei (`### [lpp. N]` / `### [00:12:34]`) Obsidian datorā – atveras Folio pārlūkā (GitHub Pages) pareizajā vietā (datorā grāmatas failu nav – sagaidāms “nav atrasts”); Obsidian iPhone – atveras Folio pie piezīmes. Pieraksti, vai iOS atver instalēto lietotni vai Safari.
- [ ] “Atvērt Obsidian” (vajag Obsidian iPhone ar krātuvi `Max`): vai piezīme izveidojas/pārrakstās pareizajā mapē? “Kopēt” → ielīmē Notes.
- [ ] Iestatījumi → “Eksportēt visu” → saglabā OneDrive. Izdzēs vienu grāmatu ar piezīmēm (“Dzēst arī piezīmes”) → “Importēt rezervi”: piezīmes atpakaļ, grāmata “Trūkst fails: …”; pievieno to pašu EPUB – piezīmes pievienojas. Importē to pašu failu vēlreiz – “0 jaunas”.
- [ ] Atgādinājums: (grūti pārbaudīt dabiski – 14 dienas) ja parādās, “Taisīt” atver kopīgošanu, ✕ paslēpj.
- Piezīme: iOS kopīgošanas lapu atļauj atvērt tikai tieši pēc pieskāriena; ja tā neatveras (piem. lēna grāmata ar daudz piezīmēm), fails tiek lejupielādēts – pieraksti, ja tā notiek.

## Fāze 3–4 (lasītājs, piezīmes) – pārbaude iPhone

- [ ] Atver grāmatu: josla augšā (atpakaļ, nosaukums, Saturs, **Aa**, piezīmes ar skaitu) paslēpjas pēc pirmās lapas; atver to, pavelkot no augšas (vai pieskaroties svītriņai). Apakšā: progresa josla, “N. nodaļa · X lpp. līdz beigām” un %.
- [ ] **Aa**: burtu izmērs, rindstarpa, malas – vai lapa pārkārtojas pareizi un pēc aizvēršanas/atvēršanas paliek (katrai grāmatai savs)? Tēma Gaiša / Sēpija / **Tumša** – vai tumšajā tēmā, šķirot lapas un pārejot uz jaunu nodaļu, nekas nenozibsnī balts? Vai tēma ir vienāda visām grāmatām?
- [ ] “Slēpt lapu skenējumus” (Aa lapā) skenētai grāmatai.
- [ ] Iezīmē tekstu: iOS izvēlne paliek augšā, Folio poga “● Izcelt | ✎ Piezīme” – zem iezīmējuma. “Izcelt” uzreiz iekrāso dzeltenu; “Piezīme” atver lapu ar citātu, komentāru (diktēšana ar 🎤), birkām. Pieskaries izcēlumam: atveras tā piezīme (labot / “Dzēst piezīmi”).
- [ ] Piezīmes (grāmatai un audiogrāmatai): grupas pa nodaļām, “Kārtot” → pēc vietas / pēc laika; velc kartīti pa kreisi vai turi ilgi → Rediģēt / Dzēst; pieskāriens atver vietu grāmatā / atskaņotājā. 
- [ ] Lielā grāmatā (piem. ar daudz attēliem) pāršķir uz jaunu nodaļu: vai statusā īsi redzams “Ielādē…”, un pēc tam lapas šķiras bez “norītiem” pieskārieniem?

## Fāze 2 (audio) – pārbaude iPhone

- [ ] Pievieno `.m4b` ar nodaļām: vai galvenē “3. nodaļa no 38”, nodaļu saraksts pareizs, ⏮/⏭ lec pa nodaļām?
- [ ] **Bloķēts ekrāns 30 min ar nodaļām**: atskaņo, bloķē ekrānu. Vai skan visas 30 min (arī pārejot uz nākamo failu/nodaļu)? Bloķētajā ekrānā: nosaukums = nodaļa, vāks, ⏮/⏭ = iepriekšējā/nākamā nodaļa, −15/+30, laika josla rāda visas grāmatas garumu?
- [ ] **Tālākā vieta pēc pārlēciena uz priekšu**: paklausies > 1 min (zaļā atzīme parādās), tad pārlec 1 h uz priekšu un paklausies < 1 min, atgriezies sākumā. Vai “Uz tālāko vietu” ved uz veco vietu (ne uz pārlēciena vietu)? Pēc > 1 min klausīšanās jaunajā vietā – vai tālākā vieta pārvietojas?
- [ ] **Miega taimeris ar bloķētu ekrānu**: ieslēdz 15 min (un “Līdz nodaļas beigām”), bloķē ekrānu. Vai apstājas laikā? (iOS ignorē `audio.volume`, tāpēc pakāpeniskā apklušana iPhone nedarbojas – skaņa vienkārši apstājas.) Vai pauze ar roku taimeri neatceļ?
- [ ] Ātrums: vai katrai grāmatai atceras savu? Piezīme: vai “Klausīties pēdējās 10 s” atskaņo un apstājas, diktēšana (🎤 tastatūrā) darbojas?
- [ ] Pēc > 1 min pauzes, atsākot atskaņošanu, ieraksts patin atpakaļ 2 s – vai tas ir ērti?
- [ ] Aizver lietotni klausīšanās laikā (pārslēdz uz citu lietotni un “izmet”): vai pozīcija saglabājusies (ne vairāk kā ~5 s zudums)?

## iPhone pārbaudes saraksts (fāze 0, `lab/`)

Fāzes 0 testi ir `lab/` (iestatījumos “Laboratorija”). Pirms sākuma: Safari → atver lapu → Kopīgot → “Pievienot sākuma ekrānam”. Visus testus dari **instalētajā lietotnē**, ja nav norādīts citādi. Pēc katra testa atver “Audio” → “Kopēt žurnālu” / “Ierīce” → “Kopēt” un saglabā rezultātu.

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

- foliate-js – MIT (`vendor/foliate-js/LICENSE`, commit `vendor/foliate-js/COMMIT`); `js/pdf-book.js` balstās uz tā `pdf.js` adapteri
- pdf.js (pdfjs-dist) 5.5.207 – Apache-2.0 (`vendor/pdfjs/LICENSE`, versija un sha512 – `vendor/pdfjs/VERSION`); CMaps, standarta fonti (Foxit, Liberation – licences blakus), wasm dekoderi (OpenJPEG, JBIG2, QCMS – licences `vendor/pdfjs/wasm/`)

Tikai testiem (netiek piegādāts lietotnē, nav SW kešā): JSZip 3.10.2 – MIT vai GPLv3 (`tests/vendor/jszip/LICENSE.markdown`), ar to ģenerē testa EPUB failus.
