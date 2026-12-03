// Node unit + live tests for Phase 2. Run: node tests/run-tests.js
// No dependencies. Live tests hit api.crossref.org / api.openalex.org
// (real network). Synthetic JCR/SJR/MJL values in tests/*.csv are
// INVENTED for testing only — they are NOT real JCR/SJR data and
// must never be quoted as real.
"use strict";
const fs = require("fs");
const path = require("path");
const DATA = require("../jcr.js");
const XLSX = require("../xlsx.js");

const DIR = __dirname;
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; failures.push(name); console.log("  FAIL " + name + (detail ? " — " + detail : "")); }
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Crossref drops requests under load (empty body / 429) — retry once.
async function fetchJsonRetry(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } catch (err) {
      if (attempt === 2) throw err;
      await sleep(1500);
    }
  }
}

async function main() {
  console.log("== 1. ISSN helpers ==");
  check("normaliseIssn strips hyphen", DATA.normaliseIssn("0028-0836") === "00280836");
  check("normaliseIssn rejects short", DATA.normaliseIssn("123") === "");
  check("parseIssnList splits print/electronic", eq(DATA.parseIssnList("0028-0836 (print), 1476-4687 (electronic)"), ["00280836", "14764687"]));
  check("formatIssn adds hyphen", DATA.formatIssn("00280836") === "0028-0836");

  console.log("== 2. CSV parser ==");
  const csv = 'a,"b,c","d""e"\r\n1,2,3\n';
  const parsed = DATA.parseCsv(csv);
  check("quoted comma + escaped quote", eq(parsed[0], ["a", "b,c", 'd"e']) && eq(parsed[1], ["1", "2", "3"]));

  console.log("== 3. JCR category export (synthetic) ==");
  const catText = fs.readFileSync(path.join(DIR, "synthetic-jcr-category.csv"), "utf8");
  const cat = DATA.parseJcrText(catText, { editionYear: 2021, fileName: "synthetic-jcr-category.csv" });
  check("category export parses 6 journals = 10 ISSN rows (2 journals share print/online ISSN)", cat.rows.length === 10, "got " + cat.rows.length);
  const nature = cat.rows.find((r) => r.issn === "00280836");
  check("Nature row: Q1, JIF 49.962, W", nature && nature.quartile === "Q1" && nature.jif === 49.962 && nature.wosCategory === "W" && nature.year === 2021,
    JSON.stringify(nature));
  const fsfs = cat.rows.find((r) => r.issn === "2571581X");
  check("ESCI row gives category X", fsfs && fsfs.wosCategory === "X", JSON.stringify(fsfs));
  const micres = cat.rows.find((r) => r.issn === "09445013");
  check("Microbiological Research row: Q2, JIF 5.07", micres && micres.quartile === "Q2" && micres.jif === 5.07);

  console.log("== 4. JCR All-Years export (synthetic, ISSN from file name context) ==");
  const ayText = fs.readFileSync(path.join(DIR, "synthetic-jcr-allyears.csv"), "utf8");
  // All-Years files carry no ISSN column; the importer keys by title
  // only if a journal column exists — this file has none, so it must
  // skip rows rather than invent a key.
  const ay = DATA.parseJcrText(ayText, { editionYear: null, fileName: "synthetic-jcr-allyears.csv" });
  check("All-Years file without ISSN/journal is skipped, not guessed", ay.rows.length === 0 && ay.skipped === 3,
    "rows=" + ay.rows.length + " skipped=" + ay.skipped);

  console.log("== 5. JCR canonical simple format ==");
  const canText = fs.readFileSync(path.join(DIR, "synthetic-jcr-canonical.csv"), "utf8");
  const can = DATA.parseJcrText(canText, { fileName: "synthetic-jcr-canonical.csv" });
  check("canonical format parses 3 rows", can.rows.length === 3, "got " + can.rows.length);
  check("canonical Nature 2015 Q1", can.rows.some((r) => r.issn === "00280836" && r.year === 2015 && r.quartile === "Q1"));

  console.log("== 6. Merge: two files, same ISSN different years + duplicate overwrite ==");
  const store = new DATA.MemoryStore();
  await store.putJcr(cat.rows, { fileName: "cat", editionYear: 2021, rows: cat.rows.length });
  await store.putJcr(can.rows, { fileName: "can", editionYear: null, rows: can.rows.length });
  const meta = await store.getMeta();
  check("merged store holds both editions", meta.jcrRows === 10 + 3, "got " + meta.jcrRows);
  const rank2015 = await store.getRank(["00280836"], 2015);
  check("lookup Nature 2015 -> JCR Q1 JIF 38.138", rank2015 && rank2015.source === "JCR" && rank2015.quartile === "Q1" && rank2015.jif === 38.138,
    JSON.stringify(rank2015));
  const rank2021 = await store.getRank(["00280836"], 2021);
  check("lookup Nature 2021 -> JCR Q1 JIF 49.962 (other year, not 2015's)", rank2021 && rank2021.source === "JCR" && rank2021.jif === 49.962,
    JSON.stringify(rank2021));
  const rank2017 = await store.getRank(["09445013"], 2017);
  check("lookup Microbiological Research 2017 -> Q2", rank2017 && rank2017.source === "JCR" && rank2017.quartile === "Q2",
    JSON.stringify(rank2017));
  const rankMissing = await store.getRank(["00280836"], 2019);
  check("lookup Nature 2019 -> source none (never another year's rank)", rankMissing && rankMissing.source === "none",
    JSON.stringify(rankMissing));

  console.log("== 7. SJR fallback (synthetic) ==");
  const sjrText = fs.readFileSync(path.join(DIR, "synthetic-sjr.csv"), "utf8");
  const sjr = DATA.parseSjrText(sjrText, { fileName: "synthetic-sjr.csv" });
  check("SJR parses 4 rows", sjr.rows.length === 4, "got " + sjr.rows.length);
  await store.putSjr(sjr.rows, { fileName: "sjr", rows: sjr.rows.length });
  const sjrRank = await store.getRank(["2571581X"], 2021);
  check("FSFS 2021 has JCR (ESCI row) so JCR wins over SJR", sjrRank && sjrRank.source === "JCR",
    JSON.stringify(sjrRank));
  const sjrOnly = await store.getRank(["00280836"], 2015);
  check("Nature 2015: JCR present, SJR not used", sjrOnly && sjrOnly.source === "JCR");
  // Remove JCR for a journal/year that only SJR covers: Cell 2020
  // is in the SJR file but not in the JCR store for 2020.
  const jpgr = await store.getRank(["07217595"], 2022);
  check("J Plant Growth Regul 2022 -> SJR fallback only, labelled SJR, quartile Q2", jpgr && jpgr.source === "SJR" && jpgr.quartile === "Q2",
    JSON.stringify(jpgr));

  console.log("== 8. MJL import (synthetic) ==");
  const mjlText = fs.readFileSync(path.join(DIR, "synthetic-mjl.csv"), "utf8");
  const mjl = DATA.parseMJLText(mjlText, { fileName: "synthetic-mjl.csv" });
  check("MJL parses 4 journals = 7 ISSN rows", mjl.rows.length === 7, "got " + mjl.rows.length);
  await store.putMjl(mjl.rows, { fileName: "mjl", rows: mjl.rows.length });
  const ksu = await store.getRank(["10183647"], 2019);
  check("MJL-only journal -> source none but category W", ksu && ksu.source === "none" && ksu.wosCategory === "W",
    JSON.stringify(ksu));

  console.log("== 9. Article-list CSV (real Naqqash file) ==");
  const listText = fs.readFileSync(path.join(DIR, "..", "test-set.csv"), "utf8");
  const list = DATA.parseArticleListText(listText);
  check("Naqqash CSV parses 67 rows", list.rows.length === 67, "got " + list.rows.length);
  check("row 1 title/journal/year", list.rows[0].title.startsWith("Rhizosphere engineering") && list.rows[0].journal === "Frontiers in Sustainable Food Systems" && list.rows[0].year === 2021,
    JSON.stringify(list.rows[0]));
  const seen = new Set();
  const unique = list.rows.filter((r) => {
    const k = r.title.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (seen.has(k)) return false; seen.add(k); return true;
  });
  // Title dedupe catches 2 pairs (57/58, 59/60). The other two
  // Scholar duplicates (19/63, 33/66) have TRUNCATED titles on the
  // profile itself, so they only collapse once their DOIs resolve
  // to the same DOI in the batch — 63 unique works after that.
  check("dedupe Scholar duplicates by title -> 65 unique", unique.length === 65, "got " + unique.length);

  console.log("== 10. XLSX reader (synthetic file) ==");
  const xlsxBuf = fs.readFileSync(path.join(DIR, "synthetic-test.xlsx"));
  const xrows = await XLSX.readXlsx(xlsxBuf.buffer.slice(xlsxBuf.byteOffset, xlsxBuf.byteOffset + xlsxBuf.byteLength));
  check("xlsx reads 3 rows", xrows.length === 3, "got " + xrows.length);
  check("xlsx header row", eq(xrows[0], ["title", "journal", "year", "doi"]), JSON.stringify(xrows[0]));
  check("xlsx row 2 title + year + doi", xrows[1][0].startsWith("Rhizosphere engineering") && xrows[1][2] === "2021" && xrows[1][3] === "10.3389/fsufs.2021.617157",
    JSON.stringify(xrows[1]));
  const xcsv = XLSX.rowsToCsvText(xrows);
  const xlist = DATA.parseArticleListText(xcsv);
  check("xlsx -> CSV -> article list parses 2 rows", xlist.rows.length === 2, "got " + xlist.rows.length);

  console.log("== 11. HTML-table .xls fallback ==");
  const html = '<html><body><table><tr><th>issn</th><th>year</th><th>quartile</th><th>jif</th></tr><tr><td>0028-0836</td><td>2015</td><td>Q1</td><td>38.138</td></tr></table></body></html>';
  const hrows = XLSX.spreadsheetHtmlToRows(html);
  check("HTML table rows extracted", hrows && hrows.length === 2 && hrows[1][0] === "0028-0836", JSON.stringify(hrows));
  const hjcr = DATA.parseJcrText(XLSX.rowsToCsvText(hrows), { fileName: "fake.xls" });
  check("HTML table -> JCR parse works", hjcr.rows.length === 1 && hjcr.rows[0].quartile === "Q1");

  console.log("== 12. Results CSV export round-trip ==");
  const sample = [{
    title: "Deep learning", journal: "Nature", year: "2015", issn: "0028-0836",
    doi: "10.1038/nature14539",
    rank: { source: "JCR", quartile: "Q1", jif: 38.138, wosCategory: "W" }, note: "",
  }];
  const outCsv = DATA.resultsToCsv(sample);
  check("export header has labelled columns", outCsv.startsWith("Title,Journal,Year,ISSN,DOI,JCR quartile (year),Impact Factor - JCR (year),JIF rank (year),JIF percentile (year),JCI (year),JCI rank (year),JCI quartile (year),JCI percentile (year),5-year JIF (year),Total citations (year),Citable items (year),Immediacy index (year),Eigenfactor (year),Article influence (year),WoS category,HEC category,SJR quartile - fallback NOT JCR (year),Source,Status / note"));
  const outRows = DATA.parseCsv(outCsv);
  check("export row carries JCR values", outRows.length === 2 && outRows[1][5] === "Q1" && outRows[1][6] === "38.138" && outRows[1][19] === "W", outCsv.trim());

  console.log("== 13. Live Crossref DOI lookups (6 known DOIs) ==");
  const liveDois = [
    ["10.1038/nature14539", "Deep learning", "Nature", "2015"],
    ["10.1016/j.chemosphere.2020.128054", "triazophos", "Chemosphere", "2020"],
    ["10.1016/j.cell.2020.02.052", "SARS-CoV-2", "Cell", "2020"],
    ["10.1038/s41586-020-2649-2", "NumPy", "Nature", "2020"],
    ["10.1038/nature12373", "thermometry", "Nature", "2013"],
    ["10.1016/j.micres.2017.08.011", "carrier materials", "Microbiological Research", "2017"],
  ];
  for (const [doi, frag, journal, year] of liveDois) {
    try {
      const json = await fetchJsonRetry(`https://api.crossref.org/works/${encodeURIComponent(doi)}?mailto=mubeennasir117@gmail.com`);
      const m = json.message || {};
      const title = (m.title && m.title[0]) || "";
      const jname = (m["container-title"] && m["container-title"][0]) || "";
      const y = ((m["published-print"] || m["published-online"] || {} )["date-parts"] || [[null]])[0][0];
      check(`Crossref ${doi}`, title.toLowerCase().includes(frag.toLowerCase()) && jname === journal && String(y) === year,
        `title=${title} journal=${jname} year=${y}`);
    } catch (err) {
      check(`Crossref ${doi}`, false, String(err));
    }
    await sleep(250);
  }

  console.log("== 14. Live batch: first 10 Scholar rows, title search ==");
  const first10 = list.rows.slice(0, 10);
  let resolved = 0;
  for (const row of first10) {
    try {
      const params = new URLSearchParams();
      params.set("query.bibliographic", row.title);
      if (row.journal) params.set("query.container-title", row.journal);
      if (row.year) params.set("filter", `from-pub-date:${row.year}-01-01,until-pub-date:${row.year}-12-31`);
      params.set("rows", "3");
      params.set("select", "DOI,title");
      params.set("mailto", "mubeennasir117@gmail.com");
      const json = await fetchJsonRetry(`https://api.crossref.org/works?${params.toString()}`);
      const items = (json.message && json.message.items) || [];
      const hit = items.length && items[0].DOI;
      if (hit) resolved++;
      console.log(`    ${hit ? "DOI " + items[0].DOI : "NO MATCH"} — ${row.title.slice(0, 55)}`);
    } catch (err) {
      console.log("    ERROR — " + row.title.slice(0, 55) + ": " + String(err));
    }
    await sleep(500);
  }
  check("batch first 10: at least 8 resolve a DOI by title search", resolved >= 8, "resolved " + resolved + "/10");

  console.log("== 15. Live manual entry (Scholar row 1) ==");
  try {
    const params = new URLSearchParams();
    params.set("query.bibliographic", "Rhizosphere engineering with plant growth-promoting microorganisms for agriculture and ecological sustainability");
    params.set("query.container-title", "Frontiers in Sustainable Food Systems");
    params.set("filter", "from-pub-date:2021-01-01,until-pub-date:2021-12-31");
    params.set("rows", "3");
    params.set("mailto", "mubeennasir117@gmail.com");
    const json = await fetchJsonRetry(`https://api.crossref.org/works?${params.toString()}`);
    const top = (json.message && json.message.items && json.message.items[0]) || {};
    check("manual entry finds DOI 10.3389/fsufs.2021.617157", top.DOI === "10.3389/fsufs.2021.617157", "got " + top.DOI);
  } catch (err) {
    check("manual entry finds DOI", false, String(err));
  }

  console.log("== 16. Label audit (sidepanel.html) ==");
  const html2 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  const requiredLabels = [
    "DOI or article link", "Enter details manually",
    "Upload a list (Excel / CSV)",
    "Import JCR data",
    "Import SJR data",
    "Import WoS journal list",
    "Look up", "Upload and check all articles", "Import these rows",
    "Download results as CSV", "Use the Naqqash test set (67 articles)",
    "Data year this export covers",
  ];
  requiredLabels.forEach((label) => check(`label present: "${label}"`, html2.indexOf(label) !== -1));
  // "JCR quartile (year)" / "Impact Factor — JCR (year)" were
  // batch-table headers (table removed 27 Nov 2026); the labels
  // still appear in the single-lookup result rows (popup.js).
  const popupJsEarly = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  check("single-lookup result still labels the JCR quartile and IF with the year",
    popupJsEarly.indexOf('"JCR quartile (" + year + ")"') !== -1
    && popupJsEarly.indexOf('"Impact Factor — JCR (" + year + ")"') !== -1);
  // Merged 27 Nov 2026: "Lookup by DOI" and "Lookup by article link"
  // are no longer separate tabs. One option, "DOI or article link",
  // accepts a bare DOI, a doi.org link, or a publisher article URL.
  check("no separate 'Lookup by DOI' tab label", html2.indexOf("Lookup by DOI") === -1);
  check("no separate 'Lookup by article link' tab label", html2.indexOf("Lookup by article link") === -1);
  check("merged label description present", html2.indexOf("Bare DOI, doi.org link, or publisher article URL.") !== -1);
  const js = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  check("result label: SJR quartile — fallback, NOT JCR", js.indexOf("SJR quartile — fallback, NOT JCR") !== -1);
  check("result label: No JCR data for this year", js.indexOf("No JCR data for this year") !== -1);
  check("no bare 'Submit' or 'Go' button labels", !/>(Submit|Go)</.test(html2));

  console.log("== 17. Full-tab button bug (27 Nov 2026) ==");
  // The bug: "Open in a full tab" was still shown when the page was
  // ALREADY a full tab, and clicking it opened ANOTHER new tab.
  // Fix: hide the button in a full tab (URL marker ?view=fulltab,
  // plus chrome.tabs.getCurrent as backup) and refuse to open
  // anything from a full tab; the button opens exactly one tab via
  // chrome.tabs.create. The pure detection helpers live in shared.js
  // so Node can test them directly.
  const SHARED = require("../shared.js");
  check("isFullTabUrl: sidepanel.html?view=fulltab is a full tab",
    SHARED.isFullTabUrl("chrome-extension://fgkamfamhijbkaiddhhdinhlkjghmnlk/sidepanel.html?view=fulltab"));
  check("isFullTabUrl: plain sidepanel.html (side panel) is NOT a full tab",
    !SHARED.isFullTabUrl("chrome-extension://fgkamfamhijbkaiddhhdinhlkjghmnlk/sidepanel.html"));
  check("isFullTabUrl: ?view=sidepanel is NOT a full tab",
    !SHARED.isFullTabUrl("chrome-extension://fgkamfamhijbkaiddhhdinhlkjghmnlk/sidepanel.html?view=sidepanel"));
  check("isFullTabUrl: marker among other params still counts",
    SHARED.isFullTabUrl("chrome-extension://x/sidepanel.html?x=1&view=fulltab"));
  check("isFullTabUrl: empty / null is NOT a full tab",
    !SHARED.isFullTabUrl("") && !SHARED.isFullTabUrl(null));
  check("isFullTabUrl: relative sidepanel.html is NOT a full tab",
    !SHARED.isFullTabUrl("sidepanel.html"));
  check("buildFullTabUrl adds ?view=fulltab",
    SHARED.buildFullTabUrl("chrome-extension://x/sidepanel.html") === "chrome-extension://x/sidepanel.html?view=fulltab");
  check("buildFullTabUrl keeps existing query with &view=fulltab",
    SHARED.buildFullTabUrl("chrome-extension://x/sidepanel.html?x=1") === "chrome-extension://x/sidepanel.html?x=1&view=fulltab");
  check("buildFullTabUrl is idempotent on an already-marked URL",
    SHARED.buildFullTabUrl("chrome-extension://x/sidepanel.html?view=fulltab") === "chrome-extension://x/sidepanel.html?view=fulltab");
  const popupJs = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  check("popup.js hides the button when the page is a full tab", popupJs.indexOf("openTabBtn.hidden = true") !== -1);
  check("popup.js checks the ?view=fulltab marker", popupJs.indexOf("isFullTabUrl(window.location.href)") !== -1);
  check("popup.js falls back to chrome.tabs.getCurrent for a directly-opened tab", popupJs.indexOf("chrome.tabs.getCurrent") !== -1);
  check("popup.js click handler refuses to open a tab from a full tab",
    popupJs.indexOf('if (isFullTabUrl(window.location.href)) return;') !== -1);
  check("popup.js opens tabs with chrome.tabs.create (exactly two call sites: full tab + SJR download page)",
    (popupJs.match(/chrome\.tabs\.create\(/g) || []).length === 2
    && popupJs.indexOf("chrome.tabs.create({ url })") !== -1
    && popupJs.indexOf("chrome.tabs.create({ url, active: true })") !== -1);
  check("popup.js opens the marked URL (buildFullTabUrl)", popupJs.indexOf("buildFullTabUrl(base)") !== -1);
  const css = fs.readFileSync(path.join(DIR, "..", "popup.css"), "utf8");
  check("popup.css: [hidden] actually hides (author display rules beat the UA style)",
    /\[hidden\]\s*\{\s*display:\s*none\s*!important/.test(css));
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "..", "manifest.json"), "utf8"));
  check("manifest name is the owner-facing name, no Phase label", manifest.name === "Journal Quartile Extension");
  const panelHtml = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  check("sidepanel title is the owner-facing name, no Phase label",
    panelHtml.indexOf("<title>Journal Quartile Extension</title>") !== -1
    && panelHtml.indexOf("Phase 1 Spike") === -1 && panelHtml.indexOf("Phase 2") === -1);

  console.log("== 18. Merged DOI / article-link lookup (27 Nov 2026) ==");
  // User correction: DOI and article link are ONE option, as in
  // Phase 1. One input, one tab, one lookup handler that accepts a
  // bare DOI, a doi.org link, or a publisher article URL.
  check("exactly two single-article mode tabs (DOI/link + manual)",
    (panelHtml.match(/id="mode-/g) || []).length === 2
    && panelHtml.indexOf('id="mode-doi"') !== -1
    && panelHtml.indexOf('id="mode-manual"') !== -1);
  check("no mode-link tab, pane-link, input-link or lookup-link ids left",
    panelHtml.indexOf("mode-link") === -1 && panelHtml.indexOf("pane-link") === -1
    && panelHtml.indexOf("input-link") === -1 && panelHtml.indexOf("lookup-link") === -1);
  check("merged pane keeps Check this page", panelHtml.indexOf('id="check-page"') !== -1);
  check("merged pane label is 'DOI or article link'",
    panelHtml.indexOf('<label for="input">DOI or article link</label>') !== -1);
  check("popup.js MODES has only doi and manual",
    /const MODES = \["doi", "manual"\]/.test(popupJs));
  check("popup.js has no link-mode handler or link input left",
    popupJs.indexOf("onLookupLinkClick") === -1 && popupJs.indexOf("input-link") === -1
    && popupJs.indexOf("lookup-link") === -1);
  check("popup.js merged handler tries DOI then a URL",
    popupJs.indexOf("extractDoi(raw)") !== -1 && popupJs.indexOf("resolveDoiFromUrl(raw)") !== -1);
  check("popup.js no longer mentions the old separate tab names",
    popupJs.indexOf("Lookup by DOI") === -1 && popupJs.indexOf("Lookup by article link") === -1);

  console.log("== 19. Minimal UI text (27 Nov 2026) ==");
  // Function oriented, not too much text: short labels only, no
  // long explanations. Result labels (source + year) are data and
  // are NOT trimmed.
  check("no long single-article intro left", panelHtml.indexOf("Pick how you want to find the article") === -1);
  check("no long batch explanation left", panelHtml.indexOf("A missing DOI is fine") === -1);
  check("no long JCR explanation left", panelHtml.indexOf("JCR is subscription-only") === -1);
  check("no long SJR explanation left", panelHtml.indexOf("scimagojr.com") === -1);
  check("no long WoS explanation left", panelHtml.indexOf("Master Journal List export (CSV)") === -1);
  check("no Check-this-page hint paragraph left", panelHtml.indexOf("Already on the article page?") === -1);
  check("short batch heading present", panelHtml.indexOf("Upload a list (Excel / CSV)") !== -1);
  check("short JCR heading present", panelHtml.indexOf("<h3 id=\"jcr-heading\">Import JCR data</h3>") !== -1);
  check("result labels kept: JCR quartile with year", popupJs.indexOf("JCR quartile (\" + year + \")") !== -1);
  check("result labels kept: SJR fallback NOT JCR", popupJs.indexOf("SJR quartile — fallback, NOT JCR") !== -1);

  console.log("== 20. Fast, robust, dynamic (27 Nov 2026) ==");
  // net.js: timeout + one retry, bounded cache with in-flight
  // dedup. popup.js uses it; batch renders per row live.
  const NET = require("../net.js");
  const okJson = (obj) => ({
    ok: true, status: 200,
    text: async () => JSON.stringify(obj),
  });
  // Retry on 429, then succeed.
  let calls429 = 0;
  const fetch429 = async () => {
    calls429++;
    if (calls429 === 1) return { ok: false, status: 429, text: async () => "" };
    return okJson({ ok: true });
  };
  const out429 = await NET.fetchJson("https://example.invalid/x", { fetchFn: fetch429, timeoutMs: 5000, retries: 1 });
  check("fetchJson retries once on 429 then succeeds", out429.ok === true && calls429 === 2, "calls " + calls429);
  // Empty body is retried, then reported as an error, not a blank result.
  let callsEmpty = 0;
  const fetchEmpty = async () => { callsEmpty++; return { ok: true, status: 200, text: async () => "" }; };
  let emptyErr = null;
  try { await NET.fetchJson("https://example.invalid/y", { fetchFn: fetchEmpty, timeoutMs: 5000, retries: 1 }); }
  catch (err) { emptyErr = err; }
  check("fetchJson retries an empty body then throws a short error", callsEmpty === 2 && emptyErr && emptyErr.message.length < 60, "calls " + callsEmpty);
  // Timeout aborts a hung request instead of freezing the panel.
  const fetchHang = () => new Promise(() => {});
  let timeoutErr = null;
  try { await NET.fetchJson("https://example.invalid/z", { fetchFn: fetchHang, timeoutMs: 50, retries: 0 }); }
  catch (err) { timeoutErr = err; }
  check("fetchJson aborts a hung request with a timeout error", timeoutErr && timeoutErr.message === "Request timed out");
  // Persistent failure throws after the retry, never a blank result.
  let callsFail = 0;
  const fetchFail = async () => { callsFail++; throw new Error("network down"); };
  let failErr = null;
  try { await NET.fetchJson("https://example.invalid/w", { fetchFn: fetchFail, timeoutMs: 5000, retries: 1 }); }
  catch (err) { failErr = err; }
  check("fetchJson throws after retries are exhausted", callsFail === 2 && failErr !== null, "calls " + callsFail);
  // Cache: one fetch for two identical lookups; LRU eviction.
  const cache = new NET.ArticleCache(2);
  let fetchCount = 0;
  const loader = async () => { fetchCount++; return { n: fetchCount }; };
  const first = await cache.getOrFetch("doi:10.1/x", loader);
  const second = await cache.getOrFetch("doi:10.1/x", loader);
  check("cache returns the stored result without re-fetching", first === second && fetchCount === 1, "fetches " + fetchCount);
  const [a, b] = await Promise.all([
    cache.getOrFetch("doi:10.1/a", loader),
    cache.getOrFetch("doi:10.1/a", loader),
  ]);
  check("cache dedupes two identical lookups started together", a === b && fetchCount === 2, "fetches " + fetchCount);
  await cache.getOrFetch("doi:10.1/b", loader);
  await cache.getOrFetch("doi:10.1/c", loader);
  check("cache evicts the oldest entry past its limit", cache.get("doi:10.1/x") === undefined && cache.get("doi:10.1/b") !== undefined);
  // Wiring in popup.js and the panel.
  check("popup.js uses net.js fetchJson", popupJs.indexOf("NET.fetchJson(url)") !== -1);
  check("popup.js caches DOI lookups", popupJs.indexOf('articleCache.getOrFetch("doi:"') !== -1);
  check("popup.js caches title lookups", popupJs.indexOf('articleCache.getOrFetch(key, run, (v) => !(v && v.notFound))') !== -1);
  check("popup.js shows live status while checking the ranking", popupJs.indexOf("Found article. Checking ranking") !== -1);
  check("popup.js publisher fetch has a 10s timeout", popupJs.indexOf("setTimeout(() => controller.abort(), 10000)") !== -1);
  check("popup.js falls back to in-memory storage with a note", popupJs.indexOf("showStorageFallbackNote()") !== -1);
  check("batch renders NO rows in the panel (table removed 27 Nov 2026: rows live only in the CSV)",
    popupJs.indexOf("batchTbodyEl") === -1 && popupJs.indexOf("renderBatchRow") === -1
    && panelHtml.indexOf("batch-table") === -1 && panelHtml.indexOf("batch-tbody") === -1);
  check("sidepanel loads net.js", panelHtml.indexOf('<script src="net.js"></script>') !== -1);
  check("sidepanel has a storage-fallback note element", panelHtml.indexOf('id="storage-note"') !== -1);

  console.log("== 21. Free data without JCR: freedata.js pure functions (27 Nov 2026) ==");
  // WoS category and the SJR fallback come from free sources, not
  // JCR. These are pure URL builders / parsers — no live fetch
  // here, because the MJL search times out and SJR is
  // Cloudflare-blocked from this VM.
  const FREE = require("../freedata.js");
  check("mjlSearchUrl hyphenates the ISSN", FREE.mjlSearchUrl("14712180") === "https://mjl.clarivate.com/search-results?issn=1471-2180");
  check("mjlSearchUrl accepts a hyphenated ISSN", FREE.mjlSearchUrl("1471-2180") === "https://mjl.clarivate.com/search-results?issn=1471-2180");
  check("mjlSearchUrl: Journal of Membrane Science ISSN", FREE.mjlSearchUrl("03767388") === "https://mjl.clarivate.com/search-results?issn=0376-7388");
  const mjlEsci = '<html><body><p>Found 1 results</p><div>Web of Science Core Collection: Emerging Sources Citation Index</div></body></html>';
  const parsedEsci = FREE.parseMjlSearchHtml(mjlEsci);
  check("MJL search: ESCI parses to X", parsedEsci.index === "ESCI" && parsedEsci.category === "X" && parsedEsci.found === "result", JSON.stringify(parsedEsci));
  const mjlScie = '<div>Web of Science Core Collection: Science Citation Index Expanded</div><p>Found 1 results</p>';
  const parsedScie = FREE.parseMjlSearchHtml(mjlScie);
  check("MJL search: SCIE parses to W", parsedScie.index === "SCIE" && parsedScie.category === "W" && parsedScie.found === "result", JSON.stringify(parsedScie));
  const mjlSsci = '<div>Web of Science Core Collection: Social Sciences Citation Index</div>';
  check("MJL search: SSCI parses to W", FREE.parseMjlSearchHtml(mjlSsci).category === "W");
  const mjlAhci = '<div>Web of Science Core Collection: Arts &amp; Humanities Citation Index</div>';
  check("MJL search: AHCI parses to W", FREE.parseMjlSearchHtml(mjlAhci).category === "W");
  // THE FAQ TRAP: the same page lists all four indexes in one
  // sentence with NO colon after "Core Collection". A parser that
  // merely searches for index names always finds SCIE first and
  // is wrong. This one must return no index at all.
  const mjlFaq = '<div>What Is Master Journal List? The Master Journal List includes the complete list of journal in the Web of Science Core Collection (including Science Citation Index Expanded, Social Sciences Citation Index, Arts &amp; Humanities Citation Index, and Emerging Sources Citation Index).</div>';
  const parsedFaq = FREE.parseMjlSearchHtml(mjlFaq);
  check("MJL search: FAQ listing all four indexes does NOT parse as SCIE", parsedFaq.index === "" && parsedFaq.category === "" && parsedFaq.found === "unknown", JSON.stringify(parsedFaq));
  check("MJL search: 0 results is not-indexed", FREE.parseMjlSearchHtml("<p>Found 0 results</p>").found === "not-indexed");
  check("MJL search: result with no index line is unreadable", FREE.parseMjlSearchHtml("<p>Found 1 results</p><div>Some journal</div>").found === "unreadable");
  check("indexNameToCategory: ESCI is X, SCIE/SSCI/AHCI are W",
    FREE.indexNameToCategory("Emerging Sources Citation Index") === "X"
    && FREE.indexNameToCategory("Science Citation Index Expanded") === "W"
    && FREE.indexNameToCategory("SSCI") === "W" && FREE.indexNameToCategory("AHCI") === "W"
    && FREE.indexNameToCategory("") === "");
  check("sjrLatestYear: Nov 2026 -> 2025 (June release)", FREE.sjrLatestYear(new Date("2026-11-27")) === 2025);
  check("sjrLatestYear: Jan 2027 -> 2025 (June not yet passed)", FREE.sjrLatestYear(new Date("2027-01-15")) === 2025);
  check("sjrLatestYear: Jul 2027 -> 2026", FREE.sjrLatestYear(new Date("2027-07-01")) === 2026);
  check("sjrLatestYear: Jun 2027 -> 2026", FREE.sjrLatestYear(new Date("2027-06-01")) === 2026);
  check("sjrExportUrl uses out=xls (verified working spelling, 27 Nov 2026)", FREE.sjrExportUrl(2025) === "https://www.scimagojr.com/journalrank.php?year=2025&out=xls");
  check("sjrExportUrlAlt uses out=csv (no type=j)", FREE.sjrExportUrlAlt(2025) === "https://www.scimagojr.com/journalrank.php?year=2025&out=csv");
  check("isSjrCsv accepts a real SJR header", FREE.isSjrCsv("Rank;Title;Issn;SJR;SJR Best Quartile;H index\n1;Nature;0028-0836;17.5;Q1;500"));
  check("isSjrCsv rejects an HTML page", !FREE.isSjrCsv("<!DOCTYPE html><html><body>Verify you are human</body></html>"));
  check("isSjrCsv rejects text without the SJR columns", !FREE.isSjrCsv("Rank,Title,Publisher\n1,Nature,Springer"));
  check("looksBlocked: 403 / 429 are blocks", FREE.looksBlocked("", 403) && FREE.looksBlocked("", 429));
  check("looksBlocked: Cloudflare human check is a block", FREE.looksBlocked("Verify you are human", 200));
  check("looksBlocked: a normal 200 page is not a block", !FREE.looksBlocked("Rank,Title,Issn", 200));
  check("mjlDownloadsPage is the Clarivate collection list page", FREE.mjlDownloadsPage === "https://mjl.clarivate.com/collection-list-downloads");
  check("isMjlLoginWall detects the login wall text", FREE.isMjlLoginWall("You will need a free Master Journal List login to access the download files"));
  check("isMjlLoginWall: a plain page is not a wall", !FREE.isMjlLoginWall("<html><body>Downloads</body></html>"));
  const dlLinks = FREE.findMjlDownloadLinks('<a href="/downloads/scie.xlsx">Science Citation Index Expanded</a><a href="https://mjl.clarivate.com/downloads/esci.xlsx">Emerging Sources Citation Index</a>');
  check("findMjlDownloadLinks resolves relative links and keeps labels", dlLinks.length === 2
    && dlLinks[0].url === "https://mjl.clarivate.com/downloads/scie.xlsx"
    && dlLinks[0].label.indexOf("Science Citation Index Expanded") !== -1, JSON.stringify(dlLinks));
  check("findMjlDownloadLinks ignores non-download links", FREE.findMjlDownloadLinks('<a href="/search">Search</a>').length === 0);
  check("mjlCollectionIndex maps collection labels", FREE.mjlCollectionIndex("Science Citation Index Expanded") === "SCIE"
    && FREE.mjlCollectionIndex("Emerging Sources Citation Index") === "ESCI"
    && FREE.mjlCollectionIndex("Social Sciences Citation Index") === "SSCI"
    && FREE.mjlCollectionIndex("Arts & Humanities Citation Index") === "AHCI"
    && FREE.mjlCollectionIndex("Something else") === "");

  console.log("== 22. Auto-fetch wiring, expiry, file types, UI polish (27 Nov 2026) ==");
  // Expiry: stored WoS/SJR data is reused until the next list is
  // published (about a year) and only re-fetched after expiry.
  check("sjrExpiresAt: Nov 2026 import expires June 2027", DATA.sjrExpiresAt("2026-11-27") === "2027-06-01T00:00:00.000Z");
  check("sjrExpiresAt: Feb 2027 import expires June 2027", DATA.sjrExpiresAt("2027-02-10") === "2027-06-01T00:00:00.000Z");
  check("sjrExpiresAt: Aug 2027 import expires June 2028", DATA.sjrExpiresAt("2027-08-10") === "2028-06-01T00:00:00.000Z");
  check("mjlExpiresAt: Nov 2026 import expires Nov 2027", DATA.mjlExpiresAt("2026-11-27") === "2027-11-27T00:00:00.000Z");
  check("monthsLeft: Nov 2026 to June 2027 is 7", DATA.monthsLeft("2027-06-01T00:00:00.000Z", "2026-11-27") === 7);
  check("monthsLeftText: 7 months left", DATA.monthsLeftText("2027-06-01T00:00:00.000Z", "2026-11-27") === "7 months left");
  check("monthsLeftText: 12 months left for the WoS list", DATA.monthsLeftText("2027-11-27T00:00:00.000Z", "2026-11-27") === "12 months left");
  check("monthsLeftText: 1 month left", DATA.monthsLeftText("2027-06-01T00:00:00.000Z", "2027-05-15") === "1 month left");
  check("monthsLeftText: past expiry is expired", DATA.monthsLeftText("2027-06-01T00:00:00.000Z", "2027-07-01") === "expired");
  check("expiryMonthLabel: June 2027", DATA.expiryMonthLabel("2027-06-01T00:00:00.000Z") === "June 2027");
  check("validUntilText SJR: Valid until June 2027, 7 months left", DATA.validUntilText("2026-11-27", "sjr", "2026-11-27") === "Valid until June 2027, 7 months left");
  check("validUntilText MJL: Valid until November 2027, 12 months left", DATA.validUntilText("2026-11-27", "mjl", "2026-11-27") === "Valid until November 2027, 12 months left");
  check("isExpired: SJR Nov 2026 is expired by Jul 2027, not by Nov 2026",
    DATA.isExpired("2026-11-27", "sjr", "2027-07-01") && !DATA.isExpired("2026-11-27", "sjr", "2026-11-27"));
  // Wiring: auto-fetch toggle, fetch buttons, status lines.
  check("panel has the Auto-fetch free data toggle, on by default",
    panelHtml.indexOf('id="auto-fetch"') !== -1 && panelHtml.indexOf("Auto-fetch free data") !== -1
    && panelHtml.indexOf('<input id="auto-fetch" type="checkbox" checked>') !== -1);
  check("panel has a free-data status line element", panelHtml.indexOf('id="free-data-status"') !== -1);
  check("panel has Get free SJR data button + year select",
    panelHtml.indexOf('id="sjr-fetch"') !== -1 && panelHtml.indexOf("Get free SJR data") !== -1
    && panelHtml.indexOf('id="sjr-year"') !== -1);
  check("panel has Get WoS category (free) button", panelHtml.indexOf('id="mjl-fetch"') !== -1 && panelHtml.indexOf("Get WoS category (free)") !== -1);
  check("panel has Get WoS categories (free) batch button", panelHtml.indexOf('id="batch-mjl"') !== -1 && panelHtml.indexOf("Get WoS categories (free)") !== -1);
  check("popup.js loads the auto-fetch toggle and triggers a first-run fetch",
    popupJs.indexOf("loadAutoFetchToggle()") !== -1 && popupJs.indexOf('sendBackgroundMessage({ type: "autoFetchFreeData"') !== -1);
  check("popup.js SJR button tries background fetch, then the browser-tab download",
    popupJs.indexOf('sendBackgroundMessage({ type: "fetchSjrExport"') !== -1
    && popupJs.indexOf('sendBackgroundMessage({ type: "fetchSjrViaTab"') !== -1);
  check("popup.js SJR button does not re-fetch valid stored data",
    popupJs.indexOf("data already stored") !== -1 && popupJs.indexOf("DATA.sjrFilesCoverYear(meta, year)") !== -1);
  check("popup.js shows remaining time in the status lines",
    (popupJs.match(/DATA\.validUntilText\(/g) || []).length >= 4);
  check("popup.js batch WoS button checks each row (the worker stores the answer)",
    popupJs.indexOf('batchMjlBtn.addEventListener("click"') !== -1
    && popupJs.indexOf("fetchMjlCategory(r.issns, r.journal)") !== -1);
  check("popup.js stores an expiry with every SJR/MJL import",
    popupJs.indexOf("expires: DATA.sjrExpiresAt(importedAt)") !== -1
    && popupJs.indexOf("expires: DATA.mjlExpiresAt(importedAt)") !== -1);
  check("old 'Unknown, needs WoS / JCR data' wording is gone from panel and popup",
    popupJs.indexOf("needs WoS / JCR data") === -1 && panelHtml.indexOf("needs WoS / JCR data") === -1);
  const bgJs = fs.readFileSync(path.join(DIR, "..", "background.js"), "utf8");
  check("background has the one-click browser-tab SJR download (challenged ranking page, in-tab CSV fetch)",
    bgJs.indexOf("fetchSjrViaTab") !== -1 && bgJs.indexOf("fetchSjrCsvInTab") !== -1
    && bgJs.indexOf("chrome.tabs.create({ url: FREE.sjrRankPageUrl(year), active: true })") !== -1
    && bgJs.indexOf('message.type === "fetchSjrViaTab"') !== -1);
  check("background closes the download tab afterwards", bgJs.indexOf("chrome.tabs.remove(tabId)") !== -1);
  check("background auto-fetch skips a source whose stored data is still valid",
    bgJs.indexOf("storedFreeDataValid(meta, \"sjr\")") !== -1 && bgJs.indexOf("storedFreeDataValid(meta, \"mjl\")") !== -1
    && bgJs.indexOf('"already stored"') !== -1);
  check("background yearly check re-runs early only when stored data expired",
    bgJs.indexOf("FDATA.isExpired(sjrFile.importedAt, \"sjr\")") !== -1
    && bgJs.indexOf("FDATA.isExpired(mjlFile.importedAt, \"mjl\")") !== -1);
  check("background handles fetchMjlCategory and fetchSjrExport messages",
    bgJs.indexOf('message.type === "fetchMjlCategory"') !== -1
    && bgJs.indexOf('message.type === "fetchSjrExport"') !== -1);
  check("manifest is 0.4.21 with MJL, SJR and DOAJ host permissions",
    manifest.version === "0.4.21"
    && manifest.host_permissions.indexOf("https://mjl.clarivate.com/*") !== -1
    && manifest.host_permissions.indexOf("https://www.scimagojr.com/*") !== -1
    && manifest.host_permissions.indexOf("https://scimagojr.com/*") !== -1
    && manifest.host_permissions.indexOf("https://doaj.org/*") !== -1);
  // File types: each upload button takes only its own types.
  check("shared fileExtension: .XLSX lowercased, no extension is empty",
    SHARED.fileExtension("Report.XLSX") === ".xlsx" && SHARED.fileExtension("data.csv") === ".csv"
    && SHARED.fileExtension("noext") === "" && SHARED.fileExtension("archive.tar.gz") === ".gz");
  check("shared isAllowedFileType: case-insensitive, rejects .pdf for CSV",
    SHARED.isAllowedFileType("a.CSV", [".csv"]) && !SHARED.isAllowedFileType("a.pdf", [".csv"])
    && SHARED.isAllowedFileType("a.xls", [".csv", ".xlsx", ".xls"])
    && !SHARED.isAllowedFileType("a.xlsx", [".csv"]));
  check("article list picker takes .csv, .xlsx, .xls only",
    /id="batch-file"[^>]*accept="\.csv,\.xlsx,\.xls"/.test(panelHtml));
  check("JCR picker takes .csv, .xlsx, .xls only",
    /id="jcr-file"[^>]*accept="\.csv,\.xlsx,\.xls"/.test(panelHtml));
  check("SJR picker takes .csv only",
    /id="sjr-file"[^>]*accept="\.csv"/.test(panelHtml));
  check("WoS list picker takes .csv, .xlsx, .xls only",
    /id="mjl-file"[^>]*accept="\.csv,\.xlsx,\.xls"/.test(panelHtml));
  check("popup.js defines the per-button allowed type lists",
    /const ARTICLE_FILE_TYPES = \["\.csv", "\.xlsx", "\.xls"\]/.test(popupJs)
    && /const JCR_FILE_TYPES = \["\.csv", "\.xlsx", "\.xls"\]/.test(popupJs)
    && /const SJR_FILE_TYPES = \["\.csv"\]/.test(popupJs)
    && /const MJL_FILE_TYPES = \["\.csv", "\.xlsx", "\.xls"\]/.test(popupJs));
  check("popup.js rejects a wrong file type with a short plain error",
    popupJs.indexOf("wrongTypeMessage") !== -1
    && popupJs.indexOf("Use a ${list} file for ${what}.") !== -1);
  check("popup.js checks the type when a file is chosen (all four buttons)",
    popupJs.indexOf("wrongTypeMessage(file, ARTICLE_FILE_TYPES") !== -1
    && popupJs.indexOf("wrongTypeMessage(f, JCR_FILE_TYPES") !== -1
    && popupJs.indexOf("wrongTypeMessage(f, SJR_FILE_TYPES") !== -1
    && popupJs.indexOf("wrongTypeMessage(f, MJL_FILE_TYPES") !== -1);
  check("popup.js SJR import re-checks the type before reading the file",
    popupJs.indexOf("files.find((f) => wrongTypeMessage(f, SJR_FILE_TYPES") !== -1);
  check("spreadsheet reader rejects other types and names all three",
    popupJs.indexOf("Unsupported file type — use a .csv, .xlsx or .xls file.") !== -1);
  // UI polish: buttons (upload stands out), hierarchy, scanability.
  // A2 (30 Nov 2026): the flame gradient left the upload
  // button — it stands out by being taller with a stronger
  // shadow, in solid burgundy like every other primary button.
  check("upload button stands out: solid burgundy, taller, stronger shadow, no flame gradient",
    /#batch-run\s*\{[^}]*min-height:\s*46px[^}]*box-shadow:\s*0 2px 6px/.test(css)
    && !/#batch-run\s*\{[^}]*linear-gradient/.test(css));
  check("primary buttons share one style with a soft shadow",
    /\.primary\s*\{[^}]*box-shadow:\s*0 1px 3px/.test(css));
  check("file-choose buttons are consistent inline-flex tap targets",
    /\.file-label\s*\{[^}]*display:\s*inline-flex[^}]*min-height:\s*38px/.test(css));
  check("checkbox toggle has its own rule (not the full-width input style)",
    /\.toggle\s*\{[^}]*display:\s*flex/.test(css) && /\.toggle input\s*\{[^}]*width:\s*auto/.test(css));
  // A9 (30 Nov 2026): the sections live in .split-main now.
  check("sections are divided by a thin rule", css.indexOf(".split-main > section + section") !== -1);
  check("batch table CSS removed with the table (no dead .batch-table rules)",
    css.indexOf(".batch-table") === -1 && css.indexOf(".batch-actions") !== -1);
  check("result card is lifted with a soft shadow", /\.result\s*\{[^}]*box-shadow:\s*0 1px 4px/.test(css));
  check("mode tabs and ghost buttons meet a 36px tap target",
    /\.mode-tab\s*\{[^}]*min-height:\s*40px/.test(css) && /\.ghost\s*\{[^}]*min-height:\s*36px/.test(css));

  console.log("== 23. Free-data fix: rendered MJL tab, SJR clearance cookie, Flame Q theme (27 Nov 2026) ==");
  // ROOT CAUSE 1 (WoS): the MJL search page is an Angular SPA.
  // A plain fetch returns only the 11 KB HTML shell — verified
  // live from this VM — so the old fetch-and-parse path always
  // answered "unreadable". The label only exists after the
  // page's JavaScript renders in a real browser tab.
  const mjlShell = '<!DOCTYPE html><html lang="en"><head><base href="/"/><meta charset="UTF-8"/></head><body><div id="root"></div><script src="/mjl/main.js"></script></body></html>';
  check("MJL SPA shell HTML has no result info at all (unknown), never a category",
    FREE.parseMjlSearchHtml(mjlShell).found === "unknown" && FREE.parseMjlSearchHtml(mjlShell).category === "");
  // The same parser on RENDERED page text (innerText) finds the label.
  const mjlRendered = 'BMC Microbiology\nFound 1 results\nWeb of Science Core Collection: Science Citation Index Expanded\nISSN / eISSN: 1471-2180';
  const parsedRendered = FREE.parseMjlSearchHtml(mjlRendered);
  check("MJL rendered text: SCIE parses to W (BMC Microbiology, 1471-2180)",
    parsedRendered.index === "SCIE" && parsedRendered.category === "W" && parsedRendered.found === "result", JSON.stringify(parsedRendered));
  const mjlRenderedEsci = 'Found 1 results\nWeb of Science Core Collection: Emerging Sources Citation Index';
  check("MJL rendered text: ESCI parses to X", FREE.parseMjlSearchHtml(mjlRenderedEsci).category === "X");
  const mjlRenderedZero = 'Search results\nFound 0 results';
  check("MJL rendered text: 0 results is not-indexed", FREE.parseMjlSearchHtml(mjlRenderedZero).found === "not-indexed");
  check("freedata exposes the SJR ranking page URL for the tab fetch",
    FREE.sjrRankPageUrl(2025) === "https://www.scimagojr.com/journalrank.php?year=2025");
  check("freedata sjrExportUrls returns the verified spellings (out=xls first)",
    eq(FREE.sjrExportUrls(2025), ["https://www.scimagojr.com/journalrank.php?year=2025&out=xls", "https://www.scimagojr.com/journalrank.php?year=2025&out=csv", "https://www.scimagojr.com/journalrank.php?download=csv&year=2025"]));
  // ROOT CAUSE 2 (SJR): Cloudflare 403s automated fetches
  // (verified live from this VM for both URL spellings).
  check("looksBlocked: SJR Cloudflare challenge page is a block",
    FREE.looksBlocked("<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>challenges.cloudflare.com</body></html>", 403));
  // Wiring: background worker.
  check("background reads the rendered MJL page in a background tab",
    bgJs.indexOf("fetchMjlCategoryViaTab") !== -1
    && bgJs.indexOf("chrome.tabs.create({ url: FREE.mjlSearchUrl(issn), active: false })") !== -1
    && bgJs.indexOf("parseMjlSearchHtml(text)") !== -1
    && bgJs.indexOf("chrome.scripting.executeScript") !== -1);
  check("background always closes the MJL tab afterwards",
    bgJs.indexOf("chrome.tabs.remove(tabId)") !== -1);
  check("background caches WoS answers in memory so a batch does not re-tab the same journal",
    bgJs.indexOf("mjlCategoryCache") !== -1 && bgJs.indexOf("mjlCategoryCache.has(cacheKey)") !== -1);
  // SUPERSEDED 28 Nov 2026 (shared SJR tab): the home page IS
  // opened now, but ONLY when clearance is already fresh — the
  // light home page, no ranking page load. When clearance must
  // still be earned, the challenged ranking page is opened
  // (and the visible escalation uses it too). The old rule
  // "never open the home page" was about using it AS a
  // clearance tab, which never worked.
  check("background SJR tab path opens the challenged ranking page when clearance must be earned, home page only when fresh",
    bgJs.indexOf("chrome.tabs.create({ url: FREE.sjrRankPageUrl(year), active: true })") !== -1
    && bgJs.indexOf("const url = fresh ? FREE.sjrHomeUrl() : FREE.sjrRankPageUrl(year);") !== -1
    && bgJs.indexOf("FREE.sjrHomeUrl") > bgJs.indexOf("async function getSjrSharedTab"));
  check("background SJR fetch sends cookies (clearance) with the request",
    bgJs.indexOf('credentials: credentials || "same-origin"') !== -1
    && bgJs.indexOf('fetchTextTimeout(url, 15000, "text/csv, */*", "include")') !== -1);
  check("background auto-fetch retries a blocked SJR download through the browser tab",
    bgJs.indexOf("fetchSjrViaTab(sjrYear)") !== -1);
  check("background keeps the direct MJL fetch as the fast path before the tab",
    bgJs.indexOf("fetchTextTimeout(FREE.mjlSearchUrl(issn)") !== -1);
  // Wiring: popup.
  check("popup gives the MJL tab fallback 90s, not 25s",
    popupJs.indexOf('sendBackgroundMessage({ type: "fetchMjlCategory", issns: issns || [], journal: journal || "" }, 90000)') !== -1);
  check("popup shows a distinct message when the WoS site blocks the check",
    popupJs.indexOf("Unknown — WoS site blocked the check") !== -1);
  // Flame Q theme: no teal left in the stylesheet. Navy is the
  // user-ordered upload colour (3 Dec 2026) and lives only in
  // the file-choose pill.
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  check("Flame Q theme: no teal left; navy lives only in the file-choose pill",
    cssNoComments.indexOf("#0f766e") === -1 && cssNoComments.indexOf("#0b5e57") === -1
    && /\.file-label\s*\{[^}]*#12324f/.test(cssNoComments)
    && cssNoComments.replace(/\.file-label\s*\{[^}]*\}/, "").indexOf("#12324f") === -1);
  // A2 (30 Nov 2026) supersedes the flame-gradient button
  // rules below: the gradient lives only on the Look up button
  // and the Q badge. Primary buttons, the upload button, the
  // progress bar and the card rule are solid burgundy; the
  // toggle accent is burgundy; only the focus ring keeps a
  // soft flame tint.
  check("Flame Q theme: primary buttons are solid burgundy, not flame gradient",
    /\.primary\s*\{[^}]*background:\s*#571B1B/.test(css));
  check("Flame Q theme: upload button keeps taller size and stronger shadow, no flame gradient",
    /#batch-run\s*\{[^}]*min-height:\s*46px[^}]*box-shadow:\s*0 2px 6px/.test(css)
    && !/#batch-run\s*\{[^}]*linear-gradient/.test(css));
  check("Flame Q theme: headings use dark burgundy, progress bar is solid burgundy",
    /h1\s*\{[^}]*color:\s*#571B1B/.test(css) && /\.progress-bar\s*\{[^}]*background:\s*#571B1B/.test(css));
  check("Flame Q theme: focus ring keeps a soft flame tint, toggle accent is burgundy",
    css.indexOf("rgba(255, 90, 31, 0.18)") !== -1 && css.indexOf("accent-color: #571B1B") !== -1
    && css.indexOf("accent-color: #FF5A1F") === -1);

  console.log("== 24. SJR fetch fix: in-tab CSV fetch, challenge polling, manual download button (27 Nov 2026) ==");
  // ROOT CAUSE (verified live from this VM): the SJR home page
  // is NOT challenged (HTTP 200, real HTML, datacenter IP),
  // while journalrank.php (HTML and CSV) is 403 "Just a
  // moment...". The old fix opened the home page as a
  // "clearance tab", so no clearance was ever earned — the
  // user's real Chrome failed 4-5 times. And a Lax clearance
  // cookie is never sent on a cross-origin worker fetch, so
  // the worker re-fetch could not have worked even with one.
  check("isChallengeText: Cloudflare challenge page is a challenge",
    FREE.isChallengeText("<title>Just a moment...</title><body>Verify you are human</body>"));
  check("isChallengeText: rendered ranking page is not a challenge",
    !FREE.isChallengeText("SCImago Journal & Country Rank\nJournal Title SJR SJR Best Quartile H index"));
  check("isChallengeText: empty text counts as not cleared (never proceed on nothing)",
    FREE.isChallengeText(""));
  check("background fetches the SJR CSV FROM THE TAB (same origin, cookies attached)",
    bgJs.indexOf("fetchSjrCsvInTab") !== -1
    && bgJs.indexOf('fetch(url, { credentials: "include"') !== -1
    && bgJs.indexOf("FREE.sjrExportUrls(year)") !== -1);
  // The injected fetch itself is one self-contained function
  // (same rule as checkThisPage: no cross-call persistence to
  // fail for the FETCH). The CSV it returns is a different
  // matter — see section 33: an ~11 MB file must not come back
  // in one executeScript result, so the text is stored on the
  // tab's window and read back in small slices instead.
  check("background in-tab fetch is one self-contained function (no cross-call persistence for the fetch)",
    bgJs.indexOf("async function sjrInTabFetch(urls, year, mode, budgetMs)") !== -1
    && bgJs.indexOf("chrome.scripting.executeScript({") !== -1
    && bgJs.indexOf("target: { tabId },") !== -1
    && bgJs.indexOf('args: [urls, year, "store", 90000]') !== -1);
  check("background polls the tab until the challenge clears, then reports 'challenge' if it never does",
    bgJs.indexOf("FREE.isChallengeText(text)") !== -1
    && bgJs.indexOf('error: "challenge", year') !== -1);
  check("background always closes the SJR tab afterwards",
    bgJs.indexOf("fetchSjrViaTab") !== -1 && bgJs.indexOf("chrome.tabs.remove(tabId)") !== -1);
  check("background imports the in-tab CSV text with the normal importer (stored until expiry)",
    bgJs.indexOf("importSjrText(fetched.text, year)") !== -1);
  // Wiring: popup + panel.
  check("popup gives the SJR tab fetch 180s (load + poll + in-tab fetch budgets fit), not 120s",
    popupJs.indexOf('sendBackgroundMessage({ type: "fetchSjrViaTab", year }, 180000)') !== -1);
  check("popup names the real failure reason: challenge vs blocked",
    popupJs.indexOf("SJR asked for a human check that did not clear") !== -1
    && popupJs.indexOf("SJR blocked the download (bot check)") !== -1);
  check("panel has an Open SJR download page button (one-click manual fallback)",
    html2.indexOf('id="sjr-open-page"') !== -1);
  check("popup wires the Open SJR download page button to the ranking page for the chosen year, in a visible tab",
    popupJs.indexOf('getElementById("sjr-open-page")') !== -1
    && popupJs.indexOf("journalrank.php?year=${year}") !== -1
    && popupJs.indexOf("chrome.tabs.create({ url, active: true })") !== -1);

  console.log("== 25. SJR year is automatic from the article's publication year (27 Nov 2026) ==");
  // CURRENT BEHAVIOUR BEFORE THIS FIX (verified in code): the
  // store lookup was already year-correct (exact issn|year, never
  // another year's rank), but NOTHING ever fetched SJR data for
  // the article's year — auto-fetch only downloaded the latest
  // year (sjrLatestYear), and a 2021 article with only 2025 SJR
  // stored showed "No SJR data for this year". The only way to
  // get 2021 data was the manual button with the year select
  // changed by hand. Now showResult/runBatch fetch the article's
  // year themselves when it is missing.
  // Pure helpers (jcr.js).
  check("sjrFileYear: recorded year wins",
    DATA.sjrFileYear({ fileName: "SJR 2025 (auto-fetch)", year: 2021 }) === 2021);
  check("sjrFileYear: auto-fetch file name gives the year",
    DATA.sjrFileYear({ fileName: "SJR 2025 (auto-fetch)" }) === 2025);
  check("sjrFileYear: no year anywhere gives null",
    DATA.sjrFileYear({ fileName: "scimagojr.csv" }) === null);
  const sjrMeta2021 = { sjrFiles: [{ fileName: "SJR 2021 (auto-fetch)", year: 2021, importedAt: "2026-01-15T00:00:00.000Z" }] };
  check("sjrFilesCoverYear: stored unexpired 2021 covers 2021",
    DATA.sjrFilesCoverYear(sjrMeta2021, 2021, "2026-03-01"));
  check("sjrFilesCoverYear: stored 2021 does NOT cover 2019",
    !DATA.sjrFilesCoverYear(sjrMeta2021, 2019, "2026-03-01"));
  check("sjrFilesCoverYear: expired file (imported Jan 2026, checked Dec 2026) does NOT cover",
    !DATA.sjrFilesCoverYear(sjrMeta2021, 2021, "2026-12-01"));
  check("sjrFilesCoverYear: no files covers nothing",
    !DATA.sjrFilesCoverYear({ sjrFiles: [] }, 2021, "2026-03-01"));
  // Latest SJR year rule (June release): data for year Y appears
  // in June Y+1.
  check("sjrLatestYear: 1 June 2026 -> 2025", FREE.sjrLatestYear("2026-06-01") === 2025);
  check("sjrLatestYear: 31 May 2026 -> 2024", FREE.sjrLatestYear("2026-05-31") === 2024);
  check("sjrLatestYear: 15 Jan 2027 -> 2025", FREE.sjrLatestYear("2027-01-15") === 2025);
  // Store behaviour: a year with no SJR rows is "none", never
  // another year's quartile — the auto-fetch must fill the gap,
  // not the lookup.
  const sjrStore2021 = new DATA.MemoryStore();
  await sjrStore2021.putSjr(sjr.rows, { fileName: "sjr", rows: sjr.rows.length });
  check("SJR stored for 2022 only: 2022 lookup finds it (J Plant Growth Regul, Q2)",
    (await sjrStore2021.getRank(["07217595"], 2022)).source === "SJR");
  check("SJR stored for 2022 only: 2019 lookup is none, never 2022's quartile",
    (await sjrStore2021.getRank(["07217595"], 2019)).source === "none");
  // Wiring: popup.js.
  check("popup defines ensureSjrYear and checks stored coverage before fetching",
    popupJs.indexOf("async function ensureSjrYear(year)") !== -1
    && popupJs.indexOf("DATA.sjrFilesCoverYear(meta, y)") !== -1);
  check("popup ensureSjrYear returns not-released for a year after the latest SJR release",
    popupJs.indexOf('if (y > sjrLatestYear()) return { state: "not-released", year: y }') !== -1);
  check("popup ensureSjrYear shares one fetch per year (in-flight dedupe)",
    popupJs.indexOf("sjrFetchInFlight.has(y)") !== -1 && popupJs.indexOf("sjrFetchInFlight.set(y, run)") !== -1);
  check("popup ensureSjrYear tries the background fetch, then the browser-tab download",
    popupJs.indexOf('sendBackgroundMessage({ type: "fetchSjrExport", year: y }, 90000)') !== -1
    && popupJs.indexOf('sendBackgroundMessage({ type: "fetchSjrViaTab", year: y }, 180000)') !== -1);
  check("popup showResult fetches the article's SJR year when the rank is missing",
    popupJs.indexOf('if (autoFetchSjr && data.year && (!rank || rank.source === "none"))') !== -1
    && popupJs.indexOf("const ensured = await ensureSjrYear(parseInt(data.year, 10))") !== -1
    && popupJs.indexOf("rank = await safeGetRank(data.issns, parseInt(data.year, 10))") !== -1);
  check("popup showResult does NOT auto-fetch on restore (last lookup reopen)",
    popupJs.indexOf('showResult(last.data, last.sourceName || "Crossref", { autoFetchSjr: false })') !== -1);
  check("popup SJR row says plainly when the year's data is not released yet",
    popupJs.indexOf('"No SJR data for " + year + " yet"') !== -1);
  check("popup SJR row says plainly when the download could not be done automatically",
    popupJs.indexOf('"SJR " + year + " could not be downloaded automatically — tap Get free SJR data or Open SJR download page"') !== -1);
  check("popup batch fetches each row's publication year when its rank is missing",
    popupJs.indexOf('if (rank && rank.source === "none" && year)') !== -1
    && popupJs.indexOf("DATA.resolveBatchSjrRank(safeGetRank, ensureSjrYear, sjrYearOutcomes, issns, year, rank, sjrYearCoveredNow)") !== -1);
  // SUPERSEDED 27 Nov 2026 (user order): the finished summary no
  // longer lists the fetched SJR years — the single tag in the
  // status area shows only the latest year (see section 35).
  check("popup batch final status does NOT list the SJR years fetched any more",
    popupJs.indexOf("SJR data fetched for ${[...sjrYearsFetched].sort().join(") === -1);
  check("panel loads freedata.js so the panel can use sjrLatestYear",
    panelHtml.indexOf('<script src="freedata.js"></script>') !== -1);
  check("popup SJR button pre-check uses stored-year coverage, not just the latest file",
    popupJs.indexOf("DATA.sjrFilesCoverYear(meta, year)") !== -1
    && popupJs.indexOf("DATA.isExpired(latest.importedAt, \"sjr\")") === -1);

  console.log("== 26. Real SJR export format: semicolons, decimal commas, no Year column (27 Nov 2026) ==");
  // ROOT CAUSE of the user's failed import (real file
  // scimagojr_2025_0_ipmx.csv, 11.25 MB, 32,193 journals):
  // parseSjrText returned 0 rows, 32,193 skipped, no warnings.
  // The real export is semicolon-separated with quoted fields
  // and decimal commas — the parser only split on commas, so
  // the whole line was one field and every row failed the
  // ISSN/quartile check. Fixture: the real file's header + first
  // 20 rows, copied verbatim.
  const realSjrText = fs.readFileSync(path.join(DIR, "real-sjr-2025-sample.csv"), "utf8");
  const realSjr = DATA.parseSjrText(realSjrText, { fileName: "scimagojr_2025_0_ipmx.csv" });
  check("real SJR sample: 20 journals -> 38 ISSN rows (18 with two ISSNs, 2 with one)",
    realSjr.rows.length === 38, "got " + realSjr.rows.length);
  check("real SJR sample: no rows skipped, no warnings",
    realSjr.skipped === 0 && realSjr.warnings.length === 0, "skipped=" + realSjr.skipped + " warnings=" + JSON.stringify(realSjr.warnings));
  check("real SJR sample: year comes from the headers (Total Docs. (2025)), no Year column",
    realSjr.rows.every((r) => r.year === 2025));
  const realCaa = realSjr.rows.filter((r) => r.issn === "15424863" || r.issn === "00079235");
  check("real SJR sample: Ca-A Cancer Journal for Clinicians, both ISSNs, Q1, SJR 104.065 (decimal comma, not 104065)",
    realCaa.length === 2 && realCaa.every((r) => r.quartile === "Q1" && Math.abs(r.sjr - 104.065) < 0.001), JSON.stringify(realCaa));
  const realNrmcb = realSjr.rows.find((r) => r.issn === "14710072");
  check("real SJR sample: Nature Reviews Molecular Cell Biology Q1, SJR 35.568",
    realNrmcb && realNrmcb.quartile === "Q1" && Math.abs(realNrmcb.sjr - 35.568) < 0.001, JSON.stringify(realNrmcb));
  check("parseSjrScore: decimal comma 104,065 -> 104.065", DATA.parseSjrScore("104,065") === 104.065);
  check("parseSjrScore: Anglo dot 17.5 -> 17.5", DATA.parseSjrScore("17.5") === 17.5);
  check("parseSjrScore: 0,85 -> 0.85", DATA.parseSjrScore("0,85") === 0.85);
  // Delimiter detection: semicolon file vs comma file.
  check("parseCsv auto-detects semicolons (quoted field with a semicolon inside stays one field)",
    eq(DATA.parseCsv('a;b;"x;y"\n1;2;3\n'), [["a", "b", "x;y"], ["1", "2", "3"]]));
  check("parseCsv still splits comma files",
    eq(DATA.parseCsv('a,b\n1,2\n'), [["a", "b"], ["1", "2"]]));
  // A file with no year anywhere: rows are skipped WITH a warning
  // naming the reason, never silently.
  const noYear = DATA.parseSjrText("Rank,Title,Issn,SJR,SJR Best Quartile\n1,Test Journal,0028-0836,17.5,Q1\n", { fileName: "sjr.csv" });
  check("SJR file with no year anywhere: 0 rows, warning names the missing year",
    noYear.rows.length === 0 && noYear.warnings.some((w) => w.indexOf("No year") !== -1), JSON.stringify(noYear.warnings));
  // Store round-trip on the real sample (year present vs absent):
  // year present -> saved rows look up by ISSN; year absent ->
  // source none, never another year's quartile.
  const realStore = new DATA.MemoryStore();
  await realStore.putSjr(realSjr.rows, { fileName: "scimagojr_2025_0_ipmx.csv", year: 2025, rows: realSjr.rows.length, importedAt: "2026-11-27T00:00:00.000Z", expires: DATA.sjrExpiresAt("2026-11-27") });
  const realMeta = await realStore.getMeta();
  check("store: real sample saved, meta shows 2025 file with June 2027 expiry",
    realMeta.sjrRows === 38 && DATA.sjrFilesCoverYear(realMeta, 2025, "2026-11-27") && !DATA.sjrFilesCoverYear(realMeta, 2024, "2026-11-27"),
    JSON.stringify(realMeta.sjrFiles));
  const storedCaa = await realStore.getRank(["15424863"], 2025);
  check("store: Ca-A 2025 looks up from the store (SJR Q1, saved)",
    storedCaa && storedCaa.source === "SJR" && storedCaa.quartile === "Q1" && Math.abs(storedCaa.sjr - 104.065) < 0.001, JSON.stringify(storedCaa));
  check("store: Ca-A 2024 (year absent) is none, never 2025's quartile",
    (await realStore.getRank(["15424863"], 2024)).source === "none");
  // Wiring: popup says the year is saved, and points the manual
  // import at the missing year when the fetch is blocked.
  check("popup result says 'SJR data Saved for {year}' when the year's SJR data is stored",
    popupJs.indexOf('rows.push(["SJR data", "Saved for " + year])') !== -1);
  check("popup sets the SJR year select to the article's year when the fetch is blocked",
    popupJs.indexOf("sjrYearEl.value = String(data.year)") !== -1);
  check("batch results CSV carries the SJR quartile + year (the panel table is gone, the CSV is the only per-row view)",
    DATA.RESULTS_HEADER.indexOf("SJR quartile - fallback NOT JCR (year)") !== -1
    && DATA.resultsToCsv([{ title: "T", journal: "J", year: "2021", issn: "", doi: "", rank: { source: "SJR", quartile: "Q1", jif: null, wosCategory: "W" }, note: "" }]).indexOf("Q1") !== -1);
  check("popup manual SJR import reads the year from the file name",
    popupJs.indexOf("year: DATA.parseYear(file.name)") !== -1);
  check("popup import failure names how many rows were read but skipped",
    popupJs.indexOf("row(s) read but skipped") !== -1);
  check("background auto-fetch failure names how many rows were skipped",
    bgJs.indexOf("SJR file had no usable rows (${done.skipped} skipped)") !== -1);

  console.log("== 27. Batch Download button only after the whole file finishes (27 Nov 2026) ==");
  // User report: the "Download results as CSV" button was visible
  // while the batch was still on article 2 or 3. Root cause:
  // runBatch unhid the whole #batch-results section (button
  // included) before the first row was checked. The button is
  // now hidden at batch start and shown only after the last row.
  const runBatchSrc = popupJs.slice(popupJs.indexOf("async function runBatch"));
  check("runBatch hides the download button at the start (so a new batch hides the old one)",
    runBatchSrc.indexOf("batchDownloadBtn.hidden = true") !== -1
    && runBatchSrc.indexOf("batchDownloadBtn.hidden = true") < runBatchSrc.indexOf("for (let i = startIndex; i < rows.length; i++)"));
  check("runBatch shows the download button only after the loop, guarded by a finished flag",
    runBatchSrc.indexOf("if (!finished)") !== -1
    && runBatchSrc.indexOf("batchDownloadBtn.hidden = false") !== -1
    && runBatchSrc.indexOf("batchDownloadBtn.hidden = false") > runBatchSrc.indexOf("if (!finished)"));
  check("runBatch re-enables the run buttons in a finally, so a stopped batch does not strand them disabled",
    runBatchSrc.indexOf("} finally {") !== -1
    && runBatchSrc.indexOf("updateBatchEntryVisibility();") !== -1
    && runBatchSrc.indexOf("batchRunning = false;") !== -1);
  check("runBatch on an early stop says the results are incomplete and the download is hidden",
    runBatchSrc.indexOf("Batch stopped early") !== -1);
  check("download click still guards against an empty batch (no partial CSV from a single lookup)",
    popupJs.indexOf("if (!batchResults.length) return;") !== -1);
  check("single-lookup path never touches the batch download button (only its getElementById declaration sits before runBatch)",
    popupJs.slice(0, popupJs.indexOf("async function runBatch")).split("batchDownloadBtn").length === 2
    && popupJs.slice(0, popupJs.indexOf("async function runBatch")).indexOf('getElementById("batch-download")') !== -1);

  console.log("== 28. Batch: no row table in the panel, results only in the CSV (27 Nov 2026) ==");
  // User correction: the long empty table just makes scrolling
  // too much. During/after a batch the panel shows only the
  // live status ("12 of 65 articles done"), the progress bar,
  // the SJR status line, and the download button when done.
  // The per-row results (SJR quartile + year, JCR quartile,
  // IF, WoS category, source) live ONLY in the downloaded CSV.
  check("panel has no batch table or tbody any more",
    panelHtml.indexOf("batch-table") === -1 && panelHtml.indexOf("batch-tbody") === -1);
  check("runBatch hides the results section at the start and shows it only after the last row",
    runBatchSrc.indexOf("batchResultsEl.hidden = true") !== -1
    && runBatchSrc.indexOf("batchResultsEl.hidden = false") !== -1
    && runBatchSrc.indexOf("batchResultsEl.hidden = false") > runBatchSrc.indexOf("if (!finished)"));
  check("runBatch shows a live 'N of M articles done' status per row, not a table row",
    runBatchSrc.indexOf("`${i + 1} of ${rows.length} articles done`") !== -1
    && runBatchSrc.indexOf("appendChild(renderBatchRow") === -1);
  check("runBatch final status is one short summary line",
    runBatchSrc.indexOf("`Done: ${rows.length} articles.") !== -1);
  check("WoS button handler no longer touches table rows (no children[] index to go stale)",
    popupJs.indexOf("tr.children") === -1 && popupJs.indexOf("batchTbodyEl") === -1);
  check("batch SJR status line exists in the panel and is cleared at batch start",
    panelHtml.indexOf('id="batch-sjr-status"') !== -1
    && runBatchSrc.indexOf('if (batchSjrStatusEl) batchSjrStatusEl.textContent = ""') !== -1);
  // Per-year SJR outcomes, honest and visible.
  check("sjrPlainOutcomeText: ready = from cache, fetched names the row count",
    DATA.sjrPlainOutcomeText("ready", 2021) === "SJR 2021 from cache"
    && DATA.sjrPlainOutcomeText("fetched", 2021, 51835) === "SJR 2021 saved, 51,835 rows");
  check("sjrPlainOutcomeText: blocked/challenge/failed say plainly the auto-download failed and name both manual buttons",
    DATA.sjrPlainOutcomeText("blocked", 2021) === "SJR 2021 could not be downloaded automatically — tap Get free SJR data or Open SJR download page"
    && DATA.sjrPlainOutcomeText("challenge", 2021) === DATA.sjrPlainOutcomeText("blocked", 2021)
    && DATA.sjrPlainOutcomeText("failed", 2021) === DATA.sjrPlainOutcomeText("blocked", 2021));
  check("sjrPlainOutcomeText: not-released names the year",
    DATA.sjrPlainOutcomeText("not-released", 2026) === "No SJR data for 2026 yet");
  check("runBatch does not re-try a year already tried in this run (one SJR tab per year, not per article)",
    runBatchSrc.indexOf("DATA.resolveBatchSjrRank(safeGetRank, ensureSjrYear, sjrYearOutcomes, issns, year, rank, sjrYearCoveredNow)") !== -1
    && runBatchSrc.indexOf("updateBatchSjrStatus(sjrYearOutcomes)") !== -1);
  check("ensureSjrYear returns the fetched row count so the status can prove the download",
    popupJs.indexOf('return { state: "fetched", year: y, rows: res.rows };') !== -1);
  // CSV is the only per-row view: every row and every column.
  const csvResults = [
    { title: "A", journal: "J1", year: "2021", issn: "0000-0001", doi: "10.1/a", rank: { source: "JCR", quartile: "Q2", jif: 5.07, wosCategory: "W" }, note: "" },
    { title: "B", journal: "J2", year: "2021", issn: "0000-0002", doi: "10.1/b", rank: { source: "SJR", quartile: "Q1", jif: null, sjr: 2.5, wosCategory: "W" }, note: "" },
    { title: "C", journal: "J3", year: "2019", issn: "", doi: "", rank: { source: "none", quartile: "", jif: null, wosCategory: "" }, note: "Not found" },
  ];
  const csvParsed = DATA.parseCsv(DATA.resultsToCsv(csvResults));
  check("batch CSV: header + all 3 rows, SJR quartile in the SJR column, JCR quartile in the JCR column",
    csvParsed.length === 4
    && csvParsed[0].indexOf("HEC category") === 20
    && csvParsed[0].indexOf("SJR quartile - fallback NOT JCR (year)") === 21
    && csvParsed[1][5] === "Q2" && csvParsed[2][21] === "Q1" && csvParsed[3][0] === "C",
    JSON.stringify(csvParsed));

  console.log("== 29. SJR auto-download: out=xls is the working export URL (27 Nov 2026) ==");
  // ROOT CAUSE of the open-close-without-download: the extension
  // fetched ?type=j&out=csv and ?type=j&export=csv, but a plain
  // GET of either returns the HTML ranking page, not a CSV
  // (verified with the page crawler, both spellings). The
  // site's own Download button points to ?year=Y&out=xls, and
  // that URL returns the full semicolon CSV (verified: the 2023
  // file, 86,207 lines). The validation correctly rejected the
  // HTML, so the tab opened, loaded, fetched HTML twice, and
  // closed with no data — exactly the user's symptom.
  check("sjrExportUrls: out=xls first, then out=csv, then download=csv — no type=j, no export=csv",
    eq(FREE.sjrExportUrls(2023), [
      "https://www.scimagojr.com/journalrank.php?year=2023&out=xls",
      "https://www.scimagojr.com/journalrank.php?year=2023&out=csv",
      "https://www.scimagojr.com/journalrank.php?download=csv&year=2023",
    ]), JSON.stringify(FREE.sjrExportUrls(2023)));
  const sjrPageHtml = '<a href="/journalrank.php?year=2023&out=xls"><img src="x.svg">Download</a><a href="https://example.com/other">Other</a><a href="journalrank.php?year=2023">Rankings</a>';
  check("findSjrDownloadLinks: the site's own Download link, resolved absolute, others ignored",
    eq(FREE.findSjrDownloadLinks(sjrPageHtml), ["https://www.scimagojr.com/journalrank.php?year=2023&out=xls"]),
    JSON.stringify(FREE.findSjrDownloadLinks(sjrPageHtml)));
  check("findSjrDownloadLinks: no download links gives an empty list, not a crash",
    eq(FREE.findSjrDownloadLinks("<p>no links here</p>"), []));
  check("background in-tab fetch reads the site's Download link from the rendered page before the hardcoded list",
    bgJs.indexOf('document.querySelectorAll("a[href]")') !== -1
    && bgJs.indexOf("out=(xls|csv)|download=csv") !== -1);
  check("background in-tab fetch reports per-attempt diagnosis (csv/html/http-error/timeout/wrong-year), not a bare blocked",
    bgJs.indexOf('kind: "html"') !== -1 && bgJs.indexOf('kind: "http-error"') !== -1
    && bgJs.indexOf('kind: "wrong-year"') !== -1
    && bgJs.indexOf('"no candidate returned the CSV: " + summary') !== -1);
  check("background worker direct fetch uses the same verified URL list",
    bgJs.indexOf("const urls = FREE.sjrExportUrls(year);") !== -1);
  check("background tab fetch passes the diagnosis detail through to the caller",
    bgJs.indexOf('detail: fetched.detail') !== -1);
  check("background import failure names the 0-row parse instead of a bare not-csv",
    bgJs.indexOf('"downloaded text parsed to 0 rows (" + done.skipped') !== -1
    && bgJs.indexOf('"wrong-year: SJR returned the " + done.wrongYear') !== -1);

  console.log("== 30. Batch: every skipped row carries its reason, in the CSV and the summary (27 Nov 2026) ==");
  // The user's batch said "Done: 65 checked, 57 found" and the 8
  // skipped rows were unexplained. The real skip paths in runBatch
  // are: DOI given but no record in either API, title search with
  // no candidate over the 0.40 overlap threshold, a row with
  // neither DOI nor title, a network error, and a duplicate DOI
  // (found, but the same article as an earlier row). Each one now
  // keeps its reason on the result (status + notFoundKind) through
  // to the CSV "Status / note" column and the finished summary.
  const skipped = [
    { title: "Truncated title on Scholar…", journal: "Nature", year: "2021", issn: "", doi: "",
      rank: { source: "none", quartile: "", jif: null, wosCategory: "" },
      note: "Not found — no title match (best 0.31 overlap, needs 0.40) — title looks truncated, try the full title",
      status: "not-found", notFoundKind: "no-title-match", sjrState: "" },
    { title: "Second paper", journal: "Cell", year: "2020", issn: "", doi: "10.9999/does-not-exist",
      rank: { source: "none", quartile: "", jif: null, wosCategory: "" },
      note: "Not found — no record for this DOI in Crossref or OpenAlex",
      status: "not-found", notFoundKind: "no-doi-record", sjrState: "" },
    { title: "Third paper", journal: "", year: "", issn: "", doi: "",
      rank: { source: "none", quartile: "", jif: null, wosCategory: "" },
      note: "Not found — row has no DOI and no title to search",
      status: "not-found", notFoundKind: "no-doi-or-title", sjrState: "" },
    { title: "Fourth paper", journal: "Science", year: "2019", issn: "", doi: "",
      rank: { source: "none", quartile: "", jif: null, wosCategory: "" },
      note: "Network error: Request timed out",
      status: "not-found", notFoundKind: "network", sjrState: "" },
    { title: "Deep learning", journal: "Nature", year: "2015", issn: "0028-0836", doi: "10.1038/nature14539",
      rank: { source: "JCR", quartile: "Q1", jif: 38.138, wosCategory: "W" },
      note: "Found by DOI", status: "found", notFoundKind: "", sjrState: "" },
    { title: "Deep learning (again)", journal: "Nature", year: "2015", issn: "0028-0836", doi: "10.1038/nature14539",
      rank: { source: "JCR", quartile: "Q1", jif: 38.138, wosCategory: "W" },
      note: "Found by DOI. Same article as row 5 (same DOI) — Scholar lists it twice",
      status: "duplicate", notFoundKind: "", sjrState: "" },
  ];
  check("notFoundBreakdown: 4 not found, broken down by real reason",
    DATA.notFoundBreakdown(skipped) === "4 not found: 1 no title match, 1 no record for DOI, 1 no DOI or title, 1 network error",
    DATA.notFoundBreakdown(skipped));
  check("notFoundBreakdown: duplicates are not counted as not found",
    DATA.notFoundBreakdown(skipped).indexOf("duplicate") === -1);
  check("notFoundBreakdown: nothing skipped gives an empty string",
    DATA.notFoundBreakdown(skipped.filter((r) => r.status !== "not-found")) === "");
  check("notFoundBreakdown: unknown kind is still shown, not dropped",
    DATA.notFoundBreakdown([{ status: "not-found", notFoundKind: "weird-kind" }]) === "1 not found: 1 weird-kind");
  const skippedCsv = DATA.resultsToCsv(skipped);
  check("CSV Status / note column carries each skipped row's reason",
    skippedCsv.indexOf("no title match (best 0.31 overlap, needs 0.40)") !== -1
    && skippedCsv.indexOf("no record for this DOI in Crossref or OpenAlex") !== -1
    && skippedCsv.indexOf("row has no DOI and no title to search") !== -1
    && skippedCsv.indexOf("Network error: Request timed out") !== -1
    && skippedCsv.indexOf("Same article as row 5 (same DOI)") !== -1);
  check("CSV still has every row and every column (6 rows, 11 columns)",
    skippedCsv.trim().split("\n").length === 7
    && skippedCsv.trim().split("\n").every((line) => line.split(",").length >= 11));
  check("runBatch records a notFoundKind on the not-found result and a duplicate status on the repeat DOI",
    popupJs.indexOf('result.notFoundKind = notFoundReason ? notFoundReason.kind : "no-title-match"') !== -1
    && popupJs.indexOf('result.status = "duplicate"') !== -1
    && popupJs.indexOf('result.notFoundKind = "network"') !== -1);
  check("runBatch detects a truncated Scholar title (ends with … or ...) and says so in the reason",
    popupJs.indexOf('/[…\\u2026]$|\\.\\.\\.$/') !== -1
    && popupJs.indexOf("title looks truncated, try the full title") !== -1);
  check("runBatch distinguishes a DOI with no record from a failed check (network)",
    popupJs.indexOf('kind: "no-doi-record"') !== -1
    && popupJs.indexOf('kind: "network", detail: "could not reach Crossref or OpenAlex to check this DOI"') !== -1);
  check("runBatch distinguishes a row with no DOI and no title from a failed title search",
    popupJs.indexOf('kind: "no-doi-or-title"') !== -1);
  check("fetchArticleByDoi returns no-record only when both APIs 404, network otherwise",
    popupJs.indexOf('return { notFound: true, reason: (!sawOther && saw404) ? "no-record" : "network" };') !== -1
    && popupJs.indexOf("err.status === 404") !== -1);
  // Updated 3 Dec 2026 (sweep fix 3): the return now names
  // the reason, "network" when the search could not complete,
  // "no-title-match" otherwise; the best overlap still rides
  // along so the reason can say how close it came.
  check("fetchArticleByTitle returns the best overlap so the reason can say how close it came",
    popupJs.indexOf('reason: network ? "network" : "no-title-match", bestOverlap, bestTitle:') !== -1);
  check("single DOI lookup tells a network failure apart from a missing DOI",
    popupJs.indexOf('found.reason === "network"') !== -1
    && popupJs.indexOf("could not reach Crossref or OpenAlex to check that DOI") !== -1);
  check("single title lookup shows the best overlap in its not-found message",
    popupJs.indexOf("best match ${found.bestOverlap.toFixed(2)} word overlap, needs 0.40") !== -1);
  check("finished batch summary breaks the not-found count down by reason and names duplicates",
    popupJs.indexOf("DATA.notFoundBreakdown(batchResults)") !== -1
    && popupJs.indexOf("duplicate row") !== -1
    && popupJs.indexOf("found but no ranking data") !== -1);
  check("finished summary counts no-ranking only among found rows, not the not-found rows",
    popupJs.indexOf('const foundRows = batchResults.filter((r) => r.status === "found" || r.status === "duplicate");') !== -1);

  console.log("== 31. SJR auto-fetch actually completes: visible tab, budgets that fit, late-store recovery (27 Nov 2026) ==");
  // Root causes, each with live evidence behind it:
  // (a) ?year=Y&out=xls DOES return the full CSV (verified live:
  // the site's own Download link resolves to it, 86,468 lines for
  // 2021) — the URL was never the problem. (b) The tab was opened
  // in the BACKGROUND, where Cloudflare's managed challenge does
  // not reliably clear; the page loads fine visibly. (c) The
  // popup's 120s budget was shorter than the worst-case tab flow
  // (load 20s + poll 40s + in-tab fetch 4x30s = 180s), so it
  // recorded "blocked" while the worker was still fetching.
  // (d) The worker's direct fetch could eat the whole 90s budget
  // (60s x 3 URLs) before the tab path was ever tried.
  const bgJs31 = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
  // SUPERSEDED 28 Nov 2026 (shared SJR tab): the background
  // create is now `chrome.tabs.create({ url, active: false })`
  // in getSjrSharedTab — url is the light home page when
  // clearance is fresh, the challenged ranking page otherwise —
  // and a visible tab is still forced only on a challenge.
  // Both creates exist, background first.
  check("fetchSjrViaTab opens the tab in the background first, visible only on a challenge",
    bgJs31.indexOf("chrome.tabs.create({ url, active: false })") !== -1
    && bgJs31.indexOf("chrome.tabs.create({ url: FREE.sjrRankPageUrl(year), active: true })") !== -1
    && bgJs31.indexOf("chrome.tabs.create({ url, active: false })")
      < bgJs31.indexOf("chrome.tabs.create({ url: FREE.sjrRankPageUrl(year), active: true })"));
  check("MJL tab poll runs up to ~45s (23 x 2s) with a stability gate on 'not indexed', not 30s",
    bgJs31.indexOf("for (let i = 0; i < 23; i++)") !== -1
    && bgJs31.indexOf("mjlNotIndexedIsStable") !== -1);
  check("in-tab CSV fetch has a total ~90s deadline (first candidate up to 60s, rest share the remainder)",
    bgJs31.indexOf("(budgetMs || 90000)") !== -1
    && bgJs31.indexOf("Math.min(60000, remaining)") !== -1);
  check("waitForTabLoad checks the tab's current status first instead of waiting out the full timeout on an already-loaded tab",
    bgJs31.indexOf("const tab = await chrome.tabs.get(tabId);") !== -1
    && bgJs31.indexOf('if (tab && tab.status === "complete") return true;') !== -1);
  check("worker direct SJR fetch fails fast (15s per URL, not 60s) so the tab path is reached inside the popup budget",
    bgJs31.indexOf("fetchTextTimeout(url, 15000, \"text/csv, */*\", \"include\")") !== -1
    && bgJs31.indexOf("fetchTextTimeout(url, 60000, \"text/csv, */*\", \"include\")") === -1);
  check("tab-fetch outcome is recorded in storage so a timed-out popup can recover it",
    bgJs31.indexOf("recordSjrTabFetch(outcome)") !== -1
    && bgJs31.indexOf('"sjrTabFetch:" + outcome.year') !== -1);
  check("ensureSjrYear gives the tab call a 180s budget (load 20s + poll 30s + fetch 90s = 140s worst case)",
    popupJs.indexOf('sendBackgroundMessage({ type: "fetchSjrViaTab", year: y }, 180000)') !== -1);
  check("ensureSjrYear re-checks the store after a timed-out tab call, so a late worker store is still a saved year",
    popupJs.indexOf("const meta2 = await getStore().getMeta();") !== -1
    && popupJs.indexOf("if (DATA.sjrFilesCoverYear(meta2, y)) {") !== -1);
  check("Get free SJR data button uses the same 180s tab budget and the same late-store re-check",
    popupJs.indexOf('sendBackgroundMessage({ type: "fetchSjrViaTab", year }, 180000)') !== -1
    && popupJs.indexOf("if (DATA.sjrFilesCoverYear(meta2, year)) {") !== -1);
  const jcrJs33b = fs.readFileSync(path.join(DIR, "..", "jcr.js"), "utf8");
  check("batch still tries each distinct SJR year only once per run (dedupe untouched)",
    jcrJs33b.indexOf("if (outcomes.has(year)) {") !== -1
    && jcrJs33b.indexOf("outcomes.set(year, ensured);") !== -1);
  // Real-file round trip: the user's actual 2025 export, parsed
  // and stored through the same store the auto-fetch writes to.
  // 2025 lookup returns Q1; 2021 lookup returns none — never
  // another year's quartile.
  const realSjrFull = fs.readFileSync("/home/hatch/workspace/user/files/scimagojr_2025_0_ipmx.csv", "utf8");
  const realParsed = DATA.parseSjrText(realSjrFull, { fileName: "scimagojr_2025_0_ipmx.csv", year: 2025 });
  check("real 2025 export parses to 51,835 ISSN rows", realParsed.rows.length === 51835, "got " + realParsed.rows.length);
  const rtStore = new DATA.MemoryStore();
  const rtAt = new Date().toISOString();
  await rtStore.putSjr(realParsed.rows, { fileName: "SJR 2025 (auto-fetch)", year: 2025, rows: realParsed.rows.length, importedAt: rtAt, expires: DATA.sjrExpiresAt(rtAt) });
  const rtMeta = await rtStore.getMeta();
  check("stored file covers 2025 and not 2021", DATA.sjrFilesCoverYear(rtMeta, 2025) && !DATA.sjrFilesCoverYear(rtMeta, 2021));
  const rtRank = await rtStore.getRank(["15424863", "00079235"], 2025);
  check("stored 2025 data: Ca-A Cancer Journal for Clinicians is SJR Q1, 104.065",
    rtRank && rtRank.source === "SJR" && rtRank.quartile === "Q1" && rtRank.sjr === 104.065, JSON.stringify(rtRank));
  const rtMiss = await rtStore.getRank(["15424863"], 2021);
  check("stored 2025 data never answers a 2021 lookup", rtMiss && rtMiss.source === "none");
  // The in-tab CSV validation accepts the real export header.
  check("isSjrCsv accepts the real semicolon export header",
    (() => { const FREE = require("../freedata.js"); return FREE.isSjrCsv(realSjrFull); })());

  console.log("== 32. WoS category fetched per article is SAVED in the store (27 Nov 2026) ==");
  // Bug the user saw: every Naqqash article fetched its WoS
  // category in the batch, but the panel showed only "WoS list:
  // 6 journals stored" — the 6 he had checked manually. The
  // save lived in the panel (single lookup + batch button), where
  // a failed write was silently swallowed and a caller could show
  // the category without ever storing it. Now the worker is the
  // single save point: fetchMjlCategory checks the store first,
  // then saves every successful result itself.
  check("worker fetchMjlCategory checks the store BEFORE any live fetch",
    bgJs31.indexOf("new FDATA.IdbStore().getMjl(list)") !== -1
    && bgJs31.indexOf("new FDATA.IdbStore().getMjl(list)") < bgJs31.indexOf('fetchTextTimeout(FREE.mjlSearchUrl(issn), 20000'));
  check("worker fetchMjlCategory saves every successful category result (single save point)",
    bgJs31.indexOf("await saveMjlCategory(result, list, journal);") !== -1
    && bgJs31.indexOf("async function saveMjlCategory(result, issns, journal)") !== -1);
  check("worker save stamps import date + 12-month expiry and saves under every ISSN of the journal",
    bgJs31.indexOf("expires: FDATA.mjlExpiresAt(importedAt)") !== -1
    && bgJs31.indexOf("const rows = (issns || []).filter(Boolean).map((issn) => ({") !== -1);
  check("worker passes the journal name through so the stored row carries it",
    bgJs31.indexOf('fetchMjlCategory(message.issns || (message.issn ? [message.issn] : []), message.journal || "")') !== -1
    && popupJs.indexOf("async function fetchMjlCategory(issns, journal)") !== -1
    && popupJs.indexOf("fetchMjlCategory(data.issns, data.journal)") !== -1
    && popupJs.indexOf("fetchMjlCategory(r.issns, r.journal)") !== -1);
  check("panel no longer saves MJL itself (only the manual file import keeps putMjl)",
    popupJs.indexOf("Master Journal List (automatic)\", rows: rows.length, importedAt: new Date().toISOString(), expires: DATA.mjlExpiresAt(new Date().toISOString()) });") === -1
    || (popupJs.match(/putMjl\(/g) || []).length === 1);
  check("batch WoS summary counts how many were saved, not just found, plus the HEC count",
    popupJs.indexOf("let checked = 0, found = 0, saved = 0, hecFound = 0, cached = 0, stoppedEarly = false;") !== -1
    && DATA.wosPassText({ checked: 55, found: 40, saved: 40, hecFound: 1, cached: 0 }) === "WoS categories: 40 found of 55 checked, 40 saved. HEC Y: 1 found (DOAJ).");
  // Store behaviour (MemoryStore shares the IdbStore keying).
  const wosStore = new DATA.MemoryStore();
  const wosAt = new Date().toISOString();
  const wosRows = [
    { issn: "14712180", journal: "BMC Microbiology", year: null, quartile: "", jif: null, wosIndex: "SCIE", wosCategory: "W", category: "", sourceFile: "Master Journal List (automatic)", editionYear: null, importedAt: wosAt, expires: DATA.mjlExpiresAt(wosAt) },
    { issn: "14712181", journal: "BMC Microbiology", year: null, quartile: "", jif: null, wosIndex: "SCIE", wosCategory: "W", category: "", sourceFile: "Master Journal List (automatic)", editionYear: null, importedAt: wosAt, expires: DATA.mjlExpiresAt(wosAt) },
    { issn: "09445013", journal: "Microbiological Research", year: null, quartile: "", jif: null, wosIndex: "SCIE", wosCategory: "W", category: "", sourceFile: "Master Journal List (automatic)", editionYear: null, importedAt: wosAt, expires: DATA.mjlExpiresAt(wosAt) },
  ];
  await wosStore.putMjl(wosRows, { fileName: "Master Journal List (automatic)", rows: wosRows.length, importedAt: wosAt, expires: DATA.mjlExpiresAt(wosAt) });
  const wosMeta = await wosStore.getMeta();
  check("saved WoS rows count grows: 3 journals stored, 1 file entry", wosMeta.mjlRows === 3 && wosMeta.mjlFiles.length === 1, JSON.stringify({ rows: wosMeta.mjlRows, files: wosMeta.mjlFiles.length }));
  check("getMjl answers a stored ISSN with no tab (BMC Microbiology print ISSN)",
    eq(await wosStore.getMjl(["14712180"]), { category: "W", index: "SCIE", issn: "14712180" }));
  check("getMjl answers the online ISSN of the same journal",
    eq(await wosStore.getMjl(["14712181"]), { category: "W", index: "SCIE", issn: "14712181" }));
  check("getMjl returns null for an unknown ISSN", (await wosStore.getMjl(["00000000"])) === null);
  check("getRank reads the stored WoS category (next lookup needs no fetch)",
    (await wosStore.getRank(["14712180"], 2021)).wosCategory === "W");
  await wosStore.putMjl(wosRows, { fileName: "Master Journal List (automatic)", rows: wosRows.length, importedAt: wosAt, expires: DATA.mjlExpiresAt(wosAt) });
  const wosMeta2 = await wosStore.getMeta();
  check("re-saving the same ISSNs does not duplicate rows or file entries",
    wosMeta2.mjlRows === 3 && wosMeta2.mjlFiles.length === 1, JSON.stringify({ rows: wosMeta2.mjlRows, files: wosMeta2.mjlFiles.length }));
  const wosOld = new DATA.MemoryStore();
  await wosOld.putMjl([{ issn: "12345678", journal: "Old", year: null, quartile: "", jif: null, wosIndex: "SCIE", wosCategory: "W", category: "", sourceFile: "Master Journal List (automatic)", editionYear: null, importedAt: "2024-01-01T00:00:00.000Z", expires: "2025-01-01T00:00:00.000Z" }], { fileName: "Master Journal List (automatic)", rows: 1, importedAt: "2024-01-01T00:00:00.000Z", expires: "2025-01-01T00:00:00.000Z" });
  check("expired WoS row does not answer getMjl", (await wosOld.getMjl(["12345678"])) === null);
  check("expired WoS row does not answer getRank", (await wosOld.getRank(["12345678"], 2024)).wosCategory === "");
  const wosNoExp = new DATA.MemoryStore();
  await wosNoExp.putMjl([{ issn: "87654321", journal: "Manual", year: null, quartile: "", jif: null, wosIndex: "ESCI", wosCategory: "X", category: "", sourceFile: "manual.csv", editionYear: null }], { fileName: "manual.csv", rows: 1, importedAt: wosAt });
  check("row without an expiry (manual import) stays valid", (await wosNoExp.getMjl(["87654321"])).category === "X");

  console.log("== 33. SJR auto-fetch with clearance present: chunked return, wrong-year rejection, named failure reason (27 Nov 2026) ==");
  // User correction 27 Nov 2026 11:27 PKT: after he downloaded
  // one file manually, Cloudflare was resolved for ALL pages the
  // extension opened in the background — no captcha ever appeared
  // in a background tab, not even once — and the auto-fetch STILL
  // did not work. The challenge was never the blocker.
  //
  // Re-diagnosis, with evidence:
  // (a) The export URLs are correct and year-respected: a plain
  // GET of journalrank.php?year=2020&out=xls returns the real
  // 2020 CSV (verified live 27 Nov 2026, header "Total Docs.
  // (2020)"), and ?out=xls with no year returns the latest
  // (2025) file.
  // (b) The old code returned the whole ~11 MB CSV as ONE
  // executeScript result — the one step that differs from the
  // manual import, which works (FileReader in the panel, no
  // executeScript). MV3 guidance says to keep executeScript
  // results small and to stream many-megabyte payloads in
  // chunks instead. The CSV is now stored on the tab's window
  // (per-year key) and read back in 4 MB slices.
  // (c) Second bug, proven the same day: the site's own Download
  // link is `journalrank.php?out=xls` with NO year parameter —
  // it exports the site's default (latest) year. The old code
  // tried it FIRST, so a 2020 request got the 2025 file, which
  // passed validation and was stored AS 2020. Now the link is
  // used only when it carries the requested year, and every CSV
  // is checked against its own header year before it is
  // accepted.
  const FREE33 = require("../freedata.js");
  check("sjrCsvYear reads the year from the real 2025 export header", FREE33.sjrCsvYear(realSjrFull) === 2025);
  check("sjrCsvYear reads 2020 from a 2020 header", FREE33.sjrCsvYear("Rank;Title;Total Docs. (2020);Total Docs. (3years)\n1;X;5;6") === 2020);
  check("sjrCsvYear returns null when the header carries no year", FREE33.sjrCsvYear("Rank;Title;Total Docs. (3years)\n1;X;5") === null);
  check("sjrCsvYear returns null for empty text", FREE33.sjrCsvYear("") === null);
  // Extract the REAL injected function from background.js and
  // run it with mocks: clearance present (fetch returns 200
  // CSV, no challenge page), document carrying the site's own
  // year-less Download link.
  function extractSjrInTabFetch(src) {
    const marker = "async function sjrInTabFetch(urls, year, mode, budgetMs) {";
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }
  const bgJs33 = fs.readFileSync(path.join(DIR, "..", "background.js"), "utf8");
  const sjrInTabSrc = extractSjrInTabFetch(bgJs33);
  check("sjrInTabFetch is extractable from background.js (self-contained, per-year window key)", sjrInTabSrc !== null && sjrInTabSrc.indexOf('window["__sjrCsv_" + year]') !== -1);
  const sjrInTabFetch = sjrInTabSrc ? eval("(" + sjrInTabSrc + ")") : null;
  const synth2020 = "Rank;Sourceid;Title;Type;Issn;Publisher;SJR;SJR Best Quartile;H index;Total Docs. (2020)\n1;123;Test Journal;journal;12345678;Test Pub;1,234;Q2;10;5\n";
  const urlsForYear = (y) => [
    "https://www.scimagojr.com/journalrank.php?year=" + y + "&out=xls",
    "https://www.scimagojr.com/journalrank.php?year=" + y + "&out=csv",
    "https://www.scimagojr.com/journalrank.php?download=csv&year=" + y,
  ];
  function mockTab(fetchMap, pageYear) {
    global.document = {
      baseURI: "https://www.scimagojr.com/journalrank.php?year=" + pageYear,
      querySelectorAll: () => [
        { getAttribute: () => "journalrank.php?out=xls", textContent: "Download" },
        { getAttribute: () => "journalrank.php?year=" + pageYear, textContent: String(pageYear) },
      ],
    };
    global.window = {};
    global.fetch = async (url) => ({ ok: true, status: 200, text: async () => fetchMap(String(url)) });
  }
  // The mock above replaces the real fetch: save it first and
  // restore it afterwards, so later sections (live DOAJ checks
  // in section 36) still have a real fetch. Deleting it here
  // used to leave `fetch` undefined for the rest of the suite.
  const realFetch33 = global.fetch;
  if (sjrInTabFetch) {
    // Case A — clearance present, latest year: the fetch works,
    // and the return is a SMALL ack (no 11 MB text in it).
    mockTab(() => realSjrFull, 2025);
    const rA = await sjrInTabFetch(urlsForYear(2025), 2025, "store", 90000);
    check("clearance present, 2025: in-tab fetch returns ok with a small ack, not the whole CSV",
      rA.ok === true && !("text" in rA) && rA.length === realSjrFull.length && rA.year === 2025,
      "length " + rA.length + ", year " + rA.year);
    check("clearance present, 2025: the CSV is stored on the tab window for chunked read-back (per-year key)",
      (global.window.__sjrCsv_2025 || "") === realSjrFull);
    // Chunked read-back: 4 MB slices rejoin to the identical
    // text (was 512 KB / 22 slices: an ~11 MB file now needs 3
    // round trips, not 22).
    const CHUNK = 4 * 1024 * 1024;
    let back = "";
    for (let s = 0; s < rA.length; s += CHUNK) back += (global.window.__sjrCsv_2025 || "").slice(s, s + CHUNK);
    check("chunked read-back (4 MB slices) rejoins to the identical CSV",
      back === realSjrFull, "slices " + Math.ceil(rA.length / CHUNK));
    // Case B — 2020: the site's year-less Download link is
    // skipped and the year-specific URL supplies the 2020 file.
    mockTab((u) => (u.indexOf("year=2020") !== -1 ? synth2020 : realSjrFull), 2020);
    const rB = await sjrInTabFetch(urlsForYear(2020), 2020, "store", 90000);
    check("2020: year-less site link is skipped, year URL supplies the 2020 file",
      rB.ok === true && rB.year === 2020 && (global.window.__sjrCsv_2020 || "").indexOf("Total Docs. (2020)") !== -1,
      "year " + rB.year);
    // Case C — 2020, but every URL returns the 2025 file: the
    // wrong-year file is refused, never stored.
    mockTab(() => realSjrFull, 2020);
    const rC = await sjrInTabFetch(urlsForYear(2020), 2020, "store", 90000);
    check("2020 with only the 2025 file on offer: refused as wrong-year, nothing stored",
      rC.ok === false && (rC.tried || []).every((t) => t.kind === "wrong-year") && !global.window.__sjrCsv_2020,
      JSON.stringify((rC.tried || []).map((t) => t.kind)));
    delete global.window;
    delete global.document;
    global.fetch = realFetch33;
  }
  // The worker guards the same year check at import time, and
  // the failure reason now travels to the panel instead of a
  // bare "blocked".
  check("worker importSjrText rejects a wrong-year file before storing (header-year guard)",
    bgJs33.indexOf("FREE.sjrCsvYear(text)") !== -1
    && bgJs33.indexOf("wrongYear: fileYear") !== -1);
  check("worker reads the stored CSV back in 4 MB slices, with a single-return fallback",
    bgJs33.indexOf("const CHUNK = 4 * 1024 * 1024;") !== -1
    && bgJs33.indexOf('func: (s, l, y) => ((window["__sjrCsv_" + y]) || "").slice(s, s + l)') !== -1
    && bgJs33.indexOf("async function fetchSjrCsvInTabSingle(tabId, year)") !== -1);
  check("tab-fetch outcome records the failure detail for late recovery",
    bgJs33.indexOf('detail: outcome.detail || ""') !== -1);
  check("sjrBlockReason maps wrong-year / 403 / timeout / html to one short phrase",
    DATA.sjrBlockReason("no candidate returned the CSV: wrong-year (https://www.scimagojr.com/journalrank.php?year=2020&out=xls)") === "SJR returned another year's file"
    && DATA.sjrBlockReason("no candidate returned the CSV: http-error 403 (https://www.scimagojr.com/journalrank.php?year=2020&out=xls)") === "SJR blocked the download (bot check)"
    && DATA.sjrBlockReason("no candidate returned the CSV: timeout (https://www.scimagojr.com/journalrank.php?year=2020&out=xls)") === "SJR download timed out"
    && DATA.sjrBlockReason("no candidate returned the CSV: html (https://www.scimagojr.com/journalrank.php?year=2020&out=xls)") === "SJR returned a page, not the file"
    && DATA.sjrBlockReason("something else") === "");
  check("sjrPlainOutcomeText appends the short reason to a blocked year, and stays unchanged without one",
    DATA.sjrPlainOutcomeText("blocked", 2021, 0, "no candidate returned the CSV: wrong-year (https://x)") === "SJR 2021 could not be downloaded automatically — tap Get free SJR data or Open SJR download page (SJR returned another year's file)"
    && DATA.sjrPlainOutcomeText("blocked", 2021) === "SJR 2021 could not be downloaded automatically — tap Get free SJR data or Open SJR download page");
  const popupJs33 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  check("ensureSjrYear returns the failure detail instead of a bare blocked",
    popupJs33.indexOf('return { state: "blocked", year: y, detail: res && res.detail ? res.detail : "" };') !== -1);
  check("single lookup shows the short failure reason in the SJR row",
    popupJs33.indexOf("rankingRows(data, rank, sjrNote, sjrDetail)") !== -1
    && popupJs33.indexOf("DATA.sjrBlockReason(sjrDetail)") !== -1);
  // SUPERSEDED in form 27 Nov 2026 (user order): the batch SJR
  // status is ONE tag showing only the latest year — the failure
  // detail still rides on that tag via sjrLatestPlainOutcomeText.
  check("batch SJR tag carries the failure detail for the latest year",
    popupJs33.indexOf("DATA.sjrLatestPlainOutcomeText(outcomes)") !== -1);
  check("Get free SJR data names the real failure reason instead of always saying bot check",
    popupJs33.indexOf("DATA.sjrBlockReason(res.detail)") !== -1
    && popupJs33.indexOf("SJR blocked the download (bot check)") !== -1);

  console.log("== 34. Batch resume actually wired, ownership, security sweep (27 Nov 2026) ==");
  // Resume was dead code before this fix: saveBatchState was never
  // called, runBatch ignored its options, and the Stop/Resume
  // buttons did not exist in the HTML at all.
  check("batchResumePoint returns the next row for a valid saved state",
    DATA.batchResumePoint({ rows: [1, 2, 3], results: [1, 2], nextIndex: 2 }) === 2);
  check("batchResumePoint refuses a finished batch",
    DATA.batchResumePoint({ rows: [1, 2, 3], results: [1, 2, 3], nextIndex: 3 }) === -1);
  check("batchResumePoint refuses results that do not match the saved row count",
    DATA.batchResumePoint({ rows: [1, 2, 3], results: [1], nextIndex: 2 }) === -1);
  check("batchResumePoint refuses null and a zero next index",
    DATA.batchResumePoint(null) === -1 && DATA.batchResumePoint({ rows: [1], results: [], nextIndex: 0 }) === -1);
  const popupJs34 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  check("runBatch saves state after every row",
    popupJs34.indexOf("saveBatchState(rows, batchResults, i + 1, batchElapsedMs())") !== -1);
  check("runBatch takes resume options and starts the loop at startIndex",
    popupJs34.indexOf("async function runBatch(rows, opts)") !== -1
    && popupJs34.indexOf("for (let i = startIndex; i < rows.length; i++)") !== -1
    && popupJs34.indexOf("opts.existingResults") !== -1);
  check("runBatch rebuilds the duplicate map from resumed rows",
    popupJs34.indexOf("if (resuming) batchResults.forEach((r, idx) => {") !== -1);
  check("Stop is checked after each row and breaks the loop",
    popupJs34.indexOf("if (batchStopRequested) { stopped = true; break; }") !== -1);
  check("a stopped batch shows the download and offers resume",
    popupJs34.indexOf("Batch stopped at ${batchResults.length} of ${rows.length} articles") !== -1
    && popupJs34.indexOf("pendingBatchState = { rows: rows, results: batchResults.slice(), nextIndex: batchResults.length") !== -1
    && popupJs34.indexOf("function updateBatchEntryVisibility()") !== -1);
  check("a finished batch clears the saved resume state",
    popupJs34.indexOf("// Finished: no resume state to keep.") !== -1
    && popupJs34.indexOf("clearBatchState();") !== -1);
  check("a new file clears any saved batch state only when its rows differ (a matching file keeps the resume)",
    popupJs34.indexOf("DATA.batchRowsMatch(previousSaved.rows, parsed.rows)") !== -1
    && popupJs34.indexOf("Different file from the saved batch — starting fresh.") !== -1);
  const panel34 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  check("Stop button exists in the panel; the separate Resume button is gone (Run is the only resume control, 28 Nov 2026)",
    panel34.indexOf('id="batch-stop"') !== -1 && panel34.indexOf('id="batch-resume"') === -1
    && panel34.indexOf('id="batch-new"') !== -1 && panel34.indexOf("Start a new batch instead") !== -1);
  check("panel footer names the owner",
    panel34.indexOf("Built by Mobeen Nasir") !== -1);
  check("panel has no inline scripts or event handlers",
    !/<script(?![^>]*src=)/.test(panel34) && !/ on\w+=/.test(panel34) && panel34.indexOf("javascript:") === -1);
  const manifest34 = JSON.parse(fs.readFileSync(path.join(DIR, "..", "manifest.json"), "utf8"));
  check("manifest name and author are the owner's, no internal Phase label",
    manifest34.name === "Journal Quartile Extension" && manifest34.author === "Mobeen Nasir"
    && manifest34.name.indexOf("Phase") === -1 && String(manifest34.action.default_title).indexOf("Phase") === -1);
  check("manifest is MV3, version 0.4.21, host permissions scoped",
    manifest34.manifest_version === 3 && manifest34.version === "0.4.21"
    && manifest34.host_permissions.indexOf("<all_urls>") === -1
    && manifest34.host_permissions.every((h) => h.indexOf("*://*/*") === -1));
  const pngSize = (file) => {
    const buf = fs.readFileSync(path.join(DIR, "..", "icons", file));
    if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  };
  check("manifest icons exist as real PNGs at 16, 48 and 128 px",
    eq(pngSize("icon16.png"), { w: 16, h: 16 }) && eq(pngSize("icon48.png"), { w: 48, h: 48 }) && eq(pngSize("icon128.png"), { w: 128, h: 128 }));
  check("side panel open trigger uses openPanelOnActionClick",
    fs.readFileSync(path.join(DIR, "..", "background.js"), "utf8").indexOf("openPanelOnActionClick: true") !== -1);
  const readme34 = fs.readFileSync(path.join(DIR, "..", "README.md"), "utf8");
  check("README states version 0.4.21 and has no em or en dashes",
    readme34.indexOf("0.4.21") !== -1 && readme34.indexOf("\u2014") === -1 && readme34.indexOf("\u2013") === -1);
  // Security: no code execution from data, no secrets, no trackers.
  const allJs34 = ["popup.js", "background.js", "jcr.js", "shared.js", "net.js", "freedata.js"]
    .map((f) => fs.readFileSync(path.join(DIR, "..", f), "utf8")).join("\n");
  check("no eval or new Function anywhere in extension code",
    allJs34.indexOf("eval(") === -1 && allJs34.indexOf("new Function") === -1);
  check("no secrets, keys or tracking calls in extension code",
    !/api[_-]?key|password|secret/i.test(allJs34.replace(/MAILTO/g, ""))
    && allJs34.indexOf("analytics") === -1 && allJs34.indexOf("gtag") === -1 && allJs34.indexOf("sentry") === -1);
  check("every value reaching innerHTML in the result is escaped at construction",
    popupJs34.indexOf('escapeHtml(data.title || "—")') !== -1
    && popupJs34.indexOf("escapeHtml(k)") !== -1 && popupJs34.indexOf("escapeHtml(rank.sourceFile)") !== -1);
  check("malicious CSV cells are neutralised, plain numbers are not",
    DATA.resultsToCsv([{ title: '=HYPERLINK("http://evil")', journal: "+cmd", year: "2021", issn: "", doi: "", rank: { source: "none" }, note: "@x" }])
      .indexOf("'=HYPERLINK") !== -1
    && DATA.resultsToCsv([{ title: "2021", journal: "", year: "2021", issn: "", doi: "", rank: { source: "none" }, note: "" }])
      .indexOf("'2021") === -1);
  check("data only goes to the public metadata APIs and the SJR/MJL sites",
    popupJs34.indexOf("api.crossref.org") !== -1 && popupJs34.indexOf("api.openalex.org") !== -1
    && allJs34.indexOf("jcr.clarivate.com") === -1 && allJs34.indexOf("clarivate.com/api") === -1);

  console.log("== 35. Single SJR tag, background-first tabs, auto WoS, download gating (27 Nov 2026) ==");
  // User order 27 Nov 2026 18:23 PKT, after the batch finished:
  // (1) no paragraph listing every saved SJR year — ONE tag
  // that is replaced when the next year saves; (2) SJR
  // auto-fetch fast and robust; (3) visible tabs only when a
  // background tab actually hits a Cloudflare check; (4) WoS
  // categories fetch automatically once SJR finishes, no click;
  // (5) the download button appears only once WoS is fetched.
  const FREE35 = require("../freedata.js");
  // (1) Single tag: the latest outcome only, never all years.
  const outcomes35 = new Map([
    [2015, { state: "fetched", year: 2015, rows: 41125 }],
    [2021, { state: "fetched", year: 2021, rows: 45380 }],
    [2022, { state: "fetched", year: 2022, rows: 46790 }],
  ]);
  check("single SJR tag shows only the latest year, with its row count",
    DATA.sjrLatestPlainOutcomeText(outcomes35) === "SJR 2022 saved, 46,790 rows",
    DATA.sjrLatestPlainOutcomeText(outcomes35));
  check("single SJR tag never lists more than one year",
    DATA.sjrLatestPlainOutcomeText(outcomes35).indexOf("2021") === -1
    && DATA.sjrLatestPlainOutcomeText(outcomes35).indexOf("2015") === -1);
  check("single SJR tag says from cache for a stored year",
    DATA.sjrLatestPlainOutcomeText(new Map([[2023, { state: "ready", year: 2023 }]])) === "SJR 2023 from cache");
  check("single SJR tag says no data yet for an unreleased year",
    DATA.sjrLatestPlainOutcomeText(new Map([[2026, { state: "not-released", year: 2026 }]])) === "No SJR data for 2026 yet");
  check("single SJR tag is empty with no outcomes",
    DATA.sjrLatestPlainOutcomeText(new Map()) === "" && DATA.sjrLatestPlainOutcomeText(null) === "");
  const popupJs35 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  check("batch SJR status uses the single tag, no joined paragraph",
    popupJs35.indexOf("batchSjrStatusEl.textContent = DATA.sjrLatestPlainOutcomeText(outcomes);") !== -1
    && popupJs35.indexOf('lines.join("; ")') === -1);
  check("finished batch summary no longer lists the fetched SJR years",
    popupJs35.indexOf("SJR data fetched for") === -1);
  // (3) Clearance freshness: 12h window.
  const now35 = Date.now();
  check("clearance is fresh just after a human verification",
    FREE35.sjrClearanceIsFresh(new Date(now35 - 1000).toISOString(), now35) === true);
  check("clearance is stale after 13 hours",
    FREE35.sjrClearanceIsFresh(new Date(now35 - 13 * 60 * 60 * 1000).toISOString(), now35) === false);
  check("clearance is fresh at 11 hours, stale with no timestamp",
    FREE35.sjrClearanceIsFresh(new Date(now35 - 11 * 60 * 60 * 1000).toISOString(), now35) === true
    && FREE35.sjrClearanceIsFresh(null, now35) === false
    && FREE35.sjrClearanceIsFresh("not-a-date", now35) === false);
  // (3) Tab policy in background.js: background first, visible
  // only on a real challenge; clearance recorded on every clear.
  // SUPERSEDED 28 Nov 2026 (shared SJR tab): the background
  // create is `chrome.tabs.create({ url, active: false })` in
  // getSjrSharedTab — url is the home page when clearance is
  // fresh, the ranking page otherwise — and the tab is reused
  // for every year instead of one tab per year.
  const bgJs35 = fs.readFileSync(path.join(DIR, "..", "background.js"), "utf8");
  check("SJR tab opens in the background first, never visible by default",
    bgJs35.indexOf("chrome.tabs.create({ url, active: false })") !== -1
    && bgJs35.indexOf("async function getSjrSharedTab(year)") !== -1);
  check("a visible SJR tab is created only in the escalation branch",
    (bgJs35.match(/chrome\.tabs\.create\(\{ url: FREE\.sjrRankPageUrl\(year\), active: true \}\)/g) || []).length === 1
    && bgJs35.indexOf("active: true })") > bgJs35.indexOf("active: false })"));
  check("clearance is recorded in chrome.storage.local when a tab clears",
    bgJs35.indexOf('chrome.storage.local.set({ sjrClearance: { clearedAt:') !== -1
    && bgJs35.indexOf("await setSjrClearance();") !== -1);
  check("challenge poll uses 1s steps, not a blind 30s wait",
    bgJs35.indexOf("async function pollSjrTabForClearance(tabId, budgetMs)") !== -1
    && bgJs35.indexOf("await sleepMs(1000);") !== -1);
  // Extract pollSjrTabForClearance and run it with mocks.
  function extractFn(src, marker) {
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }
  const pollSrc = extractFn(bgJs35, "async function pollSjrTabForClearance(tabId, budgetMs) {");
  check("pollSjrTabForClearance is extractable from background.js", pollSrc !== null);
  if (pollSrc) {
    global.FREE = FREE35;
    global.sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
    const cleanPage = "SJR ranking page " + "x".repeat(600);
    const poll = eval("(" + pollSrc + ")");
    global.readTabText = async () => cleanPage;
    check("poll sees a clean page at once (clearance present: ~1s, no blind wait)",
      (await poll(1, 10000)) === "cleared");
    global.readTabText = async () => "Just a moment... checking your browser";
    check("poll reports challenge when the page shows the check",
      (await poll(1, 10000)) === "challenge");
    global.readTabText = async () => "";
    check("poll does not mistake an empty, still-loading page for a challenge",
      (await poll(1, 1500)) === "timeout");
    global.readTabText = async () => "short page, no challenge words";
    check("poll times out on a page that never resolves",
      (await poll(1, 1500)) === "timeout");
  }
  // (4)+(5) Auto WoS + download gating in popup.js.
  // SUPERSEDED 28 Nov 2026: the pass takes an optional
  // onProgress callback (live "N of M checked" in the status
  // area); the batch calls pass one, the manual button calls
  // with no arguments.
  check("WoS pass is a shared function used by the batch and the button",
    popupJs35.indexOf("async function fetchBatchWoSCategories(onProgress, opts)") !== -1
    && popupJs35.indexOf("const wos = await fetchBatchWoSCategories((p) => {") !== -1
    && popupJs35.indexOf("const wosStopped = await fetchBatchWoSCategories((p) => {") !== -1
    && popupJs35.indexOf("const wos = await fetchBatchWoSCategories();") !== -1);
  const finishSeg = popupJs35.slice(popupJs35.indexOf("// Finished: no resume state to keep."));
  check("finished batch runs the WoS pass BEFORE the download is shown",
    finishSeg.indexOf("await fetchBatchWoSCategories(") !== -1
    && finishSeg.indexOf("await fetchBatchWoSCategories(") < finishSeg.indexOf("batchDownloadBtn.hidden = false;"));
  check("finished batch says what is still running while WoS fetches",
    popupJs35.indexOf('setBatchStatus(batchSummary + " Fetching WoS categories…");') !== -1
    && popupJs35.indexOf("DATA.wosProgressText(p.checked, p.total, p.hecFound, p.cached)") !== -1);
  const stopSeg = popupJs35.slice(popupJs35.indexOf("if (stopped) {"), popupJs35.indexOf("// Finished: no resume state to keep."));
  check("stopped batch also runs the WoS pass before showing the download",
    stopSeg.indexOf("await fetchBatchWoSCategories(") !== -1
    && stopSeg.indexOf("await fetchBatchWoSCategories(") < stopSeg.indexOf("batchDownloadBtn.hidden = false;"));
  check("manual WoS button stays as a re-check, not a requirement",
    popupJs35.indexOf("manual re-check") !== -1
    && popupJs35.indexOf('id="batch-mjl"') === -1); // button lives in sidepanel.html, not popup.js
  const panel35 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  check("panel still has the WoS button for a manual re-check",
    panel35.indexOf('id="batch-mjl"') !== -1 && panel35.indexOf("Get WoS categories (free)") !== -1);

  console.log("== 36. HEC fallback: DOAJ Y, HJRS import, MJL stability fix for the 3 SCIE misses (27 Nov 2026) ==");
  // User order 27 Nov 2026 18:35 PKT ("hec fallback"). Source
  // choice, verified live the same day: HEC publishes the
  // national list as a PDF (no importable international list),
  // so the automatic route is the free DOAJ API — a listed
  // journal is HEC Y. Verified live: FUUAST Journal of Biology
  // (2616-8758) and NUST Journal of Natural Sciences
  // (2710-222X) are in DOAJ; Biotechnology Journal International
  // (2456-7051), Int. J. Biosciences (2220-6655/2222-5234),
  // Asian J. Biochemistry (2582-3698), PJBB (2707-5494), BJSTR
  // (2574-1241), Jordan J. Agric. Sci. (1815-8625) are not.
  const FREE36 = require("../freedata.js");
  check("doajJournalUrl builds the documented ISSN lookup URL",
    FREE36.doajJournalUrl("26168758") === "https://doaj.org/api/search/journals/issn:2616-8758"
    && FREE36.doajJournalUrl("2710-222X") === "https://doaj.org/api/search/journals/issn:2710-222X");
  check("parseDoajResponse: total 1 lists the journal with its title",
    (() => { const p = FREE36.parseDoajResponse({ total: 1, results: [{ bibjson: { title: "FUUAST Journal of Biology" } }] }); return p.listed && p.title === "FUUAST Journal of Biology"; })());
  check("parseDoajResponse: total 0 is not listed",
    (() => { const p = FREE36.parseDoajResponse({ total: 0, results: [] }); return !p.listed && p.title === ""; })());
  check("parseDoajResponse: malformed JSON is not listed, never an error to invent from",
    !FREE36.parseDoajResponse(null).listed && !FREE36.parseDoajResponse({}).listed && !FREE36.parseDoajResponse("nope").listed);
  // Live DOAJ checks (real network, same pattern as the live
  // Crossref tests above). These are the two HEC-Y journals
  // from the user's CSV, plus one confirmed not-listed journal.
  try {
    const fuuast = await fetchJsonRetry(FREE36.doajJournalUrl("26168758"));
    check("LIVE DOAJ: FUUAST Journal of Biology (2616-8758) is listed -> HEC Y",
      FREE36.parseDoajResponse(fuuast).listed, JSON.stringify({ total: fuuast && fuuast.total }));
  } catch (err) {
    check("LIVE DOAJ: FUUAST Journal of Biology (2616-8758) is listed -> HEC Y", false, "network: " + err.message);
  }
  try {
    const nust = await fetchJsonRetry(FREE36.doajJournalUrl("2710222X"));
    check("LIVE DOAJ: NUST Journal of Natural Sciences (2710-222X) is listed -> HEC Y",
      FREE36.parseDoajResponse(nust).listed, JSON.stringify({ total: nust && nust.total }));
  } catch (err) {
    check("LIVE DOAJ: NUST Journal of Natural Sciences (2710-222X) is listed -> HEC Y", false, "network: " + err.message);
  }
  try {
    const bji = await fetchJsonRetry(FREE36.doajJournalUrl("24567051"));
    check("LIVE DOAJ: Biotechnology Journal International (2456-7051) is NOT listed -> no HEC Y",
      !FREE36.parseDoajResponse(bji).listed, JSON.stringify({ total: bji && bji.total }));
  } catch (err) {
    check("LIVE DOAJ: Biotechnology Journal International (2456-7051) is NOT listed -> no HEC Y", false, "network: " + err.message);
  }
  // HJRS import parsing (synthetic fixture).
  const hjrsText = fs.readFileSync(path.join(DIR, "synthetic-hjrs.csv"), "utf8");
  const hjrs = DATA.parseHecText(hjrsText, { fileName: "synthetic-hjrs.csv" });
  check("HJRS import parses 11 ISSN rows, 1 skipped (row with no category)",
    hjrs.rows.length === 11 && hjrs.skipped === 1, JSON.stringify({ rows: hjrs.rows.length, skipped: hjrs.skipped, warnings: hjrs.warnings }));
  const fuuastRow = hjrs.rows.find((r) => r.issn === "26168758");
  check("HJRS row: FUUAST is Y from 'Y category', source HJRS import",
    fuuastRow && fuuastRow.hecCategory === "Y" && fuuastRow.hecSource === "HJRS import", JSON.stringify(fuuastRow));
  check("HJRS import stores both ISSNs (print + online) for one journal",
    hjrs.rows.some((r) => r.issn === "22220356" && r.hecCategory === "Y")
    && hjrs.rows.some((r) => r.issn === "20724659" && r.hecCategory === "Y"));
  check("HJRS import reads W and X spellings too",
    hjrs.rows.some((r) => r.issn === "10161597" && r.hecCategory === "W")
    && hjrs.rows.some((r) => r.issn === "26171279" && r.hecCategory === "X"));
  // HEC store: put/get, expiry, dedupe.
  const hecStore = new DATA.MemoryStore();
  const hecImportedAt = new Date().toISOString();
  await hecStore.putHec([
    { issn: "26168758", journal: "FUUAST Journal of Biology", hecCategory: "Y", hecSource: "DOAJ", sourceFile: "DOAJ (automatic)", importedAt: hecImportedAt, expires: DATA.mjlExpiresAt(hecImportedAt) },
    { issn: "22220356", journal: "FUUAST Journal of Biology", hecCategory: "Y", hecSource: "DOAJ", sourceFile: "DOAJ (automatic)", importedAt: hecImportedAt, expires: DATA.mjlExpiresAt(hecImportedAt) },
  ], { fileName: "DOAJ (automatic)", rows: 2, importedAt: hecImportedAt, expires: DATA.mjlExpiresAt(hecImportedAt) });
  const hecHit = await hecStore.getHec(["26168758"]);
  check("HEC store: DOAJ Y row is answered by ISSN", hecHit && hecHit.category === "Y" && hecHit.source === "DOAJ", JSON.stringify(hecHit));
  check("HEC store: answered by the second ISSN too",
    (await hecStore.getHec(["22220356"])) !== null);
  check("HEC store: unknown ISSN is null", (await hecStore.getHec(["24567051"])) === null);
  const hecMeta = await hecStore.getMeta();
  check("HEC store: meta counts 2 rows, 1 file entry", hecMeta.hecRows === 2 && hecMeta.hecFiles.length === 1, JSON.stringify({ rows: hecMeta.hecRows, files: hecMeta.hecFiles.length }));
  const expiredStore = new DATA.MemoryStore();
  await expiredStore.putHec([
    { issn: "26168758", journal: "FUUAST Journal of Biology", hecCategory: "Y", hecSource: "DOAJ", importedAt: "2020-01-01T00:00:00.000Z", expires: "2021-01-01T00:00:00.000Z" },
  ], null);
  check("HEC store: expired automatic row does not answer", (await expiredStore.getHec(["26168758"])) === null);
  // Lookup order: HEC only in the "none" branch, never an override.
  const hecOnly = new DATA.MemoryStore();
  hecOnly.hec.set("26168758", { issn: "26168758", journal: "FUUAST Journal of Biology", hecCategory: "Y", hecSource: "DOAJ" });
  const hecRank = await hecOnly.getRank(["26168758"], 2019);
  check("lookup: HEC-only journal returns source none + HEC Y (DOAJ), never a quartile",
    hecRank && hecRank.source === "none" && hecRank.quartile === "" && hecRank.hecCategory === "Y" && hecRank.hecSource === "DOAJ", JSON.stringify(hecRank));
  const wosPlusHec = new DATA.MemoryStore();
  wosPlusHec.mjl = new Map();
  wosPlusHec.mjl.set("1319562X", { issn: "1319562X", journal: "Saudi Journal of Biological Sciences", wosCategory: "W", wosIndex: "SCIE" });
  wosPlusHec.hec.set("1319562X", { issn: "1319562X", journal: "Saudi Journal of Biological Sciences", hecCategory: "Y", hecSource: "DOAJ" });
  const wosRank = await wosPlusHec.getRank(["1319562X"], 2019);
  check("lookup: WoS W + HEC Y returns W and NO HEC value (HEC never overrides W/X)",
    wosRank && wosRank.wosCategory === "W" && !wosRank.hecCategory, JSON.stringify(wosRank));
  const sjrPlusHec = new DATA.MemoryStore();
  sjrPlusHec.sjr.set("26168758|2019", { issn: "26168758", journal: "FUUAST Journal of Biology", year: 2019, quartile: "Q4", sjr: 0.12 });
  sjrPlusHec.hec.set("26168758", { issn: "26168758", journal: "FUUAST Journal of Biology", hecCategory: "Y", hecSource: "DOAJ" });
  const sjrHecRank = await sjrPlusHec.getRank(["26168758"], 2019);
  check("lookup: SJR quartile + HEC Y returns SJR only, no HEC value",
    sjrHecRank && sjrHecRank.source === "SJR" && sjrHecRank.quartile === "Q4" && !sjrHecRank.hecCategory, JSON.stringify(sjrHecRank));
  // CSV: HEC column after WoS category, always labelled fallback.
  const hecCsv = DATA.resultsToCsv([
    { title: "T1", journal: "FUUAST Journal of Biology", year: "2019", issn: "2616-8758", doi: "10.0000/x", rank: { source: "none", quartile: "", jif: null, wosCategory: "", hecCategory: "Y", hecSource: "DOAJ" }, note: "Found by DOI. Not ranked (not in WoS or Scopus)" },
    { title: "T2", journal: "Saudi Journal of Biological Sciences", year: "2019", issn: "1319-562X", doi: "10.0000/y", rank: { source: "SJR", quartile: "Q1", jif: null, wosCategory: "W" }, note: "Found by DOI" },
  ]);
  const hecHeader = hecCsv.split("\n")[0];
  check("CSV header has an HEC category column right after WoS category",
    hecHeader.indexOf("WoS category,HEC category,") !== -1, hecHeader);
  check("CSV HEC cell is labelled fallback, NOT JCR/WoS, with its source",
    hecCsv.indexOf("HEC Y (fallback, NOT JCR/WoS; DOAJ)") !== -1);
  check("CSV row with a WoS category has a blank HEC cell (no double value)",
    (() => { const lines = hecCsv.split("\n"); return lines[2] && lines[2].indexOf(",W,,") !== -1; })(), hecCsv.split("\n")[2] || "");
  check("CSV 'not ranked' note is carried for a row with no ranking anywhere",
    hecCsv.indexOf("Not ranked (not in WoS or Scopus)") !== -1);
  // MJL stability fix (the 3 SCIE misses): a single early
  // "Found 0 results" must NOT be accepted as not-indexed.
  check("MJL stability: 1 reading at 2s is NOT stable", !FREE36.mjlNotIndexedIsStable(1, 2000));
  check("MJL stability: 2 readings at 4s is NOT stable yet (needs 8s)", !FREE36.mjlNotIndexedIsStable(2, 4000));
  check("MJL stability: 2 readings at 8s IS stable", FREE36.mjlNotIndexedIsStable(2, 8000));
  check("MJL stability: 3 readings at 10s IS stable", FREE36.mjlNotIndexedIsStable(3, 10000));
  const mjlFirstReading = FREE36.parseMjlSearchHtml("<p>Found 0 results</p><div>No search results found.</div>");
  const mjlSecondReading = FREE36.parseMjlSearchHtml("<p>Found 1 results</p><div>Web of Science Core Collection: Science Citation Index Expanded</div>");
  check("MJL sequence: first reading says not-indexed, second says SCIE/W — the first must not end the poll",
    mjlFirstReading.found === "not-indexed" && mjlSecondReading.found === "result" && mjlSecondReading.index === "SCIE" && mjlSecondReading.category === "W");
  const bgJs36 = fs.readFileSync(path.join(DIR, "..", "background.js"), "utf8");
  check("background: MJL tab poll waits for a STABLE not-indexed reading",
    bgJs36.indexOf("mjlNotIndexedIsStable") !== -1
    && bgJs36.indexOf("consecutiveNotIndexed") !== -1);
  check("background: a not-indexed MJL answer is confirmed once in a tab only when the shell said so, never retried after a stable tab reading (28 Nov 2026)",
    bgJs36.indexOf("result.notIndexed && !tabConfirmed") !== -1
    && bgJs36.indexOf("if (result && result.notIndexed) {") === -1);
  check("background: only a successful MJL category is cached in memory (no poisoned negatives)",
    bgJs36.indexOf("if (cacheKey && result && result.category) mjlCategoryCache.set(cacheKey, result);") !== -1);
  check("background: DOAJ HEC check exists with store-first read and worker-side save",
    bgJs36.indexOf("async function fetchHecCategory(issns, journal)") !== -1
    && bgJs36.indexOf('message.type === "fetchHecCategory"') !== -1
    && bgJs36.indexOf("await new FDATA.IdbStore().getHec(list)") !== -1
    && bgJs36.indexOf("await saveHecCategory(result, list, journal);") !== -1);
  // Wiring in the panel (source checks, same pattern as section 35).
  const popupJs36 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  check("panel: batch WoS pass also runs the HEC fallback and counts it",
    popupJs36.indexOf("memo.hecPromise = fetchHecCategory(r.issns, r.journal);") !== -1
    && popupJs36.indexOf("hecFound++") !== -1
    && DATA.wosPassText({ checked: 55, found: 40, saved: 40, hecFound: 1, cached: 0 }).indexOf("HEC Y: 1 found (DOAJ).") !== -1);
  check("panel: a found row with no ranking anywhere gets the 'not ranked' note",
    popupJs36.indexOf('Not ranked (not in WoS or Scopus)') !== -1);
  check("panel: single lookup chains the HEC check after the WoS check",
    popupJs36.indexOf("updateWosCategory(data, rankForExport).then(() => updateHecCategory(data, rankForExport));") !== -1
    && popupJs36.indexOf('["HEC category"') !== -1);
  check("panel: HEC row is labelled fallback, NOT JCR/WoS",
    popupJs36.indexOf("HEC \" + hec + \" — fallback, NOT JCR/WoS") !== -1);
  check("panel: HJRS import handler exists (parseHecText -> putHec)",
    popupJs36.indexOf("DATA.parseHecText(text, { fileName: file.name })") !== -1
    && popupJs36.indexOf("await getStore().putHec(parsed.rows,") !== -1);
  const panel36 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  check("panel HTML: HEC import section exists (file, import button, status)",
    panel36.indexOf('id="hec-file"') !== -1 && panel36.indexOf('id="hec-import"') !== -1
    && panel36.indexOf('id="hec-status"') !== -1 && panel36.indexOf("Import HEC data") !== -1);
  const manifest36 = JSON.parse(fs.readFileSync(path.join(DIR, "..", "manifest.json"), "utf8"));
  check("manifest: doaj.org host permission added, version 0.4.21",
    manifest36.host_permissions.indexOf("https://doaj.org/*") !== -1 && manifest36.version === "0.4.21");

  console.log("== 37. Batch fixes: SJR ultra-fast shared tab, first-tab leak, WoS progress, full-tab progress, WoS button, saved-status, 57/40 (28 Nov 2026) ==");
  // The user ran the v0.4.3 Naqqash batch (65 articles) and
  // reported 7 things: SJR auto-fetch is slow (first 2-3 years
  // slowest, later ones only a few seconds faster), the first
  // row's tab never closes, no WoS progress is shown, the full
  // tab opens fresh, the WoS button reappears after the batch,
  // the Import section says no WoS/HEC data was saved, and the
  // 57/40 numbers need explaining. Each fix below is tested
  // here; the mock tab tests run with a fake clock so they
  // finish in milliseconds, not minutes.
  const bgJs37 = fs.readFileSync(path.join(DIR, "..", "background.js"), "utf8");
  const popupJs37 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");

  // (6) WoS/HEC "not saved": the rows WERE in the store — the
  // Import status was never refreshed after the automatic pass,
  // so it still showed the text from when the panel opened.
  // Proof: 40 auto-saved WoS rows and 2 HEC rows persist, and
  // the status text now says so.
  const store37 = new DATA.MemoryStore();
  const mjlAutoRows = [];
  for (let i = 0; i < 40; i++) mjlAutoRows.push({ issn: String(10000000 + i), journal: "Journal " + i, year: null, quartile: "", jif: null, wosIndex: "SCIE", wosCategory: "W", category: "", sourceFile: "Master Journal List (automatic)", editionYear: null });
  await store37.putMjl(mjlAutoRows, { fileName: "Master Journal List (automatic)", rows: 40, importedAt: "2026-11-28T09:00:00.000Z", expires: DATA.mjlExpiresAt("2026-11-28") });
  await store37.putHec([
    { issn: "26168758", journal: "FUUAST Journal of Biology", year: null, quartile: "", jif: null, wosIndex: "", wosCategory: "", category: "Y", sourceFile: "DOAJ (automatic)", editionYear: null },
    { issn: "2710222X", journal: "NUST Journal of Natural Sciences", year: null, quartile: "", jif: null, wosIndex: "", wosCategory: "", category: "Y", sourceFile: "DOAJ (automatic)", editionYear: null },
  ], { fileName: "DOAJ (automatic)", rows: 2, importedAt: "2026-11-28T09:00:00.000Z", expires: DATA.sjrExpiresAt("2026-11-28") });
  const meta37 = await store37.getMeta();
  check("WoS/HEC storage proof: 40 auto-saved WoS rows and 2 HEC rows persist in the store (counted, not assumed)",
    meta37.mjlRows === 40 && meta37.hecRows === 2, "mjlRows=" + meta37.mjlRows + " hecRows=" + meta37.hecRows);
  check("WoS auto-saved rows look up by ISSN (the next batch is instant)",
    (await store37.getMjl(["10000000"])).category === "W");
  check("mjlStatusText: 40 auto-saved rows say 'stored automatically (per-article checks)', not 'no list imported'",
    DATA.mjlStatusText(meta37).indexOf("40 journals stored automatically (per-article checks)") !== -1
    && DATA.mjlStatusText(meta37).indexOf("Valid until November 2027") !== -1);
  check("mjlStatusText: a list-file import says so, and no rows says categories are checked per article",
    DATA.mjlStatusText({ mjlRows: 5, mjlFiles: [{ fileName: "mjl.csv", importedAt: "2026-11-28T09:00:00.000Z" }] }).indexOf("from an imported list file") !== -1
    && DATA.mjlStatusText({ mjlRows: 0 }).indexOf("No WoS list imported yet. Categories are checked per article") === 0);
  check("hecStatusText: 2 saved rows say 'stored (DOAJ check, fallback only)', none says the check runs automatically",
    DATA.hecStatusText(meta37).indexOf("2 journals stored (DOAJ check, fallback only)") !== -1
    && DATA.hecStatusText({ hecRows: 0 }).indexOf("No HEC data saved yet. The HEC Y check runs automatically from DOAJ") === 0);
  check("refreshImportStatus uses the auto-vs-file status helpers",
    popupJs37.indexOf("mjlStatusEl.textContent = DATA.mjlStatusText(meta);") !== -1
    && popupJs37.indexOf("hecStatusEl.textContent = DATA.hecStatusText(meta);") !== -1);
  check("runBatch refreshes the Import status after the automatic WoS pass (finished AND stopped)",
    popupJs37.indexOf("refreshImportStatus();\n    saveBatchLiveState(true);") !== -1);

  // (3) WoS progress, shown live in the same status area.
  check("wosProgressText: 'Fetching WoS categories... N of M checked', HEC count appended when found",
    DATA.wosProgressText(0, 55, 0) === "Fetching WoS categories... 0 of 55 checked"
    && DATA.wosProgressText(3, 55, 2) === "Fetching WoS categories... 3 of 55 checked (HEC Y: 2 found)"
    && DATA.wosProgressText(55, 55, 0) === "Fetching WoS categories... 55 of 55 checked");
  check("runBatch passes a live-progress callback into the WoS pass (finished and stopped paths)",
    popupJs37.indexOf("const wos = await fetchBatchWoSCategories((p) => {") !== -1
    && popupJs37.indexOf("const wosStopped = await fetchBatchWoSCategories((p) => {") !== -1
    && popupJs37.indexOf('setBatchStatus(batchSummary + " " + DATA.wosProgressText(p.checked, p.total, p.hecFound, p.cached));') !== -1);
  check("fetchBatchWoSCategories reports progress after every checked row",
    popupJs37.indexOf('if (typeof onProgress === "function") onProgress({ checked, total: totalToCheck, hecFound, cached });') !== -1);

  // (5) WoS button after the batch: only rows that still need
  // a check keep it visible.
  check("batchRowsNeedingWosCheck: a row with ISSNs, no category, never checked needs a re-check",
    DATA.batchRowsNeedingWosCheck([{ issns: ["01782762"], rank: { source: "none" }, wosChecked: false }]) === 1);
  check("batchRowsNeedingWosCheck: categorised, definitively not-indexed, and ISSN-less rows need none",
    DATA.batchRowsNeedingWosCheck([
      { issns: ["01782762"], rank: { source: "none", wosCategory: "W" }, wosChecked: true },
      { issns: ["01782762"], rank: { source: "none" }, wosChecked: true },
      { issns: [], rank: { source: "none" }, wosChecked: false },
    ]) === 0);
  check("runBatch decides the WoS button from the rows after the auto pass (finished and stopped)",
    popupJs37.indexOf("updateBatchMjlButton();") !== -1
    && popupJs37.indexOf("const need = DATA.batchRowsNeedingWosCheck(batchResults);") !== -1);
  check("manual WoS button re-decides its own visibility after a re-check",
    popupJs37.indexOf("updateBatchMjlButton();\n      saveBatchLiveState(false);") !== -1);

  // (4) Full-tab batch progress: the batch owner publishes a
  // small live state; any other page renders it on open and
  // on change.
  const live37 = DATA.buildBatchLiveState({ status: "12 of 65 articles done", sjrTag: "SJR 2017 saved, 41,551 rows", progressPct: 18, resultsHidden: true, downloadHidden: true, mjlHidden: true, stopHidden: false, pickerHidden: true, testsetHidden: true, newBatchHidden: true, runDisabled: true, progressHidden: false, finished: false, updatedAt: new Date().toISOString() });
  check("buildBatchLiveState round-trips status, SJR tag, progress, and every button state",
    live37.status === "12 of 65 articles done" && live37.sjrTag === "SJR 2017 saved, 41,551 rows" && live37.progressPct === 18
    && live37.downloadHidden === true && live37.stopHidden === false && live37.pickerHidden === true && live37.testsetHidden === true && live37.runDisabled === true && live37.finished === false && !!live37.updatedAt);
  check("batchLiveStateIsFresh: fresh now, stale after 25 hours",
    DATA.batchLiveStateIsFresh(live37, Date.now()) === true
    && DATA.batchLiveStateIsFresh(live37, Date.now() + 25 * 60 * 60 * 1000) === false);
  check("runBatch owns the shared live state and publishes it as the batch runs",
    popupJs37.indexOf("batchLiveOwner = true;") !== -1
    && popupJs37.indexOf("function saveBatchLiveState(finished)") !== -1
    && popupJs37.indexOf('chrome.storage.local.set({ batchLive: buildCurrentBatchLiveState(finished) }') !== -1);
  check("a non-owner page follows the live state on change and renders it on open",
    popupJs37.indexOf("chrome.storage.onChanged.addListener((changes, area) => {") !== -1
    && popupJs37.indexOf("if (area !== \"local\" || !changes.batchLive || batchLiveOwner) return;") !== -1
    && popupJs37.indexOf("restoreBatchLiveState();") !== -1);
  check("full tab restores a finished batch's results so its Download button works",
    popupJs37.indexOf('if (state.finished && Array.isArray(r.lastBatch) && r.lastBatch.length && !batchResults.length) {') !== -1
    && popupJs37.indexOf("batchResults = r.lastBatch;") !== -1);
  check("runBatch prefetches every distinct year in the file (at most 3 at once) instead of one year at a time",
    popupJs37.indexOf("const batchYears = [...new Set(rows.map((r) => r.year).filter((y) => y && parseInt(y, 10) <= sjrLatestYear()))];") !== -1
    && popupJs37.indexOf("for (let k = 0; k < 3; k++) prefetchNext();") !== -1);
  check("runBatch sweeps leftover tabs at batch end (finished, stopped, and early-stop paths)",
    (popupJs37.match(/sendSweepTabs\(\);/g) || []).length >= 3
    && popupJs37.indexOf('sendBackgroundMessage({ type: "sweepTabs" }, 10000)') !== -1);

  // (7) The 57/40 numbers, verified against the user's real
  // batch output (tests/naqqash-results-20261127.csv, 65 rows)
  // and the test set. This is the record of what the numbers
  // mean — the fixture is the evidence.
  const results37 = DATA.parseCsv(fs.readFileSync(path.join(DIR, "naqqash-results-20261127.csv"), "utf8"));
  const header37 = results37[0];
  const col37 = (name) => header37.indexOf(name);
  const rows37 = results37.slice(1).filter((r) => r.length > 1);
  const cell37 = (r, name) => r[col37(name)] || "";
  const found37 = rows37.filter((r) => cell37(r, "Status / note").indexOf("Not found") === -1);
  const notFound37 = rows37.filter((r) => cell37(r, "Status / note").indexOf("Not found") !== -1);
  const noRank37 = found37.filter((r) => !cell37(r, "JCR quartile (year)").trim() && !cell37(r, "SJR quartile - fallback NOT JCR (year)").trim());
  check("57/40 fixture: 65 rows, 57 found, 8 not found, 0 JCR, 39 SJR fallback, 18 found but no ranking data",
    rows37.length === 65 && found37.length === 57 && notFound37.length === 8
    && rows37.filter((r) => cell37(r, "JCR quartile (year)").trim()).length === 0
    && rows37.filter((r) => cell37(r, "SJR quartile - fallback NOT JCR (year)").trim()).length === 39
    && noRank37.length === 18,
    "rows=" + rows37.length + " found=" + found37.length + " notFound=" + notFound37.length + " noRank=" + noRank37.length);
  check("57/40 fixture: 38 WoS categories in the old run (the 3 SCIE misses), 2 duplicates flagged",
    rows37.filter((r) => cell37(r, "WoS category").trim()).length === 38
    && rows37.filter((r) => cell37(r, "Status / note").indexOf("Same article as row") !== -1).length === 2);
  check("57/40 fixture: the 18 are 14 non-indexed journals + 2 book chapters + 2 with a WoS category but no quartile",
    noRank37.filter((r) => cell37(r, "WoS category").trim()).length === 2
    && noRank37.filter((r) => !cell37(r, "WoS category").trim()).length === 16
    && noRank37.some((r) => cell37(r, "Journal").indexOf("Physiological and Molecular Plant Pathology") !== -1)
    && noRank37.some((r) => cell37(r, "Journal").indexOf("Israeli Journal of Aquaculture") !== -1)
    && noRank37.some((r) => cell37(r, "Journal").indexOf("Plant Ecophysiology and Adaptation") !== -1)
    && noRank37.some((r) => cell37(r, "Journal").indexOf("Bio-organic Amendments") !== -1));
  check("57/40 fixture: the 2 HEC Y journals (FUUAST, NUST) sit inside the 18, not among the ranked rows",
    noRank37.some((r) => cell37(r, "Journal").indexOf("FUUAST Journal of Biology") !== -1)
    && noRank37.some((r) => cell37(r, "Journal").indexOf("NUST Journal of Natural Sciences") !== -1));
  const testSet37 = DATA.parseArticleListText(fs.readFileSync(path.join(DIR, "..", "test-set.csv"), "utf8"));
  const scie37 = testSet37.rows.filter((r) => ["Saudi Journal of Biological Sciences", "Microorganisms", "Biology and Fertility of Soils"].indexOf(r.journal) !== -1);
  check("57/40 fixture: the 3 SCIE journals are in the test set and all three missed WoS in the old run (SJR Q1/Q2/Q1, blank WoS)",
    scie37.length === 3
    && scie37.every((r) => rows37.some((x) => cell37(x, "Journal") === r.journal && cell37(x, "SJR quartile - fallback NOT JCR (year)").trim() && !cell37(x, "WoS category").trim())),
    JSON.stringify(scie37.map((r) => r.journal)));
  check("57/40 fix: the MJL tab path now tries the next ISSN after a stable not-indexed instead of returning (dual-ISSN root cause)",
    bgJs37.indexOf("sawNotIndexed = true;") !== -1
    && bgJs37.indexOf("if (sawNotIndexed) return { category: \"\", index: \"\", issn: list[list.length - 1], notIndexed: true };") !== -1);
  check("57/40 fix: the MJL direct-fetch loop also continues to the next ISSN after a not-indexed",
    bgJs37.indexOf("result = { category: \"\", index: \"\", issn, notIndexed: true };\n      continue;") !== -1);

  // (7, live) MJL tries every ISSN: run the REAL
  // fetchMjlCategoryViaTab from background.js against mocked
  // chrome tabs, with a fake clock so the 8s stability wait
  // costs no real time. Biology and Fertility of Soils is the
  // case: print ISSN 0178-2762 says not-indexed, online ISSN
  // 1432-0789 is SCIE/W — the old code returned after the
  // first and never tried the second.
  function extractFn37(src, marker) {
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }
  const savedGlobals37 = { chrome: global.chrome, FREE: global.FREE, DateNow: Date.now, fetch: global.fetch, document: global.document, window: global.window };
  let fakeNow37 = 1000000;
  const realDateNow37 = Date.now;
  try {
    Date.now = () => fakeNow37;
    const storage37 = {};
    const tabs37 = new Map();
    const removedTabs37 = [];
    let nextTabId37 = 1;
    let mjlTextFor37 = (issn) => "Found 0 results";
    global.chrome = {
      tabs: {
        create: async (opts) => {
          const id = nextTabId37++;
          tabs37.set(id, { id, url: opts.url, status: "complete" });
          return { id };
        },
        get: async (id) => {
          const t = tabs37.get(id);
          if (!t) throw new Error("No tab with id: " + id);
          return t;
        },
        remove: async (id) => { removedTabs37.push(id); tabs37.delete(id); },
        onUpdated: { addListener: () => {}, removeListener: () => {} },
      },
      scripting: {
        executeScript: async (call) => {
          const tab = tabs37.get(call.target.tabId);
          // The tab URL carries the hyphenated ISSN
          // (mjlSearchUrl formats 14320789 as 1432-0789).
          const issn = tab ? (String(tab.url || "").split("issn=")[1] || "").replace(/-/g, "") : "";
          return [{ result: mjlTextFor37(issn) }];
        },
      },
      storage: {
        local: {
          get: (key, cb) => { const v = {}; v[key] = storage37[key]; cb(v); },
          set: (obj, cb) => { Object.assign(storage37, obj); if (cb) cb(); },
        },
      },
    };
    global.FREE = require("../freedata.js");
    global.sleepMs = async (ms) => { fakeNow37 += ms; };
    global.EXTENSION_TABS_KEY = "extensionTabs";
    const evalFn37 = (src, marker) => {
      const s = extractFn37(src, marker);
      return s ? eval("(" + s + ")") : null;
    };
    global.extensionTabsGet = evalFn37(bgJs37, "function extensionTabsGet() {");
    global.extensionTabsSet = evalFn37(bgJs37, "function extensionTabsSet(list) {");
    global.registerExtensionTab = evalFn37(bgJs37, "async function registerExtensionTab(tabId, purpose) {");
    global.unregisterExtensionTab = evalFn37(bgJs37, "async function unregisterExtensionTab(tabId) {");
    global.closeExtensionTab = evalFn37(bgJs37, "async function closeExtensionTab(tabId) {");
    global.waitForTabLoad = evalFn37(bgJs37, "async function waitForTabLoad(tabId, timeoutMs) {");
    global.readTabText = evalFn37(bgJs37, "async function readTabText(tabId) {");
    const fetchMjlViaTab37 = evalFn37(bgJs37, "async function fetchMjlCategoryViaTab(issns) {");
    check("MJL mock: fetchMjlCategoryViaTab is extractable with its tab helpers",
      !!fetchMjlViaTab37 && !!global.registerExtensionTab && !!global.closeExtensionTab && !!global.waitForTabLoad && !!global.readTabText);
    if (fetchMjlViaTab37) {
      // Case A: print ISSN misses, online ISSN is SCIE.
      mjlTextFor37 = (issn) => (issn === "14320789"
        ? "Found 1 result. Biology and Fertility of Soils. Web of Science Core Collection: Science Citation Index Expanded."
        : "Found 0 results");
      removedTabs37.length = 0;
      const rA = await fetchMjlViaTab37(["01782762", "14320789"]);
      check("MJL mock: print ISSN not-indexed, online ISSN resolves to SCIE/W (the dual-ISSN fix)",
        rA.category === "W" && rA.index === "SCIE" && rA.issn === "14320789", JSON.stringify(rA));
      check("MJL mock: both tabs closed after the check (no leak)",
        removedTabs37.length === 2, "removed=" + JSON.stringify(removedTabs37));
      check("MJL mock: tab registry is empty after the closes",
        (await global.extensionTabsGet()).length === 0);
      // Case B: both ISSNs miss — the answer is not-indexed,
      // and both tabs still close.
      mjlTextFor37 = () => "Found 0 results";
      removedTabs37.length = 0;
      const rB = await fetchMjlViaTab37(["01782762", "14320789"]);
      check("MJL mock: both ISSNs not-indexed gives notIndexed, not an error",
        rB.notIndexed === true && !rB.category, JSON.stringify(rB));
      check("MJL mock: both tabs closed on the not-indexed path too",
        removedTabs37.length === 2, "removed=" + JSON.stringify(removedTabs37));
    }
  } finally {
    Date.now = realDateNow37;
    global.chrome = savedGlobals37.chrome;
    global.FREE = savedGlobals37.FREE;
    global.fetch = savedGlobals37.fetch;
    global.document = savedGlobals37.document;
    global.window = savedGlobals37.window;
    delete global.sleepMs;
    delete global.EXTENSION_TABS_KEY;
    delete global.extensionTabsGet;
    delete global.extensionTabsSet;
    delete global.registerExtensionTab;
    delete global.unregisterExtensionTab;
    delete global.closeExtensionTab;
    delete global.waitForTabLoad;
    delete global.readTabText;
  }

  // (1, live) Shared SJR tab + 4 MB chunks + parallel years:
  // run the REAL getSjrSharedTab, sweepExtensionTabs, and
  // fetchSjrCsvInTab against mocked chrome. The CSVs are
  // synthetic ~11 MB files, so the slice count is real.
  const savedGlobals37b = { chrome: global.chrome, FREE: global.FREE, fetch: global.fetch, document: global.document, window: global.window };
  try {
    const storage37b = { sjrClearance: { clearedAt: new Date().toISOString() } };
    const tabs37b = new Map();
    const removedTabs37b = [];
    const createdUrls37b = [];
    let nextTabId37b = 7;
    let executeCalls37b = 0;
    let storeCalls37b = 0;
    let sliceCalls37b = 0;
    const mockWindow37b = {};
    const sjrRow37b = "1;123;Test Journal;journal;12345678;Test Pub;1,234;Q2;10;5\n";
    const fakeCsv37b = (year) => "Rank;Sourceid;Title;Type;Issn;Publisher;SJR;SJR Best Quartile;H index;Total Docs. (" + year + ")\n" + sjrRow37b.repeat(180000);
    const csv2021b = fakeCsv37b(2021);
    const csv2020b = fakeCsv37b(2020);
    global.chrome = {
      tabs: {
        create: async (opts) => {
          const id = nextTabId37b++;
          createdUrls37b.push(opts.url);
          tabs37b.set(id, { id, url: opts.url, status: "complete" });
          return { id };
        },
        get: async (id) => {
          const t = tabs37b.get(id);
          if (!t) throw new Error("No tab with id: " + id);
          return t;
        },
        remove: async (id) => { removedTabs37b.push(id); tabs37b.delete(id); },
        onUpdated: { addListener: () => {}, removeListener: () => {} },
      },
      scripting: {
        executeScript: async (call) => {
          executeCalls37b++;
          const args = call.args || [];
          if (args[2] === "store") {
            storeCalls37b++;
            global.window = mockWindow37b;
            global.document = { baseURI: "https://www.scimagojr.com/journalrank.php?year=" + args[1], querySelectorAll: () => [{ getAttribute: () => "journalrank.php?out=xls", textContent: "Download" }] };
            global.fetch = async (url) => ({ ok: true, status: 200, text: async () => (String(url).indexOf("year=2020") !== -1 ? csv2020b : csv2021b) });
            const res = await global.__sjrInTabFetch37b(args[0], args[1], "store", args[3]);
            return [{ result: res }];
          }
          sliceCalls37b++;
          const key = "__sjrCsv_" + args[2];
          return [{ result: (mockWindow37b[key] || "").slice(args[0], args[0] + args[1]) }];
        },
      },
      storage: {
        local: {
          get: (key, cb) => { const v = {}; v[key] = storage37b[key]; cb(v); },
          set: (obj, cb) => { Object.assign(storage37b, obj); if (cb) cb(); },
        },
      },
    };
    global.FREE = require("../freedata.js");
    global.sleepMs = async () => {};
    global.EXTENSION_TABS_KEY = "extensionTabs";
    global.sjrSharedTabId = null;
    global.sjrSharedTabCreating = null;
    const evalFn37b = (src, marker) => {
      const s = extractFn37(src, marker);
      return s ? eval("(" + s + ")") : null;
    };
    global.extensionTabsGet = evalFn37b(bgJs37, "function extensionTabsGet() {");
    global.extensionTabsSet = evalFn37b(bgJs37, "function extensionTabsSet(list) {");
    global.registerExtensionTab = evalFn37b(bgJs37, "async function registerExtensionTab(tabId, purpose) {");
    global.unregisterExtensionTab = evalFn37b(bgJs37, "async function unregisterExtensionTab(tabId) {");
    global.closeExtensionTab = evalFn37b(bgJs37, "async function closeExtensionTab(tabId) {");
    global.waitForTabLoad = async () => true;
    global.pollSjrTabForClearance = async () => "cleared";
    global.getSjrClearance = evalFn37b(bgJs37, "function getSjrClearance() {");
    global.setSjrClearance = evalFn37b(bgJs37, "function setSjrClearance() {");
    global.__sjrInTabFetch37b = evalFn37b(bgJs37, "async function sjrInTabFetch(urls, year, mode, budgetMs) {");
    global.sjrInTabFetch = global.__sjrInTabFetch37b; // the single-return fallback calls it by this name
    global.sjrTriedSummary = evalFn37b(bgJs37, "function sjrTriedSummary(tried) {");
    global.fetchSjrCsvInTabSingle = evalFn37b(bgJs37, "async function fetchSjrCsvInTabSingle(tabId, year) {");
    global.fetchSjrCsvInTab = evalFn37b(bgJs37, "async function fetchSjrCsvInTab(tabId, year) {");
    const getShared37b = evalFn37b(bgJs37, "async function getSjrSharedTab(year) {");
    const sweep37b = evalFn37b(bgJs37, "async function sweepExtensionTabs(keepTabId) {");
    check("SJR mock: shared-tab getter, sweep, and chunked fetch are extractable",
      !!getShared37b && !!sweep37b && !!global.fetchSjrCsvInTab && !!global.__sjrInTabFetch37b);
    if (getShared37b && sweep37b && global.fetchSjrCsvInTab) {
      // Clearance is fresh: ONE tab for two years, opened on
      // the light home page, second call warm.
      const t1 = await getShared37b(2021);
      const t2 = await getShared37b(2020);
      check("SJR mock: two years share ONE tab (1 create, not 2)",
        createdUrls37b.length === 1 && t1.tabId === t2.tabId, "creates=" + createdUrls37b.length + " tabIds=" + t1.tabId + "/" + t2.tabId);
      check("SJR mock: with fresh clearance the shared tab opens on the light home page, no ranking-page load",
        createdUrls37b[0] === "https://www.scimagojr.com/" && t2.warm === true, "url=" + createdUrls37b[0] + " warm=" + t2.warm);
      // Parallel years from the one tab: each year's CSV comes
      // back whole, under its own per-year key.
      const fetchStarted37b = Date.now();
      const [csvA, csvB] = await Promise.all([
        global.fetchSjrCsvInTab(t1.tabId, 2021),
        global.fetchSjrCsvInTab(t1.tabId, 2020),
      ]);
      const fetchMs37b = Date.now() - fetchStarted37b;
      check("SJR mock: parallel 2021 + 2020 fetches from one tab each return their own year's CSV (no clobber)",
        csvA.text === csv2021b && csvB.text === csv2020b,
        "2021 len=" + (csvA.text || "").length + " 2020 len=" + (csvB.text || "").length);
      check("SJR mock: ~11 MB per year reads back in 4 MB slices (3 slices, not 22) — 8 executeScript calls for 2 years",
        storeCalls37b === 2 && sliceCalls37b === 6 && executeCalls37b === 8,
        "store=" + storeCalls37b + " slices=" + sliceCalls37b + " total=" + executeCalls37b);
      console.log("  [timing] SJR mock fetch: 2 years x ~11 MB, " + executeCalls37b + " executeScript calls, " + fetchMs37b + " ms (mock, no network)");
      // The sweep closes the shared tab and empties the registry.
      const remaining37b = await sweep37b(null);
      check("SJR mock: sweep closes the shared tab and empties the registry",
        remaining37b === 0 && removedTabs37b.indexOf(t1.tabId) !== -1, "remaining=" + remaining37b + " removed=" + JSON.stringify(removedTabs37b));
      // A tab the user navigated away from is NOT closed by the sweep.
      const userTab = await global.chrome.tabs.create({ url: "https://example.com/", active: false });
      await global.registerExtensionTab(userTab.id, "sjr");
      const remaining2 = await sweep37b(null);
      check("SJR mock: sweep leaves a registered tab the user navigated elsewhere alone",
        remaining2 === 1 && removedTabs37b.indexOf(userTab.id) === -1, "remaining=" + remaining2);
    }
    // Store-phase timing (the cost the prefetch now overlaps):
    // parse + store a synthetic 30k-row SJR file in Node.
    const synthRows37b = [];
    for (let i = 0; i < 30000; i++) synthRows37b.push((i + 1) + ";" + (1000 + i) + ";Synthetic Journal " + i + ";journal;" + String(10000000 + i) + ";Pub;1,5;Q3;20;100");
    const synthText37b = "Rank;Sourceid;Title;Type;Issn;Publisher;SJR;SJR Best Quartile;H index;Total Docs. (2021)\n" + synthRows37b.join("\n") + "\n";
    const parseStart37b = Date.now();
    const parsed37b = DATA.parseSjrText(synthText37b, { fileName: "synthetic-2021.csv", year: 2021 });
    const parseMs37b = Date.now() - parseStart37b;
    const store37b = new DATA.MemoryStore();
    const putStart37b = Date.now();
    await store37b.putSjr(parsed37b.rows, { fileName: "synthetic-2021.csv", year: 2021, rows: parsed37b.rows.length, importedAt: new Date().toISOString(), expires: DATA.sjrExpiresAt(new Date().toISOString()) });
    const putMs37b = Date.now() - putStart37b;
    check("store-phase timing: 30,000-row synthetic SJR file parses and stores (the phase the prefetch overlaps)",
      parsed37b.rows.length === 30000 && (await store37b.getRank([String(10000000)], 2021)).source === "SJR",
      "parsed=" + parsed37b.rows.length);
    console.log("  [timing] SJR store phase (Node): parse 30,000 rows " + parseMs37b + " ms, store " + putMs37b + " ms");
  } finally {
    global.chrome = savedGlobals37b.chrome;
    global.FREE = savedGlobals37b.FREE;
    global.fetch = savedGlobals37b.fetch;
    global.document = savedGlobals37b.document;
    global.window = savedGlobals37b.window;
    delete global.sleepMs;
    delete global.EXTENSION_TABS_KEY;
    delete global.sjrSharedTabId;
    delete global.sjrSharedTabCreating;
    delete global.extensionTabsGet;
    delete global.extensionTabsSet;
    delete global.registerExtensionTab;
    delete global.unregisterExtensionTab;
    delete global.closeExtensionTab;
    delete global.waitForTabLoad;
    delete global.pollSjrTabForClearance;
    delete global.getSjrClearance;
    delete global.setSjrClearance;
    delete global.__sjrInTabFetch37b;
    delete global.sjrInTabFetch;
    delete global.sjrTriedSummary;
    delete global.fetchSjrCsvInTabSingle;
    delete global.fetchSjrCsvInTab;
  }

  console.log("== 39. WoS bar + button during pass; manual re-check note; WoS slowdown fixes; resume-aware Run button (28 Nov 2026) ==");
  // Manual re-check note: says what it is and how many rows.
  check("mjlRecheckNoteText: none, one, several",
    DATA.mjlRecheckNoteText(0) === ""
    && DATA.mjlRecheckNoteText(1) === "Manual re-check: 1 article still needs a WoS check"
    && DATA.mjlRecheckNoteText(5) === "Manual re-check: 5 articles still need a WoS check");
  const popupJs39 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const bgJs39 = fs.readFileSync(path.join(DIR, "..", "background.js"), "utf8");
  // WoS bar moves with the WoS pass; button stays hidden during it.
  // (29 Nov 2026: the width write now goes through
  // setBatchProgress, which also moves the count pill.)
  check("WoS onProgress moves the progress bar with checked/total",
    popupJs39.indexOf("setBatchProgress(p.checked, p.total);") !== -1);
  check("WoS button is never unhidden before or during the automatic pass",
    popupJs39.indexOf("batchMjlBtn.hidden = false") === -1);
  // WoS slowdown fix A: a stored MJL category rides on the rank.
  const store39 = new DATA.MemoryStore();
  await store39.putSjr([{ issn: "1319-562X", journal: "Saudi Journal of Biological Sciences", year: 2022, quartile: "Q1", sjr: 1.234 }], { fileName: "sjr", rows: 1 });
  await store39.putMjl([{ issn: "1319-562X", journal: "Saudi Journal of Biological Sciences", wosCategory: "W", wosIndex: "SCIE" }], { fileName: "mjl", rows: 1 });
  const rank39 = await store39.getRank(["1319-562X"], 2022);
  check("getRank: SJR row carries the stored WoS category instead of blank",
    rank39 && rank39.source === "SJR" && rank39.quartile === "Q1" && rank39.wosCategory === "W");
  const store39b = new DATA.MemoryStore();
  await store39b.putJcr([{ issn: "0028-0836", journal: "Nature", year: 2015, quartile: "Q1", jif: 38.138, wosCategory: "" }], { fileName: "jcr", editionYear: 2015, rows: 1 });
  await store39b.putMjl([{ issn: "0028-0836", journal: "Nature", wosCategory: "W", wosIndex: "SCIE" }], { fileName: "mjl", rows: 1 });
  const rank39b = await store39b.getRank(["0028-0836"], 2015);
  check("getRank: JCR row falls back to the stored WoS category when its own is blank",
    rank39b && rank39b.source === "JCR" && rank39b.wosCategory === "W");
  const store39c = new DATA.MemoryStore();
  await store39c.putSjr([{ issn: "1319-562X", journal: "Saudi Journal of Biological Sciences", year: 2022, quartile: "Q1", sjr: 1.234 }], { fileName: "sjr", rows: 1 });
  const rank39c = await store39c.getRank(["1319-562X"], 2022);
  check("getRank: no stored MJL row means a blank WoS category, as before",
    rank39c && rank39c.source === "SJR" && rank39c.wosCategory === "");
  const store39d = new DATA.MemoryStore();
  await store39d.putSjr([{ issn: "1319-562X", journal: "Saudi Journal of Biological Sciences", year: 2022, quartile: "Q1", sjr: 1.234 }], { fileName: "sjr", rows: 1 });
  await store39d.putMjl([{ issn: "1319-562X", journal: "Saudi Journal of Biological Sciences", wosCategory: "W", wosIndex: "SCIE", expires: "2020-01-01T00:00:00.000Z" }], { fileName: "mjl", rows: 1 });
  const rank39d = await store39d.getRank(["1319-562X"], 2022);
  check("getRank: an expired stored MJL row does not count",
    rank39d && rank39d.source === "SJR" && rank39d.wosCategory === "");
  // WoS slowdown fix B: the pass memoises per ISSN set.
  check("WoS pass memoises each distinct journal for the pass only",
    popupJs39.indexOf("const passMemo = new Map();") !== -1
    && popupJs39.indexOf("memo.mjlPromise = fetchMjlCategory(r.issns, r.journal);") !== -1
    && popupJs39.indexOf("memo.hecPromise = fetchHecCategory(r.issns, r.journal);") !== -1);
  // Resume-aware Run button: matching rows, fresh vs resume label.
  check("batchRowsMatch: identical rows match, case and whitespace do not matter",
    DATA.batchRowsMatch(
      [{ title: "Alpha", journal: "J One", year: 2022, doi: "10.1/abc" }],
      [{ title: " alpha ", journal: "j one", year: "2022", doi: "10.1/ABC" }])
    && !DATA.batchRowsMatch(
      [{ title: "Alpha", journal: "J One", year: 2022, doi: "10.1/abc" }],
      [{ title: "Beta", journal: "J One", year: 2022, doi: "10.1/abc" }])
    && !DATA.batchRowsMatch(
      [{ title: "Alpha", journal: "J One", year: 2022, doi: "10.1/abc" }],
      [{ title: "Alpha", journal: "J One", year: 2022, doi: "10.1/xyz" }])
    && !DATA.batchRowsMatch(
      [{ title: "Alpha", journal: "J One", year: 2022, doi: "10.1/abc" }],
      [{ title: "Alpha", journal: "J One", year: 2022, doi: "10.1/abc" }, { title: "Beta", journal: "J Two", year: 2023, doi: "" }])
    && !DATA.batchRowsMatch([], [])
    && !DATA.batchRowsMatch(null, []));
  check("run button label names the action: resume with the article number, else upload",
    popupJs39.indexOf("Resume batch, from article ${args.startIndex + 1} of ${args.saved.rows.length}") !== -1
    && popupJs39.indexOf("batchRunBtn.textContent = args") !== -1);
  check("run button and test-set button resume a matching saved batch instead of restarting",
    popupJs39.indexOf("if (await resumeSavedBatch()) return;") !== -1
    && popupJs39.indexOf("async function resumeSavedBatch()") !== -1
    && popupJs39.indexOf("DATA.batchRowsMatch(saved.rows, batchFileRows)") !== -1);
  check("choosing a file keeps a matching saved batch and says a different file starts fresh",
    popupJs39.indexOf("DATA.batchRowsMatch(previousSaved.rows, parsed.rows)") !== -1
    && popupJs39.indexOf("Different file from the saved batch — starting fresh.") !== -1);

  // (WoS store-first, 28 Nov 2026 15:08 PKT) The v0.4.5 batch
  // re-fetched WoS one by one even though 43 journals were
  // stored and valid: getRank dropped the stored category for
  // SJR rows, so the pass filter could not see them as already
  // stored, and the status showed no cache count — so the whole
  // pass looked like slow re-fetching. The worker's per-row
  // store check (getMjl, compact ISSN keys, real rows) was
  // working; the pass just could not skip stored rows upfront.
  check("wosPassText: cache count shown when stored rows are used, old shape kept when none",
    DATA.wosPassText({ checked: 53, found: 45, saved: 2, hecFound: 1, cached: 43 }) === "WoS categories: 43 from cache, 2 fetched, 53 checked, 2 saved. HEC Y: 1 found (DOAJ)."
    && DATA.wosPassText({ checked: 53, found: 43, saved: 0, hecFound: 1, cached: 43 }) === "WoS categories: 43 from cache, 0 fetched, 53 checked. HEC Y: 1 found (DOAJ)."
    && DATA.wosPassText({ checked: 55, found: 40, saved: 40, hecFound: 1, cached: 0 }) === "WoS categories: 40 found of 55 checked, 40 saved. HEC Y: 1 found (DOAJ)."
    && DATA.wosPassText({ checked: 55, found: 0, saved: 0, hecFound: 0, cached: 0 }) === "WoS categories: 0 found of 55 checked.");
  check("wosProgressText: cache count appended when any row came from the store, old shape kept when none",
    DATA.wosProgressText(22, 53, 1, 9) === "Fetching WoS categories... 22 of 53 checked, 9 from cache (HEC Y: 1 found)"
    && DATA.wosProgressText(22, 53, 0, 0) === "Fetching WoS categories... 22 of 53 checked"
    && DATA.wosProgressText(0, 55, 0) === "Fetching WoS categories... 0 of 55 checked");
  check("stored-category rows need no WoS check, so a repeat batch performs zero MJL fetches for them and fetches only the missing ones",
    (() => {
      const rows = [];
      for (let i = 0; i < 41; i++) rows.push({ issns: ["1319562X"], rank: { source: "SJR", quartile: "Q1", jif: null, wosCategory: "W" } });
      for (let i = 0; i < 12; i++) rows.push({ issns: ["1234567" + i], rank: { source: "SJR", quartile: "Q2", jif: null, wosCategory: "" } });
      return DATA.batchRowsNeedingWosCheck(rows) === 12;
    })()
    && popupJs39.indexOf("const rowsToCheck = batchResults.filter((r) => r.issns && r.issns.length && !(r.rank && r.rank.wosCategory));") !== -1);
  check("worker marks a stored WoS answer so the panel can count cache hits separately from live fetches",
    bgJs39.indexOf("fromCache: true") !== -1
    && bgJs39.indexOf("stored: true, fromCache: true") !== -1);
  check("WoS pass counts store hits as cached and only live saves as saved, and returns the cache count",
    popupJs39.indexOf("if (res.fromCache) cached++; else if (res.stored) saved++;") !== -1
    && popupJs39.indexOf("return { checked, found, saved, hecFound, cached, stoppedEarly };") !== -1);
  check("WoS pass runs three workers at once, sharing one check per ISSN set through promise memo",
    popupJs39.indexOf("await Promise.all([worker(), worker(), worker()]);") !== -1
    && popupJs39.indexOf("memo.mjlPromise = fetchMjlCategory(r.issns, r.journal);") !== -1
    && popupJs39.indexOf("memo.hecPromise = fetchHecCategory(r.issns, r.journal);") !== -1);

  console.log("== 40. Check this page: runtime host permission for any journal site; stored MJL not-indexed answers, 30 days (28 Nov 2026) ==");
  // "Check this page" on a site the manifest does not
  // cover (njns.nust.edu.pk, 28 Nov 2026): Chrome refuses
  // the read until that origin is granted once. The worker
  // classifies the refusal and the panel asks from the tap,
  // then retries. No per-publisher list: any journal site
  // works after one grant.
  check("isHostPermissionError: Chrome's host-permission refusal, and nothing else",
    DATA.isHostPermissionError('Cannot access contents of url "https://njns.nust.edu.pk/index.php/njns/article/view/136". Extension manifest must request permission to access this host.')
    && DATA.isHostPermissionError("Cannot access contents of url")
    && DATA.isHostPermissionError("Extension manifest must request permission to access this host")
    && !DATA.isHostPermissionError("")
    && !DATA.isHostPermissionError("Network error")
    && !DATA.isHostPermissionError("chrome.scripting is unavailable in this browser.")
    && !DATA.isHostPermissionError(null));
  check("mjlNotIndexedExpiresAt: 30 days after import",
    new Date(DATA.mjlNotIndexedExpiresAt("2026-11-28T00:00:00.000Z")).getTime() - new Date("2026-11-28T00:00:00.000Z").getTime() === 30 * 24 * 60 * 60 * 1000);
  const manifest40 = JSON.parse(fs.readFileSync(path.join(DIR, "..", "manifest.json"), "utf8"));
  check("manifest: optional host permissions for any journal site, host permissions still scoped",
    Array.isArray(manifest40.optional_host_permissions)
    && manifest40.optional_host_permissions.indexOf("https://*/*") !== -1
    && manifest40.optional_host_permissions.indexOf("http://*/*") !== -1
    && manifest40.optional_host_permissions.indexOf("<all_urls>") === -1
    && manifest40.host_permissions.indexOf("<all_urls>") === -1
    && manifest40.host_permissions.every((h) => h.indexOf("*://*/*") === -1));
  const bgJs40 = fs.readFileSync(path.join(DIR, "..", "background.js"), "utf8");
  const popupJs40 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  check("worker answers needs-permission with the origin, classified by the pure helper",
    bgJs40.indexOf('error: "needs-permission", host, origin') !== -1
    && bgJs40.indexOf("FDATA.isHostPermissionError(detail)") !== -1);
  check("permission is requested from the panel tap, never from the worker",
    bgJs40.indexOf("chrome.permissions.request(") === -1
    && popupJs40.indexOf('chrome.permissions.request({ origins: [origin + "/*"] })') !== -1
    && popupJs40.indexOf('response.error === "needs-permission"') !== -1
    && popupJs40.indexOf("function sendCheckPageMessage()") !== -1);
  check("panel retries once on grant, and names the paste fallback on decline",
    popupJs40.indexOf("const granted = await requestHostPermission(response.origin);") !== -1
    && popupJs40.indexOf("needs permission for ${response.host || \"this site\"}. Copy the DOI from the article page and paste it above.") !== -1);
  // Stored not-indexed answers: NUST Journal of Natural
  // Sciences (2710-222X / 2072-4659) opened the MJL tab
  // again and again on every lookup, because negatives
  // were never stored. Now a tab-confirmed negative is
  // stored for 30 days and answers from the store.
  const store40 = new DATA.MemoryStore();
  await store40.putMjl([{ issn: "2710-222X", journal: "NUST Journal of Natural Sciences", wosCategory: "", wosIndex: "", notIndexed: true, importedAt: new Date().toISOString(), expires: DATA.mjlNotIndexedExpiresAt(new Date().toISOString()) }], { fileName: "Master Journal List (automatic)", rows: 1 });
  await store40.putMjl([{ issn: "2072-4659", journal: "NUST Journal of Natural Sciences", wosCategory: "", wosIndex: "", notIndexed: true, importedAt: new Date().toISOString(), expires: DATA.mjlNotIndexedExpiresAt(new Date().toISOString()) }], { fileName: "Master Journal List (automatic)", rows: 1 });
  await store40.putMjl([{ issn: "1319-562X", journal: "Saudi Journal of Biological Sciences", wosCategory: "W", wosIndex: "SCIE" }], { fileName: "Master Journal List (automatic)", rows: 1 });
  const neg40 = await store40.getMjl(["2710-222X"]);
  check("getMjl: a stored not-indexed answer returns the marker, never a category",
    neg40 && neg40.notIndexed === true && neg40.category === "");
  const neg40b = await store40.getMjl(["2072-4659", "2710-222X"]);
  check("getMjl: either ISSN of a stored negative answers",
    neg40b && neg40b.notIndexed === true && neg40b.category === "");
  const cat40 = await store40.getMjl(["1319-562X"]);
  check("getMjl: a stored category still answers as before",
    cat40 && cat40.category === "W" && !cat40.notIndexed);
  const store40b = new DATA.MemoryStore();
  await store40b.putMjl([{ issn: "2710-222X", journal: "NUST Journal of Natural Sciences", wosCategory: "", notIndexed: true, expires: DATA.mjlNotIndexedExpiresAt(new Date().toISOString()) }], { fileName: "mjl", rows: 1 });
  await store40b.putMjl([{ issn: "2076-2607", journal: "Microorganisms", wosCategory: "W", wosIndex: "SCIE" }], { fileName: "mjl", rows: 1 });
  const win40 = await store40b.getMjl(["2710-222X", "2076-2607"]);
  check("getMjl: a category on any ISSN wins over a negative on another",
    win40 && win40.category === "W" && !win40.notIndexed);
  const store40c = new DATA.MemoryStore();
  await store40c.putMjl([{ issn: "2710-222X", journal: "NUST Journal of Natural Sciences", wosCategory: "", notIndexed: true, expires: "2020-01-01T00:00:00.000Z" }], { fileName: "mjl", rows: 1 });
  check("getMjl: an expired not-indexed answer does not count",
    (await store40c.getMjl(["2710-222X"])) === null);
  const meta40 = await store40.getMeta();
  check("getMeta: mjlRows counts categorised rows only, not stored negatives",
    meta40.mjlRows === 1);
  check("mjlStatusText: stored negatives do not move the journals-stored count",
    DATA.mjlStatusText(meta40).indexOf("1 journals stored automatically") !== -1);
  await store40.putSjr([{ issn: "2710-222X", journal: "NUST Journal of Natural Sciences", year: 2024, quartile: "Q2", sjr: 0.5 }], { fileName: "sjr", rows: 1 });
  const rank40 = await store40.getRank(["2710-222X"], 2024);
  check("getRank: a stored negative keeps WoS blank on the rank, never a fake category",
    rank40 && rank40.source === "SJR" && rank40.quartile === "Q2" && rank40.wosCategory === "");
  check("no fresh-tab retry once a tab rendered a stable not-indexed result",
    bgJs40.indexOf("result.notIndexed && !tabConfirmed") !== -1
    && bgJs40.indexOf("A \"not indexed\" answer is retried once in a fresh tab") === -1
    && bgJs40.indexOf("one tab is enough") !== -1);
  check("tab-confirmed negatives are saved for 30 days, never on errors or challenges",
    bgJs40.indexOf("async function saveMjlNotIndexed(issns, journal)") !== -1
    && bgJs40.indexOf("FDATA.mjlNotIndexedExpiresAt(importedAt)") !== -1
    && bgJs40.indexOf("if (result && result.notIndexed && tabConfirmed)") !== -1
    && bgJs40.indexOf("await saveMjlNotIndexed(list, journal);") !== -1);
  check("store-first answers a stored negative with no tab opened",
    bgJs40.indexOf("if (stored.notIndexed) hit.notIndexed = true;") !== -1
    && bgJs40.indexOf("if (cacheKey && stored.category) mjlCategoryCache.set(cacheKey, hit);") !== -1);

  console.log("== 41. Fresh-batch SJR race fix; Saudi Journal of Biological Sciences (delisted, not a bug); SJR Import line lists years; bug sweep (28 Nov 2026) ==");
  // (a) The race: on a fresh batch the 3-at-a-time prefetch was
  // still fetching the first years while the row loop ran
  // through rows 1-17. A row whose year was "fetching" took the
  // stale map entry without awaiting anything, so it kept a
  // blank SJR even though the fetch landed seconds later and
  // the year was stored (10 rows lost: 29 SJR vs 39 in the
  // previous CSV). DATA.resolveBatchSjrRank awaits a fetching
  // year and re-reads the rank once it lands.
  const fakeStore41 = { 2021: { source: "SJR", quartile: "Q1", jif: null, wosCategory: "" } };
  const getRank41 = async (issns, year) => fakeStore41[year] || { source: "none", quartile: "", jif: null, wosCategory: "" };
  let ensureCalls41 = 0;
  const ensureYear41 = async (year) => {
    ensureCalls41++;
    await sleep(10);
    return { state: "fetched", year, rows: 45380 };
  };
  const outcomes41 = new Map([[2021, { state: "fetching", year: 2021 }]]);
  const resolved41 = await DATA.resolveBatchSjrRank(getRank41, ensureYear41, outcomes41, ["1319562X"], 2021, { source: "none", quartile: "", jif: null, wosCategory: "" });
  check("race fix: a row whose year is still fetching gets the SJR quartile once the fetch lands",
    resolved41.rank && resolved41.rank.source === "SJR" && resolved41.rank.quartile === "Q1"
    && resolved41.sjrState === "fetched" && ensureCalls41 === 1
    && outcomes41.get(2021).state === "fetched");
  const resolved41b = await DATA.resolveBatchSjrRank(getRank41, ensureYear41, outcomes41, ["1319562X"], 2021, { source: "none", quartile: "", jif: null, wosCategory: "" });
  check("race fix: a later row for the same year reuses the landed fetch, no second fetch",
    resolved41b.rank && resolved41b.rank.source === "SJR" && ensureCalls41 === 1);
  let blockedCalls41 = 0;
  const ensureBlocked41 = async (year) => { blockedCalls41++; return { state: "blocked", year, detail: "SJR blocked the download (bot check)" }; };
  const getRankNone41 = async () => ({ source: "none", quartile: "", jif: null, wosCategory: "" });
  const outcomesBlocked41 = new Map();
  const blocked41a = await DATA.resolveBatchSjrRank(getRankNone41, ensureBlocked41, outcomesBlocked41, ["9999999X"], 2020, { source: "none", quartile: "", jif: null, wosCategory: "" });
  const blocked41b = await DATA.resolveBatchSjrRank(getRankNone41, ensureBlocked41, outcomesBlocked41, ["9999999X"], 2020, { source: "none", quartile: "", jif: null, wosCategory: "" });
  check("race fix: a blocked year keeps the row blank and the fetch runs only once for that year",
    blocked41a.rank.source === "none" && blocked41a.sjrState === "blocked"
    && blocked41b.rank.source === "none" && blockedCalls41 === 1);
  let cachedCalls41 = 0;
  const ensureCached41 = async (year) => { cachedCalls41++; return { state: "fetched", year, rows: 1 }; };
  const outcomesCached41 = new Map([[2019, { state: "ready", year: 2019 }]]);
  const cached41 = await DATA.resolveBatchSjrRank(getRankNone41, ensureCached41, outcomesCached41, ["1234567X"], 2019, { source: "none", quartile: "", jif: null, wosCategory: "" });
  check("race fix: a cached year is read with no fetch",
    cached41.rank.source === "none" && cached41.sjrState === "ready" && cachedCalls41 === 0);
  const jcr41 = await DATA.resolveBatchSjrRank(getRankNone41, ensureCached41, new Map(), ["00280836"], 2015, { source: "JCR", quartile: "Q1", jif: 38.138, wosCategory: "W" });
  check("race fix: a JCR row is returned as-is, no SJR fetch",
    jcr41.rank.source === "JCR" && jcr41.sjrState === "jcr" && cachedCalls41 === 0);
  // (b) Saudi Journal of Biological Sciences (1319-562X): the
  // only row with an SJR quartile but no WoS category in all
  // three batch CSVs. Diagnosis, 28 Nov 2026: Crossref and
  // OpenAlex return only that one ISSN for the journal, so the
  // extension tries exactly one ISSN; and the journal was
  // REMOVED from SCIE on 22 May 2024 for editorial reasons
  // (title discontinued June 2024), so the current MJL list
  // genuinely has no row for it — the blank WoS is CORRECT,
  // not a bug, and no category may be invented. The parser
  // guard: a "Found 0 results" page answers not-indexed even
  // when the page still carries a stale SCIE mention.
  const FREE41 = require("../freedata.js");
  check("Saudi guard: MJL 'Found 0 results' wins over a stale SCIE mention on the same page",
    FREE41.parseMjlSearchHtml("<p>Found 0 results</p><p>Indexed in Web of Science (SCIE)</p>").found === "not-indexed"
    && FREE41.parseMjlSearchHtml("<p>Found 0 results</p>").found === "not-indexed");
  // (c) Import section: the SJR line lists the saved years,
  // not the total row count (user, 28 Nov 2026: "list years,
  // whose data is saved not total rows").
  const from41 = new Date("2026-11-28T12:00:00.000Z");
  const metaYears41 = { sjrRows: 538583, sjrFiles: [
    { fileName: "SJR 2025 (auto-fetch)", importedAt: "2026-11-28T10:00:00.000Z", rows: 50000 },
    { fileName: "scimagojr_2013.csv", year: 2013, importedAt: "2026-11-28T10:00:00.000Z", rows: 39705 },
    { fileName: "scimagojr_2015.csv", year: 2015, importedAt: "2026-11-28T10:00:00.000Z", rows: 41125 },
    { fileName: "SJR 2025 (auto-fetch)", importedAt: "2026-11-28T10:00:00.000Z", rows: 50000 },
  ] };
  check("savedSjrYears: every saved unexpired year, sorted, no duplicates",
    eq(DATA.savedSjrYears(metaYears41, from41), [2013, 2015, 2025]));
  check("sjrStatusText: several years listed, fallback label and expiry kept, no total rows",
    DATA.sjrStatusText(metaYears41, from41) === "SJR data saved for 2013, 2015, 2025 (fallback only, never shown as JCR). Valid until June 2027, 7 months left.");
  check("sjrStatusText: one year",
    DATA.sjrStatusText({ sjrRows: 50000, sjrFiles: [{ fileName: "SJR 2025 (auto-fetch)", importedAt: "2026-11-28T10:00:00.000Z", rows: 50000 }] }, from41) === "SJR data saved for 2025 (fallback only, never shown as JCR). Valid until June 2027, 7 months left.");
  check("sjrStatusText: no SJR year saved keeps the empty-state line",
    DATA.sjrStatusText({ sjrRows: 0, sjrFiles: [] }) === "No SJR data imported yet."
    && DATA.sjrStatusText({ sjrRows: 0, sjrFiles: [] }, from41) === "No SJR data imported yet.");
  check("savedSjrYears: an expired year is not listed, and the line reads as no data saved",
    eq(DATA.savedSjrYears({ sjrFiles: [{ fileName: "scimagojr_2024.csv", year: 2024, importedAt: "2024-01-01T00:00:00.000Z", rows: 40000 }] }, from41), [])
    && DATA.sjrStatusText({ sjrRows: 40000, sjrFiles: [{ fileName: "scimagojr_2024.csv", year: 2024, importedAt: "2024-01-01T00:00:00.000Z", rows: 40000 }] }, from41) === "No SJR data imported yet.");
  check("sjrStatusText: rows exist but no year could be read, so the row total is the fallback",
    DATA.sjrStatusText({ sjrRows: 100, sjrFiles: [{ fileName: "odd.csv", importedAt: "2026-11-28T10:00:00.000Z", rows: 100 }] }, from41) === "SJR data: 100 rows (fallback only, never shown as JCR). Valid until June 2027, 7 months left.");
  const popupJs41 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  check("Import section uses the years line, not the row total",
    popupJs41.indexOf("sjrStatusEl.textContent = DATA.sjrStatusText(meta);") !== -1
    && popupJs41.indexOf("SJR data: ${meta.sjrRows} rows") === -1);
  // (d) Bug sweep fixes.
  // A failed article lookup must not be cached: the cache
  // stored any non-null value, so a transient network failure
  // was kept as the answer and every retry in the same session
  // returned the cached failure without re-fetching — the
  // panel never recovered until reload.
  const NET41 = require("../net.js");
  const cache41 = new NET41.ArticleCache(10);
  let failCount41 = 0;
  const failLoader41 = async () => { failCount41++; return { notFound: true, reason: "network" }; };
  await cache41.getOrFetch("doi:10.1/x", failLoader41, (v) => !(v && v.notFound));
  await cache41.getOrFetch("doi:10.1/x", failLoader41, (v) => !(v && v.notFound));
  check("article cache: a failed lookup is not cached, a retry re-fetches",
    failCount41 === 2 && cache41.get("doi:10.1/x") === undefined);
  let foundCount41 = 0;
  const foundLoader41 = async () => { foundCount41++; return { data: { title: "T" }, sourceName: "Crossref" }; };
  const found41a = await cache41.getOrFetch("doi:10.1/y", foundLoader41, (v) => !(v && v.notFound));
  const found41b = await cache41.getOrFetch("doi:10.1/y", foundLoader41, (v) => !(v && v.notFound));
  check("article cache: a found article is still cached, one fetch for two lookups",
    foundCount41 === 1 && found41a === found41b);
  let plainCount41 = 0;
  const plainLoader41 = async () => { plainCount41++; return { n: 1 }; };
  await cache41.getOrFetch("k:1", plainLoader41);
  await cache41.getOrFetch("k:1", plainLoader41);
  check("article cache: without a predicate every value is cached, as before",
    plainCount41 === 1);
  let sharedCount41 = 0;
  const sharedLoader41 = async () => { sharedCount41++; await sleep(10); return { data: { title: "S" }, sourceName: "OpenAlex" }; };
  const [s41a, s41b] = await Promise.all([
    cache41.getOrFetch("doi:10.1/z", sharedLoader41, (v) => !(v && v.notFound)),
    cache41.getOrFetch("doi:10.1/z", sharedLoader41, (v) => !(v && v.notFound)),
  ]);
  check("article cache: two identical lookups started together still share one fetch",
    s41a === s41b && sharedCount41 === 1);
  check("panel: both article lookups skip caching for not-found results",
    popupJs41.indexOf('articleCache.getOrFetch("doi:" + doi.toLowerCase(), run, (v) => !(v && v.notFound))') !== -1
    && popupJs41.indexOf('articleCache.getOrFetch(key, run, (v) => !(v && v.notFound))') !== -1);
  // Late-store SJR lines: the year's own rows, never the store
  // total across all saved years (both call sites: the Get free
  // SJR data button and ensureSjrYear).
  check("late-store SJR lines report the year's own rows, never the store total",
    popupJs41.indexOf("file2.rows} rows for ${year}") !== -1
    && popupJs41.indexOf("meta2.sjrRows} rows for ${year}") === -1
    && popupJs41.indexOf("rows: meta2.sjrRows") === -1);
  // Picking a file: only a valid different file clears the
  // saved batch — a wrong file, a read error, clearing the
  // picker, or a file with no usable rows leaves it alone.
  const handler41 = popupJs41.slice(popupJs41.indexOf("batchFileEl.addEventListener"), popupJs41.indexOf("function batchRowToResult"));
  check("picking a file clears the saved batch only when it is a valid different file",
    (handler41.match(/clearBatchState\(\)/g) || []).length === 1
    && handler41.indexOf("cleared only by a valid different file") !== -1);
  // An early batch stop re-offers the saved resume instead of
  // leaving the Run button to restart from article 1.
  const early41 = popupJs41.slice(popupJs41.indexOf("if (!finished) {"), popupJs41.indexOf("if (stopped) {"));
  check("an early batch stop re-offers the saved resume instead of leaving Run to restart",
    early41.indexOf("offerBatchResume(saved)") !== -1
    && early41.indexOf("Batch stopped early") !== -1);

  console.log("== 42. Timer removed entirely; one batch completion line (28 Nov 2026) ==");
  // The diagnosis is done: the per-year timer and the whole
  // time display are removed on the user's word ("will remove
  // the time entirely"). The only time shown anywhere is the
  // single completion line at the end of a batch.
  check("formatBatchDuration: whole seconds, minutes and seconds, no decimals",
    DATA.formatBatchDuration(0) === "0s"
    && DATA.formatBatchDuration(499) === "0s"
    && DATA.formatBatchDuration(500) === "1s"
    && DATA.formatBatchDuration(52000) === "52s"
    && DATA.formatBatchDuration(61000) === "1m 1s"
    && DATA.formatBatchDuration(252000) === "4m 12s"
    && DATA.formatBatchDuration(-1000) === "0s");
  check("sjrPlainOutcomeText: no seconds anywhere in any outcome",
    DATA.sjrPlainOutcomeText("ready", 2017) === "SJR 2017 from cache"
    && DATA.sjrPlainOutcomeText("fetched", 2017, 41551) === "SJR 2017 saved, 41,551 rows"
    && DATA.sjrPlainOutcomeText("fetched", 2017, 0) === "SJR 2017 saved"
    && DATA.sjrPlainOutcomeText("not-released", 2026) === "No SJR data for 2026 yet"
    && DATA.sjrPlainOutcomeText("blocked", 2021) === "SJR 2021 could not be downloaded automatically — tap Get free SJR data or Open SJR download page"
    && DATA.sjrPlainOutcomeText("fetching", 2017) === "");
  check("sjrLatestPlainOutcomeText: a fetching entry is skipped, the latest resolved year shows",
    DATA.sjrLatestPlainOutcomeText(new Map([[2017, { state: "fetched", year: 2017, rows: 41551 }], [2018, { state: "fetching", year: 2018 }]])) === "SJR 2017 saved, 41,551 rows"
    && DATA.sjrLatestPlainOutcomeText(new Map([[2018, { state: "fetching", year: 2018 }]])) === ""
    && DATA.sjrLatestPlainOutcomeText(new Map()) === ""
    && DATA.sjrLatestPlainOutcomeText(null) === "");
  // Static absence: no timer name or element survives in any
  // of the four files the panel runs.
  const popupJs42 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const jcrJs42 = fs.readFileSync(path.join(DIR, "..", "jcr.js"), "utf8");
  const bgJs42 = fs.readFileSync(path.join(DIR, "..", "background.js"), "utf8");
  const panel42 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  const timerNames42 = ["sjrElapsedSec", "sjrPhaseText", "sjrOutcomeText", "sjrYearListText", "batchArticleStatusText", "sjrLatestOutcomeText", "batchSjrYearsEl", "lastArticleSeconds", "rowStartedAt", "fetchStartedAt", "enteredAt", "timed("];
  check("no timer helper, element or variable survives in popup.js, jcr.js, background.js or sidepanel.html",
    timerNames42.every((n) => popupJs42.indexOf(n) === -1 && jcrJs42.indexOf(n) === -1 && bgJs42.indexOf(n) === -1 && panel42.indexOf(n) === -1)
    && panel42.indexOf('id="batch-sjr-years"') === -1
    && jcrJs42.indexOf("sjrYears:") === -1);
  check("the single lookup status line names the saved year, with no time",
    popupJs42.indexOf('"SJR data saved for " + data.year + "."') !== -1);
  // Completion line: finished and stopped forms, and the clock
  // rides the saved state so a resumed batch counts the whole
  // batch, not just the last run.
  check("finished batch ends with one completion line, minutes and seconds, no decimals",
    popupJs42.indexOf("Completed ${rows.length} articles in ${DATA.formatBatchDuration(batchElapsedMs())}.") !== -1);
  check("stopped batch folds the same time into its line",
    popupJs42.indexOf("Batch stopped at ${batchResults.length} of ${rows.length} articles in ${DATA.formatBatchDuration(batchElapsedMs())}") !== -1);
  check("elapsed time is saved per row and carried through stop and resume",
    popupJs42.indexOf("saveBatchState(rows, batchResults, i + 1, batchElapsedMs())") !== -1
    && popupJs42.indexOf("elapsedMs: elapsedMs || 0") !== -1
    && popupJs42.indexOf("elapsedMs: args.saved.elapsedMs || 0") !== -1
    && popupJs42.indexOf("const batchElapsedBaseMs = (opts && opts.elapsedMs) || 0;") !== -1);

  console.log("== 43. Batch entry controls: one resume control, picker hidden mid-batch, new-batch mode (28 Nov 2026) ==");
  // The user stopped a batch at 1 of 65 and the panel showed
  // TWO resume buttons (the Run button reading "Resume batch,
  // from article 2 of 65" plus a separate "Resume batch"
  // button) next to a pointless "Choose Excel / CSV" picker
  // and the test-set button. His words: the upload button at
  // this stage is pointless, it should hide completely once
  // a batch is started, and stay not clickable unless a new
  // file is selected during resume or during fresh start.
  // The rule lives in DATA.batchEntryState (jcr.js); the panel
  // applies it through updateBatchEntryVisibility (popup.js),
  // the only place that shows or hides these controls.
  const stopped43 = DATA.batchEntryState({ running: false, hasResume: true, newMode: false, hasRows: true, newFileChosen: false });
  check("batchEntryState: stopped with a resume waiting hides the picker and test-set, shows new-batch, Run enabled as resume",
    eq(stopped43, { pickerHidden: true, testsetHidden: true, newBatchHidden: false, runDisabled: false, runMode: "resume" }), JSON.stringify(stopped43));
  check("batchEntryState: while running, picker and test-set and new-batch all hide and Run is disabled",
    eq(DATA.batchEntryState({ running: true, hasResume: true, newMode: false, hasRows: true, newFileChosen: false }),
      { pickerHidden: true, testsetHidden: true, newBatchHidden: true, runDisabled: true, runMode: "resume" }));
  check("batchEntryState: fresh state with no file shows the picker and test-set, Run disabled",
    eq(DATA.batchEntryState({ running: false, hasResume: false, newMode: false, hasRows: false, newFileChosen: false }),
      { pickerHidden: false, testsetHidden: false, newBatchHidden: true, runDisabled: true, runMode: "fresh" }));
  check("batchEntryState: file loaded, not started — picker shown, Run enabled as a fresh start",
    eq(DATA.batchEntryState({ running: false, hasResume: false, newMode: false, hasRows: true, newFileChosen: false }),
      { pickerHidden: false, testsetHidden: false, newBatchHidden: true, runDisabled: false, runMode: "fresh" }));
  check("batchEntryState: after a batch finishes (rows loaded, no resume) the picker is back and Run is enabled",
    eq(DATA.batchEntryState({ running: false, hasResume: false, newMode: false, hasRows: true, newFileChosen: true }),
      { pickerHidden: false, testsetHidden: false, newBatchHidden: true, runDisabled: false, runMode: "fresh" }));
  check("batchEntryState: new-batch mode shows the picker, Run disabled until a new file is chosen",
    eq(DATA.batchEntryState({ running: false, hasResume: true, newMode: true, hasRows: true, newFileChosen: false }),
      { pickerHidden: false, testsetHidden: false, newBatchHidden: true, runDisabled: true, runMode: "fresh" }));
  check("batchEntryState: new-batch mode with a new file chosen enables Run as a fresh start",
    eq(DATA.batchEntryState({ running: false, hasResume: true, newMode: true, hasRows: true, newFileChosen: true }),
      { pickerHidden: false, testsetHidden: false, newBatchHidden: true, runDisabled: false, runMode: "fresh" }));
  // Wiring in the panel (source checks, same pattern as section 35).
  const popupJs43 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const panel43 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  const jcrJs43 = fs.readFileSync(path.join(DIR, "..", "jcr.js"), "utf8");
  check("no separate resume button survives anywhere: no batch-resume element, no batchResumeBtn reference, no resumeHidden field",
    panel43.indexOf('id="batch-resume"') === -1 && popupJs43.indexOf("batchResumeBtn") === -1
    && popupJs43.indexOf("batch-resume") === -1 && jcrJs43.indexOf("resumeHidden") === -1);
  check("panel HTML: picker row has an id to hide, and the new-batch control exists",
    panel43.indexOf('id="batch-file-controls"') !== -1
    && panel43.indexOf('id="batch-new"') !== -1 && panel43.indexOf("Start a new batch instead") !== -1);
  check("panel: updateBatchEntryVisibility is the single owner of the entry controls and runs on every state change",
    popupJs43.indexOf("function updateBatchEntryVisibility()") !== -1
    && popupJs43.indexOf("if (batchFileControlsEl) batchFileControlsEl.hidden = state.pickerHidden;") !== -1
    && popupJs43.indexOf("if (batchNewBtn) batchNewBtn.hidden = state.newBatchHidden;") !== -1
    && (popupJs43.match(/updateBatchEntryVisibility\(\);/g) || []).length >= 10);
  check("panel: runBatch sets batchRunning at the start and clears it in the stopped, finished, and early-stop paths",
    popupJs43.indexOf("batchRunning = true;") !== -1
    && (popupJs43.match(/batchRunning = false;/g) || []).length >= 3);
  check("panel: in new-batch mode the Run button reads as a fresh start, not a resume",
    popupJs43.indexOf("const args = batchNewMode ? null : savedBatchResumeArgs();") !== -1);
  check("panel: re-picking the saved batch's file restores the resume and ends new-batch mode",
    popupJs43.indexOf("pendingBatchState = previousSaved;") !== -1
    && popupJs43.indexOf("batchNewMode = false;\n      batchNewFileChosen = false;\n      const next = DATA.batchResumePoint(previousSaved);") !== -1);
  check("panel: the new-batch control clears the picker input so re-picking the same file fires a change",
    popupJs43.indexOf('if (batchFileEl) batchFileEl.value = "";') !== -1
    && popupJs43.indexOf("batchNewMode = true;") !== -1);
  check("panel: the shared live state carries the entry controls so the full tab mirrors them",
    popupJs43.indexOf("pickerHidden: batchFileControlsEl ? !!batchFileControlsEl.hidden : true,") !== -1
    && popupJs43.indexOf("if (batchFileControlsEl) batchFileControlsEl.hidden = !!state.pickerHidden;") !== -1
    && popupJs43.indexOf("if (batchNewBtn) batchNewBtn.hidden = !!state.newBatchHidden;") !== -1
    && popupJs43.indexOf("if (batchRunBtn) batchRunBtn.disabled = !!state.runDisabled;") !== -1);
  const live43 = DATA.buildBatchLiveState({ status: "Batch stopped at 1 of 65 articles", progressPct: 2, resultsHidden: false, downloadHidden: false, mjlHidden: true, stopHidden: true, pickerHidden: true, testsetHidden: true, newBatchHidden: false, runDisabled: false, progressHidden: false, finished: false, updatedAt: new Date().toISOString() });
  check("buildBatchLiveState round-trips the stopped-state entry controls (picker hidden, new-batch shown, Run enabled)",
    live43.pickerHidden === true && live43.testsetHidden === true && live43.newBatchHidden === false && live43.runDisabled === false);

  console.log("== 44. Single-lookup result badges: quartile and WoS letter read at first look (28 Nov 2026) ==");
  // His screenshot of a 2017 lookup showed plain text rows: Q2 and
  // W buried in the line. His words: the actual category and
  // quartile should be highlighted similar to the LinkedIn mockup,
  // not too much UI change, just highlight them so they are
  // actually visible, first look. Only the letter is badged; the
  // SJR score, the fallback label and the indexing text stay plain.
  const popupJs44 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const css44 = fs.readFileSync(path.join(DIR, "..", "popup.css"), "utf8");
  function extractFn44(src, marker) {
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }
  global.escapeHtml = eval("(" + extractFn44(popupJs44, "function escapeHtml(value) {") + ")");
  global.quartileBadge = eval("(" + extractFn44(popupJs44, "function quartileBadge(q, lg) {") + ")");
  global.wosBadge = eval("(" + extractFn44(popupJs44, "function wosBadge(cat, lg) {") + ")");
  const rankingRows44 = eval("(" + extractFn44(popupJs44, "function rankingRows(data, rank, sjrNote, sjrDetail) {") + ")");
  const rowVal44 = (rows, labelStart) => {
    const row = rows.find(([k]) => k.indexOf(labelStart) === 0);
    return row ? row[1] : null;
  };
  check("badge helpers and rankingRows are extractable from popup.js",
    !!rankingRows44 && !!global.quartileBadge && !!global.wosBadge);
  if (rankingRows44) {
    // His screenshot case: 2017, SJR Q2 (SJR 1.03), WoS W.
    const sjrRows = rankingRows44({ year: "2017" }, { source: "SJR", quartile: "Q2", sjr: "1.03", wosCategory: "W" }, null, "");
    check("SJR quartile value is a flame badge with the score as plain text after it",
      rowVal44(sjrRows, "SJR quartile") === '<span class="rank-badge flame">Q2</span> (SJR 1.03)');
    check("WoS category value is a burgundy badge with the indexing text as plain text after it",
      rowVal44(sjrRows, "WoS category") === '<span class="rank-badge wos">W</span> — SCIE, SSCI or AHCI');
    check("HEC dash in the same result has no badge",
      rowVal44(sjrRows, "HEC category") === "—");
    // JCR case: the authoritative rank gets the same flame badge.
    const jcrRows = rankingRows44({ year: "2022" }, { source: "JCR", quartile: "Q1", jif: 5.2, wosCategory: "X" }, null, "");
    check("JCR quartile value gets the same flame badge as the SJR quartile",
      rowVal44(jcrRows, "JCR quartile") === '<span class="rank-badge flame">Q1</span>');
    check("WoS X value is a burgundy badge with the ESCI text after it",
      rowVal44(jcrRows, "WoS category") === '<span class="rank-badge wos">X</span> — ESCI (Emerging)');
    // No data anywhere: no badge on an empty value.
    const noneRows = rankingRows44({ year: "2017" }, { source: "none" }, null, "");
    check("no JCR data and no SJR data render as plain text with no badge",
      rowVal44(noneRows, "JCR quartile") === "No JCR data for this year"
      && rowVal44(noneRows, "SJR quartile") === "No SJR data for this year"
      && noneRows.every(([, v]) => v.indexOf("rank-badge") === -1));
    check("quartiles stored without the Q prefix still badge as Q2, empty stays empty",
      global.quartileBadge("2") === '<span class="rank-badge flame">Q2</span>'
      && global.quartileBadge("") === "");
    check("large badges carry the lg class for the verdict strip",
      global.quartileBadge("Q2", true) === '<span class="rank-badge flame lg">Q2</span>'
      && global.wosBadge("W", true) === '<span class="rank-badge wos lg">W</span>');
  }
  check("CSS: flame badge uses the extension flame gradient, WoS badge uses burgundy",
    css44.indexOf(".rank-badge.flame { background: linear-gradient(135deg, #FF9500, #FF5A1F 55%, #FF2D55); }") !== -1
    && css44.indexOf(".rank-badge.wos { background: #571B1B; }") !== -1);
  // The WoS row is gone (29 Nov 2026): the live answer lands in
  // the verdict strip's WoS slot, as a large badge.
  check("panel: the live WoS update writes the large badge into the verdict strip slot, not plain text",
    popupJs44.indexOf("slotNow.innerHTML = wosBadge(res.category, true);") !== -1
    && popupJs44.indexOf("function verdictWosEl()") !== -1
    && popupJs44.indexOf("wosDdEl") === -1 && popupJs44.indexOf("wosCategoryHtml") === -1
    && popupJs44.indexOf("ddNow.textContent = wosCategoryText(res.category);") === -1);

  console.log("== 45. Answer-first card (A1), talking batch progress (A4), copy result (B1) (29 Nov 2026) ==");
  // A1: the verdict strip sits on top of the card (Q badge, W
  // badge, year, in that order, 1.5x badges), the title moves
  // below it, and the rows the strip answers stay out of the
  // grid. A4: the batch bar gains a phase label and a count pill
  // riding its leading edge, pulsing while it waits on the
  // network. B1: "Copy result" copies one line built from the
  // same result the card shows.
  const popupJs45 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const css45 = fs.readFileSync(path.join(DIR, "..", "popup.css"), "utf8");
  const panel45 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  function extractFn45(src, marker) {
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }
  const verdictStrip45 = eval("(" + extractFn45(popupJs45, "function verdictStripHtml(data, rank) {") + ")");
  const detailRows45 = eval("(" + extractFn45(popupJs45, "function detailRowsForCard(data, rank, sjrNote, sjrDetail) {") + ")");
  const buildCopyLine45 = eval("(" + extractFn45(popupJs45, "function buildCopyLine(data, rank, sourceName) {") + ")");
  const resetCopy45 = eval("(" + extractFn45(popupJs45, "function resetCopyResultButton() {") + ")");
  // detailRowsForCard calls rankingRows from popup.js: expose
  // the section 44 extraction under that name for the eval.
  global.rankingRows = rankingRows44;
  check("A1/A4/B1 helpers are extractable from popup.js",
    !!verdictStrip45 && !!detailRows45 && !!buildCopyLine45 && !!resetCopy45);
  if (verdictStrip45 && detailRows45 && buildCopyLine45) {
    // His screenshot case: 2017, SJR Q2 (SJR 1.03), WoS W.
    const strip = verdictStrip45({ year: "2017" }, { source: "SJR", quartile: "Q2", sjr: "1.03", wosCategory: "W" });
    check("A1: strip holds large Q badge, SJR score, large W badge and year, in that order",
      strip.indexOf('<span class="rank-badge flame lg">Q2</span>') !== -1
      && strip.indexOf("(SJR 1.03)") !== -1
      && strip.indexOf('<span class="rank-badge wos lg">W</span>') !== -1
      && strip.indexOf('<span class="verdict-year">2017</span>') !== -1
      && strip.indexOf("flame lg") < strip.indexOf("wos lg") && strip.indexOf("wos lg") < strip.indexOf("verdict-year"));
    const jcrStrip = verdictStrip45({ year: "2022" }, { source: "JCR", quartile: "Q1", jif: 5.2, wosCategory: "X" });
    check("A1: JCR strip badges Q1 and X with the year, no SJR score text",
      jcrStrip.indexOf('<span class="rank-badge flame lg">Q1</span>') !== -1
      && jcrStrip.indexOf('<span class="rank-badge wos lg">X</span>') !== -1
      && jcrStrip.indexOf("SJR") === -1);
    const noneStrip = verdictStrip45({ year: "2017" }, { source: "none" });
    check("A1: no-data strip keeps the same shape (plain No JCR data, pending WoS slot, year), no badge",
      noneStrip.indexOf("No JCR data") !== -1 && noneStrip.indexOf('id="verdict-wos"') !== -1
      && noneStrip.indexOf("Checking WoS…") !== -1 && noneStrip.indexOf("rank-badge") === -1
      && noneStrip.indexOf("2017") !== -1);
    check("A1: no year shows a dash, no quartile shows No JCR data",
      verdictStrip45({}, null).indexOf("No JCR data") !== -1
      && verdictStrip45({}, null).indexOf('<span class="verdict-year">—</span>') !== -1);
    // The detail grid drops exactly the three verdict rows.
    const rows45 = detailRows45({ year: "2017", journal: "Microorganisms", issn: "2076-2607", publisher: "MDPI", biblio: "11, 2543", doi: "10.3390/microorganisms11102543", title: "Mineral Solubilizing Rhizobacterial Strains" }, { source: "SJR", quartile: "Q2", sjr: "1.03", wosCategory: "W" }, null, "");
    const labels45 = rows45.map(([k]) => k);
    check("A1: detail grid has no Title row and no verdict rows, but keeps Journal, IF, SJR data and HEC",
      !labels45.includes("Title") && !labels45.some((k) => k.indexOf("JCR quartile (") === 0)
      && !labels45.some((k) => k.indexOf("SJR quartile — fallback") === 0) && !labels45.includes("WoS category")
      && labels45.includes("Journal") && labels45.includes("Impact Factor — JCR (2017)")
      && labels45.includes("SJR data") && labels45.includes("HEC category"));
    check("A1: detail grid starts with Journal and the DOI stays a link",
      labels45[0] === "Journal" && rows45.find(([k]) => k === "DOI")[1].indexOf("https://doi.org/10.3390/microorganisms11102543") !== -1);
    // B1: the line matches the card for the same result object.
    const sjrData = { journal: "Microorganisms", year: "2023", title: "Mineral Solubilizing Rhizobacterial Strains" };
    check("B1: SJR fallback line matches the proposal example exactly",
      buildCopyLine45(sjrData, { source: "SJR", quartile: "Q2", sjr: "1.03", wosCategory: "W" }, "Crossref") === "Microorganisms (2023): SJR Q2, WoS W (SCIE). Source: Crossref.");
    check("B1: JCR line carries quartile, IF and WoS in the same shape",
      buildCopyLine45(sjrData, { source: "JCR", quartile: "Q1", jif: 4.2, wosCategory: "W" }, "Crossref") === "Microorganisms (2023): JCR Q1, IF 4.2, WoS W (SCIE). Source: Crossref.");
    check("B1: X reads ESCI, no-data line says so honestly, resolver suffix is stripped",
      buildCopyLine45(sjrData, { source: "SJR", quartile: "Q2", wosCategory: "X" }, "OpenAlex") === "Microorganisms (2023): SJR Q2, WoS X (ESCI). Source: OpenAlex."
      && buildCopyLine45(sjrData, { source: "none" }, "Crossref") === "Microorganisms (2023): No ranking data. Source: Crossref."
      && buildCopyLine45(sjrData, { source: "SJR", quartile: "Q2", wosCategory: "W" }, "Crossref — Found by DOI") === "Microorganisms (2023): SJR Q2, WoS W (SCIE). Source: Crossref.");
    check("B1: HEC-only result names the fallback, quartile without the Q prefix still builds",
      buildCopyLine45(sjrData, { source: "none", hecCategory: "Y", hecSource: "DOAJ" }, "Crossref") === "Microorganisms (2023): HEC Y (fallback). Source: Crossref."
      && buildCopyLine45(sjrData, { source: "SJR", quartile: "2", wosCategory: "W" }, "Crossref") === "Microorganisms (2023): SJR Q2, WoS W (SCIE). Source: Crossref.");
    // The 2 second label reset is directly testable.
    global.copyResultBtn = { textContent: "Copied", hidden: false };
    global.copyResultTimer = 123;
    const realClearTimeout45 = global.clearTimeout;
    global.clearTimeout = (id) => { global.clearedTimerId = id; };
    resetCopy45();
    check("B1: resetCopyResultButton clears the timer and restores the Copy result label",
      global.copyResultBtn.textContent === "Copy result" && global.clearedTimerId === 123);
    global.clearTimeout = realClearTimeout45;
    delete global.copyResultBtn; delete global.copyResultTimer; delete global.clearedTimerId;
  }
  // A4 pure helpers live in jcr.js.
  check("A4: phase labels name each phase in plain words",
    DATA.batchPhaseLabel("checking") === "Checking articles"
    && DATA.batchPhaseLabel("sjr", 2019) === "Fetching SJR data for 2019"
    && DATA.batchPhaseLabel("wos") === "Fetching WoS categories"
    && DATA.batchPhaseLabel("done") === "Done"
    && DATA.batchPhaseLabel("stopped") === "Stopped"
    && DATA.batchPhaseLabel("other") === "");
  check("A4: count pill text is N of M",
    DATA.batchCountText(12, 65) === "12 of 65" && DATA.batchCountText(0, 65) === "0 of 65" && DATA.batchCountText(65, 65) === "65 of 65");
  // Wiring: HTML elements exist, panel calls the helpers in the
  // right places, live state mirrors them to the full tab.
  const comp45 = popupJs45.slice(popupJs45.indexOf("resultEl.innerHTML ="));
  check("A1: card composes rule, source pills, strip, title, grid in that order",
    comp45.indexOf("result-rule") !== -1
    && comp45.indexOf("result-rule") < comp45.indexOf("verdictStripHtml(data, rank)")
    && comp45.indexOf("verdictStripHtml(data, rank)") < comp45.indexOf("result-title")
    && comp45.indexOf("result-title") < comp45.indexOf('"<dl>"'));
  check("A1: CSS has the rule, strip, large badges and year",
    css45.indexOf(".result-rule {") !== -1 && css45.indexOf("background: linear-gradient(135deg, #FF9500, #FF5A1F 55%, #FF2D55);") !== -1
    && css45.indexOf(".verdict-strip {") !== -1 && css45.indexOf(".rank-badge.lg { font-size: 20px;") !== -1
    && css45.indexOf(".verdict-year {") !== -1 && css45.indexOf(".result-title {") !== -1
    && css45.indexOf("nth-of-type") === -1);
  check("B1: panel has the Copy result button and showResult shows it fresh on every result",
    panel45.indexOf('id="copy-result"') !== -1 && panel45.indexOf(">Copy result</button>") !== -1
    && popupJs45.indexOf('copyResultBtn.hidden = false; copyResultBtn.textContent = "Copy result";') !== -1
    && popupJs45.indexOf("setTimeout(resetCopyResultButton, 2000)") !== -1
    && popupJs45.indexOf("buildCopyLine(lastShown.data, lastShown.rank, lastShown.sourceName)") !== -1);
  check("A4: panel has the phase label and count pill inside the progress bar",
    panel45.indexOf('id="batch-phase"') !== -1 && panel45.indexOf('id="batch-count"') !== -1
    && panel45.indexOf('<span id="batch-count" class="progress-count" hidden></span>') !== -1);
  check("A4: runBatch sets checking at the start, SJR around the year fetch, WoS before the pass, done/stopped after",
    popupJs45.indexOf('setBatchPhase("checking");') !== -1
    && popupJs45.indexOf('setBatchPhase("sjr", year);') !== -1
    && popupJs45.indexOf('setBatchPhase("wos");') !== -1
    && popupJs45.indexOf('setBatchPhase("done");') !== -1
    && popupJs45.indexOf('setBatchPhase("stopped");') !== -1
    && popupJs45.indexOf("setBatchProgress(i + 1, rows.length);") !== -1
    && popupJs45.indexOf("setBatchProgress(p.checked, p.total);") !== -1);
  check("A4: CSS has the phase label, riding count pill, waiting pulse and a reduced-motion stop",
    css45.indexOf(".batch-phase {") !== -1 && css45.indexOf(".progress-count {") !== -1
    && css45.indexOf(".progress.waiting .progress-bar { animation: batch-pulse 1.2s ease-in-out infinite; }") !== -1
    && css45.indexOf("@keyframes batch-pulse") !== -1
    && css45.indexOf("@media (prefers-reduced-motion: reduce)") !== -1);
  check("A4: live state carries phase, count and waiting so the full tab mirrors them",
    popupJs45.indexOf("phaseLabel: batchPhaseEl ? batchPhaseEl.textContent : \"\",") !== -1
    && popupJs45.indexOf("countText: batchCountEl ? batchCountEl.textContent : \"\",") !== -1
    && popupJs45.indexOf("waiting: batchProgressEl ? batchProgressEl.classList.contains(\"waiting\") : false,") !== -1
    && popupJs45.indexOf("batchProgressEl.classList.toggle(\"waiting\", state.waiting);") !== -1);
  const live45 = DATA.buildBatchLiveState({ status: "Fetching WoS categories", progressPct: 60, phaseLabel: "Fetching WoS categories", countText: "31 of 53", waiting: true, resultsHidden: false, downloadHidden: true, mjlHidden: true, stopHidden: true, pickerHidden: true, testsetHidden: true, newBatchHidden: true, runDisabled: true, progressHidden: false, finished: false, updatedAt: new Date().toISOString() });
  check("A4: buildBatchLiveState round-trips phase label, count text and waiting",
    live45.phaseLabel === "Fetching WoS categories" && live45.countText === "31 of 53" && live45.waiting === true);
  check("A4: no direct bar-width writes survive outside the progress helpers and the live-state mirror",
    (popupJs45.match(/batchProgressBarEl\.style\.width = /g) || []).length === 2);
  delete global.rankingRows;

  console.log("== 46. A4 pill fix, problems-only list (B4), collapsed Data section (A6), guiding empty states (A5), JCR import preview (B5) (30 Nov 2026) ==");
  // Pill: the count pill shows the article being checked, not
  // the finished count, so it always agrees with the status
  // line ("Checking article 11 of 65", pill "11 of 65").
  // B4: after a batch finishes, only the not-found rows show,
  // each with its reason and a Paste DOI re-check. A6: the four
  // import blocks plus the auto-fetch toggle sit behind one
  // collapsed "Data and imports" section with a one-line
  // summary. A5: dead-end status lines name the next action.
  // B5: a JCR file is parsed and previewed before anything is
  // stored; "Import these rows" commits what the preview shows.
  const popupJs46 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const css46 = fs.readFileSync(path.join(DIR, "..", "popup.css"), "utf8");
  const panel46 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  check("A4 pill: progress is set to the in-progress row at row start and at batch start, never to the finished count",
    popupJs46.indexOf("setBatchProgress(i + 1, rows.length);") !== -1
    && popupJs46.indexOf("setBatchProgress(Math.min(startIndex + 1, rows.length), rows.length);") !== -1
    && popupJs46.indexOf("setBatchProgress(i, rows.length);") === -1
    && popupJs46.indexOf("setBatchProgress(startIndex, rows.length);") === -1);
  check("A4 pill: batchCountText is still the pill text helper",
    DATA.batchCountText(11, 65) === "11 of 65");
  const problems46Results = [
    { status: "not-found", title: "Achromobacter sp. FB-14 harboring ACC deaminase activity", journal: "Brazilian Journal of Microbiology", year: "2020", note: "Not found — no title match (best 0.31 overlap, needs 0.40)", notFoundKind: "no-title-match" },
    { status: "found", title: "Microorganisms paper", journal: "Microorganisms", year: "2023", note: "Found by DOI", rank: { source: "SJR", quartile: "Q2", wosCategory: "W" } },
    { status: "duplicate", title: "Same paper again", journal: "Microorganisms", year: "2023", note: "Same article as row 2 (same DOI)", rank: { source: "SJR", quartile: "Q2", wosCategory: "W" } },
    { status: "not-found", title: "Network paper", journal: "Some Journal", year: "2021", note: "Network error: could not reach Crossref", notFoundKind: "network" },
  ];
  const problems46 = DATA.batchProblemRows(problems46Results);
  check("B4: problems list shows only not-found rows, with index, title, journal, year and reason",
    problems46.length === 2
    && problems46[0].index === 0 && problems46[0].title.indexOf("Achromobacter") === 0
    && problems46[0].reason === "no title match (best 0.31 overlap, needs 0.40)"
    && problems46[0].journal === "Brazilian Journal of Microbiology" && problems46[0].year === "2020"
    && problems46[1].index === 3 && problems46[1].kind === "network");
  check("B4: problemRowReason strips the Not found prefix and keeps other notes as-is",
    DATA.problemRowReason(problems46Results[0]) === "no title match (best 0.31 overlap, needs 0.40)"
    && DATA.problemRowReason(problems46Results[3]) === "Network error: could not reach Crossref"
    && DATA.problemRowReason({ note: "", notFoundKind: "no-doi-or-title" }) === "row has no DOI and no title to search"
    && DATA.problemRowReason(null) === "");
  check("B4: panel has the problems list after the results, runBatch hides it at start and renders it at finish",
    panel46.indexOf('id="batch-problems"') !== -1
    && panel46.indexOf('id="batch-problems"') > panel46.indexOf('id="batch-results"')
    && popupJs46.indexOf("renderBatchProblems(batchResults);") !== -1
    && popupJs46.indexOf('batchProblemsEl.hidden = true; batchProblemsEl.innerHTML = "";') !== -1);
  check("B4: each problem row has a Paste DOI or article link field and a Re-check button wired to recheckProblemRow",
    popupJs46.indexOf('input.placeholder = "Paste DOI or article link";') !== -1
    && popupJs46.indexOf('btn.textContent = "Re-check";') !== -1
    && popupJs46.indexOf("await recheckProblemRow(p.index, input.value.trim(), status);") !== -1
    && popupJs46.indexOf("function recheckProblemRow(index, doiText, statusEl) {") !== -1);
  check("B4: re-check resolves by DOI then title, rebuilds the row, enriches WoS and re-renders the list",
    popupJs46.indexOf("await fetchArticleByDoi(doi);") !== -1
    && popupJs46.indexOf("await fetchArticleByTitle(title, journal, year);") !== -1
    && popupJs46.indexOf('batchRowToResult(row || { title, journal, year, doi }, article, rank, article.resolvedBy || "Found by DOI", sjrState)') !== -1
    && popupJs46.indexOf("await fetchBatchWoSCategories();") !== -1);
  check("B4: CSS styles the problems list, the DOI field and the Re-check button",
    css46.indexOf(".batch-problems {") !== -1 && css46.indexOf(".problem-item {") !== -1
    && css46.indexOf(".problem-doi {") !== -1 && css46.indexOf(".problem-fix .ghost {") !== -1);
  const now46 = new Date().toISOString();
  check("A6: Data section summary names what is stored in one line",
    DATA.dataSummaryText(null) === "JCR: none imported. SJR: none imported. WoS: none stored."
    && DATA.dataSummaryText({ jcrRows: 0, sjrFiles: [{ year: 2013, importedAt: now46 }, { year: 2015, importedAt: now46 }, { year: 2025, importedAt: now46 }], mjlRows: 40 }) === "JCR: none imported. SJR: saved for 2013 to 2025. WoS: 40 journals stored."
    && DATA.dataSummaryText({ jcrRows: 120, sjrFiles: [{ year: 2025, importedAt: now46 }], mjlRows: 0 }) === "JCR: 120 rows. SJR: saved for 2025. WoS: none stored.");
  check("A6: panel has the collapsed Data and imports section with toggle, summary and hidden body",
    panel46.indexOf('id="data-toggle"') !== -1 && panel46.indexOf(">Data and imports</button>") !== -1
    && panel46.indexOf('id="data-summary"') !== -1 && panel46.indexOf('id="data-body" hidden') !== -1);
  check("A6: all four import blocks and the auto-fetch toggle live inside the Data body, and the open state is remembered",
    panel46.indexOf('id="jcr-file"') > panel46.indexOf('id="data-body"')
    && panel46.indexOf('id="sjr-file"') > panel46.indexOf('id="data-body"')
    && panel46.indexOf('id="mjl-file"') > panel46.indexOf('id="data-body"')
    && panel46.indexOf('id="hec-file"') > panel46.indexOf('id="data-body"')
    && panel46.indexOf('id="auto-fetch"') > panel46.indexOf('id="data-body"')
    && popupJs46.indexOf("chrome.storage.local.set({ dataSectionOpen: open })") !== -1
    && popupJs46.indexOf('chrome.storage.local.get("dataSectionOpen"') !== -1
    && popupJs46.indexOf("dataBodyEl.hidden = !open;") !== -1
    && popupJs46.indexOf("dataSummaryEl.hidden = open;") !== -1);
  check("A6: CSS styles the Data toggle with an open/closed marker",
    css46.indexOf(".data-section .data-toggle {") !== -1
    && css46.indexOf('.data-section .data-toggle.open::after { content: " ▾"; }') !== -1);
  check("A5: JCR empty state names the next action and sits above the Import these rows button",
    panel46.indexOf("No JCR data yet. Import a JCR export to see quartiles and Impact Factors.") !== -1
    && panel46.indexOf('id="jcr-status"') < panel46.indexOf('id="jcr-import"')
    && panel46.indexOf(">Import these rows</button>") !== -1);
  check("A5: Run hint says Choose a file to start and shows only while Run is disabled for want of a file",
    panel46.indexOf('id="batch-run-hint"') !== -1 && panel46.indexOf(">Choose a file to start.</p>") !== -1
    && popupJs46.indexOf("batchRunHintEl.hidden = !(state.runDisabled && !batchRunning && needsFile);") !== -1);
  check("A5: the WoS list-could-not-be-read row gains a one-tap Retry link that re-runs the check",
    popupJs46.indexOf('id="wos-retry"') !== -1
    && popupJs46.indexOf('retryBtn.addEventListener("click", () => { updateWosCategory(data, rank); });') !== -1
    && popupJs46.indexOf("Unknown — WoS list could not be read") !== -1);
  const jcrPreviewCsv46 = "Journal name,Journal ISSN,2025 JIF,2025 JIF Quartile\nMicroorganisms,2076-2607,4.2,Q1\nBiology and Fertility of Soils,0178-2762,5.1,Q1\nNo Rank Journal,1234-5678,,\n,,,\n";
  const parsed46 = DATA.parseJcrText(jcrPreviewCsv46, { editionYear: 2025, fileName: "jcr-2025.csv" });
  check("B5: JCR parse reports rows read and rows skipped with reasons for the preview",
    parsed46.rows.length === 2 && parsed46.skipped === 1
    && parsed46.skippedReasons && parsed46.skippedReasons.noValue === 1
    && parsed46.rows[0].issn === "20762607" && parsed46.rows[0].quartile === "Q1" && parsed46.rows[0].jif === 4.2
    && parsed46.rows[1].issn === "01782762");
  check("B5: preview year check passes for the selected year, refuses a single-year file for another year, never refuses a multi-year file",
    DATA.jcrPreviewYearOk(parsed46.rows, 2025).ok === true
    && DATA.jcrPreviewYearOk(parsed46.rows, 2024).ok === false
    && DATA.jcrPreviewYearOk(parsed46.rows, 2024).years.join(",") === "2025"
    && DATA.jcrPreviewYearOk([{ year: 2024 }, { year: 2025 }], 2024).ok === true
    && DATA.jcrPreviewYearOk([], 2025).ok === true);
  check("B5: choosing a JCR file builds a preview of the first 5 rows, and Import these rows commits only previewed rows",
    panel46.indexOf('id="jcr-preview"') !== -1
    && popupJs46.indexOf("await buildJcrPreview();") !== -1
    && popupJs46.indexOf("function renderJcrPreview() {") !== -1
    && popupJs46.indexOf("f.parsed.rows.slice(0, 5)") !== -1
    && popupJs46.indexOf("const ready = jcrPreviewFiles.filter((f) => f.ok && f.parsed.rows.length);") !== -1
    && popupJs46.indexOf("is selected. Change the year or choose another file.") !== -1
    && popupJs46.indexOf("No usable rows found. Check the file is a JCR export with ISSN, quartile and Impact Factor columns.") !== -1);
  check("B5: after a commit the preview is consumed so a second tap cannot import the same rows again",
    popupJs46.indexOf("jcrPreviewFiles = [];") !== -1
    && popupJs46.indexOf('jcrFileEl.value = "";') !== -1);
  check("B5: CSS styles the preview card and its sample table",
    css46.indexOf(".preview {") !== -1 && css46.indexOf(".preview-table {") !== -1
    && css46.indexOf(".preview-title {") !== -1);
  // The panel HTML has no em or en dashes at all; the CSS has
  // one pre-existing em dash in an old comment, so the check
  // scopes to the block this round appended.
  const cssNew46 = css46.slice(css46.indexOf("/* Problems-only list"));
  check("46: no em or en dashes in the panel HTML or the new CSS",
    panel46.indexOf("—") === -1 && panel46.indexOf("–") === -1
    && cssNew46.indexOf("—") === -1 && cssNew46.indexOf("–") === -1);

  console.log("== 47. Full-tab split layout (A9), one flame one job (A2), entrance motion and loading skeleton (A3) (30 Nov 2026) ==");
  // A9: above 700 px a full tab splits 55/45, lookup form and
  // batch on the left, the result column pinned on the right.
  // The side panel never splits. A2: the flame gradient lives
  // on exactly two things, the Look up button and the Q badge;
  // everything else flame is demoted to neutral or burgundy.
  // A3: the result card rises in with staggered rows and a
  // badge pop, and a skeleton card replaces the "Looking up"
  // status line while a lookup runs.
  const popupJs47 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const css47 = fs.readFileSync(path.join(DIR, "..", "popup.css"), "utf8");
  const panel47 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  check("A9: panel has the split wrapper, the three sections in the left column, and a hidden result column after them",
    panel47.indexOf('<div class="split">') !== -1
    && panel47.indexOf('<div class="split-main">') !== -1
    && panel47.indexOf('id="result-column" hidden') !== -1
    && panel47.indexOf('id="single-heading"') < panel47.indexOf('id="batch-heading"')
    && panel47.indexOf('id="batch-heading"') < panel47.indexOf('id="data-heading"')
    && panel47.indexOf('id="data-heading"') < panel47.indexOf('id="result-column"'));
  check("A9: split grid is 55/45 above 700 px in a full tab only, single column otherwise",
    /body\.fulltab \.split\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*55fr 45fr/.test(css47)
    && /\.split\s*\{\s*display:\s*block;\s*\}/.test(css47));
  check("A9: result column is pinned while the left column scrolls, with narrow labels in the split",
    /body\.fulltab \.result-column\s*\{[^}]*position:\s*sticky[^}]*top:\s*16px/.test(css47)
    && /body\.fulltab \.result dl\s*\{[^}]*grid-template-columns:\s*104px 1fr/.test(css47));
  check("A9: popup moves the result nodes into the column in a wide full tab and back otherwise, on resize too",
    popupJs47.indexOf("function layoutResultColumn() {") !== -1
    && popupJs47.indexOf('document.body.classList.contains("fulltab") && wideMq.matches') !== -1
    && popupJs47.indexOf("resultColumnEl.append(...nodes);") !== -1
    && popupJs47.indexOf("singleSectionEl.append(...nodes);") !== -1
    && popupJs47.indexOf('document.body.classList.add("fulltab")') !== -1
    && popupJs47.indexOf('window.matchMedia("(min-width: 700px)")') !== -1
    && popupJs47.indexOf('wideMq.addEventListener("change", layoutResultColumn)') !== -1);
  check("A9: the moved nodes are the status line, the skeleton, the result card and the copy button",
    popupJs47.indexOf("const nodes = [statusEl, skeletonEl, resultEl, copyResultBtn].filter(Boolean);") !== -1);
  const flame47 = (css47.match(/linear-gradient\(135deg, #FF9500, #FF5A1F 55%, #FF2D55\)/g) || []).length;
  check("A2: exactly two flame-gradient surfaces remain, the Look up button and the Q badge",
    flame47 === 2
    && /#lookup\s*\{[^}]*background:\s*linear-gradient\(135deg, #FF9500, #FF5A1F 55%, #FF2D55\)/.test(css47)
    && /\.rank-badge\.flame\s*\{\s*background:\s*linear-gradient\(135deg, #FF9500, #FF5A1F 55%, #FF2D55\)/.test(css47)
    && css47.indexOf("linear-gradient(90deg") === -1);
  // A10 (2 Dec 2026) supersedes the A2 active-tab background:
  // the burgundy now lives on the sliding highlight, and the
  // active tab is white text over it, transparent itself.
  check("A2/A10: mode tabs are a neutral pill container with a burgundy sliding highlight, no flame",
    /\.mode-tabs\s*\{[^}]*background:\s*#eef2f5[^}]*border-radius:\s*999px/.test(css47)
    && /\.mode-highlight\s*\{[^}]*background:\s*#571B1B/.test(css47)
    && /\.mode-tab\.active\s*\{\s*background:\s*transparent;\s*color:\s*#fff;/.test(css47)
    && !/\.mode-tab\s*\{[^}]*#FF5A1F/.test(css47));
  check("A2: file-choose labels are solid navy pills (user-ordered 3 Dec 2026), links and the retry link are burgundy",
    /\.file-label\s*\{[^}]*color:\s*#fff[^}]*background:\s*#12324f[^}]*border:\s*1px solid #12324f/.test(css47)
    && !/\.file-label\s*\{[^}]*#FF5A1F/.test(css47)
    && /\.result a\s*\{\s*color:\s*#571B1B/.test(css47)
    && /\.linklike\s*\{[^}]*color:\s*#571B1B/.test(css47));
  check("A2: ghost buttons are burgundy on neutral, toggle accent is burgundy, focus ring stays a soft flame tint",
    /\.ghost\s*\{[^}]*color:\s*#571B1B[^}]*border:\s*1px solid #c3cfda/.test(css47)
    && css47.indexOf("accent-color: #571B1B") !== -1
    && css47.indexOf("accent-color: #FF5A1F") === -1
    && css47.indexOf("rgba(255, 90, 31, 0.18)") !== -1);
  check("A2: progress bar and card rule are solid burgundy, not gradient",
    /\.progress-bar\s*\{[^}]*background:\s*#571B1B/.test(css47)
    && /\.result-rule\s*\{[^}]*background:\s*#571B1B/.test(css47));
  check("A3: panel has the skeleton between the status line and the result card, with strip, title and row bars",
    panel47.indexOf('id="result-skeleton"') !== -1
    && panel47.indexOf('id="result-skeleton"') > panel47.indexOf('id="status"')
    && panel47.indexOf('id="result-skeleton"') < panel47.indexOf('id="result"')
    && panel47.indexOf("skeleton-strip") !== -1 && panel47.indexOf("skeleton-title") !== -1
    && panel47.indexOf("skeleton-row") !== -1);
  const setLoading47 = popupJs47.slice(popupJs47.indexOf("function setLoading"), popupJs47.indexOf("async function fetchJson"));
  check("A3: setLoading shows the skeleton, hides the old result and clears the status line it replaces",
    setLoading47.indexOf("skeletonEl.hidden = !loading;") !== -1
    && setLoading47.indexOf('statusEl.textContent = "";') !== -1
    && setLoading47.indexOf("if (resultEl) resultEl.hidden = true;") !== -1);
  check("A3: showResult hides the skeleton and replays the entrance; showError puts the skeleton away",
    popupJs47.indexOf('resultEl.classList.add("enter");') !== -1
    && popupJs47.indexOf("void resultEl.offsetWidth;") !== -1
    && popupJs47.indexOf('resultEl.classList.remove("enter");') !== -1
    && popupJs47.indexOf("if (skeletonEl) skeletonEl.hidden = true;") !== -1);
  check("A3: detail rows stagger at 30 ms per row",
    popupJs47.indexOf("Math.floor(i / 2) * 30") !== -1
    && popupJs47.indexOf('el.style.animationDelay = Math.floor(i / 2) * 30 + "ms";') !== -1);
  check("A3: CSS keyframes match the spec, card rises 6 px in 0.25 s, badges pop from 0.85 in 0.3 s",
    css47.indexOf("@keyframes result-in") !== -1 && css47.indexOf("translateY(6px)") !== -1
    && css47.indexOf("@keyframes badge-pop") !== -1 && css47.indexOf("scale(0.85)") !== -1
    && /\.result\.enter\s*\{\s*animation:\s*result-in 0\.25s ease-out both;/.test(css47)
    && /\.result\.enter \.rank-badge\s*\{\s*animation:\s*badge-pop 0\.3s cubic-bezier\(0\.34, 1\.56, 0\.64, 1\) 0\.15s both;/.test(css47));
  check("A3: reduced motion shows the final state with no animation",
    css47.indexOf("@media (prefers-reduced-motion: reduce)") !== -1
    && /\.result\.enter, \.result\.enter dl > \*, \.result\.enter \.rank-badge\s*\{\s*animation:\s*none;/.test(css47));
  // The panel HTML has no em or en dashes at all; the CSS has
  // one pre-existing em dash in an old comment, so the check
  // scopes to the block this round appended.
  const cssNew47 = css47.slice(css47.indexOf("/* A9 split layout"));
  check("47: no em or en dashes in the panel HTML or the new CSS",
    panel47.indexOf("—") === -1 && panel47.indexOf("–") === -1
    && cssNew47.indexOf("—") === -1 && cssNew47.indexOf("–") === -1);

  console.log("== 48. Full JCR record: rank, JCI and the rest as badges (2 Dec 2026) ==");
  // A synthetic JCR export carrying every new column: rank as
  // plain text ("12/167"), a decimal-comma JCI ("1,05") and a
  // thousands-comma citation count ("12,543", quoted in CSV).
  const fullJcr48 = [
    "Journal,ISSN,JCR Year,JIF Quartile,Journal Impact Factor,JIF Rank,JIF Percentile,Journal Citation Indicator,JCI Rank,JCI Quartile,JCI Percentile,5 Year Journal Impact Factor,Total Citations,Citable Items,Immediacy Index,Eigenfactor Score,Article Influence Score,Category,Edition",
    "Microorganisms,2076-2607,2023,Q2,4.2,12/167,87.5,\"1,05\",9/167,Q1,92.3,4.8,\"12,543\",312,0.95,0.01234,1.87,Microbiology,SCIE",
  ].join("\n");
  const parsed48 = DATA.parseJcrText(fullJcr48, { editionYear: 2023, fileName: "jcr-2023.csv" });
  const row48 = parsed48.rows[0] || {};
  check("48: full JCR export parses every new field",
    parsed48.rows.length === 1 && parsed48.skipped === 0
    && row48.quartile === "Q2" && row48.jif === 4.2
    && row48.jifRank === "12/167" && row48.jifPercentile === 87.5
    && row48.jci === 1.05 && row48.jciRank === "9/167" && row48.jciQuartile === "Q1" && row48.jciPercentile === 92.3
    && row48.fiveYearJif === 4.8 && row48.totalCitations === 12543 && row48.citableItems === 312
    && row48.immediacyIndex === 0.95 && row48.eigenfactor === 0.01234 && row48.articleInfluence === 1.87
    && row48.wosCategory === "W", JSON.stringify(row48));
  check("48: rank text is kept whole, never split",
    row48.jifRank === "12/167" && row48.jciRank === "9/167");
  check("48: decimal-comma JCI parses, thousands-comma citations parse",
    row48.jci === 1.05 && row48.totalCitations === 12543);
  // A file with only quartile and JIF still parses, and the
  // missing fields read blank.
  const plainJcr48 = DATA.parseJcrText("Journal,ISSN,JCR Year,JIF Quartile,Journal Impact Factor\nMicroorganisms,2076-2607,2023,Q2,4.2", { editionYear: 2023 });
  const plainRow48 = plainJcr48.rows[0] || {};
  check("48: quartile-and-JIF-only file parses, new fields blank",
    plainJcr48.rows.length === 1 && plainRow48.quartile === "Q2" && plainRow48.jif === 4.2
    && plainRow48.jifRank === "" && plainRow48.jci === null && plainRow48.jciRank === ""
    && plainRow48.fiveYearJif === null && plainRow48.totalCitations === null);
  // A JCI-only row and a rank-only row count as values: they
  // are stored, not skipped.
  const jciOnly48 = DATA.parseJcrText("Journal,ISSN,JCR Year,Journal Citation Indicator\nMicroorganisms,2076-2607,2023,1.05", { editionYear: 2023 });
  check("48: a JCI-only row counts as a value and is stored",
    jciOnly48.rows.length === 1 && jciOnly48.rows[0].jci === 1.05 && jciOnly48.skipped === 0);
  const rankOnly48 = DATA.parseJcrText("Journal,ISSN,JCR Year,JIF Rank\nMicroorganisms,2076-2607,2023,12/167", { editionYear: 2023 });
  check("48: a rank-only row counts as a value and is stored",
    rankOnly48.rows.length === 1 && rankOnly48.rows[0].jifRank === "12/167" && rankOnly48.skipped === 0);
  // Header guards: a JCI Quartile column is never misread as
  // the JCR quartile, and a 5-year JIF column never fills the
  // plain Impact Factor.
  const jciQOnly48 = DATA.parseJcrText("Journal,ISSN,JCR Year,JCI Quartile\nMicroorganisms,2076-2607,2023,Q1", { editionYear: 2023 });
  check("48: JCI Quartile alone is not misread as the JCR quartile",
    jciQOnly48.rows.length === 1 && jciQOnly48.rows[0].quartile === "" && jciQOnly48.rows[0].jciQuartile === "Q1");
  const fiveOnly48 = DATA.parseJcrText("Journal,ISSN,JCR Year,5 Year Journal Impact Factor\nMicroorganisms,2076-2607,2023,4.8", { editionYear: 2023 });
  check("48: 5-year JIF alone does not fill the plain Impact Factor",
    fiveOnly48.rows.length === 1 && fiveOnly48.rows[0].jif === null && fiveOnly48.rows[0].fiveYearJif === 4.8);
  // Lookup carries the fields; an old stored row without them
  // still renders, with blanks.
  const store48 = { jcr: new Map([["20762607|2023", row48]]), sjr: new Map(), mjl: new Map(), hec: new Map() };
  const rank48 = DATA.lookupRankSync(store48, ["20762607"], 2023);
  check("48: lookup carries the full JCR record",
    rank48 && rank48.source === "JCR" && rank48.jifRank === "12/167" && rank48.jci === 1.05
    && rank48.jciQuartile === "Q1" && rank48.fiveYearJif === 4.8 && rank48.totalCitations === 12543
    && rank48.eigenfactor === 0.01234);
  const oldStore48 = { jcr: new Map([["20762607|2023", { issn: "20762607", journal: "Microorganisms", year: 2023, quartile: "Q2", jif: 4.2, wosCategory: "W" }]]), sjr: new Map(), mjl: new Map(), hec: new Map() };
  const oldRank48 = DATA.lookupRankSync(oldStore48, ["20762607"], 2023);
  check("48: an old stored row without the fields still renders, fields blank",
    oldRank48 && oldRank48.source === "JCR" && oldRank48.quartile === "Q2" && oldRank48.jif === 4.2
    && oldRank48.jifRank === "" && oldRank48.jci === null && oldRank48.fiveYearJif === null
    && oldRank48.totalCitations === null);
  // Badge row: only for JCR results, only the fields present.
  const metricBadges48 = eval("(" + extractFn45(popupJs45, "function jcrMetricBadgesHtml(rank) {") + ")");
  check("48: JCR badge row holds IF, rank, JCI, 5-year IF and citations badges",
    !!metricBadges48
    && metricBadges48(rank48).indexOf('class="metric-badge"') !== -1
    && metricBadges48(rank48).indexOf("IF") !== -1 && metricBadges48(rank48).indexOf("4.2") !== -1
    && metricBadges48(rank48).indexOf("12/167") !== -1 && metricBadges48(rank48).indexOf("1.05") !== -1
    && metricBadges48(rank48).indexOf("4.8") !== -1 && metricBadges48(rank48).indexOf("12543") !== -1
    && metricBadges48(rank48).indexOf("jcr-metrics") !== -1);
  check("48: SJR-only result gets no JCR badge row at all",
    metricBadges48({ source: "SJR", quartile: "Q2", sjr: 1.03, wosCategory: "W" }) === ""
    && metricBadges48({ source: "none" }) === "" && metricBadges48(null) === "");
  check("48: JCR row with only quartile and IF shows only the IF badge",
    metricBadges48({ source: "JCR", quartile: "Q2", jif: 4.2 }) === '<div class="jcr-metrics"><span class="metric-badge"><span class="metric-label">IF</span> 4.2</span></div>');
  // Detail grid carries every field as a plain row; SJR grid
  // carries none of them. Section 45 deleted global.rankingRows
  // at its end, so expose it again for the eval'd grid helper.
  global.rankingRows = rankingRows44;
  const gridRows48 = detailRows45({ year: "2023", journal: "Microorganisms", issn: "2076-2607", publisher: "MDPI", biblio: "", doi: "10.3390/microorganisms11102543", title: "T" }, rank48, null, "");
  const gridLabels48 = gridRows48.map(([k]) => k);
  check("48: detail grid shows the new JCR fields as plain rows",
    gridLabels48.includes("JIF rank (2023)") && gridLabels48.includes("JIF percentile (2023)")
    && gridLabels48.includes("JCI (2023)") && gridLabels48.includes("JCI rank (2023)")
    && gridLabels48.includes("JCI quartile (2023)") && gridLabels48.includes("5-year JIF (2023)")
    && gridLabels48.includes("Total citations (2023)") && gridLabels48.includes("Citable items (2023)")
    && gridLabels48.includes("Immediacy index (2023)") && gridLabels48.includes("Eigenfactor score (2023)")
    && gridLabels48.includes("Article influence score (2023)")
    && gridRows48.find(([k]) => k === "JIF rank (2023)")[1] === "12/167"
    && gridRows48.find(([k]) => k === "JCI (2023)")[1] === "1.05");
  const sjrGrid48 = detailRows45({ year: "2023", journal: "Microorganisms", issn: "2076-2607", publisher: "MDPI", biblio: "", doi: "10.3390/microorganisms11102543", title: "T" }, { source: "SJR", quartile: "Q2", sjr: 1.03, wosCategory: "W" }, null, "");
  check("48: SJR grid shows none of the JCR metric rows",
    !sjrGrid48.map(([k]) => k).some((k) => k.indexOf("JIF rank") === 0 || k.indexOf("JCI") === 0 || k.indexOf("5-year JIF") === 0 || k.indexOf("Total citations") === 0));
  // Copy line: the full JCR line matches the card, and the old
  // shape is unchanged when rank and JCI are absent.
  const copyData48 = { journal: "Microorganisms", year: "2023", title: "T" };
  check("48: copy line carries rank and JCI for a full JCR result",
    buildCopyLine45(copyData48, rank48, "Crossref") === "Microorganisms (2023): JCR Q2, IF 4.2, rank 12/167, JCI 1.05, WoS W (SCIE). Source: Crossref.");
  check("48: copy line without rank or JCI keeps the old shape",
    buildCopyLine45(copyData48, { source: "JCR", quartile: "Q1", jif: 4.2, wosCategory: "W" }, "Crossref") === "Microorganisms (2023): JCR Q1, IF 4.2, WoS W (SCIE). Source: Crossref.");
  // CSV: the new columns sit right after the JCR columns and
  // are filled only for JCR rows.
  const csv48 = DATA.resultsToCsv([
    { title: "A", journal: "Microorganisms", year: "2023", issn: "2076-2607", doi: "10.1/a", rank: rank48, note: "" },
    { title: "B", journal: "J2", year: "2021", issn: "0000-0002", doi: "10.1/b", rank: { source: "SJR", quartile: "Q1", sjr: 2.5, wosCategory: "W" }, note: "" },
  ]);
  const csvRows48 = DATA.parseCsv(csv48);
  check("48: CSV gains the new JCR columns right after the JCR columns, values only on JCR rows",
    csvRows48[0].indexOf("JIF rank (year)") === 7 && csvRows48[0].indexOf("JCI (year)") === 9
    && csvRows48[0].indexOf("5-year JIF (year)") === 13 && csvRows48[0].indexOf("Total citations (year)") === 14
    && csvRows48[0].indexOf("Article influence (year)") === 18
    && csvRows48[1][7] === "12/167" && csvRows48[1][9] === "1.05" && csvRows48[1][13] === "4.8" && csvRows48[1][14] === "12543"
    && csvRows48[2][7] === "" && csvRows48[2][9] === "" && csvRows48[2][14] === "", JSON.stringify(csvRows48));
  // Badge row wiring: it sits between the verdict strip and
  // the title in showResult, and the preview table shows the
  // new fields too.
  check("48: showResult renders the badge row under the strip, before the title",
    popupJs45.indexOf("verdictStripHtml(data, rank)") !== -1
    && popupJs45.indexOf("verdictStripHtml(data, rank)") < popupJs45.indexOf("jcrMetricBadgesHtml(rank)")
    && popupJs45.indexOf("jcrMetricBadgesHtml(rank)") < popupJs45.indexOf("result-title"));
  check("48: JCR preview table shows Rank, JCI, 5-year IF and Citations columns",
    popupJs45.indexOf("<th>Rank</th>") !== -1 && popupJs45.indexOf("<th>JCI</th>") !== -1
    && popupJs45.indexOf("<th>5-year IF</th>") !== -1 && popupJs45.indexOf("<th>Citations</th>") !== -1
    && popupJs45.indexOf("pv(row.jifRank)") !== -1 && popupJs45.indexOf("pv(row.totalCitations)") !== -1);
  // CSS: metric badges use the burgundy tint, pop with the
  // verdict badges, respect reduced motion, and add no third
  // flame surface.
  check("48: CSS styles the metric badges and the badge row",
    css45.indexOf(".jcr-metrics {") !== -1 && css45.indexOf(".metric-badge {") !== -1
    && css45.indexOf(".metric-badge .metric-label") !== -1
    && css45.indexOf("background: #f3e8e8;") !== -1
    && css45.indexOf(".result.enter .metric-badge { animation: badge-pop 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) 0.15s both; }") !== -1
    && css45.indexOf(".result.enter .metric-badge { animation: none; }") !== -1);
  check("48: still exactly two flame-gradient surfaces, the metric badges add none",
    (css45.match(/linear-gradient\(135deg, #FF9500/g) || []).length === 2);
  const cssNew48 = css45.slice(css45.indexOf("/* JCR metric badges"));
  check("48: no em or en dashes in the new CSS block",
    cssNew48.indexOf("—") === -1 && cssNew48.indexOf("–") === -1);

  console.log("== 49. Update notifier: banner when a newer commit is on GitHub (2 Dec 2026) ==");
  // The extension is loaded unpacked, so Chrome never updates
  // it. On panel open, at most once every 15 minutes, the panel
  // asks GitHub for the latest commit and shows a slim banner
  // when a newer version is ready. The user still pulls and
  // reloads by hand. Any failure fails silently.
  const popupJs49 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const css49 = fs.readFileSync(path.join(DIR, "..", "popup.css"), "utf8");
  const panel49 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  const manifest49 = JSON.parse(fs.readFileSync(path.join(DIR, "..", "manifest.json"), "utf8"));
  function extractFn49(src, marker) {
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }
  const shouldShow49 = eval("(" + extractFn49(popupJs49, "function updateBannerShouldShow(knownSha, latestSha, latestParentSha, dismissedSha) {") + ")");
  const isDue49 = eval("(" + extractFn49(popupJs49, "function updateCheckIsDue(lastCheckedAt, now) {") + ")");
  const showBanner49 = eval("(" + extractFn49(popupJs49, "function showUpdateBanner(latestSha) {") + ")");
  const hideBanner49 = eval("(" + extractFn49(popupJs49, "function hideUpdateBanner() {") + ")");
  const checkForUpdate49 = eval("(" + extractFn49(popupJs49, "async function checkForUpdate() {") + ")");
  // The extracted helpers resolve their popup.js constants
  // through the global object (same pattern as section 44/45
  // for rankingRows): set them before calling anything.
  global.UPDATE_KNOWN_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  global.UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
  global.UPDATE_COMMITS_URL = "https://api.github.com/repos/mobeennasir/Journal-Quartile-Extension/commits?per_page=1";
  check("49: notifier helpers are extractable from popup.js",
    !!shouldShow49 && !!isDue49 && !!showBanner49 && !!hideBanner49 && !!checkForUpdate49);
  // Manifest: the GitHub API host permission is present.
  check("49: manifest carries the api.github.com host permission",
    manifest49.host_permissions.indexOf("https://api.github.com/*") !== -1);
  // Panel: the banner sits under the header, above the split,
  // with the text, a link to the repo and a Dismiss button.
  check("49: banner is under the header and above the Single article section, with link and Dismiss",
    panel49.indexOf('id="update-banner"') !== -1
    && panel49.indexOf('id="update-banner"') > panel49.indexOf("</header>")
    && panel49.indexOf('id="update-banner"') < panel49.indexOf('<div class="split">')
    && panel49.indexOf("A newer version is available on GitHub.") !== -1
    && panel49.indexOf('href="https://github.com/mobeennasir/Journal-Quartile-Extension" target="_blank"') !== -1
    && panel49.indexOf('id="update-dismiss"') !== -1
    && panel49.indexOf(">Dismiss</button>") !== -1
    && panel49.indexOf('id="update-banner" class="update-banner" hidden') !== -1);
  // CSS: slim burgundy-tinted banner, no flame surface added.
  // Updated 3 Dec 2026: the banner was restyled to frosted
  // glass (translucent warm white, burgundy text, blurred
  // flame-tinted blobs, no flame gradient), and this check
  // still asserted the old solid #f3e8e8 background, so it
  // failed on the restyled rule. The intent is unchanged:
  // banner styled, burgundy tint, no new flame gradient.
  check("49: CSS styles the banner (glass restyle), burgundy text, no new flame gradient",
    css49.indexOf(".update-banner {") !== -1
    && /\.update-banner\s*\{[^}]*background:\s*rgba\(255, 251, 248, 0\.55\)[^}]*color:\s*#571B1B/.test(css49)
    && (css49.match(/linear-gradient\(135deg, #FF9500/g) || []).length === 2);
  // The baked-in SHA is a 40-character hex commit SHA.
  const knownSha49 = (popupJs49.match(/const UPDATE_KNOWN_SHA = "([0-9a-f]{40})";/) || [])[1];
  check("49: UPDATE_KNOWN_SHA is baked in as a 40-hex commit SHA", !!knownSha49, knownSha49 || "no match");
  check("49: update check runs on panel open, at most once every 15 minutes, against the commits API",
    popupJs49.indexOf("checkForUpdate();") !== -1
    && popupJs49.indexOf("const UPDATE_COMMITS_URL = \"https://api.github.com/repos/mobeennasir/Journal-Quartile-Extension/commits?per_page=1\";") !== -1
    && popupJs49.indexOf("const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;") !== -1
    && popupJs49.indexOf("chrome.storage.local.get(\"updateCheck\"") !== -1);
  // Pure decision: show, hide, fresh-pull, dismiss.
  if (shouldShow49) {
    check("49: banner shows when the fetched SHA differs and its parent is not the baked SHA",
      shouldShow49("aaaa", "bbbb", "cccc", "") === true);
    check("49: banner hides when the fetched SHA matches the baked SHA",
      shouldShow49("aaaa", "aaaa", "cccc", "") === false);
    check("49: banner hides when the only newer commit is the push carrying this code (latest parent is the baked SHA)",
      shouldShow49("aaaa", "bbbb", "aaaa", "") === false);
    check("49: banner hides when there is no latest SHA",
      shouldShow49("aaaa", "", "cccc", "") === false && shouldShow49("aaaa", null, "cccc", "") === false);
    check("49: dismiss hides the banner until a still-newer SHA appears",
      shouldShow49("aaaa", "bbbb", "cccc", "bbbb") === false
      && shouldShow49("aaaa", "dddd", "cccc", "bbbb") === true);
  }
  // Pure throttle: due with no record, due after 15 minutes,
  // not due inside 15 minutes.
  if (isDue49) {
    const now49 = Date.now();
    check("49: check is due with no last check, due after 15 minutes, not due inside 15 minutes",
      isDue49(undefined, now49) === true && isDue49(0, now49) === true
      && isDue49(now49 - 16 * 60 * 1000, now49) === true
      && isDue49(now49 - 15 * 60 * 1000, now49) === true
      && isDue49(now49 - 10 * 60 * 1000, now49) === false);
  }
  // Full flow with a fake chrome.storage.local, a fake fetch
  // and a fake banner element. The extracted checkForUpdate
  // resolves its free names through the global object, as the
  // section 44/45 extractions do for rankingRows.
  async function runCheck49(opts) {
    const store49 = { updateCheck: opts.saved || {} };
    let fetchCalls49 = 0;
    const banner49 = { hidden: true, dataset: {} };
    global.UPDATE_KNOWN_SHA = opts.known || "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    global.UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
    global.UPDATE_COMMITS_URL = "https://api.github.com/repos/mobeennasir/Journal-Quartile-Extension/commits?per_page=1";
    global.fetchJson = async () => { fetchCalls49++; if (opts.fail) throw new Error(opts.fail); return opts.commits; };
    global.chrome = { storage: { local: {
      get: (key, cb) => cb({ updateCheck: store49.updateCheck }),
      set: (obj) => { store49.updateCheck = obj.updateCheck; },
    } } };
    global.updateBannerEl = banner49;
    global.showUpdateBanner = showBanner49;
    global.hideUpdateBanner = hideBanner49;
    global.updateBannerShouldShow = shouldShow49;
    global.updateCheckIsDue = isDue49;
    await checkForUpdate49();
    return { banner: banner49, store: store49.updateCheck, fetchCalls: fetchCalls49 };
  }
  const newer49 = [{ sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", parents: [{ sha: "cccccccccccccccccccccccccccccccccccccccc" }] }];
  const same49 = [{ sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", parents: [{ sha: "9999999999999999999999999999999999999999" }] }];
  const freshPull49 = [{ sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", parents: [{ sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }] }];
  if (checkForUpdate49) {
    const r1 = await runCheck49({ commits: newer49 });
    check("49: due check with a newer SHA shows the banner and records the check",
      r1.banner.hidden === false && r1.banner.dataset.latestSha === "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      && r1.store.latestSha === "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" && typeof r1.store.lastCheckedAt === "number"
      && r1.fetchCalls === 1);
    const r2 = await runCheck49({ commits: same49 });
    check("49: due check with a matching SHA shows nothing",
      r2.banner.hidden === true && r2.fetchCalls === 1);
    const r3 = await runCheck49({ commits: freshPull49 });
    check("49: due check where the only newer commit is the push carrying this code shows nothing",
      r3.banner.hidden === true && r3.fetchCalls === 1);
    const r4 = await runCheck49({ saved: { lastCheckedAt: Date.now() - 10 * 60 * 1000, latestSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", latestParentSha: "cccccccccccccccccccccccccccccccccccccccc", dismissedSha: "" }, commits: newer49 });
    check("49: inside the 15 minutes the stored newer SHA re-shows the banner without fetching",
      r4.banner.hidden === false && r4.fetchCalls === 0);
    const r5 = await runCheck49({ saved: { lastCheckedAt: Date.now() - 10 * 60 * 1000, latestSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", latestParentSha: "cccccccccccccccccccccccccccccccccccccccc", dismissedSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }, commits: newer49 });
    check("49: inside the 15 minutes a dismissed SHA stays hidden without fetching",
      r5.banner.hidden === true && r5.fetchCalls === 0);
    const r6 = await runCheck49({ fail: "network down" });
    check("49: offline check fails silently, banner stays hidden, nothing throws",
      r6.banner.hidden === true && r6.fetchCalls === 1);
    const r7 = await runCheck49({ fail: "HTTP 403" });
    check("49: API error (rate limit) fails silently, banner stays hidden",
      r7.banner.hidden === true && r7.fetchCalls === 1);
    // Dismiss wiring in popup.js: the button hides the banner
    // and records the dismissed SHA from the banner itself.
    check("49: Dismiss hides the banner and records the dismissed SHA",
      popupJs49.indexOf('updateDismissBtn.addEventListener("click"') !== -1
      && popupJs49.indexOf("hideUpdateBanner();") !== -1
      && popupJs49.indexOf("dismissedSha: latestSha") !== -1
      && popupJs49.indexOf("updateBannerEl.dataset.latestSha") !== -1);
  }
  // Banner show/hide helpers work on the element directly.
  if (showBanner49 && hideBanner49) {
    const el49 = { hidden: true, dataset: {} };
    global.updateBannerEl = el49;
    showBanner49("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    const shown49 = el49.hidden === false && el49.dataset.latestSha === "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    hideBanner49();
    check("49: showUpdateBanner unhides and records the SHA, hideUpdateBanner hides it",
      shown49 && el49.hidden === true);
  }
  const cssNew49 = css49.slice(css49.indexOf("/* Update notifier"));
  check("49: no em or en dashes in the banner text or the new CSS",
    panel49.indexOf("—") === -1 && panel49.indexOf("–") === -1
    && cssNew49.indexOf("—") === -1 && cssNew49.indexOf("–") === -1);

  console.log("== 50. Display face (A7), pointer glow (A8), morphing mode tabs (A10); notifier check every 15 minutes (2 Dec 2026) ==");
  // A7: Anton is embedded as a base64 data URI in popup.css, so
  // the face ships inside the extension and no remote font is
  // ever fetched. A8: a faint flame radial glow follows the
  // pointer inside the result card and fades out in 0.4 s.
  // A10: one pill container, one sliding highlight, panes
  // cross-fade in 0.15 s. The notifier interval is 15 minutes
  // now, not 60: the hourly throttle is why a fresh push did
  // not show the banner right away.
  const popupJs50 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const css50 = fs.readFileSync(path.join(DIR, "..", "popup.css"), "utf8");
  const panel50 = fs.readFileSync(path.join(DIR, "..", "sidepanel.html"), "utf8");
  const fontMatch50 = css50.match(/@font-face\s*\{[^}]*font-family:\s*"Anton"[^}]*src:\s*url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\)\s*format\("woff2"\);/);
  check("A7: Anton @font-face embeds a base64 woff2 data URI",
    !!fontMatch50, fontMatch50 ? "" : "no embedded Anton face");
  if (fontMatch50) {
    const fontBytes50 = Buffer.from(fontMatch50[1], "base64");
    check("A7: the embedded font is a real woff2 (magic wOF2) and stays small, 24.2 KB base64, under the 100 KB cap",
      fontBytes50.slice(0, 4).toString() === "wOF2" && fontMatch50[1].length < 100 * 1024,
      "magic " + fontBytes50.slice(0, 4).toString() + ", base64 " + fontMatch50[1].length + " chars");
  }
  check("A7: no remote font URL anywhere in the stylesheet, no @import",
    css50.indexOf("url(http") === -1 && css50.indexOf("@import") === -1);
  check("A7: the display face applies to badges and h1/h2 only, body text stays system-ui",
    /\.rank-badge\s*\{[^}]*font-family:\s*"Anton"/.test(css50)
    && /h1\s*\{[^}]*font-family:\s*"Anton"/.test(css50)
    && /h2\s*\{[^}]*font-family:\s*"Anton"/.test(css50)
    && /body\s*\{[^}]*font-family:\s*system-ui/.test(css50));
  check("A8: the glow is a radial gradient at about 6 percent flame opacity, clipped to the card, fading out in 0.4 s",
    /\.result::before\s*\{[^}]*background:\s*radial-gradient\(circle 140px at var\(--gx, 50%\) var\(--gy, 0%\), rgba\(255, 90, 31, 0\.06\)/.test(css50)
    && /\.result\.glow-on::before\s*\{\s*opacity:\s*1;/.test(css50)
    && /\.result::before\s*\{[^}]*transition:\s*opacity 0\.4s ease/.test(css50)
    && /\.result\s*\{[^}]*overflow:\s*hidden/.test(css50));
  check("A8: pointermove sets --gx/--gy and adds glow-on, pointerleave removes it, off under reduced motion",
    popupJs50.indexOf('resultEl.addEventListener("pointermove"') !== -1
    && popupJs50.indexOf('resultEl.style.setProperty("--gx"') !== -1
    && popupJs50.indexOf('resultEl.style.setProperty("--gy"') !== -1
    && popupJs50.indexOf('resultEl.classList.add("glow-on")') !== -1
    && popupJs50.indexOf('resultEl.addEventListener("pointerleave"') !== -1
    && popupJs50.indexOf('resultEl.classList.remove("glow-on")') !== -1
    && /\.result::before\s*\{\s*display:\s*none;/.test(css50));
  const flame50 = (css50.match(/linear-gradient\(135deg, #FF9500, #FF5A1F 55%, #FF2D55\)/g) || []).length;
  check("A8: the glow adds no new flame-gradient surface, still exactly two",
    flame50 === 2);
  check("A10: one highlight span sits inside the mode-tabs container, before the first tab",
    panel50.indexOf('<span class="mode-highlight" aria-hidden="true"></span>') !== -1
    && panel50.indexOf('class="mode-tabs"') < panel50.indexOf('class="mode-highlight"')
    && panel50.indexOf('class="mode-highlight"') < panel50.indexOf('id="mode-doi"'));
  check("A10: the highlight is half the container and glides 0.15 s, manual position is one width plus the gap",
    /\.mode-highlight\s*\{[^}]*width:\s*calc\(\(100% - 12px\) \/ 2\)[^}]*transition:\s*transform 0\.15s ease/.test(css50)
    && /\.mode-tabs\.show-manual \.mode-highlight\s*\{\s*transform:\s*translateX\(calc\(100% \+ 4px\)\);/.test(css50)
    && /\.mode-tab\.active\s*\{\s*background:\s*transparent;\s*color:\s*#fff;/.test(css50));
  check("A10: panes fade in over 0.15 s, highlight and panes stop under reduced motion",
    /@keyframes pane-in\s*\{\s*from\s*\{\s*opacity:\s*0;\s*\}\s*to\s*\{\s*opacity:\s*1;\s*\}/.test(css50)
    && /\.mode-pane\s*\{\s*animation:\s*pane-in 0\.15s ease-out;/.test(css50)
    && /\.mode-highlight\s*\{\s*transition:\s*none;/.test(css50)
    && /\.mode-pane\s*\{\s*animation:\s*none;/.test(css50));
  // Functional: setMode moves the highlight and swaps the panes.
  function extractFn50(src, marker) {
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }
  const setMode50 = eval("(" + extractFn50(popupJs50, "function setMode(mode) {") + ")");
  if (setMode50) {
    function fakeEl50() {
      const classes = new Set();
      return {
        classList: { toggle: (c, v) => { if (v) classes.add(c); else classes.delete(c); }, contains: (c) => classes.has(c) },
        setAttribute: () => {},
        _classes: classes,
        hidden: false,
      };
    }
    const els50 = { "mode-doi": fakeEl50(), "mode-manual": fakeEl50(), "pane-doi": fakeEl50(), "pane-manual": fakeEl50() };
    const container50 = fakeEl50();
    global.MODES = ["doi", "manual"];
    global.modeTabsEl = container50;
    global.document = { getElementById: (id) => els50[id] || null };
    setMode50("manual");
    check("A10: setMode manual slides the highlight over and shows the manual pane only",
      container50._classes.has("show-manual")
      && els50["mode-manual"]._classes.has("active") && !els50["mode-doi"]._classes.has("active")
      && els50["pane-manual"].hidden === false && els50["pane-doi"].hidden === true);
    setMode50("doi");
    check("A10: setMode doi slides the highlight back and shows the DOI pane only",
      !container50._classes.has("show-manual")
      && els50["mode-doi"]._classes.has("active") && !els50["mode-manual"]._classes.has("active")
      && els50["pane-doi"].hidden === false && els50["pane-manual"].hidden === true);
  } else {
    check("A10: setMode is extractable from popup.js", false);
  }
  check("50: no em or en dashes in the panel HTML or the new CSS",
    panel50.indexOf("—") === -1 && panel50.indexOf("–") === -1
    && css50.slice(css50.indexOf("/* A7 display face")).indexOf("—") === -1
    && css50.slice(css50.indexOf("/* A7 display face")).indexOf("–") === -1);

  console.log("== 51. Stop stops the WoS pass too (2 Dec 2026) ==");
  // Stop used to stop only the article loop: the WoS pass then
  // ran to the last row, and Start a new batch could not cancel
  // it either. The pass now takes an opts.shouldStop callback:
  // workers stop taking rows, and no new MJL or HEC fetch
  // starts once it trips. In-flight fetches still finish.
  const popupJs51 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  function extractFn51(src, marker) {
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }
  const passSrc51 = extractFn51(popupJs51, "async function fetchBatchWoSCategories(onProgress, opts) {");
  check("51: fetchBatchWoSCategories is extractable from popup.js", passSrc51 !== null);
  if (passSrc51) {
    const passFn51 = eval("(" + passSrc51 + ")");
    function rows51(n) {
      const rows = [];
      for (let i = 0; i < n; i++) rows.push({ issns: ["1000000" + i], journal: "Journal " + i, status: "found", note: "", rank: { source: "none", quartile: "", jif: null, wosCategory: "" } });
      return rows;
    }
    // Fake MJL fetch: records every ISSN set it is asked for
    // and answers W after a short delay, so all three workers
    // can be in flight at once. Fake sleep resolves at once so
    // the test never waits on the 300 ms polite pacing.
    global.sleep = async () => {};
    let mjlCalls51 = [];
    global.fetchMjlCategory = async (issns) => {
      mjlCalls51.push(issns.join(","));
      await new Promise((r) => setTimeout(r, 5));
      return { category: "W", fromCache: false, stored: true };
    };
    global.fetchHecCategory = async () => { throw new Error("HEC must not run in this test"); };
    // Stop trips after the first row completes: the three
    // workers already hold the first three rows, they finish,
    // and rows 4 to 6 never start.
    global.batchResults = rows51(6);
    let lastChecked51 = 0;
    const out51 = await passFn51((p) => { lastChecked51 = p.checked; }, { shouldStop: () => lastChecked51 >= 1 });
    check("51: the pass stops taking new rows once shouldStop trips",
      out51.checked === 3 && mjlCalls51.length === 3 && out51.stoppedEarly === true,
      "checked " + out51.checked + ", MJL calls " + mjlCalls51.length + ", stoppedEarly " + out51.stoppedEarly);
    check("51: in-flight rows still complete with their category written",
      global.batchResults.slice(0, 3).every((r) => r.wosChecked && r.rank.wosCategory === "W")
      && global.batchResults.slice(3).every((r) => !r.wosChecked && r.rank.wosCategory === ""));
    // The HEC check: one row, MJL says not indexed, and Stop
    // trips after the MJL fetch resolves but before the HEC
    // fetch starts. The row still counts as checked; only the
    // HEC lookup is skipped.
    let mjlDone51 = false;
    global.fetchMjlCategory = async () => {
      await new Promise((r) => setTimeout(r, 5));
      mjlDone51 = true;
      return { notIndexed: true };
    };
    let hecCalls51 = 0;
    global.fetchHecCategory = async () => { hecCalls51++; return { category: "Y" }; };
    global.batchResults = rows51(1);
    const out51b = await passFn51(() => {}, { shouldStop: () => mjlDone51 });
    check("51: the pass checks Stop before the HEC fetch and skips it, but the MJL-checked row still counts",
      hecCalls51 === 0 && out51b.checked === 1 && out51b.stoppedEarly === false,
      "HEC calls " + hecCalls51 + ", checked " + out51b.checked);
    // No opts at all, as the manual callers do: the pass runs
    // to completion and never consults any flag.
    mjlCalls51 = [];
    global.fetchMjlCategory = async (issns) => {
      mjlCalls51.push(issns.join(","));
      await new Promise((r) => setTimeout(r, 5));
      return { category: "W", fromCache: false, stored: true };
    };
    global.batchResults = rows51(3);
    const out51c = await passFn51(() => {});
    check("51: a call with no shouldStop runs to completion",
      out51c.checked === 3 && mjlCalls51.length === 3 && out51c.stoppedEarly === false,
      "checked " + out51c.checked + ", MJL calls " + mjlCalls51.length);
    delete global.sleep;
    delete global.fetchMjlCategory;
    delete global.fetchHecCategory;
    delete global.batchResults;
  }
  // Callers: the two batch-run branches pass the live flag,
  // the two manual re-checks pass nothing.
  const stopSeg51 = popupJs51.slice(popupJs51.indexOf("if (stopped) {"), popupJs51.indexOf("// Finished: no resume state to keep."));
  const finishSeg51 = popupJs51.slice(popupJs51.indexOf("// Finished: no resume state to keep."));
  check("51: the stopped branch passes a live check of batchStopRequested to the WoS pass",
    stopSeg51.indexOf("fetchBatchWoSCategories(") !== -1
    && stopSeg51.indexOf("shouldStop: () => batchStopRequested") !== -1);
  check("51: the finished branch passes the same live check",
    finishSeg51.indexOf("shouldStop: () => batchStopRequested") !== -1);
  check("51: the problems-list re-check, the manual re-check and the manual fix pass no stop check",
    (popupJs51.match(/fetchBatchWoSCategories\(\);/g) || []).length === 3
    && popupJs51.indexOf("const wos = await fetchBatchWoSCategories();") !== -1);
  // Start a new batch winds the running pass down too.
  const newSeg51 = popupJs51.slice(popupJs51.indexOf("batchNewBtn.addEventListener"), popupJs51.indexOf("batchStopBtn.addEventListener"));
  check("51: Start a new batch sets batchStopRequested too",
    newSeg51.indexOf("batchStopRequested = true") !== -1);
  // Honest status: the stopped line names the early WoS stop
  // with the counts the pass actually reached.
  check("51: the stopped WoS pass line names the early stop with the counts it reached",
    DATA.wosPassText({ checked: 12, found: 5, saved: 0, hecFound: 0, cached: 0, stoppedEarly: true }) === "WoS categories: 5 found of 12 checked. The WoS pass stopped early.");
  check("51: wosPassText without stoppedEarly is unchanged",
    DATA.wosPassText({ checked: 12, found: 5, saved: 0, hecFound: 0, cached: 0 }) === "WoS categories: 5 found of 12 checked.");
  // No dashes in the new stop strings (the pass body itself
  // keeps older comments that predate the rule, so only the
  // new header comment, the new-batch handler and the new
  // user-facing line are checked).
  const newComments51 = popupJs51.slice(popupJs51.indexOf("// Stop winds the pass down"), popupJs51.indexOf("const shouldStop"));
  check("51: no em or en dashes in the new stop strings",
    newComments51.indexOf("—") === -1 && newComments51.indexOf("–") === -1
    && newSeg51.indexOf("—") === -1 && newSeg51.indexOf("–") === -1
    && DATA.wosPassText({ checked: 1, found: 0, saved: 0, hecFound: 0, cached: 0, stoppedEarly: true }).indexOf("—") === -1
    && DATA.wosPassText({ checked: 1, found: 0, saved: 0, hecFound: 0, cached: 0, stoppedEarly: true }).indexOf("–") === -1);

  console.log("== 52. Start a new batch always starts fresh (3 Dec 2026) ==");
  // The bug: tapping Start a new batch then Use the Naqqash test
  // set resumed the saved batch from article 25, because the
  // test-set handler reset batchNewMode and resumed
  // unconditionally. A fresh run of the test set was impossible
  // while a saved batch existed.
  // Pure decision helper: newMode on/off against rows
  // match/mismatch, plus no saved batch at all.
  check("52: newMode on, rows match: fresh, clear saved",
    eq(DATA.batchFreshStartDecision({ newMode: true, rowsMatch: true, hasSaved: true }), { resume: false, clearSaved: true }));
  check("52: newMode on, rows differ: fresh, clear saved",
    eq(DATA.batchFreshStartDecision({ newMode: true, rowsMatch: false, hasSaved: true }), { resume: false, clearSaved: true }));
  check("52: newMode off, rows match: resume, keep saved",
    eq(DATA.batchFreshStartDecision({ newMode: false, rowsMatch: true, hasSaved: true }), { resume: true, clearSaved: false }));
  check("52: newMode off, rows differ: fresh, clear saved",
    eq(DATA.batchFreshStartDecision({ newMode: false, rowsMatch: false, hasSaved: true }), { resume: false, clearSaved: true }));
  check("52: no saved batch: fresh, nothing to clear",
    eq(DATA.batchFreshStartDecision({ newMode: false, rowsMatch: false, hasSaved: false }), { resume: false, clearSaved: false })
    && eq(DATA.batchFreshStartDecision({ newMode: true, rowsMatch: true, hasSaved: false }), { resume: false, clearSaved: false }));
  // Handler wiring, by source text: the behaviour lives in
  // event handlers, so the checks read the handler bodies.
  const popupJs52 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const testsetSeg52 = popupJs52.slice(popupJs52.indexOf("batchTestsetBtn.addEventListener"), popupJs52.indexOf("batchDownloadBtn.addEventListener"));
  check("52: test-set handler consults the fresh-start decision",
    testsetSeg52.indexOf("batchFreshStartDecision") !== -1
    && testsetSeg52.indexOf("if (testsetDecision.resume)") !== -1
    && testsetSeg52.indexOf("if (testsetDecision.clearSaved)") !== -1);
  check("52: test-set handler clears the saved state on a fresh start",
    testsetSeg52.indexOf("pendingBatchState = null;") !== -1
    && testsetSeg52.indexOf("clearBatchState();") !== -1);
  check("52: test-set handler does not end new-batch mode before deciding",
    testsetSeg52.indexOf("batchNewMode = false") > testsetSeg52.indexOf("if (testsetDecision.resume)"));
  check("52: test-set fresh status says it starts from article 1",
    testsetSeg52.indexOf("Starting fresh from article 1, saved batch discarded.") !== -1);
  const fileSeg52 = popupJs52.slice(popupJs52.indexOf("batchFileEl.addEventListener"), popupJs52.indexOf("async function runBatch"));
  check("52: file handler consults the fresh-start decision and only restores the resume on it",
    fileSeg52.indexOf("batchFreshStartDecision") !== -1
    && fileSeg52.indexOf("if (parsed.rows.length && previousSaved && fileDecision.resume)") !== -1);
  check("52: file handler ends new-batch mode only when restoring the resume",
    (fileSeg52.match(/batchNewMode = false;/g) || []).length === 1);
  check("52: file handler fresh status names the discarded saved batch",
    fileSeg52.indexOf("Starting fresh from article 1, saved batch discarded.") !== -1);
  const runSeg52 = popupJs52.slice(popupJs52.indexOf("batchRunBtn.addEventListener"), popupJs52.indexOf("batchTestsetBtn.addEventListener"));
  check("52: Run button skips the resume in new-batch mode",
    runSeg52.indexOf("if (!batchNewMode && (await resumeSavedBatch())) return;") !== -1);
  // Untouched: the reload resume still offers the saved batch,
  // and a fresh runBatch still clears the saved state.
  check("52: reload resume and fresh-run clearing are unchanged",
    popupJs52.indexOf("function offerBatchResume(saved)") !== -1
    && popupJs52.indexOf("function saveBatchState(") !== -1
    && popupJs52.indexOf("if (!resuming) clearBatchState();") !== -1);
  // No dashes in the new fresh-start strings and comments.
  const freshLine52 = "Starting fresh from article 1, saved batch discarded.";
  const jcrJs52 = fs.readFileSync(path.join(DIR, "..", "jcr.js"), "utf8");
  const helperSlice52 = jcrJs52.slice(jcrJs52.indexOf("// ---------- Batch fresh-start decision"), jcrJs52.indexOf("function batchResumePoint"));
  check("52: no em or en dashes in the new fresh-start strings",
    freshLine52.indexOf("—") === -1 && freshLine52.indexOf("–") === -1
    && helperSlice52.indexOf("—") === -1 && helperSlice52.indexOf("–") === -1
    && testsetSeg52.indexOf("—") === -1 && testsetSeg52.indexOf("–") === -1);

  console.log("== 53. Problems list accepts a publisher link in the Paste DOI field (3 Dec 2026) ==");
  // The problems-only list (B4) used to take a DOI only. The fix
  // field now takes a DOI or a publisher article link: a DOI in
  // the text is used as-is, a bare URL resolves through the same
  // path as the single-lookup link mode (resolveDoiFromUrl), and
  // a link that yields no DOI stops with a plain message while
  // the row stays in the list.
  const SHARED53 = require("../shared.js");
  const popupJs53 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  // A DOI input still resolves exactly as before, with no fetch.
  check("53: a bare DOI resolves as-is",
    SHARED53.extractDoi("10.1016/j.micres.2020.126486") === "10.1016/j.micres.2020.126486");
  check("53: a doi.org link resolves as-is",
    SHARED53.extractDoi("https://doi.org/10.1016/j.micres.2020.126486") === "10.1016/j.micres.2020.126486");
  // A URL carrying a DOI in it resolves with no page fetch.
  check("53: a URL carrying a DOI in it resolves with no fetch",
    SHARED53.extractDoi("https://example.com/articles/10.1234/abc.2024.001") === "10.1234/abc.2024.001");
  // The example OJS URL shape carries no DOI in it, so it must
  // go to the page fetch; doiFromSlug must not invent one.
  check("53: the OJS example URL carries no DOI and maps to no slug DOI",
    SHARED53.extractDoi("https://ojs.prjn.org/index.php/prjn/article/view/84") === null
    && SHARED53.doiFromSlug("https://ojs.prjn.org/index.php/prjn/article/view/84") === null);
  // An OJS-style page yields its DOI through the citation_doi tag.
  const ojsHtml53 = '<html><head>'
    + '<meta name="citation_title" content="Assessment of nutritional traits in Zea mays">'
    + '<meta name="citation_doi" content="10.1234/prjn.2025.84">'
    + '<meta name="DC.Identifier" content="84">'
    + '</head><body>article</body></html>';
  check("53: an OJS-style page yields the DOI from its citation_doi tag",
    SHARED53.parseDoiFromHtml(ojsHtml53) === "10.1234/prjn.2025.84");
  check("53: a page with no DOI anywhere yields null",
    SHARED53.parseDoiFromHtml('<html><head><meta name="DC.Identifier" content="84"></head><body>no doi here</body></html>') === null);
  // Functional: the problem-row resolver, extracted from popup.js
  // and run with a fake URL resolver (no network).
  function extractFn53(src, marker) {
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }
  const resolveRow53 = eval("(" + extractFn53(popupJs53, "async function resolveProblemRowDoi(pasted, resolveUrl) {") + ")");
  if (resolveRow53) {
    global.extractDoi = SHARED53.extractDoi;
    let calls53 = 0;
    const fakeOk53 = async () => { calls53++; return { doi: "10.1234/prjn.2025.84", blocked: false, fetchFailed: false }; };
    const fakeBlocked53 = async () => { calls53++; return { doi: null, blocked: true, host: "example.com", status: 403, fetchFailed: false }; };
    const fakeFailed53 = async () => { calls53++; return { doi: null, blocked: false, fetchFailed: true }; };
    const fakeNone53 = async () => { calls53++; return { doi: null, blocked: false, fetchFailed: false }; };
    const r53a = await resolveRow53("10.1016/j.micres.2020.126486", fakeOk53);
    check("53: a DOI input re-checks as before and never calls the page resolver",
      r53a.doi === "10.1016/j.micres.2020.126486" && calls53 === 0);
    const r53b = await resolveRow53("https://example.com/10.1234/abc.2024.001", fakeOk53);
    check("53: a URL with a DOI in it never calls the page resolver",
      r53b.doi === "10.1234/abc.2024.001" && calls53 === 0);
    const r53c = await resolveRow53("https://ojs.prjn.org/index.php/prjn/article/view/84", fakeOk53);
    check("53: an OJS link resolves through the page resolver",
      r53c.doi === "10.1234/prjn.2025.84" && calls53 === 1);
    const r53d = await resolveRow53("https://blocked.example.com/article/1", fakeBlocked53);
    check("53: a blocked page gives a plain message, no DOI",
      r53d.message === "That publisher blocked the page read." && !r53d.doi);
    const r53e = await resolveRow53("https://down.example.com/article/1", fakeFailed53);
    check("53: a page that cannot be fetched gives a plain message, no DOI",
      r53e.message === "Could not fetch that page. Check the link and try again." && !r53e.doi);
    const r53f = await resolveRow53("https://ojs.prjn.org/index.php/prjn/article/view/84", fakeNone53);
    check("53: a page with no DOI gives a plain message, no DOI",
      r53f.message === "No DOI found on that page." && !r53f.doi);
    const r53g = await resolveRow53("", fakeOk53);
    check("53: empty input falls back to the row DOI (no message, no fetch)",
      r53g.doi === "" && !r53g.message && calls53 === 4);
    const r53h = await resolveRow53("not a doi or a link", fakeOk53);
    check("53: plain text that is neither DOI nor link falls back to the title search (no fetch)",
      r53h.doi === "" && !r53h.message && calls53 === 4);
  } else {
    check("53: resolveProblemRowDoi is extractable from popup.js", false);
  }
  // Wiring: the re-check stops on a link message without touching
  // the row, and the field names both inputs.
  const recheckSeg53 = popupJs53.slice(popupJs53.indexOf("async function recheckProblemRow("), popupJs53.indexOf("// ---- Batch live state"));
  check("53: recheckProblemRow resolves the pasted text first and returns on a link message without re-checking",
    recheckSeg53.indexOf("await resolveProblemRowDoi(doiText)") !== -1
    && recheckSeg53.indexOf("if (resolved.message) {") !== -1
    && recheckSeg53.indexOf("if (statusEl) statusEl.textContent = resolved.message;") !== -1);
  check("53: the problems field placeholder and label name both inputs",
    popupJs53.indexOf('input.placeholder = "Paste DOI or article link";') !== -1
    && popupJs53.indexOf('input.setAttribute("aria-label", "Paste DOI or article link for this article");') !== -1);
  // resolveDoiFromUrl now distinguishes an unfetched page.
  check("53: resolveDoiFromUrl reports fetchFailed and keeps the DOI/blocked returns",
    popupJs53.indexOf("fetchFailed: false") !== -1
    && popupJs53.indexOf("return { doi: null, blocked: false, fetchFailed: true };") !== -1
    && popupJs53.indexOf("return { doi: null, blocked: false, fetchFailed: fetchFailed && !fetchedOk };") !== -1);
  // No dashes in the new strings (checked on the new helper and
  // the new literals only; older recheck strings keep theirs).
  const newStrings53 = "Paste DOI or article link|That publisher blocked the page read.|Could not fetch that page. Check the link and try again.|No DOI found on that page.";
  const helperSlice53 = popupJs53.slice(popupJs53.indexOf("async function resolveProblemRowDoi"), popupJs53.indexOf("async function recheckProblemRow"));
  check("53: no em or en dashes in the new strings",
    newStrings53.indexOf("—") === -1 && newStrings53.indexOf("–") === -1
    && helperSlice53.indexOf("—") === -1 && helperSlice53.indexOf("–") === -1);

  console.log("== 54. Bug sweep fixes: SJR-poor recovery, cached-year re-check, network rows, truncated SJR guard, stale HEC, overlapping lookups, stale restore, stopped phase (3 Dec 2026) ==");
  // The 3 Dec 2026 read-only sweep found 8 issues (wrong data
  // first, cosmetic last). Each sub-section below proves one
  // fix; DOM-bound behaviour is asserted on the source text,
  // the established pattern for handlers the Node harness
  // cannot click.
  const DATA54 = require("../jcr.js");
  const FREE54 = require("../freedata.js");
  const SHARED54 = require("../shared.js");
  const popupJs54 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  const bgJs54 = fs.readFileSync(path.join(DIR, "..", "background.js"), "utf8");
  function extractFn54(src, marker) {
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }

  // --- Finding 2: a cached terminal SJR-year outcome is
  // re-checked against the store, so a late-stored year file
  // is picked up by later rows in the same run.
  const rankSjr54 = { source: "SJR", quartile: "Q2", jif: null };
  const rankNone54 = { source: "none", quartile: "", jif: null };
  let getRankCalls54 = 0;
  const fakeGetRank54 = async () => { getRankCalls54++; return rankSjr54; };
  const neverEnsure54 = async () => { throw new Error("ensureYear must not be called for a cached terminal outcome"); };
  {
    const outcomes = new Map([[2021, { state: "blocked", year: 2021 }]]);
    getRankCalls54 = 0;
    const r = await DATA54.resolveBatchSjrRank(fakeGetRank54, neverEnsure54, outcomes, ["12345678"], 2021, rankNone54, async () => true);
    check("54.2: cached blocked year covered now is re-read, rank recovered",
      r.rank === rankSjr54 && r.sjrState === "fetched" && getRankCalls54 === 1 && outcomes.get(2021).state === "fetched");
  }
  {
    const outcomes = new Map([[2021, { state: "blocked", year: 2021 }]]);
    getRankCalls54 = 0;
    const r = await DATA54.resolveBatchSjrRank(fakeGetRank54, neverEnsure54, outcomes, ["12345678"], 2021, rankNone54, async () => false);
    check("54.2: cached blocked year still uncovered keeps the failure, no re-read",
      r.rank === rankNone54 && r.sjrState === "blocked" && getRankCalls54 === 0);
  }
  for (const state54 of ["failed", "challenge"]) {
    const outcomes = new Map([[2021, { state: state54, year: 2021 }]]);
    getRankCalls54 = 0;
    const r = await DATA54.resolveBatchSjrRank(fakeGetRank54, neverEnsure54, outcomes, ["12345678"], 2021, rankNone54, async () => true);
    check("54.2: cached " + state54 + " year covered now is re-read",
      r.rank === rankSjr54 && getRankCalls54 === 1);
  }
  {
    const outcomes = new Map([[2026, { state: "not-released", year: 2026 }]]);
    getRankCalls54 = 0;
    const r = await DATA54.resolveBatchSjrRank(fakeGetRank54, neverEnsure54, outcomes, ["12345678"], 2026, rankNone54, async () => true);
    check("54.2: not-released is definitive and is never re-checked",
      r.rank === rankNone54 && r.sjrState === "not-released" && getRankCalls54 === 0);
  }
  {
    const outcomes = new Map([[2021, { state: "blocked", year: 2021 }]]);
    getRankCalls54 = 0;
    const r = await DATA54.resolveBatchSjrRank(fakeGetRank54, neverEnsure54, outcomes, ["12345678"], 2021, rankNone54);
    check("54.2: without isCovered a cached failure stands (backwards compatible)",
      r.rank === rankNone54 && r.sjrState === "blocked" && getRankCalls54 === 0);
  }
  check("54.2: runBatch and recheckProblemRow pass sjrYearCoveredNow to resolveBatchSjrRank",
    popupJs54.indexOf("DATA.resolveBatchSjrRank(safeGetRank, ensureSjrYear, sjrYearOutcomes, issns, year, rank, sjrYearCoveredNow)") !== -1
    && popupJs54.indexOf("DATA.resolveBatchSjrRank(safeGetRank, ensureSjrYear, new Map(), issns, artYear, rank, sjrYearCoveredNow)") !== -1
    && popupJs54.indexOf("async function sjrYearCoveredNow(year)") !== -1);

  // --- Finding 4: a truncated SJR file is never stored as a
  // complete year. The single-return tab fetch can silently
  // cut an ~11 MB export at the 4 MB executeScript cap.
  const completeText54 = "Rank;Sourceid;Title;Type;Issn;Publisher;SJR;SJR Best Quartile;H index;Total Docs. (2025);\n1;1;Nature;Journal;0028-0836;X;10,5;Q1;100;100;\n";
  check("54.4: complete text (trailing newline, 51835 rows) passes",
    FREE54.sjrTextIsComplete(completeText54, 51835) === true);
  check("54.4: text without a trailing newline fails",
    FREE54.sjrTextIsComplete(completeText54.slice(0, -1), 51835) === false);
  check("54.4: a 4 MB cut (~19300 rows) fails the row floor",
    FREE54.sjrTextIsComplete(completeText54, 19300) === false);
  check("54.4: 20000 rows is the floor",
    FREE54.sjrTextIsComplete(completeText54, 20000) === true && FREE54.sjrTextIsComplete(completeText54, 19999) === false);
  check("54.4: empty text fails", FREE54.sjrTextIsComplete("", 51835) === false);
  check("54.4: importSjrText refuses an incomplete file and reports it",
    bgJs54.indexOf("if (!FREE.sjrTextIsComplete(text, parsed.rows.length)) {") !== -1
    && bgJs54.indexOf("incomplete: true") !== -1
    && bgJs54.indexOf("SJR file looks incomplete, so it was not stored. Download the file from the SJR page and import it manually.") !== -1);
  check("54.4: the direct-fetch and tab-fetch callers name an incomplete file in the failure detail",
    bgJs54.indexOf('done.incomplete ? "SJR file looked incomplete, so it was not stored"') !== -1
    && bgJs54.indexOf('"SJR file looks incomplete (truncated download), not stored"') !== -1);

  // --- Finding 3: title search tells a network failure apart
  // from a no-match. The 0.40 overlap guard is untouched.
  const wanted54 = "Assessment of two carrier materials for phosphate solubilizing biofertilizers";
  const legs54 = { crossref: { throw: false, items: [] }, openAlex: { throw: false, results: [] } };
  global.fetchJson = async (url) => {
    if (String(url).includes("api.crossref.org")) {
      if (legs54.crossref.throw) throw new Error("network down");
      return { message: { items: legs54.crossref.items || [] } };
    }
    if (String(url).includes("api.openalex.org")) {
      if (legs54.openAlex.throw) throw new Error("network down");
      return { results: legs54.openAlex.results || [] };
    }
    throw new Error("unexpected url " + url);
  };
  global.titleOverlap = SHARED54.titleOverlap;
  global.normaliseCrossref = (item) => ({ title: item.title && item.title[0], issns: [], year: "2021", doi: item.DOI });
  global.normaliseOpenAlex = (item) => ({ title: item.display_name || item.title, issns: [], year: "2021", doi: item.doi || "" });
  global.MAILTO = "test@example.com";
  global.articleCache = null;
  global.fetchArticleByDoi = async () => ({ notFound: true, reason: "no-record" });
  const fetchByTitle54 = eval("(" + extractFn54(popupJs54, "async function fetchArticleByTitle(title, journal, year) {") + ")");
  if (fetchByTitle54) {
    legs54.crossref = { throw: true, items: [] };
    legs54.openAlex = { throw: true, results: [] };
    const n54a = await fetchByTitle54(wanted54, "Microbiological Research", 2017);
    check("54.3: both legs threw reports network, not no-title-match",
      n54a.notFound === true && n54a.reason === "network");
    legs54.crossref = { throw: true, items: [] };
    legs54.openAlex = { throw: false, results: [] };
    const n54b = await fetchByTitle54(wanted54, "Microbiological Research", 2017);
    check("54.3: one leg threw and the other returned nothing reports network",
      n54b.notFound === true && n54b.reason === "network");
    legs54.crossref = { throw: false, items: [{ title: ["Some unrelated title"], DOI: "10.1/x" }] };
    legs54.openAlex = { throw: true, results: [] };
    const n54c = await fetchByTitle54(wanted54, "Microbiological Research", 2017);
    check("54.3: a leg that answered with candidates is a genuine no-match even when the other threw",
      n54c.notFound === true && n54c.reason === "no-title-match" && n54c.bestOverlap === 0);
    legs54.crossref = { throw: false, items: [] };
    legs54.openAlex = { throw: false, results: [] };
    const n54d = await fetchByTitle54(wanted54, "Microbiological Research", 2017);
    check("54.3: both legs answered with nothing reports no-title-match",
      n54d.notFound === true && n54d.reason === "no-title-match");
    legs54.crossref = { throw: false, items: [{ title: [wanted54], DOI: "10.1/match" }] };
    legs54.openAlex = { throw: false, results: [] };
    const n54e = await fetchByTitle54(wanted54, "Microbiological Research", 2017);
    check("54.3: an exact title match still resolves (0.40 guard intact)",
      n54e.data && n54e.data.title === wanted54);
  } else {
    check("54.3: fetchArticleByTitle is extractable from popup.js", false);
  }
  check("54.3: the batch loop and the problems re-check map a network title search to kind network",
    popupJs54.indexOf('kind: "network", detail: "title search could not complete (network error), retried at batch end"') !== -1
    && popupJs54.indexOf('kind: "network", detail: "title search could not complete (network error)"') !== -1);
  check("54.3: the finished branch retries network rows once and names the retry in the summary",
    popupJs54.indexOf("Retrying ${networkRows.length} network row") !== -1
    && popupJs54.indexOf("if (networkFixed) batchSummary +=") !== -1);

  // --- Finding 1: SJR-poor rows are revisited once the years
  // have landed, at batch end and on stop.
  global.DATA = DATA54;
  const meta54 = { sjrFiles: [{ year: 2021, fileName: "SJR 2021 (auto-fetch)", importedAt: new Date().toISOString(), rows: 45000 }] };
  global.getStore = () => ({ getMeta: async () => meta54 });
  let safeRankCalls54 = 0;
  global.safeGetRank = async () => { safeRankCalls54++; return { source: "SJR", quartile: "Q2", jif: null, sjr: 2.5 }; };
  const recover54 = eval("(" + extractFn54(popupJs54, "async function recoverMissingSjrRanks() {") + ")");
  if (recover54) {
    global.batchResults = [
      { status: "found", title: "A", journal: "J1", year: "2021", issn: "1234-5678", issns: ["12345678"], doi: "10.1/a", rank: { source: "none", quartile: "", jif: null, wosCategory: "" }, note: "Found by DOI. Not ranked (not in WoS or Scopus)", sjrState: "blocked" },
      { status: "found", title: "B", journal: "J2", year: "2026", issn: "2345-6789", issns: ["23456789"], doi: "10.1/b", rank: { source: "none", quartile: "", jif: null, wosCategory: "" }, note: "Found by DOI", sjrState: "not-released" },
      { status: "found", title: "C", journal: "J3", year: "2021", issn: "3456-7890", issns: ["34567890"], doi: "10.1/c", rank: { source: "SJR", quartile: "Q1", jif: null, wosCategory: "" }, note: "Found by DOI", sjrState: "ready" },
      { status: "not-found", title: "D", journal: "J4", year: "2021", issn: "", issns: [], doi: "", rank: { source: "none", quartile: "", jif: null, wosCategory: "" }, note: "Not found — no title match", notFoundKind: "no-title-match", sjrState: "" },
      { status: "found", title: "E", journal: "J5", year: "2021", issn: "", issns: [], doi: "10.1/e", rank: { source: "none", quartile: "", jif: null, wosCategory: "" }, note: "Found by DOI", sjrState: "" },
      { status: "duplicate", title: "A", journal: "J1", year: "2021", issn: "1234-5678", issns: ["12345678"], doi: "10.1/a", rank: { source: "none", quartile: "", jif: null, wosCategory: "" }, note: "Found by DOI", sjrState: "blocked" },
    ];
    safeRankCalls54 = 0;
    const recovered54 = await recover54();
    check("54.1: SJR-poor found and duplicate rows are recovered once the year lands",
      recovered54 === 2 && global.batchResults[0].rank.source === "SJR" && global.batchResults[0].rank.quartile === "Q2"
      && global.batchResults[0].sjrState === "ready" && global.batchResults[5].rank.source === "SJR");
    check("54.1: the recovered row drops its Not ranked note",
      global.batchResults[0].note === "Found by DOI");
    check("54.1: uncovered year, already-ranked, not-found and ISSN-less rows are untouched",
      global.batchResults[1].rank.source === "none" && global.batchResults[2].rank.quartile === "Q1"
      && global.batchResults[3].rank.source === "none" && global.batchResults[4].rank.source === "none"
      && safeRankCalls54 === 2);
  } else {
    check("54.1: recoverMissingSjrRanks is extractable from popup.js", false);
  }
  check("54.1: runBatch recovers SJR-poor rows at batch end and on stop, and names the recovery",
    popupJs54.indexOf("const sjrRecovered = await recoverMissingSjrRanks();") !== -1
    && popupJs54.indexOf("if (sjrRecovered) batchSummary +=") !== -1
    && popupJs54.indexOf("if (sjrRecovered) saveBatchState(rows, batchResults, batchResults.length, batchElapsedMs());") !== -1);

  // --- Finding 5: updateHecCategory has the same lastShown
  // guard updateWosCategory has, on the initial write and on
  // the late answer.
  const hecSeg54 = popupJs54.slice(popupJs54.indexOf("async function updateHecCategory(data, rank) {"), popupJs54.indexOf("function sendBackgroundMessage(message, timeoutMs)"));
  const hecGuards54 = (hecSeg54.match(/if \(lastShown && lastShown\.data !== data\) return;/g) || []).length;
  check("54.5: updateHecCategory guards the initial write and the late answer with the lastShown check",
    hecGuards54 === 2
    && hecSeg54.indexOf("if (lastShown && lastShown.data !== data) return;") < hecSeg54.indexOf('dd.textContent = "Checking HEC fallback…"'));

  // --- Finding 6: overlapping single lookups via Enter cannot
  // render the older article over the newer one.
  const gates54 = (popupJs54.match(/if \(lookupInFlight\) return;/g) || []).length;
  check("54.6: a lookup-in-flight flag is declared and gates all three single-lookup handlers",
    popupJs54.indexOf("let lookupInFlight = false;") !== -1 && gates54 === 3);
  const lookupClickSeg54 = popupJs54.slice(popupJs54.indexOf("async function onLookupClick() {"), popupJs54.indexOf("async function onLookupManualClick()"));
  check("54.6: the DOI path awaits the lookup so the flag covers the whole lookup",
    lookupClickSeg54.indexOf("await lookup(doi);") !== -1);
  check("54.6: setLoading disables Check this page too, and the flag is cleared on every exit",
    popupJs54.indexOf("if (checkPageBtn) checkPageBtn.disabled = loading;") !== -1
    && (popupJs54.match(/lookupInFlight = false;/g) || []).length === 4);

  // --- Finding 7: Clear removes the last-lookup snapshot and
  // the on-screen card. The restore itself already re-reads
  // the rank via safeGetRank and never trusts the snapshot's
  // rank; the missing half was Clear leaving the snapshot and
  // the card in place.
  const clearSeg54 = popupJs54.slice(popupJs54.indexOf('clearDataBtn.addEventListener("click"'), popupJs54.indexOf("// ---------- Batch progress"));
  check("54.7: Clear removes the stored last-lookup snapshot and puts the card away",
    clearSeg54.indexOf('chrome.storage.local.remove("lastLookup")') !== -1
    && clearSeg54.indexOf("lastShown = null;") !== -1
    && clearSeg54.indexOf('resultEl.hidden = true; resultEl.innerHTML = "";') !== -1
    && clearSeg54.indexOf("copyResultBtn.hidden = true;") !== -1);
  const restoreSeg54 = popupJs54.slice(popupJs54.indexOf("// Restore the last lookup"), popupJs54.indexOf("// ---------- File reading"));
  check("54.7: the restore re-renders through showResult (which re-reads the rank) and never reads the snapshot rank",
    restoreSeg54.indexOf('showResult(last.data, last.sourceName || "Crossref", { autoFetchSjr: false })') !== -1
    && restoreSeg54.indexOf("last.rank") === -1);
  const store54 = new DATA54.MemoryStore();
  const sjrText54 = fs.readFileSync(path.join(DIR, "synthetic-sjr.csv"), "utf8");
  const sjrParsed54 = DATA54.parseSjrText(sjrText54, { fileName: "synthetic-sjr.csv" });
  await store54.putSjr(sjrParsed54.rows, { fileName: "sjr", rows: sjrParsed54.rows.length });
  const beforeClear54 = await store54.getRank(["2571581X"], 2021);
  await store54.clear();
  const afterClear54 = await store54.getRank(["2571581X"], 2021);
  check("54.7: a cleared store reads as no rank, so a re-read after Clear cannot show the old quartile",
    beforeClear54 && beforeClear54.source === "SJR" && beforeClear54.quartile === "Q2"
    && (afterClear54 === null || afterClear54.source === "none"));

  // --- Finding 8: a manual WoS re-check on a stopped batch
  // keeps the phase stopped and the stopped line.
  const mjlSeg54 = popupJs54.slice(popupJs54.indexOf('batchMjlBtn.addEventListener("click"'), popupJs54.indexOf("// ---------- Update notifier"));
  check("54.8: the manual WoS re-check keeps a stopped batch stopped and rebuilds its line with fresh counts",
    mjlSeg54.indexOf('setBatchPhase(batchStoppedLinePrefix ? "stopped" : "done")') !== -1
    && mjlSeg54.indexOf('batchStatusEl.textContent = batchStoppedLinePrefix + DATA.wosPassText(wos) + batchStoppedLineRecovery + " Resume to continue from where it stopped.";') !== -1);
  check("54.8: the stopped branch stores the line pieces and the finished branch clears them",
    popupJs54.indexOf("batchStoppedLinePrefix = `Batch stopped at") !== -1
    && popupJs54.indexOf("batchStoppedLineRecovery = sjrRecovered ?") !== -1
    && popupJs54.indexOf("batchStoppedLinePrefix = \"\";") !== -1);

  // No dashes in the new strings (user-facing strings from
  // this round, plus the recovery helper slice; older strings
  // elsewhere keep theirs).
  const newStrings54 = "Retrying 2 network rows|network rows found on retry|SJR ranks recovered once the data landed|title search could not complete (network error)|Network error: the title search could not complete, so this is not proof the article does not exist. Check your connection and try again.|SJR file looks incomplete, so it was not stored. Download the file from the SJR page and import it manually.|SJR file looked incomplete, so it was not stored|SJR file looks incomplete (truncated download), not stored";
  const recoverSlice54 = popupJs54.slice(popupJs54.indexOf("async function recoverMissingSjrRanks() {"), popupJs54.indexOf("async function runBatch(rows, opts) {"));
  check("54: no em or en dashes in the new strings",
    newStrings54.indexOf("—") === -1 && newStrings54.indexOf("–") === -1
    && recoverSlice54.indexOf("—") === -1 && recoverSlice54.indexOf("–") === -1);

  console.log("== 55. Manual fix for DOI-less problem rows: rank by journal and year (3 Dec 2026) ==");
  // DOI-less rows can never be fixed by Paste DOI, but the row
  // already carries journal + year, and the quartile only needs
  // those. The fix matches the journal name exactly (after
  // normalisation) against the stored data to get the ISSNs,
  // then runs the same rank lookup and WoS pass as a DOI-fixed
  // row. A near match is never used.
  const DATA55 = require("../jcr.js");
  const popupJs55 = fs.readFileSync(path.join(DIR, "..", "popup.js"), "utf8");
  function extractFn55(src, marker) {
    const start = src.indexOf(marker);
    if (start === -1) return null;
    let i = src.indexOf("{", start);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") { depth--; if (depth === 0) return src.slice(start, j + 1); }
    }
    return null;
  }

  // --- Pure matcher ---
  check("55: normaliseJournalTitle folds case, punctuation, ampersand and whitespace",
    DATA55.normaliseJournalTitle("Journal of Animal & Plant Sciences.") === "journal of animal and plant sciences"
    && DATA55.normaliseJournalTitle("  Frontiers   in Sustainable Food Systems ") === "frontiers in sustainable food systems"
    && DATA55.normaliseJournalTitle("") === "");
  const phytoRows55 = [{ journal: "Phytotherapy Research", issn: "0951418X" }];
  check("55: Phytopharmacology Research Journal does not match Phytotherapy Research",
    DATA55.matchJournalTitles(phytoRows55, "Phytopharmacology Research Journal").status === "none");
  const rjbtRows55 = [{ journal: "Research Journal of Biotechnology", issn: "09736263" }];
  check("55: Journal of Biotech Research does not match Research Journal of Biotechnology",
    DATA55.matchJournalTitles(rjbtRows55, "Journal of Biotech Research").status === "none");
  const japsRows55 = [
    { journal: "Journal of Animal and Plant Sciences", issn: "10187081" },
    { journal: "Journal of Animal and Plant Sciences", issn: "23098694" },
  ];
  const japsMatch55 = DATA55.matchJournalTitles(japsRows55, "journal of animal & plant sciences");
  check("55: one journal with print and online ISSNs returns both ISSNs",
    japsMatch55.status === "one" && eq(japsMatch55.issns, ["10187081", "23098694"]));
  const manyRows55 = [
    { journal: "Journal of Test Research", issn: "11111111" },
    { journal: "Journal of Test-Research", issn: "22222222" },
  ];
  check("55: same normalised title with different loose titles is many",
    DATA55.matchJournalTitles(manyRows55, "Journal of Test Research").status === "many");
  check("55: no rows is none, and a row without an ISSN cannot match",
    DATA55.matchJournalTitles([], "Nature").status === "none"
    && DATA55.matchJournalTitles([{ journal: "Nature", issn: "" }], "Nature").status === "none");

  // --- Store-level title matching (MemoryStore) ---
  const store55 = new DATA55.MemoryStore();
  const sjrText55 = fs.readFileSync(path.join(DIR, "synthetic-sjr.csv"), "utf8");
  const sjrParsed55 = DATA55.parseSjrText(sjrText55, { fileName: "synthetic-sjr.csv" });
  await store55.putSjr(sjrParsed55.rows, { fileName: "sjr", rows: sjrParsed55.rows.length });
  await store55.putSjr([
    { issn: "10187081", journal: "Journal of Animal and Plant Sciences", year: 2013, quartile: "Q3", sjr: 0.273, categories: "Animal Science and Zoology (Q3)", sourceFile: "synthetic" },
    { issn: "23098694", journal: "Journal of Animal and Plant Sciences", year: 2013, quartile: "Q3", sjr: 0.273, categories: "Animal Science and Zoology (Q3)", sourceFile: "synthetic" },
    { issn: "19443285", journal: "Journal of Biotech Research", year: 2021, quartile: "Q4", sjr: 0.155, categories: "Biotechnology (Q4)", sourceFile: "synthetic" },
    { issn: "0951418X", journal: "Phytotherapy Research", year: 2025, quartile: "Q1", sjr: 1.642, categories: "Pharmacology (Q1)", sourceFile: "synthetic" },
    { issn: "11111111", journal: "Journal of Test Research", year: 2021, quartile: "Q4", sjr: 0.1, categories: "", sourceFile: "synthetic" },
    { issn: "22222222", journal: "Journal of Test-Research", year: 2021, quartile: "Q3", sjr: 0.2, categories: "", sourceFile: "synthetic" },
  ], { fileName: "sjr-extra", rows: 6 });
  const jcrText55 = fs.readFileSync(path.join(DIR, "synthetic-jcr-category.csv"), "utf8");
  const jcrParsed55 = DATA55.parseJcrText(jcrText55, { editionYear: 2021, fileName: "synthetic-jcr-category.csv" });
  await store55.putJcr(jcrParsed55.rows, { fileName: "jcr", editionYear: 2021, rows: jcrParsed55.rows.length });
  await store55.putSjr([
    { issn: "09445013", journal: "Microbiological Research", year: 2021, quartile: "Q3", sjr: 1.1, categories: "Microbiology (Q3)", sourceFile: "synthetic" },
  ], { fileName: "sjr-micres", rows: 1 });
  await store55.putHec([
    { issn: "2710222X", journal: "NUST Journal of Natural Sciences", hecCategory: "Y", hecSource: "DOAJ", sourceFile: "DOAJ (automatic)" },
    { issn: "20724659", journal: "NUST Journal of Natural Sciences", hecCategory: "Y", hecSource: "DOAJ", sourceFile: "DOAJ (automatic)" },
  ], { fileName: "DOAJ (automatic)", rows: 2 });
  await store55.putMjl([
    { issn: "12345678", journal: "Journal of Unranked Studies", year: null, quartile: "", jif: null, wosIndex: "", wosCategory: "", category: "", sourceFile: "synthetic", notIndexed: true },
  ], { fileName: "mjl-notindexed", rows: 1 });
  const fsfs55 = await store55.findJournalByTitle(2021, "Frontiers in Sustainable Food Systems");
  check("55: SJR title match returns the one journal and its ISSN",
    fsfs55.status === "one" && eq(fsfs55.issns, ["2571581X"]));
  const nature55 = await store55.findJournalByTitle(2015, "Nature");
  const natureRank55 = await store55.getRank(nature55.issns, 2015);
  check("55: the matched ISSNs rank SJR Q1 for the row year",
    nature55.status === "one" && eq(nature55.issns, ["00280836"])
    && natureRank55 && natureRank55.source === "SJR" && natureRank55.quartile === "Q1");
  check("55: the year filter holds, same journal another year is none",
    (await store55.findJournalByTitle(2022, "Frontiers in Sustainable Food Systems")).status === "none");
  const japsStore55 = await store55.findJournalByTitle(2013, "Journal of Animal and Plant Sciences");
  check("55: JAPS 2013 matches with both ISSNs",
    japsStore55.status === "one" && eq(japsStore55.issns, ["10187081", "23098694"]));
  const japsRank55 = await store55.getRank(japsStore55.issns, 2013);
  check("55: JAPS 2013 ranks SJR Q3",
    japsRank55 && japsRank55.source === "SJR" && japsRank55.quartile === "Q3");
  const micres55 = await store55.findJournalByTitle(2021, "Microbiological Research");
  const micresRank55 = await store55.getRank(micres55.issns, 2021);
  check("55: fallback order unchanged, JCR beats SJR for the same ISSN and year",
    micres55.status === "one" && micresRank55 && micresRank55.source === "JCR" && micresRank55.quartile === "Q2");
  const nust55 = await store55.findJournalByTitle(2023, "NUST Journal of Natural Sciences");
  check("55: NUST matches through the HEC store with both ISSNs",
    nust55.status === "one" && eq(nust55.issns, ["2710222X", "20724659"]));
  const nustRank55 = await store55.getRank(nust55.issns, 2023);
  check("55: NUST 2023 reads HEC Y, no quartile, no WoS category",
    nustRank55 && nustRank55.source === "none" && nustRank55.hecCategory === "Y" && !nustRank55.wosCategory);
  check("55: Phytopharmacology does not match Phytotherapy Research in the store",
    (await store55.findJournalByTitle(2025, "Phytopharmacology Research Journal")).status === "none");
  const jbr55 = await store55.findJournalByTitle(2021, "Journal of Biotech Research");
  check("55: Journal of Biotech Research matches, Research Journal of Biotechnology does not",
    jbr55.status === "one" && eq(jbr55.issns, ["19443285"])
    && (await store55.findJournalByTitle(2021, "Research Journal of Biotechnology")).status === "none");
  check("55: two loose titles for one normalised title is many in the store",
    (await store55.findJournalByTitle(2021, "Journal of Test Research")).status === "many");

  // --- Functional manual fix (extracted rankProblemRowByJournal,
  // real batchRowToResult and real fetchBatchWoSCategories; the
  // MJL/HEC legs answer no-background in Node, so the pass
  // degrades to the store answer plus the honest note).
  global.DATA = DATA55;
  global.getStore = () => store55;
  global.safeGetRank = async (issns, year) => store55.getRank(issns, year);
  global.ensureSjrYear = async () => ({ state: "ready", year: 2013 });
  global.sjrYearCoveredNow = async () => true;
  global.batchRowToResult = eval("(" + extractFn55(popupJs55, "function batchRowToResult(row, found, rank, note, sjrState) {") + ")");
  global.sendBackgroundMessage = eval("(" + extractFn55(popupJs55, "function sendBackgroundMessage(message, timeoutMs) {") + ")");
  global.sleep = eval("(" + extractFn55(popupJs55, "function sleep(ms) {") + ")");
  global.fetchMjlCategory = eval("(" + extractFn55(popupJs55, "async function fetchMjlCategory(issns, journal) {") + ")");
  global.fetchHecCategory = eval("(" + extractFn55(popupJs55, "async function fetchHecCategory(issns, journal) {") + ")");
  global.fetchBatchWoSCategories = eval("(" + extractFn55(popupJs55, "async function fetchBatchWoSCategories(onProgress, opts) {") + ")");
  let refreshCalls55 = 0;
  let renderCalls55 = 0;
  global.refreshImportStatus = () => { refreshCalls55++; };
  global.renderBatchProblems = () => { renderCalls55++; };
  const rankByJournal55 = eval("(" + extractFn55(popupJs55, "async function rankProblemRowByJournal(index, statusEl) {") + ")");
  if (rankByJournal55 && global.batchRowToResult && global.fetchBatchWoSCategories) {
    // JAPS 2013: matched in SJR, ranks Q3, leaves the list.
    global.batchFileRows = [{ title: "Determining critical weed competition periods for black seed", journal: "Journal of Animal and Plant Sciences", year: 2013, doi: "", issn: "" }];
    global.batchResults = [{ status: "not-found", title: "Determining critical weed competition periods for black seed", journal: "Journal of Animal and Plant Sciences", year: "2013", issn: "", issns: [], doi: "", rank: { source: "none", quartile: "", jif: null, wosCategory: "" }, note: "Not found — no title match", notFoundKind: "no-title-match", wosChecked: false, sjrState: "" }];
    const statusA55 = { textContent: "" };
    refreshCalls55 = 0; renderCalls55 = 0;
    await rankByJournal55(0, statusA55);
    const fixedA55 = global.batchResults[0];
    check("55: JAPS 2013 manual fix finds SJR Q3 with both ISSNs and the plain note",
      fixedA55.status === "found" && fixedA55.rank.source === "SJR" && fixedA55.rank.quartile === "Q3"
      && fixedA55.issns.indexOf("10187081") !== -1 && fixedA55.issns.indexOf("23098694") !== -1
      && fixedA55.note === "Rank by journal and year" && fixedA55.issn === "1018-7081");
    check("55: the fixed row leaves the problems list and the WoS pass ran",
      DATA55.batchProblemRows(global.batchResults).length === 0 && refreshCalls55 === 1 && renderCalls55 === 1);
    // Journal of Unranked Studies: matched in the MJL store as
    // not-indexed, so no rank anywhere; the honest not-ranked
    // note lands and the row leaves the list.
    global.batchFileRows = [{ title: "An unranked study", journal: "Journal of Unranked Studies", year: 2025, doi: "", issn: "" }];
    global.batchResults = [{ status: "not-found", title: "An unranked study", journal: "Journal of Unranked Studies", year: "2025", issn: "", issns: [], doi: "", rank: { source: "none", quartile: "", jif: null, wosCategory: "" }, note: "Not found — no title match", notFoundKind: "no-title-match", wosChecked: false, sjrState: "" }];
    const statusB55 = { textContent: "" };
    refreshCalls55 = 0; renderCalls55 = 0;
    await rankByJournal55(0, statusB55);
    const fixedB55 = global.batchResults[0];
    check("55: matched-but-unranked journal records not ranked and leaves the list",
      fixedB55.status === "found" && fixedB55.rank.source === "none" && !fixedB55.rank.wosCategory && !fixedB55.rank.hecCategory
      && fixedB55.note === "Rank by journal and year. Not ranked (not in WoS or Scopus)"
      && DATA55.batchProblemRows(global.batchResults).length === 0);
    // No match at all: the row stays, with the plain message,
    // and nothing is re-rendered away.
    global.batchFileRows = [{ title: "Some unknown article", journal: "Journal of Nowhere", year: 2024, doi: "", issn: "" }];
    global.batchResults = [{ status: "not-found", title: "Some unknown article", journal: "Journal of Nowhere", year: "2024", issn: "", issns: [], doi: "", rank: { source: "none", quartile: "", jif: null, wosCategory: "" }, note: "Not found — no title match", notFoundKind: "no-title-match", wosChecked: false, sjrState: "" }];
    const statusC55 = { textContent: "" };
    renderCalls55 = 0;
    await rankByJournal55(0, statusC55);
    check("55: no match stays in the list with the plain message",
      global.batchResults[0].status === "not-found" && statusC55.textContent === "No matching journal in the stored data."
      && DATA55.batchProblemRows(global.batchResults).length === 1 && renderCalls55 === 0);
    // More than one journal: same message, row stays.
    global.batchFileRows = [{ title: "Test article", journal: "Journal of Test Research", year: 2021, doi: "", issn: "" }];
    global.batchResults = [{ status: "not-found", title: "Test article", journal: "Journal of Test Research", year: "2021", issn: "", issns: [], doi: "", rank: { source: "none", quartile: "", jif: null, wosCategory: "" }, note: "Not found — no title match", notFoundKind: "no-title-match", wosChecked: false, sjrState: "" }];
    const statusD55 = { textContent: "" };
    await rankByJournal55(0, statusD55);
    check("55: more than one journal stays in the list with the plain message",
      global.batchResults[0].status === "not-found" && statusD55.textContent === "More than one journal matches that name, check the journal name."
      && DATA55.batchProblemRows(global.batchResults).length === 1);
  } else {
    check("55: rankProblemRowByJournal and its helpers are extractable from popup.js", false);
  }

  // --- Wiring (source text, the established pattern for
  // handlers the Node harness cannot click) ---
  const renderSeg55 = popupJs55.slice(popupJs55.indexOf("function renderBatchProblems(results) {"), popupJs55.indexOf("// Resolve the text pasted into a problem row"));
  check("55: each problem row has a Rank by journal and year button wired to the manual fix",
    renderSeg55.indexOf('manualBtn.textContent = "Rank by journal and year";') !== -1
    && renderSeg55.indexOf("await rankProblemRowByJournal(p.index, status);") !== -1
    && renderSeg55.indexOf("rowEl.appendChild(manualBtn);") !== -1);
  const manualSeg55 = popupJs55.slice(popupJs55.indexOf("async function rankProblemRowByJournal(index, statusEl) {"), popupJs55.indexOf("// ---- Batch live state"));
  check("55: the manual fix matches by title, ranks by ISSN, and runs the same WoS pass as a DOI fix",
    manualSeg55.indexOf("await getStore().findJournalByTitle(yearNum, journal)") !== -1
    && manualSeg55.indexOf("let rank = await safeGetRank(issns, yearNum);") !== -1
    && manualSeg55.indexOf("DATA.resolveBatchSjrRank(safeGetRank, ensureSjrYear, new Map(), issns, yearNum, rank, sjrYearCoveredNow)") !== -1
    && manualSeg55.indexOf("batchRowToResult(row || { title: title, journal: journal, year: year, doi: \"\" }, found, rank, found.resolvedBy, sjrState)") !== -1
    && manualSeg55.indexOf("await fetchBatchWoSCategories();") !== -1
    && manualSeg55.indexOf("renderBatchProblems(batchResults);") !== -1);
  check("55: no match and many both stop with the plain message and no re-render",
    manualSeg55.indexOf('statusEl.textContent = "No matching journal in the stored data.";') !== -1
    && manualSeg55.indexOf('statusEl.textContent = "More than one journal matches that name, check the journal name.";') !== -1);

  // No dashes in the new strings.
  const newStrings55 = "Rank by journal and year|Matching journal…|Checking…|Found. Checking WoS category…|This row has no journal name or year to rank by.|No matching journal in the stored data.|More than one journal matches that name, check the journal name.";
  const manualSlice55 = popupJs55.slice(popupJs55.indexOf("async function rankProblemRowByJournal(index, statusEl) {"), popupJs55.indexOf("// ---- Batch live state"));
  check("55: no em or en dashes in the new strings",
    newStrings55.indexOf("—") === -1 && newStrings55.indexOf("–") === -1
    && manualSlice55.indexOf("—") === -1 && manualSlice55.indexOf("–") === -1);

  console.log("== 56. Lucide icons, navy Choose buttons, settled typography (3 Dec 2026) ==");
  // The user rejected the text-glyph arrow on the Choose
  // buttons and asked for real icons from a dev icon pack.
  // Lucide (ISC) won over Phosphor: a true outline pack, one
  // weight, one grid, currentColor throughout. 25 inline SVGs
  // in the markup, 5 more as data-URI backgrounds on the
  // buttons whose label JS rewrites on every state change.
  // The navy Choose pill is the user-ordered base (3 Dec
  // 2026); the grey A2 pill is gone for good. Typography is
  // one pairing, Anton display plus system-ui body, on a
  // settled size scale.
  check("56: 25 inline Lucide icons in the panel, all currentColor",
    (panelHtml.match(/<svg class="icon"/g) || []).length === 25
    && panelHtml.indexOf('stroke="currentColor"') !== -1);
  check("56: all five Choose labels carry the Lucide upload icon",
    (panelHtml.match(/<label class="file-label"/g) || []).length === 5
    && panelHtml.indexOf('for="batch-file"><svg class="icon"') !== -1
    && panelHtml.indexOf('for="jcr-file"><svg class="icon"') !== -1
    && panelHtml.indexOf('for="sjr-file"><svg class="icon"') !== -1
    && panelHtml.indexOf('for="mjl-file"><svg class="icon"') !== -1
    && panelHtml.indexOf('for="hec-file"><svg class="icon"') !== -1);
  check("56: no text-glyph arrow left; the old file-label ::before rule is gone",
    css.indexOf('"↑"') === -1 && css.indexOf(".file-label::before") === -1);
  check("56: the five JS-rewritten buttons carry Lucide icons as data-URI backgrounds",
    (css.match(/data:image\/svg\+xml/g) || []).length === 5
    && css.indexOf("#lookup::before") !== -1 && css.indexOf("#batch-run::before") !== -1
    && css.indexOf("#batch-stop::before") !== -1 && css.indexOf("#copy-result::before") !== -1
    && css.indexOf("#jcr-import::before") !== -1);
  check("56: exactly two flame gradients in the sheet",
    (css.match(/linear-gradient\(135deg, #FF9500/g) || []).length === 2);
  check("56: typography is one pairing, Anton display plus system-ui body",
    (css.match(/font-family:[^;]+;/g) || []).every((d) => /Anton|system-ui/.test(d)));
  check("56: footer and source pills sit on the 12px small-print floor",
    /\.foot\s*\{[^}]*color:\s*#5b6b7a[^}]*font-size:\s*12px/.test(css)
    && /\.source\s*\{[^}]*font-size:\s*12px/.test(css));
  check("56: file-name chip is a soft dashed pill",
    /\.file-name\s*\{[^}]*border:\s*1px dashed/.test(css));
  check("56: buttons and links have a visible focus ring",
    css.indexOf("button:focus-visible, a:focus-visible") !== -1);
  const iconComment56 = css.slice(css.indexOf("/* Icons, focus and small layout fixes"), css.indexOf("*/", css.indexOf("/* Icons, focus and small layout fixes")) + 2);
  check("56: no em or en dashes in the new icon comment",
    iconComment56.indexOf("—") === -1 && iconComment56.indexOf("–") === -1);

  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  if (failures.length) console.log("Failures:\n - " + failures.join("\n - "));
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(2); });
