// Phase 2: DOI / article-link / manual lookup + year-correct
// ranking (JCR import, SJR labelled fallback, WoS category W/X)
// + batch upload (Excel / CSV) with CSV export.
// Shared lookup page used by the side panel and by a full tab
// (sidepanel.html). Crossref first, OpenAlex fallback for the
// article metadata. Only data returned by an API is displayed;
// nothing is invented. DOI extraction lives in shared.js; ranking
// data logic lives in jcr.js; the .xlsx reader lives in xlsx.js.

const MAILTO = "mubeennasir117@gmail.com";
const DATA = (typeof JournalQuartileData !== "undefined") ? JournalQuartileData : null;
const XLSX = (typeof JournalQuartileXlsx !== "undefined") ? JournalQuartileXlsx : null;
const NET = (typeof JournalQuartileNet !== "undefined") ? JournalQuartileNet : null;
const FREE = (typeof JournalQuartileFreeData !== "undefined") ? JournalQuartileFreeData : null;
// SJR years currently being fetched (one promise per year), so a
// batch with many rows from the same year fetches it once.
const sjrFetchInFlight = new Map();
// Cache of fetched articles (DOI and title lookups), so a repeat
// lookup returns instantly without re-fetching.
const articleCache = NET ? new NET.ArticleCache(200) : null;

// ---------- Element handles ----------
const inputEl = document.getElementById("input");
const lookupBtn = document.getElementById("lookup");
const statusEl = document.getElementById("status");
const resultEl = document.getElementById("result");
const skeletonEl = document.getElementById("result-skeleton");
const resultColumnEl = document.getElementById("result-column");
const singleSectionEl = document.querySelector('section[aria-labelledby="single-heading"]');
const copyResultBtn = document.getElementById("copy-result");
const openTabBtn = document.getElementById("open-tab");
const checkPageBtn = document.getElementById("check-page");
const manualTitleEl = document.getElementById("manual-title");
const manualJournalEl = document.getElementById("manual-journal");
const manualYearEl = document.getElementById("manual-year");
const manualDoiEl = document.getElementById("manual-doi");
const manualIssnEl = document.getElementById("manual-issn");
const lookupManualBtn = document.getElementById("lookup-manual");
const batchFileEl = document.getElementById("batch-file");
const batchFileControlsEl = document.getElementById("batch-file-controls");
const batchFileNameEl = document.getElementById("batch-file-name");
const batchRunBtn = document.getElementById("batch-run");
const batchTestsetBtn = document.getElementById("batch-testset");
const batchStatusEl = document.getElementById("batch-status");
const batchSjrStatusEl = document.getElementById("batch-sjr-status");
const batchProgressEl = document.getElementById("batch-progress");
const batchProgressBarEl = document.getElementById("batch-progress-bar");
const batchPhaseEl = document.getElementById("batch-phase");
const batchCountEl = document.getElementById("batch-count");
const batchResultsEl = document.getElementById("batch-results");
const batchDownloadBtn = document.getElementById("batch-download");
const jcrYearEl = document.getElementById("jcr-year");
const jcrFileEl = document.getElementById("jcr-file");
const jcrFileNameEl = document.getElementById("jcr-file-name");
const jcrImportBtn = document.getElementById("jcr-import");
const jcrStatusEl = document.getElementById("jcr-status");
const sjrFileEl = document.getElementById("sjr-file");
const sjrFileNameEl = document.getElementById("sjr-file-name");
const sjrImportBtn = document.getElementById("sjr-import");
const sjrStatusEl = document.getElementById("sjr-status");
const mjlFileEl = document.getElementById("mjl-file");
const mjlFileNameEl = document.getElementById("mjl-file-name");
const mjlImportBtn = document.getElementById("mjl-import");
const mjlStatusEl = document.getElementById("mjl-status");
const hecFileEl = document.getElementById("hec-file");
const hecFileNameEl = document.getElementById("hec-file-name");
const hecImportBtn = document.getElementById("hec-import");
const hecStatusEl = document.getElementById("hec-status");
const clearDataBtn = document.getElementById("clear-data");
const storageNoteEl = document.getElementById("storage-note");
const autoFetchToggleEl = document.getElementById("auto-fetch");
const freeDataStatusEl = document.getElementById("free-data-status");
const sjrYearEl = document.getElementById("sjr-year");
const sjrFetchBtn = document.getElementById("sjr-fetch");
const sjrOpenPageBtn = document.getElementById("sjr-open-page");
const mjlFetchBtn = document.getElementById("mjl-fetch");
const batchMjlBtn = document.getElementById("batch-mjl");
const batchMjlNoteEl = document.getElementById("batch-mjl-note");
const batchStopBtn = document.getElementById("batch-stop");
const batchNewBtn = document.getElementById("batch-new");
const batchRunHintEl = document.getElementById("batch-run-hint");
const batchProblemsEl = document.getElementById("batch-problems");
const dataToggleBtn = document.getElementById("data-toggle");
const dataBodyEl = document.getElementById("data-body");
const dataSummaryEl = document.getElementById("data-summary");
const jcrPreviewEl = document.getElementById("jcr-preview");
const updateBannerEl = document.getElementById("update-banner");
const updateDismissBtn = document.getElementById("update-dismiss");

// Last article shown, for the "Get WoS category (free)" retry.
let lastShown = null;

// Single-lookup guard (3 Dec 2026): one lookup at a time.
// The Look up buttons are disabled while loading, but Enter
// in the DOI field bypasses a disabled button, so a second
// Enter during a lookup could start a second lookup whose
// older answer then renders over the newer card. The three
// single-lookup handlers return early while this is set.
let lookupInFlight = false;

// Show a short note when imported data cannot persist (IndexedDB
// unavailable, e.g. private mode): lookups still work, but imports
// are kept in memory for this session only.
function showStorageFallbackNote() {
  if (storageNoteEl) {
    storageNoteEl.textContent = "Storage: in-memory only. Imported data will not persist after the panel closes.";
    storageNoteEl.hidden = false;
  }
}

// ---------- Ranking store (IndexedDB, memory fallback) ----------
let store = null;
function getStore() {
  if (store) return store;
  try {
    store = new DATA.IdbStore();
  } catch (err) {
    store = new DATA.MemoryStore();
    showStorageFallbackNote();
  }
  return store;
}
async function safeGetRank(issns, year) {
  try {
    const rank = await getStore().getRank(issns, year);
    return rank;
  } catch (err) {
    // IndexedDB unavailable (e.g. private mode): fall back to a
    // fresh in-memory store — imported data won't persist, but the
    // lookup still works for this session.
    store = new DATA.MemoryStore();
    showStorageFallbackNote();
    try { return await store.getRank(issns, year); } catch (e) { return null; }
  }
}

// ---------- SJR year, set automatically from the article ----------
// A lookup must never need the user to pick the SJR year by hand:
// the year comes from the article's publication year, and the
// extension fetches SJR data for exactly that year when it is not
// already stored. Batch rows fetch each distinct year once.
function sjrLatestYear() {
  if (FREE && FREE.sjrLatestYear) return FREE.sjrLatestYear();
  const d = new Date();
  return d.getMonth() >= 5 ? d.getFullYear() - 1 : d.getFullYear() - 2;
}

// Is the SJR clearance fresh (checked once per page load)?
// When it is, the direct worker fetch is skipped: the Lax
// clearance cookie is not sent on a cross-origin worker fetch,
// so it 403s in ~1s and only delays the tab path that actually
// works. When it is not fresh the direct fetch is still tried
// first — it is the fast path when the site is not challenging.
let sjrClearanceFreshCache = null;
async function isSjrClearanceFresh() {
  if (sjrClearanceFreshCache !== null) return sjrClearanceFreshCache;
  try {
    const res = await sendBackgroundMessage({ type: "sjrClearanceFresh" }, 10000);
    sjrClearanceFreshCache = !!(res && res.fresh);
  } catch (err) { sjrClearanceFreshCache = false; }
  return sjrClearanceFreshCache;
}

// Fetch SJR data for one publication year, unless it is already
// stored (and unexpired) or not released yet. Returns
// { state, year }: "ready" (already stored), "fetched",
// "not-released" (year after the latest SJR release — SJR data
// for year Y appears in June Y+1), "challenge" (the human check
// never cleared), "blocked" (the download was blocked), "failed".
// Concurrent calls for the same year share one fetch.
async function ensureSjrYear(year) {
  const y = parseInt(year, 10);
  if (!y) return { state: "invalid", year: y };
  if (y > sjrLatestYear()) return { state: "not-released", year: y };
  try {
    const meta = await getStore().getMeta();
    if (DATA.sjrFilesCoverYear(meta, y)) return { state: "ready", year: y };
  } catch (err) { /* fall through and try the fetch */ }
  if (sjrFetchInFlight.has(y)) return sjrFetchInFlight.get(y);
  const run = (async () => {
    let res = null;
    if (!(await isSjrClearanceFresh())) {
      res = await sendBackgroundMessage({ type: "fetchSjrExport", year: y }, 90000);
    }
    if (res && res.rows) {
      refreshImportStatus();
      return { state: "fetched", year: y, rows: res.rows };
    }
    if (!res || (res.error === "blocked" || res.error === "not-csv" || res.error === "failed" || res.error === "timeout")) {
      // Tab budget 180s: background tab (load <= 20s + poll
      // <= 10s with clearance on record, 30s without) and, only
      // if the background hit a challenge, a visible tab (load
      // <= 20s + poll <= 60s) + in-tab fetch <= 90s. The worst
      // case can pass 180s, but only when a human check is
      // involved — the worker keeps going and stores the file,
      // and the re-check below recovers it.
      res = await sendBackgroundMessage({ type: "fetchSjrViaTab", year: y }, 180000);
      if (res && res.rows) {
        refreshImportStatus();
        return { state: "fetched", year: y, rows: res.rows };
      }
      // The message may have timed out while the worker kept
      // going and stored the file late: re-check the store
      // before declaring the year blocked. A late store is
      // still a saved year.
      try {
        const meta2 = await getStore().getMeta();
        if (DATA.sjrFilesCoverYear(meta2, y)) {
          refreshImportStatus();
          // The year's own rows, not the store total across all
          // saved years (28 Nov 2026: the late-store line used
          // to report the total, e.g. 538,583 rows, as this
          // year's rows — same fix as the Get free SJR data
          // button's late-store line).
          const file2 = meta2.sjrFiles.find((f) => DATA.sjrFileYear(f) === y);
          return { state: "fetched", year: y, rows: file2 ? file2.rows : 0 };
        }
      } catch (err) { /* fall through to blocked */ }
      if (res && res.error === "challenge") return { state: "challenge", year: y, detail: res.detail || "" };
      return { state: "blocked", year: y, detail: res && res.detail ? res.detail : "" };
    }
    return { state: "failed", year: y };
  })();
  sjrFetchInFlight.set(y, run);
  try { return await run; } finally { sjrFetchInFlight.delete(y); }
}

// Late-store coverage check (3 Dec 2026): does the store
// cover this year right now. Passed to
// DATA.resolveBatchSjrRank as the isCovered callback, so a
// cached terminal SJR-year failure is re-checked against the
// store before later rows trust it. A failure to read the
// store is not coverage, so the cached failure stands.
async function sjrYearCoveredNow(year) {
  try {
    const meta = await getStore().getMeta();
    return DATA.sjrFilesCoverYear(meta, parseInt(year, 10));
  } catch (err) { return false; }
}

// ---------- Mode tabs ----------
// Two modes only: "DOI or article link" (one input that accepts a
// bare DOI, a doi.org link, or a publisher article URL, as in
// Phase 1) and "Enter details manually".
const MODES = ["doi", "manual"];
const modeTabsEl = document.querySelector(".mode-tabs");
function setMode(mode) {
  MODES.forEach((m) => {
    const tab = document.getElementById("mode-" + m);
    const pane = document.getElementById("pane-" + m);
    const active = m === mode;
    if (tab) { tab.classList.toggle("active", active); tab.setAttribute("aria-selected", active ? "true" : "false"); }
    if (pane) pane.hidden = !active;
  });
  // Morphing mode tabs (A10, 2 Dec 2026): the sliding highlight
  // rides on this class, so the highlight glides when the mode
  // changes. The panes fade in on show (CSS pane-in).
  if (modeTabsEl) modeTabsEl.classList.toggle("show-manual", mode === "manual");
}
MODES.forEach((m) => {
  const tab = document.getElementById("mode-" + m);
  if (tab) tab.addEventListener("click", () => setMode(m));
});

// ---------- Pointer-reactive glow on the result card (A8) ----------
// A faint flame radial glow follows the pointer inside the
// result card. Only two CSS custom properties are updated on
// pointermove, so the cost is one small repaint per move, and
// only while the pointer is over the card. The glow fades out
// in 0.4 s when the pointer leaves (CSS transition). Off
// entirely under reduced motion: the CSS hides the layer.
// The listener lives on the card element itself, so it
// survives layoutResultColumn moving the card between the
// single section and the full-tab result column.
if (resultEl) {
  resultEl.addEventListener("pointermove", (ev) => {
    const rect = resultEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((ev.clientX - rect.left) / rect.width) * 100;
    const y = ((ev.clientY - rect.top) / rect.height) * 100;
    resultEl.style.setProperty("--gx", x.toFixed(1) + "%");
    resultEl.style.setProperty("--gy", y.toFixed(1) + "%");
    resultEl.classList.add("glow-on");
  });
  resultEl.addEventListener("pointerleave", () => {
    resultEl.classList.remove("glow-on");
  });
}

// ---------- DOI resolution from a publisher URL (unchanged from v3) ----------
// Returns { doi, blocked, host, status, fetchFailed }. fetchFailed
// (3 Dec 2026) tells a caller the page itself could not be fetched
// at all, as opposed to a page that loaded but carries no DOI:
// a worker fetch error, a timed-out worker reply followed by a
// failed direct fetch, or a 404/500 answer. The single-lookup
// caller ignores the flag; the problems-list re-check uses it.
async function resolveDoiFromUrl(raw) {
  const url = (raw || "").trim();
  if (!/^https?:\/\//i.test(url)) return { doi: null, blocked: false, fetchFailed: false };
  let host = "";
  try { host = new URL(url).hostname; } catch (err) { /* ignore */ }
  let fetchFailed = false;
  let fetchedOk = false;
  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
    try {
      const response = await new Promise((resolve) => {
        let done = false;
        const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, 20000);
        chrome.runtime.sendMessage({ type: "fetchPageDoi", url }, (res) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(res || null);
        });
      });
      if (response && response.doi) return { doi: response.doi, blocked: false, fetchFailed: false };
      if (response && response.blocked) return { doi: null, blocked: true, host, status: response.status, fetchFailed: false };
      if (response && response.error) fetchFailed = true;
      else if (response) fetchedOk = true;
      // A null response is the 20s timeout: neither flag, so the
      // direct fetch below decides.
    } catch (err) { /* fall through */ }
  }
  const slugDoi = doiFromSlug(url);
  if (slugDoi) return { doi: slugDoi, blocked: false, fetchFailed: false };
  try {
    // 10s timeout: a hung publisher fetch must not freeze the panel.
    const controller = (typeof AbortController !== "undefined") ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    let response;
    try {
      response = await fetch(url, { headers: { Accept: "text/html" }, signal: controller ? controller.signal : undefined });
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (response.ok) {
      fetchedOk = true;
      const doi = parseDoiFromHtml(await response.text());
      if (doi) return { doi, blocked: false, fetchFailed: false };
    } else if (response.status === 403 || response.status === 429) {
      return { doi: null, blocked: true, host, status: response.status, fetchFailed: false };
    } else {
      // A 404/500 answer is not a readable article page.
      return { doi: null, blocked: false, fetchFailed: true };
    }
  } catch (err) { fetchFailed = true; }
  return { doi: null, blocked: false, fetchFailed: fetchFailed && !fetchedOk };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function yearFromCrossref(message) {
  const part = message["published-print"] || message["published-online"] || message.created;
  const parts = part && part["date-parts"] && part["date-parts"][0];
  return parts && parts[0] ? String(parts[0]) : "";
}

function issnListFromCrossref(message) {
  const list = message.ISSN || [];
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach((entry) => {
    const value = typeof entry === "string" ? entry : (entry && entry.value) || "";
    DATA.parseIssnList(value).forEach((x) => { if (out.indexOf(x) === -1) out.push(x); });
  });
  return out;
}

function normaliseCrossref(message) {
  const biblio = [];
  if (message.volume) biblio.push(`Vol. ${message.volume}`);
  if (message.issue) biblio.push(`Issue ${message.issue}`);
  if (message.page) biblio.push(`pp. ${message.page}`);
  if (message["article-number"]) biblio.push(`Art. ${message["article-number"]}`);
  // Which date the year came from: an article published online
  // in Dec 2023 but in a 2024 issue has two years, and the
  // quartile year must be the print one. When only an online
  // date exists the year is the online year, and the result
  // says so ("online first") instead of silently using it.
  const hasPrint = !!(message["published-print"] && message["published-print"]["date-parts"]);
  const yearSource = hasPrint ? "print"
    : (message["published-online"] ? "online" : (message.created ? "created" : ""));
  return {
    title: (message.title && message.title[0]) || "",
    journal: (message["container-title"] && message["container-title"][0]) || "",
    issns: issnListFromCrossref(message),
    issn: issnListFromCrossref(message).map((x) => DATA.formatIssn(x)).join(", "),
    year: yearFromCrossref(message),
    yearSource: yearSource,
    publisher: message.publisher || "",
    biblio: biblio.join(", "),
    doi: message.DOI || "",
    url: message.URL || "",
  };
}

function normaliseOpenAlex(work) {
  const source = (work.primary_location && work.primary_location.source) || {};
  const biblio = work.biblio || {};
  const pages = [];
  if (biblio.volume) pages.push(`Vol. ${biblio.volume}`);
  if (biblio.issue) pages.push(`Issue ${biblio.issue}`);
  if (biblio.first_page) {
    pages.push(biblio.last_page && biblio.last_page !== biblio.first_page
      ? `pp. ${biblio.first_page}–${biblio.last_page}`
      : `p. ${biblio.first_page}`);
  }
  const issns = [];
  if (source.issn_l) DATA.parseIssnList(source.issn_l).forEach((x) => issns.push(x));
  (source.issn || []).forEach((issn) => {
    DATA.parseIssnList(issn).forEach((x) => { if (issns.indexOf(x) === -1) issns.push(x); });
  });
  const doi = (work.doi || "").replace(/^https?:\/\/doi\.org\//i, "");
  return {
    title: work.display_name || work.title || "",
    journal: source.display_name || "",
    issns: issns,
    issn: issns.map((x) => DATA.formatIssn(x)).join(", "),
    year: work.publication_year ? String(work.publication_year) : "",
    publisher: source.host_organization_name || "",
    biblio: pages.join(", "),
    doi,
    url: work.doi || "",
  };
}

// ---------- Ranking rows for a single result ----------
// Every number carries its source and year. A missing JCR value is
// stated as missing — never another year's rank.
// sjrNote (from ensureSjrYear): "not-released" or "blocked" —
// the SJR row then says why, instead of the generic no-data line.
// sjrDetail is the worker's short failure reason (wrong-year,
// bot check, timeout, ...): shown in brackets after the blocked
// line, so a failed auto-fetch names its cause.
// Result badges: the quartile and the WoS letter read at first
// look, like the LinkedIn mockup. Only the letter is badged;
// the SJR score, the fallback label and the indexing explanation
// stay as plain text next to it. An empty value gets no badge.
function quartileBadge(q, lg) {
  const v = String(q || "").trim();
  if (!v) return "";
  return `<span class="rank-badge flame${lg ? " lg" : ""}">${escapeHtml("Q" + v.replace(/^Q/, ""))}</span>`;
}
function wosBadge(cat, lg) {
  const v = String(cat || "").trim();
  if (!v) return "";
  return `<span class="rank-badge wos${lg ? " lg" : ""}">${escapeHtml(v)}</span>`;
}

// ---------- Answer-first result card (29 Nov 2026) ----------
// The verdict strip sits at the top of the card: quartile badge,
// WoS badge and publication year, in that order, at 1.5 times
// the row badge size. The title moves below it; the rows the
// strip already answers (quartile rows, WoS category) stay out
// of the grid, so the verdict is said once, at the top. The
// SJR score rides the strip as plain text after the Q badge —
// it has no row any more, and the number still matters. The
// "fallback, NOT JCR" label lives on the ranking pill above
// the strip, so an SJR badge is never mistaken for JCR.
// A no-data result keeps the same strip shape: plain "No JCR
// data" where the badge would be, and "Checking WoS…" in the
// WoS slot until the live check answers.
function verdictStripHtml(data, rank) {
  const year = data && data.year ? String(data.year) : "";
  let qSlot;
  if (rank && rank.quartile) {
    qSlot = quartileBadge(rank.quartile, true);
    if (rank.source === "SJR" && rank.sjr !== null && rank.sjr !== undefined) {
      qSlot += ` <span class="verdict-score">(SJR ${escapeHtml(String(rank.sjr))})</span>`;
    }
  } else {
    qSlot = `<span class="verdict-none">No JCR data</span>`;
  }
  const wos = rank && rank.wosCategory ? rank.wosCategory : "";
  const wSlot = wos ? wosBadge(wos, true)
    : `<span class="verdict-none" id="verdict-wos">Checking WoS…</span>`;
  const ySlot = year ? `<span class="verdict-year">${escapeHtml(year)}</span>` : `<span class="verdict-year">—</span>`;
  return `<div class="verdict-strip">${qSlot}${wSlot}${ySlot}</div>`;
}

// JCR metric badges (2 Dec 2026): a second badge row under the
// verdict strip, same pill language as the Q and W badges —
// small label, bold value. Only for JCR results, and only the
// fields the imported JCR row actually has. A JCR row with
// only quartile and IF shows only the IF badge. SJR-only
// results get no row at all, and no value is ever invented.
function jcrMetricBadgesHtml(rank) {
  if (!rank || rank.source !== "JCR") return "";
  const badges = [];
  const add = (label, value) => {
    if (value === null || value === undefined || value === "") return;
    badges.push(`<span class="metric-badge"><span class="metric-label">${escapeHtml(label)}</span> ${escapeHtml(String(value))}</span>`);
  };
  add("IF", rank.jif);
  add("Rank", rank.jifRank);
  add("JCI", rank.jci);
  add("5-year IF", rank.fiveYearJif);
  add("Citations", rank.totalCitations);
  if (!badges.length) return "";
  return `<div class="jcr-metrics">${badges.join("")}</div>`;
}

// The rows below the strip: everything the card shows except
// the title (now a heading above the grid) and the verdict
// rows the strip already answers. rankingRows stays the single
// source of row data, so the old badge tests keep passing.
function detailRowsForCard(data, rank, sjrNote, sjrDetail) {
  const rows = [
    ["Journal", escapeHtml(data.journal || "—")],
    ["ISSN", escapeHtml(data.issn || "—")],
    ["Year (publication year)", escapeHtml(data.year || "—") + (data.yearSource === "online" ? " (online first)" : "")],
    ["Publisher", escapeHtml(data.publisher || "—")],
    ["Volume / issue / pages", escapeHtml(data.biblio || "—")],
    ["DOI", data.doi
      ? `<a href="https://doi.org/${encodeURIComponent(data.doi)}" target="_blank" rel="noopener">https://doi.org/${escapeHtml(data.doi)}</a>`
      : "—"],
  ];
  rankingRows(data, rank, sjrNote, sjrDetail).forEach(([k, v]) => {
    if (k.indexOf("JCR quartile (") === 0 || k.indexOf("SJR quartile — fallback") === 0 || k === "WoS category") return;
    rows.push([k, v]);
  });
  return rows;
}

function rankingRows(data, rank, sjrNote, sjrDetail) {
  const year = data.year || "";
  const rows = [];
  const wos = rank && rank.wosCategory ? rank.wosCategory : "";
  const sjrReason = sjrDetail ? DATA.sjrBlockReason(sjrDetail) : "";
  // Every value that reaches innerHTML is escaped here, even
  // though the parsers already constrain quartile/JIF/category:
  // these rows come from files the user imports (JCR/SJR/MJL),
  // so a hostile cell must never become live HTML.
  const jif = (rank && rank.jif !== null && rank.jif !== undefined) ? escapeHtml(String(rank.jif)) : "—";
  const sjr = (rank && rank.sjr !== null && rank.sjr !== undefined) ? escapeHtml(String(rank.sjr)) : null;
  const wosText = wos ? wosBadge(wos) + (wos === "W" ? " — SCIE, SSCI or AHCI" : " — ESCI (Emerging)") : "";
  if (rank && rank.source === "JCR") {
    rows.push(["JCR quartile (" + year + ")", rank.quartile ? quartileBadge(rank.quartile) : "—"]);
    rows.push(["Impact Factor — JCR (" + year + ")", jif]);
    // The rest of the JCR record, as plain label and value rows
    // when present, so nothing is badge-only. The badge row
    // above the title carries IF, rank, JCI, 5-year IF and
    // citations; the grid carries every field.
    const jcrMetricRow = (label, value) => {
      if (value === null || value === undefined || value === "") return;
      rows.push([label + " (" + year + ")", escapeHtml(String(value))]);
    };
    jcrMetricRow("JIF rank", rank.jifRank);
    jcrMetricRow("JIF percentile", rank.jifPercentile);
    jcrMetricRow("JCI", rank.jci);
    jcrMetricRow("JCI rank", rank.jciRank);
    jcrMetricRow("JCI quartile", rank.jciQuartile);
    jcrMetricRow("JCI percentile", rank.jciPercentile);
    jcrMetricRow("5-year JIF", rank.fiveYearJif);
    jcrMetricRow("Total citations", rank.totalCitations);
    jcrMetricRow("Citable items", rank.citableItems);
    jcrMetricRow("Immediacy index", rank.immediacyIndex);
    jcrMetricRow("Eigenfactor score", rank.eigenfactor);
    jcrMetricRow("Article influence score", rank.articleInfluence);
  } else if (rank && rank.source === "SJR") {
    rows.push(["JCR quartile (" + year + ")", "No JCR data for this year"]);
    rows.push(["Impact Factor — JCR (" + year + ")", "No JCR data for this year"]);
    const sjrQ = quartileBadge(rank.quartile);
    rows.push(["SJR quartile — fallback, NOT JCR (" + year + ")",
      (sjrQ || escapeHtml(rank.quartile || "")) + (sjr !== null ? " (SJR " + sjr + ")" : "")]);
    // Per-year store, stated plainly: this year's SJR data is
    // saved in the DB, so the lookup used it with no re-import.
    rows.push(["SJR data", "Saved for " + year]);
  } else {
    rows.push(["JCR quartile (" + year + ")", "No JCR data for this year"]);
    rows.push(["Impact Factor — JCR (" + year + ")", "No JCR data for this year"]);
    rows.push(["SJR quartile — fallback, NOT JCR (" + year + ")",
      sjrNote === "not-released" ? "No SJR data for " + year + " yet"
      : sjrNote === "blocked" ? "SJR " + year + " could not be downloaded automatically — tap Get free SJR data or Open SJR download page" + (sjrReason ? " (" + escapeHtml(sjrReason) + ")" : "")
      : "No SJR data for this year"]);
  }
  rows.push(["WoS category", wosText || "Unknown — checking free WoS list…"]);
  // HEC fallback row: it only applies when there is NO WoS
  // category and NO quartile at all — a journal with a W/X or
  // a quartile never gets an HEC value. It is NEVER a quartile
  // and NEVER a WoS category — the label says so in plain words.
  const hecApplies = (!wos) && (!rank || rank.source === "none");
  const hec = rank && rank.hecCategory ? rank.hecCategory : "";
  const hecText = hec
    ? escapeHtml("HEC " + hec + " — fallback, NOT JCR/WoS (" + (rank.hecSource || "DOAJ") + ")")
    : "";
  rows.push(["HEC category", !hecApplies ? "—" : (hecText || "Checking HEC fallback…")]);
  if (rank && rank.source !== "none" && rank.sourceFile) {
    rows.push(["Ranking data from", escapeHtml(rank.sourceFile)]);
  }
  return rows;
}

async function showResult(data, sourceName, opts) {
  const autoFetchSjr = !opts || opts.autoFetchSjr !== false;
  let rank = (data.issns && data.issns.length && data.year)
    ? await safeGetRank(data.issns, parseInt(data.year, 10))
    : null;
  let sjrNote = null;
  let sjrDetail = "";
  // No SJR row for the article's year? Fetch that year now — the
  // year comes from the article, never from the user. JCR and SJR
  // rows already stored need no fetch at all.
  if (autoFetchSjr && data.year && (!rank || rank.source === "none")) {
    if (statusEl) statusEl.textContent = `Getting SJR data for ${data.year}…`;
    const ensured = await ensureSjrYear(parseInt(data.year, 10));
    if (ensured.state === "fetched" || ensured.state === "ready") {
      rank = await safeGetRank(data.issns, parseInt(data.year, 10));
      if (ensured.state === "fetched" && statusEl) {
        statusEl.textContent = "SJR data saved for " + data.year + ".";
      }
    } else if (ensured.state === "not-released" || ensured.state === "blocked" || ensured.state === "challenge") {
      sjrNote = ensured.state === "not-released" ? "not-released" : "blocked";
      sjrDetail = ensured.detail || "";
      if (statusEl) {
        statusEl.textContent = ensured.state === "not-released"
          ? `No SJR data for ${data.year} yet.`
          : `SJR ${data.year} could not be downloaded automatically — tap Get free SJR data or Open SJR download page.`;
      }
      // Point the manual import at this year: set the SJR year
      // select to the article's year, so "Get free SJR data" and
      // "Import SJR file" below act on the year that is missing.
      if (sjrNote === "blocked" && sjrYearEl) {
        const hasOption = Array.from(sjrYearEl.options || []).some((o) => o.value === String(data.year));
        if (hasOption) sjrYearEl.value = String(data.year);
      }
    }
  }
  const rankForExport = rank || { source: "none", quartile: "", jif: null, wosCategory: "" };
  const sourceClass = sourceName === "OpenAlex" ? "source openalex" : "source";
  const rankBadge = rank && rank.source === "JCR"
    ? `<span class="source jcr">Ranking: JCR</span>`
    : rank && rank.source === "SJR"
      ? `<span class="source sjr">Ranking: SJR fallback — NOT JCR</span>`
      : `<span class="source none">Ranking: no JCR data for this year</span>`;
  // Answer first: gradient rule, source pills, verdict strip,
  // title, then the detail grid. The "Check this page" path
  // renders through here too, so it gets the strip as well.
  const rows = detailRowsForCard(data, rank, sjrNote, sjrDetail);
  resultEl.innerHTML =
    `<div class="result-rule"></div>` +
    `<div class="result-source"><span class="${sourceClass}">Source: ${escapeHtml(sourceName)}</span> ` + rankBadge + `</div>` +
    verdictStripHtml(data, rank) +
    jcrMetricBadgesHtml(rank) +
    `<h3 class="result-title">${escapeHtml(data.title || "—")}</h3>` +
    "<dl>" + rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd${k === "Journal" ? ' class="journal"' : ""}>${v}</dd>`).join("") + "</dl>";
  // Entrance motion (30 Nov 2026): the card fades in and rises
  // 6 px over 0.25 s, the detail rows stagger in at 30 ms per
  // row, and the verdict badges pop last. The class is removed
  // and re-added after a reflow so a repeat lookup replays the
  // entrance instead of showing the final state at once.
  if (skeletonEl) skeletonEl.hidden = true;
  const cells = resultEl.querySelectorAll("dl > *");
  cells.forEach((el, i) => { el.style.animationDelay = Math.floor(i / 2) * 30 + "ms"; });
  resultEl.hidden = false;
  resultEl.classList.remove("enter");
  void resultEl.offsetWidth;
  resultEl.classList.add("enter");
  lastShown = { data, rank: rankForExport, sourceName };
  // The copy line belongs to this result: show the button with
  // it, labelled fresh, so a stale "Copied" never survives a
  // new lookup.
  if (copyResultBtn) { copyResultBtn.hidden = false; copyResultBtn.textContent = "Copy result"; }
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.set({ lastLookup: { input: inputEl.value, data, sourceName, rank: rankForExport } });
  }
  // WoS category is free and needs no JCR: check it automatically
  // from the public Master Journal List (background worker). The
  // verdict strip's WoS slot updates live when the answer comes
  // back. Once the WoS answer is in, the HEC fallback runs (only
  // when there is still no WoS category and no quartile).
  updateWosCategory(data, rankForExport).then(() => updateHecCategory(data, rankForExport));
  return rankForExport;
}

// ---------- Copy result as one line (29 Nov 2026) ----------
// One paste-ready line for the result card, built from the same
// result object the card renders — never re-derived, so the line
// always matches the card. JCR: "Microorganisms (2023): JCR Q2,
// IF 4.2, rank 12/167, JCI 1.05, WoS W (SCIE). Source:
// Crossref." SJR fallback:
// "Microorganisms (2023): SJR Q2, WoS W (SCIE). Source:
// Crossref." The source name drops any " — ..." resolver suffix
// the card pill carries: the source is Crossref or OpenAlex.
function buildCopyLine(data, rank, sourceName) {
  const journal = (data && data.journal) || (data && data.title) || "Unknown article";
  const year = data && data.year ? String(data.year) : "";
  const head = year ? journal + " (" + year + ")" : journal;
  const parts = [];
  if (rank && rank.source === "JCR") {
    const q = rank.quartile ? "Q" + String(rank.quartile).replace(/^Q/, "") : "";
    const jcrBits = [];
    if (q) jcrBits.push("JCR " + q);
    if (rank.jif !== null && rank.jif !== undefined) jcrBits.push("IF " + rank.jif);
    if (rank.jifRank) jcrBits.push("rank " + rank.jifRank);
    if (rank.jci !== null && rank.jci !== undefined) jcrBits.push("JCI " + rank.jci);
    parts.push(jcrBits.length ? jcrBits.join(", ") : "JCR");
  } else if (rank && rank.source === "SJR" && rank.quartile) {
    parts.push("SJR Q" + String(rank.quartile).replace(/^Q/, ""));
  }
  if (rank && rank.wosCategory) {
    parts.push("WoS " + rank.wosCategory + (rank.wosCategory === "W" ? " (SCIE)" : " (ESCI)"));
  }
  if (rank && rank.hecCategory && !rank.wosCategory
      && !(rank.source === "JCR" || (rank.source === "SJR" && rank.quartile))) {
    parts.push("HEC " + rank.hecCategory + " (fallback)");
  }
  if (!parts.length) parts.push("No ranking data");
  const source = sourceName ? String(sourceName).split(" — ")[0] : "";
  return head + ": " + parts.join(", ") + (source ? ". Source: " + source + "." : "");
}

async function copyTextToClipboard(text) {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) { /* fall through to the execCommand path */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return !!ok;
  } catch (err) { return false; }
}

let copyResultTimer = null;
function resetCopyResultButton() {
  if (copyResultTimer) { clearTimeout(copyResultTimer); copyResultTimer = null; }
  if (copyResultBtn) copyResultBtn.textContent = "Copy result";
}

if (copyResultBtn) {
  copyResultBtn.addEventListener("click", async () => {
    if (!lastShown) return;
    const line = buildCopyLine(lastShown.data, lastShown.rank, lastShown.sourceName);
    const ok = await copyTextToClipboard(line);
    if (!copyResultBtn) return;
    copyResultBtn.textContent = ok ? "Copied" : "Copy failed";
    if (copyResultTimer) clearTimeout(copyResultTimer);
    copyResultTimer = setTimeout(resetCopyResultButton, 2000);
  });
}

// ---------- Free WoS category (no JCR, no login) ----------
// The background worker reads the public MJL search page for the
// article's ISSN and returns W (SCIE/SSCI/AHCI) or X (ESCI).
// Order: auto-fetch (yearly file, if it ever succeeds) first,
// then this per-article check, then manual import, then unknown.
// The answer lands in the verdict strip's WoS slot (the WoS row
// no longer exists in the grid): a badge when the letter is
// known, the same plain words as the old row otherwise.
function verdictWosEl() {
  if (!resultEl) return null;
  return resultEl.querySelector("#verdict-wos");
}

function hecDdEl() {
  if (!resultEl) return null;
  const dts = resultEl.querySelectorAll("dt");
  for (const dt of dts) {
    if (dt.textContent === "HEC category") return dt.nextElementSibling;
  }
  return null;
}

async function fetchHecCategory(issns, journal) {
  // 30s: the DOAJ API is a plain JSON fetch, no tab needed.
  return sendBackgroundMessage({ type: "fetchHecCategory", issns: issns || [], journal: journal || "" }, 30000);
}

// HEC fallback for a single lookup: only when the journal has
// NO WoS category and NO quartile at all. A DOAJ listing gives
// HEC Y; anything else stays "No HEC category". The result row
// updates live when the answer comes back, like the WoS row.
async function updateHecCategory(data, rank) {
  if (!data || !data.issns || !data.issns.length) return;
  if (rank && (rank.wosCategory || rank.source !== "none")) return; // HEC never overrides W/X or a quartile
  // Stale-answer guard (3 Dec 2026): the same lastShown.data
  // check updateWosCategory has. A HEC answer that lands
  // after the user has looked up a newer article must not
  // write into the newer card, and the "Checking HEC
  // fallback…" placeholder is written only for the card it
  // belongs to.
  if (lastShown && lastShown.data !== data) return;
  const dd = hecDdEl();
  if (dd) dd.textContent = "Checking HEC fallback…";
  const res = await fetchHecCategory(data.issns, data.journal);
  if (lastShown && lastShown.data !== data) return;
  const ddNow = hecDdEl();
  if (res && res.category) {
    // Saved by the worker as it fetched (the single save
    // point), so the next lookup for this journal reads it from
    // the store with no network call.
    if (ddNow) ddNow.textContent = "HEC " + res.category + " — fallback, NOT JCR/WoS (" + (res.source || "DOAJ") + ")";
    if (lastShown && lastShown.data === data) {
      lastShown.rank.hecCategory = res.category;
      lastShown.rank.hecSource = res.source || "DOAJ";
    }
    refreshImportStatus();
    return;
  }
  if (ddNow) ddNow.textContent = "No HEC category (not in DOAJ)";
}

function sendBackgroundMessage(message, timeoutMs) {
  return new Promise((resolve) => {
    if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
      resolve({ error: "no-background" });
      return;
    }
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve({ error: "timeout" }); } }, timeoutMs || 25000);
    try {
      chrome.runtime.sendMessage(message, (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(res || { error: "no-answer" });
      });
    } catch (err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ error: "network", detail: String(err && err.message || err) });
    }
  });
}

async function fetchMjlCategory(issns, journal) {
  // 90s: the rendered-tab fallback (background tab + Angular
  // render) can take ~30s per journal. The journal name goes
  // along so the worker can store it with the saved row.
  return sendBackgroundMessage({ type: "fetchMjlCategory", issns: issns || [], journal: journal || "" }, 90000);
}

async function updateWosCategory(data, rank) {
  if (!data || !data.issns || !data.issns.length) return;
  if (rank && rank.wosCategory) return; // already known from JCR / MJL import
  const slot = verdictWosEl();
  if (slot) slot.textContent = "Checking WoS…";
  const res = await fetchMjlCategory(data.issns, data.journal);
  // A newer lookup may have replaced this result while the
  // check was running: never write a stale answer into the
  // new result's strip.
  if (lastShown && lastShown.data !== data) return;
  const slotNow = verdictWosEl();
  if (res && res.category) {
    // Saved by the worker as it fetched (the single save point),
    // so the next lookup for this journal reads it from the
    // store with no tab opened.
    if (slotNow) slotNow.innerHTML = wosBadge(res.category, true);
    if (lastShown && lastShown.data === data) lastShown.rank.wosCategory = res.category;
    refreshImportStatus();
    return;
  }
  if (slotNow) {
    if (res && res.notIndexed) {
      slotNow.textContent = "Not in the WoS list";
    } else if (res && res.error === "blocked") {
      slotNow.textContent = "Unknown — WoS site blocked the check";
    } else {
      // "Unknown — WoS list could not be read" gets a one-tap
      // retry in the same slot (30 Nov 2026): the check itself
      // failed, so trying again is the next step. Not-indexed
      // is a definitive answer and gets no retry.
      slotNow.innerHTML = 'Unknown — WoS list could not be read <button type="button" class="linklike" id="wos-retry">Retry</button>';
      const retryBtn = slotNow.querySelector("#wos-retry");
      if (retryBtn) retryBtn.addEventListener("click", () => { updateWosCategory(data, rank); });
    }
  }
}

function showError(message) {
  statusEl.textContent = message;
  statusEl.classList.add("error");
  resultEl.hidden = true;
  resultEl.innerHTML = "";
  if (skeletonEl) skeletonEl.hidden = true;
  if (copyResultBtn) copyResultBtn.hidden = true;
}

function setLoading(loading, message) {
  lookupBtn.disabled = loading;
  if (lookupManualBtn) lookupManualBtn.disabled = loading;
  // "Check this page" was the one lookup entry setLoading
  // left enabled, so it could start a second lookup over a
  // running one (3 Dec 2026). It shares the disabled state
  // with the other two buttons now.
  if (checkPageBtn) checkPageBtn.disabled = loading;
  lookupBtn.textContent = loading ? "Looking up…" : "Look up";
  lookupBtn.setAttribute("aria-busy", loading ? "true" : "false");
  statusEl.classList.toggle("loading", loading);
  // The skeleton replaces the plain "Looking up" status line
  // while a lookup runs (30 Nov 2026): grey bars where the
  // result card will be, so the layout does not jump when the
  // real card arrives. The old result hides with it;
  // showResult and showError put the skeleton away. The
  // message is kept for callers that still name the step, but
  // it is not shown during the load.
  if (skeletonEl) skeletonEl.hidden = !loading;
  if (loading) {
    statusEl.classList.remove("error");
    statusEl.textContent = "";
    if (resultEl) resultEl.hidden = true;
  }
}

async function fetchJson(url) {
  // Timeout + one retry live in net.js: a 429, a dropped
  // connection, an empty body, or a hung request is retried once
  // and then reported as a short error, never a blank result.
  if (NET) return NET.fetchJson(url);
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json();
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

// Fetch one article by DOI: Crossref first, OpenAlex fallback.
// Returns { data, sourceName } on success, or
// { notFound: true, reason } on failure — reason "no-record"
// when both APIs answered 404 (the DOI does not exist in
// either), "network" when the check itself could not complete
// (timeout / dropped connection / 5xx), so a failed check is
// never reported as a missing article. Results are cached, so
// looking up the same DOI twice does not re-fetch.
async function fetchArticleByDoi(doi) {
  const run = async () => {
    let saw404 = false, sawOther = false;
    try {
      const data = await fetchJson(
        `https://api.crossref.org/works/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(MAILTO)}`
      );
      if (data && data.message) return { data: normaliseCrossref(data.message), sourceName: "Crossref" };
      saw404 = true; // 200 with no record: the DOI is not there
    } catch (err) { if (err && err.status === 404) saw404 = true; else sawOther = true; }
    try {
      const work = await fetchJson(
        `https://api.openalex.org/works/doi:${encodeURIComponent(doi)}?mailto=${encodeURIComponent(MAILTO)}`
      );
      if (work && work.display_name) return { data: normaliseOpenAlex(work), sourceName: "OpenAlex" };
      saw404 = true;
    } catch (err) { if (err && err.status === 404) saw404 = true; else sawOther = true; }
    return { notFound: true, reason: (!sawOther && saw404) ? "no-record" : "network" };
  };
  if (articleCache) return articleCache.getOrFetch("doi:" + doi.toLowerCase(), run, (v) => !(v && v.notFound));
  return run();
}

// How much of the wanted title appears in the candidate title
// lives in shared.js (titleOverlap, Unicode-aware) so the Node
// tests can check it directly; the lookup page uses that copy.

// Find an article by title (+ journal + year when known).
// Returns { data, sourceName, resolvedBy } on success, or
// { notFound: true, reason, bestOverlap,
// bestTitle } on failure — bestOverlap is the highest word
// overlap any candidate reached (threshold 0.40), so the
// caller can say how close the search came instead of a bare
// "not found". Reason is "network" when the check itself
// could not complete: both legs threw, or one leg threw and
// the other returned no candidates at all (the throwing leg
// may have held the article, so a blank answer is not proof
// of absence). A leg that answered with candidates, even
// below the threshold, is a genuine no-match. Cached by title
// + journal + year, so batch rows for the same article share
// one search instead of re-fetching; not-found answers are
// never cached, so a retry re-fetches.
async function fetchArticleByTitle(title, journal, year) {
  const key = "title:" + String(title || "").toLowerCase() + "|" + String(journal || "").toLowerCase() + "|" + (year || "");
  const run = async () => {
  let bestOverlap = 0, bestTitle = "";
  let crossrefThrew = false, openAlexThrew = false;
  let crossrefItems = 0, openAlexItems = 0;
  const consider = (candidate) => {
    const overlap = titleOverlap(title, candidate);
    if (overlap > bestOverlap) { bestOverlap = overlap; bestTitle = candidate || ""; }
    return overlap;
  };
  // Crossref title search.
  try {
    const params = new URLSearchParams();
    // A pasted title can be very long; a GET URL over ~8 KB is
    // refused by some servers, so the search uses the first
    // 200 characters, which is where the match lives.
    params.set("query.bibliographic", String(title).slice(0, 200));
    if (journal) params.set("query.container-title", journal);
    if (year) params.set("filter", `from-pub-date:${year}-01-01,until-pub-date:${year}-12-31`);
    params.set("rows", "3");
    params.set("select", "DOI,title,container-title,ISSN,published-print,published-online,score");
    params.set("mailto", MAILTO);
    const data = await fetchJson(`https://api.crossref.org/works?${params.toString()}`);
    const items = (data && data.message && data.message.items) || [];
    crossrefItems = items.length;
    for (const item of items) {
      const candidateTitle = (item.title && item.title[0]) || "";
      if (consider(candidateTitle) >= 0.4) {
        // Re-fetch the full record so the normaliser sees all fields.
        const full = await fetchArticleByDoi(item.DOI);
        if (full && full.data) { full.resolvedBy = "title search (Crossref)"; return full; }
        return { data: normaliseCrossref(item), sourceName: "Crossref", resolvedBy: "title search (Crossref)" };
      }
    }
  } catch (err) { crossrefThrew = true; /* fall through to OpenAlex */ }
  // OpenAlex title search.
  try {
    const params = new URLSearchParams();
    params.set("search", String(title).slice(0, 200));
    if (year) params.set("filter", `publication_year:${year}`);
    params.set("per-page", "3");
    params.set("mailto", MAILTO);
    const data = await fetchJson(`https://api.openalex.org/works?${params.toString()}`);
    const items = (data && data.results) || [];
    openAlexItems = items.length;
    for (const item of items) {
      if (consider(item.display_name || item.title) >= 0.4) {
        return { data: normaliseOpenAlex(item), sourceName: "OpenAlex", resolvedBy: "title search (OpenAlex)" };
      }
    }
  } catch (err) { openAlexThrew = true; /* fall through to the no-match return */ }
  // No leg matched. A network failure is not a no-match:
  // when both legs threw, or one threw and the other
  // returned no candidates at all, the search could not
  // complete, so the caller reports and retries it as a
  // network row instead of freezing it as "article doesn't
  // exist". The 0.40 overlap guard is untouched.
  const network = (crossrefThrew && openAlexThrew)
    || (crossrefThrew && openAlexItems === 0)
    || (openAlexThrew && crossrefItems === 0);
  return { notFound: true, reason: network ? "network" : "no-title-match", bestOverlap, bestTitle: bestTitle ? bestTitle.slice(0, 60) : "" };
  };
  if (articleCache) return articleCache.getOrFetch(key, run, (v) => !(v && v.notFound));
  return run();
}

async function lookup(doi) {
  setLoading(true, `Looking up ${doi} …`);
  resultEl.hidden = true;
  if (copyResultBtn) copyResultBtn.hidden = true;
  try {
    const found = await fetchArticleByDoi(doi);
    if (found && found.data) {
      statusEl.textContent = "Found article. Checking ranking…";
      statusEl.classList.add("loading");
      await showResult(found.data, found.sourceName);
      statusEl.textContent = "";
      statusEl.classList.remove("loading");
      return;
    }
    if (found && found.reason === "network") {
      showError("Network error: could not reach Crossref or OpenAlex to check that DOI. Check your connection and try again.");
    } else {
      showError(`Not found: no record for ${doi} in Crossref or OpenAlex. Check the DOI and try again.`);
    }
  } catch (err) {
    showError("Network error: could not reach Crossref or OpenAlex. Check your connection and try again.");
  } finally {
    setLoading(false);
  }
}

async function onLookupClick() {
  // One lookup at a time (3 Dec 2026): a second Enter while
  // a lookup is in flight is ignored, so the older answer
  // cannot render over the newer card. The DOI path now
  // awaits lookup instead of firing and forgetting, so the
  // flag covers the whole lookup.
  if (lookupInFlight) return;
  lookupInFlight = true;
  try {
  const raw = (inputEl.value || "").trim();
  // One input for all three: a bare DOI, a doi.org link, or a
  // publisher article URL. The DOI logic itself lives in shared.js
  // and is unchanged; only the UI tabs were merged.
  const doi = extractDoi(raw);
  if (doi) {
    await lookup(doi);
    return;
  }
  if (/^https?:\/\//i.test(raw)) {
    setLoading(true, "No DOI in the link — checking the article page …");
    try {
      const resolved = await resolveDoiFromUrl(raw);
      if (resolved.blocked) {
        setLoading(false);
        showError(
          `That publisher (${resolved.host || "this site"}) blocked the page read` +
          (resolved.status ? ` (HTTP ${resolved.status})` : "") +
          `. Open the article in a tab and tap “Check this page”, or copy the DOI from the page and paste it here.`
        );
        return;
      }
      if (!resolved.doi) {
        setLoading(false);
        showError("No DOI found on that page. Copy the DOI from the article page, or enter the details manually.");
        return;
      }
      inputEl.value = resolved.doi;
      await lookup(resolved.doi);
    } finally {
      setLoading(false);
    }
    return;
  }
  showError("No DOI found. Paste a DOI, a doi.org link, or a publisher article URL. Or enter the details manually.");
  } finally {
    lookupInFlight = false;
  }
}

async function onLookupManualClick() {
  if (lookupInFlight) return;
  lookupInFlight = true;
  try {
  const title = (manualTitleEl.value || "").trim();
  const journal = (manualJournalEl.value || "").trim();
  const yearText = (manualYearEl.value || "").trim();
  const doi = extractDoi(manualDoiEl.value || "");
  const issn = DATA.normaliseIssn(manualIssnEl.value || "");
  const year = DATA.parseYear(yearText);
  if (doi) {
    inputEl.value = doi;
    await lookup(doi);
    return;
  }
  if (!title || !journal || !year) {
    showError("Enter the title, journal and year. All three are needed.");
    return;
  }
  // A year outside any plausible range is a typo (e.g. 2100, or
  // 99), not a publication year — say so instead of searching
  // Crossref for a year that cannot exist.
  const thisYear = new Date().getFullYear();
  if (year < 1800 || year > thisYear + 1) {
    showError(`That year (${year}) looks wrong — check it and try again.`);
    return;
  }
  setLoading(true, `Searching Crossref for “${title.slice(0, 60)}…” …`);
  resultEl.hidden = true;
  if (copyResultBtn) copyResultBtn.hidden = true;
  try {
    const found = await fetchArticleByTitle(title, journal, year);
    if (found && found.data) {
      statusEl.textContent = "Found article. Checking ranking…";
      const data = found.data;
      if (issn && (!data.issns || !data.issns.length)) {
        data.issns = [issn];
        data.issn = DATA.formatIssn(issn);
      }
      if (!data.year) data.year = String(year);
      await showResult(data, found.sourceName + (found.resolvedBy ? " — " + found.resolvedBy : ""));
      statusEl.textContent = "";
      statusEl.classList.remove("loading");
      return;
    }
    // A network failure is not a no-match (3 Dec 2026):
    // the search could not complete, so say so instead of
    // reporting the article as missing.
    if (found && found.reason === "network") {
      showError("Network error: the title search could not complete, so this is not proof the article does not exist. Check your connection and try again.");
      return;
    }
    const best = (found && found.bestOverlap)
      ? ` (best match ${found.bestOverlap.toFixed(2)} word overlap, needs 0.40)`
      : " (no candidates returned)";
    showError(`Not found: no article matching that title in ${journal} (${year})${best}. Check the title, journal and year.`);
  } catch (err) {
    showError("Network error: could not reach Crossref or OpenAlex. Check your connection and try again.");
  } finally {
    setLoading(false);
  }
  } finally {
    lookupInFlight = false;
  }
}

async function onCheckPageClick() {
  if (lookupInFlight) return;
  lookupInFlight = true;
  try {
  setLoading(true, "Reading this page …");
  try {
    if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
      showError("“Check this page” needs the extension running in Chrome. Paste the DOI or link above instead.");
      return;
    }
    let response = await sendCheckPageMessage();
    if (!response) {
      showError("No answer from the extension. Reload the extension and try again.");
      return;
    }
    // A journal site the manifest does not cover (e.g.
    // njns.nust.edu.pk): Chrome refused the read until
    // that origin is granted once. The request runs here,
    // in this click, so Chrome shows its prompt; a grant
    // is kept, so the next tap on any article on that site
    // just works. Declined: paste the DOI instead.
    if (response.error === "needs-permission" && response.origin) {
      const granted = await requestHostPermission(response.origin);
      if (!granted) {
        showError(`“Check this page” needs permission for ${response.host || "this site"}. Copy the DOI from the article page and paste it above.`);
        return;
      }
      response = await sendCheckPageMessage();
      if (!response) {
        showError("No answer from the extension. Reload the extension and try again.");
        return;
      }
    }
    if (response.doi) {
      inputEl.value = response.doi;
      setMode("doi");
      await lookup(response.doi);
      return;
    }
    if (response.error === "no-article-tab") {
      showError("No article tab found. Open the article in a tab first, then tap “Check this page”.");
    } else if (response.error === "no-scripting") {
      showError("This browser does not support “Check this page”. Copy the DOI from the article page and paste it above.");
    } else if (response.error === "inject-shared-failed" || response.error === "inject-extract-failed" || response.error === "no-permission") {
      const detail = response.detail ? ` Chrome said: ${response.detail}` : "";
      showError(`Chrome could not read that tab${response.host ? ` (${response.host})` : ""}.${detail} Reload the article tab and try again. If it still fails, copy the DOI and paste it above.`);
    } else if (response.error) {
      const detail = response.detail ? ` Chrome said: ${response.detail}` : "";
      showError(`Could not read this page.${detail} Copy the DOI and paste it above.`);
    } else {
      showError(`No DOI found on this page${response.host ? ` (${response.host})` : ""}. Copy the DOI from the page and paste it above.`);
    }
  } finally {
    setLoading(false);
  }
  } finally {
    lookupInFlight = false;
  }
}

// One "Check this page" round trip to the worker (20s cap).
function sendCheckPageMessage() {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, 20000);
    chrome.runtime.sendMessage({ type: "checkThisPage" }, (res) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(res || null);
    });
  });
}

// Ask Chrome for one journal origin, once, from the user's
// tap (optional_host_permissions in the manifest). Returns
// true when granted — including when it was already granted,
// in which case Chrome shows no prompt. False when declined
// or unavailable.
async function requestHostPermission(origin) {
  if (!origin || typeof chrome === "undefined" || !chrome.permissions || !chrome.permissions.request) return false;
  try {
    return !!(await chrome.permissions.request({ origins: [origin + "/*"] }));
  } catch (err) {
    return false;
  }
}

lookupBtn.addEventListener("click", onLookupClick);
if (lookupManualBtn) lookupManualBtn.addEventListener("click", onLookupManualClick);
if (checkPageBtn) checkPageBtn.addEventListener("click", onCheckPageClick);
inputEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter") onLookupClick();
});

// ---------- "Open in a full tab" ----------
// BUG reported 27 Nov 2026: the button was still shown when the page
// was ALREADY open as a full tab, and clicking it opened ANOTHER new
// tab. Fix, two layers:
//  1. Hide the button in a full tab. Detection: the ?view=fulltab
//     marker in the URL (the button opens sidepanel.html?view=fulltab),
//     plus chrome.tabs.getCurrent as a backup — it returns the tab in
//     a full tab and undefined in the side panel, so a sidepanel.html
//     tab opened directly (no marker) is still caught.
//  2. The click handler itself refuses to open anything when the
//     page is already a full tab, so even a stray click can never
//     open a second tab.
// The button opens exactly ONE tab, via chrome.tabs.create (the
// "tabs" permission is in the manifest); window.open is only the
// fallback when chrome.tabs is unavailable.
function hideOpenTabButtonIfFullTab() {
  if (!openTabBtn) return;
  if (isFullTabUrl(window.location.href)) {
    openTabBtn.hidden = true;
    return;
  }
  if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.getCurrent) {
    try {
      chrome.tabs.getCurrent((tab) => {
        if (tab && tab.id !== undefined) openTabBtn.hidden = true;
      });
    } catch (err) { /* side panel: leave the button visible */ }
  }
}
hideOpenTabButtonIfFullTab();

// ---------- Full-tab split layout (30 Nov 2026) ----------
// Above 700 px a full tab splits into two columns, about
// 55/45: lookup form and batch on the left, the result column
// pinned on the right (CSS: body.fulltab .split). The side
// panel never splits. The result nodes (status, skeleton,
// result, copy button) move between the single section and
// the right column, so the side panel keeps the result right
// under the form. matchMedia re-lays out on resize, and the
// chrome.tabs backup catches a full tab opened without the
// ?view=fulltab marker.
const wideMq = window.matchMedia("(min-width: 700px)");
function layoutResultColumn() {
  if (!resultColumnEl || !singleSectionEl) return;
  const nodes = [statusEl, skeletonEl, resultEl, copyResultBtn].filter(Boolean);
  if (document.body.classList.contains("fulltab") && wideMq.matches) {
    resultColumnEl.hidden = false;
    resultColumnEl.append(...nodes);
  } else {
    resultColumnEl.hidden = true;
    singleSectionEl.append(...nodes);
  }
}
if (isFullTabUrl(window.location.href)) document.body.classList.add("fulltab");
if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.getCurrent) {
  try {
    chrome.tabs.getCurrent((tab) => {
      if (tab && tab.id !== undefined) {
        document.body.classList.add("fulltab");
        layoutResultColumn();
      }
    });
  } catch (err) { /* side panel: no full-tab class */ }
}
if (wideMq.addEventListener) wideMq.addEventListener("change", layoutResultColumn);
layoutResultColumn();

if (openTabBtn) {
  openTabBtn.addEventListener("click", () => {
    if (isFullTabUrl(window.location.href)) return; // already a full tab: do nothing
    const base = (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL)
      ? chrome.runtime.getURL("sidepanel.html")
      : "sidepanel.html";
    const url = buildFullTabUrl(base);
    if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.create) {
      chrome.tabs.create({ url });
    } else {
      window.open(url, "_blank");
    }
  });
}

// Restore the last lookup when the panel / tab is reopened.
if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
  chrome.storage.local.get("lastLookup", (result) => {
    const last = result && result.lastLookup;
    if (!last || !last.data) return;
    if (last.input) inputEl.value = last.input;
    // Restore only: do not re-fetch SJR data on panel reopen.
    showResult(last.data, last.sourceName || "Crossref", { autoFetchSjr: false });
  });
}

// ---------- File reading: CSV / XLSX / old .xls ----------
// What each upload button takes. The picker's accept attribute
// limits the choice, but "All files" can bypass it, so the code
// checks the extension too (isAllowedFileType in shared.js) and
// rejects anything else with a short plain error.
const ARTICLE_FILE_TYPES = [".csv", ".xlsx", ".xls"]; // article list
const JCR_FILE_TYPES = [".csv", ".xlsx", ".xls"];     // JCR import
const SJR_FILE_TYPES = [".csv"];                      // SJR import
const MJL_FILE_TYPES = [".csv", ".xlsx", ".xls"];     // WoS list import
const HEC_FILE_TYPES = [".csv", ".xlsx", ".xls"];     // HEC recognised-journals list import

// "" when the file type is fine, else a short plain error.
function wrongTypeMessage(file, allowed, what) {
  if (!file || isAllowedFileType(file.name, allowed)) return "";
  const list = allowed.length === 1 ? allowed[0]
    : allowed.slice(0, -1).join(", ") + " or " + allowed[allowed.length - 1];
  return `Use a ${list} file for ${what}.`;
}

async function readSpreadsheetFile(file) {
  const name = (file.name || "").toLowerCase();
  if (name.endsWith(".csv")) {
    return await file.text();
  }
  if (name.endsWith(".xlsx")) {
    if (!XLSX) throw new Error("The .xlsx reader did not load. Save the file as .csv in Excel instead.");
    const rows = await XLSX.readXlsx(await file.arrayBuffer());
    return XLSX.rowsToCsvText(rows);
  }
  if (name.endsWith(".xls")) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    // A real .xlsx renamed to .xls is a ZIP ("PK").
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      if (!XLSX) throw new Error("The .xlsx reader did not load. Save the file as .csv in Excel instead.");
      const rows = await XLSX.readXlsx(buf);
      return XLSX.rowsToCsvText(rows);
    }
    const text = new TextDecoder("utf-8").decode(bytes);
    if (XLSX) {
      const rows = XLSX.spreadsheetHtmlToRows(text);
      if (rows) return XLSX.rowsToCsvText(rows);
    }
    throw new Error("This .xls file is an old binary Excel file, which the extension cannot read. In Excel, save it as .xlsx or .csv and import that instead.");
  }
  throw new Error("Unsupported file type — use a .csv, .xlsx or .xls file.");
}

function fileNameOf(input) {
  const files = input && input.files;
  return files && files.length ? Array.from(files).map((f) => f.name).join(", ") : "";
}

// ---------- JCR / SJR / MJL import ----------
function latestFile(files) {
  return files && files.length ? files[files.length - 1] : null;
}

function refreshImportStatus() {
  getStore().getMeta().then((meta) => {
    const jcrFile = latestFile(meta.jcrFiles);
    const jcrImportedAt = (jcrFile && jcrFile.importedAt) || meta.importedAt;
    const expiry = DATA.nextJcrExpiry(jcrImportedAt || undefined);
    if (meta.jcrRows) {
      const editions = meta.jcrFiles.map((f) => `${f.fileName} (${f.editionYear || "year not set"}, ${f.rows} rows)`).join("; ");
      const jcrLeft = jcrImportedAt ? DATA.monthsLeftText(DATA.sjrExpiresAt(jcrImportedAt)) : "";
      jcrStatusEl.textContent = `JCR data: ${meta.jcrRows} rows. ${editions}. Uploaded ${jcrImportedAt ? new Date(jcrImportedAt).toLocaleDateString() : "—"}. Valid until the next JCR release (${expiry}${jcrLeft ? ", " + jcrLeft : ""}).`;
      jcrStatusEl.classList.remove("error");
    } else {
      jcrStatusEl.textContent = "No JCR data yet. Import a JCR export to see quartiles and Impact Factors.";
    }
    sjrStatusEl.textContent = DATA.sjrStatusText(meta);
    // Auto-saved categories (per-article checks) are not a list
    // file: the status says which one it was — "40 journals
    // stored automatically (per-article checks)" instead of
    // "No WoS list imported yet" after a batch that saved 40.
    // (See DATA.mjlStatusText / DATA.hecStatusText.)
    mjlStatusEl.textContent = DATA.mjlStatusText(meta);
    hecStatusEl.textContent = DATA.hecStatusText(meta);
    // The collapsed "Data and imports" summary (30 Nov 2026):
    // one line saying what is stored, refreshed whenever the
    // import status is.
    if (dataSummaryEl) dataSummaryEl.textContent = DATA.dataSummaryText(meta);
    renderFreeDataStatus(meta);
  }).catch(() => { /* status stays as the default text */ });
}

// Short status lines for the free data: what worked, which path,
// and how long it lasts. One line per source.
function renderFreeDataStatus(meta) {
  if (!freeDataStatusEl) return;
  const setLines = (auto) => {
    const sjrFile = latestFile(meta.sjrFiles);
    const mjlFile = latestFile(meta.mjlFiles);
    let sjrLine, mjlLine;
    if (meta.sjrRows && sjrFile && sjrFile.importedAt) {
      const year = DATA.sjrFileYear(sjrFile);
      sjrLine = `SJR: ready${year ? ", " + year : ""}. ${DATA.validUntilText(sjrFile.importedAt, "sjr")}.`;
    } else if (auto && auto.sjr && auto.sjr.state === "blocked") {
      sjrLine = "SJR: auto-fetch blocked (bot check). Tap Get free SJR data.";
    } else if (auto && auto.sjr && auto.sjr.state === "failed") {
      sjrLine = "SJR: auto-fetch failed. Tap Get free SJR data.";
    } else {
      sjrLine = "SJR: checking…";
    }
    if (meta.mjlRows && mjlFile && mjlFile.importedAt) {
      mjlLine = `WoS list: ready. ${DATA.validUntilText(mjlFile.importedAt, "mjl")}.`;
    } else if (auto && auto.mjl && auto.mjl.state === "login") {
      mjlLine = "WoS list: file needs MJL login. Category checked per article (free).";
    } else if (auto && auto.mjl && auto.mjl.state === "failed") {
      mjlLine = "WoS list: auto-fetch failed. Category checked per article (free).";
    } else {
      mjlLine = "WoS list: checking…";
    }
    freeDataStatusEl.innerHTML = escapeHtml(mjlLine) + "<br>" + escapeHtml(sjrLine);
  };
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get("autoFreeData", (r) => setLines(r && r.autoFreeData));
  } else {
    setLines(null);
  }
}

// ---------- Data and imports section (30 Nov 2026) ----------
// The four import blocks plus the auto-fetch toggle sit behind
// one collapsed section, so the panel opens on Single article
// and Batch only. Collapsed by default; the open state is
// remembered in chrome.storage.local across panel opens.
function setDataSectionOpen(open) {
  if (dataBodyEl) dataBodyEl.hidden = !open;
  if (dataSummaryEl) dataSummaryEl.hidden = open;
  if (dataToggleBtn) {
    dataToggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
    dataToggleBtn.classList.toggle("open", open);
  }
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    try { chrome.storage.local.set({ dataSectionOpen: open }); } catch (err) { /* best-effort */ }
  }
}
if (dataToggleBtn) {
  dataToggleBtn.addEventListener("click", () => {
    setDataSectionOpen(!dataBodyEl || dataBodyEl.hidden);
  });
}
if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
  try {
    chrome.storage.local.get("dataSectionOpen", (r) => {
      setDataSectionOpen(!!(r && r.dataSectionOpen));
    });
  } catch (err) { /* collapsed by default */ }
}

// ---------- JCR import preview (30 Nov 2026) ----------
// Choosing a JCR file parses it and shows a preview card
// BEFORE anything is stored: file name, data year, rows read,
// rows skipped with reasons, and the first 5 parsed rows.
// "Import these rows" commits what the preview shows. A file
// whose rows all carry one year different from the selected
// year is refused in the preview, and a file with no usable
// rows is refused too. Nothing is stored until the button
// is tapped.
let jcrPreviewFiles = []; // [{ fileName, parsed, ok, refuseReason, editionYear }]

function jcrSkippedReasonsText(parsed) {
  const r = (parsed && parsed.skippedReasons) || {};
  const parts = [];
  if (r.noKey) parts.push(r.noKey + " no ISSN or journal");
  if (r.noYear) parts.push(r.noYear + " no year");
  if (r.noValue) parts.push(r.noValue + " no quartile, Impact Factor, JCI or rank");
  return parts.length ? " (" + parts.join(", ") + ")" : "";
}

function renderJcrPreview() {
  if (!jcrPreviewEl) return;
  if (!jcrPreviewFiles.length) {
    jcrPreviewEl.hidden = true;
    jcrPreviewEl.innerHTML = "";
    return;
  }
  jcrPreviewEl.hidden = false;
  jcrPreviewEl.innerHTML = jcrPreviewFiles.map((f) => {
    const head = `<p class="preview-title">${escapeHtml(f.fileName)} (${f.editionYear} data)</p>`;
    if (!f.ok) {
      return `<div class="preview-file">${head}<p class="status error">${escapeHtml(f.refuseReason)}</p>${f.parsed.warnings.length ? `<p class="preview-warnings">${escapeHtml(f.parsed.warnings.join(" "))}</p>` : ""}</div>`;
    }
    const pv = (v) => (v === null || v === undefined || v === "") ? "—" : escapeHtml(String(v));
    const sample = f.parsed.rows.slice(0, 5).map((row) => `<tr><td>${escapeHtml(DATA.formatIssn(row.issn) || "—")}</td><td>${escapeHtml(row.quartile || "—")}</td><td>${pv(row.jif)}</td><td>${pv(row.jifRank)}</td><td>${pv(row.jci)}</td><td>${pv(row.fiveYearJif)}</td><td>${pv(row.totalCitations)}</td></tr>`).join("");
    return `<div class="preview-file">${head}<p>${f.parsed.rows.length} rows read. ${f.parsed.skipped} skipped${jcrSkippedReasonsText(f.parsed)}.</p>` +
      `<table class="preview-table"><thead><tr><th>ISSN</th><th>Quartile</th><th>Impact Factor</th><th>Rank</th><th>JCI</th><th>5-year IF</th><th>Citations</th></tr></thead><tbody>${sample}</tbody></table>` +
      (f.parsed.warnings.length ? `<p class="preview-warnings">${escapeHtml(f.parsed.warnings.join(" "))}</p>` : "") +
      `</div>`;
  }).join("");
  jcrImportBtn.disabled = !jcrPreviewFiles.some((f) => f.ok && f.parsed.rows.length);
}

async function buildJcrPreview() {
  const files = Array.from(jcrFileEl.files || []);
  const editionYear = parseInt(jcrYearEl.value, 10);
  jcrPreviewFiles = [];
  if (!files.length) {
    renderJcrPreview();
    jcrImportBtn.disabled = true;
    return;
  }
  for (const file of files) {
    try {
      const text = await readSpreadsheetFile(file);
      const parsed = DATA.parseJcrText(text, { editionYear, fileName: file.name });
      const yearCheck = DATA.jcrPreviewYearOk(parsed.rows, editionYear);
      let ok = true, refuseReason = "";
      if (!parsed.rows.length) {
        ok = false;
        refuseReason = "No usable rows found. Check the file is a JCR export with ISSN, quartile and Impact Factor columns.";
      } else if (!yearCheck.ok) {
        ok = false;
        refuseReason = "This file covers data year " + yearCheck.years[0] + ", but " + editionYear + " is selected. Change the year or choose another file.";
      }
      jcrPreviewFiles.push({ fileName: file.name, parsed, ok, refuseReason, editionYear });
    } catch (err) {
      jcrPreviewFiles.push({ fileName: file.name, parsed: { rows: [], skipped: 0, skippedReasons: { noKey: 0, noYear: 0, noValue: 0 }, warnings: [] }, ok: false, refuseReason: "Could not read this file: " + (err.message || err), editionYear });
    }
  }
  renderJcrPreview();
}

jcrFileEl.addEventListener("change", async () => {
  jcrFileNameEl.textContent = fileNameOf(jcrFileEl) || "No file chosen.";
  const bad = Array.from(jcrFileEl.files || []).find((f) => wrongTypeMessage(f, JCR_FILE_TYPES, "the JCR import"));
  if (bad) {
    jcrStatusEl.textContent = wrongTypeMessage(bad, JCR_FILE_TYPES, "the JCR import");
    jcrStatusEl.classList.add("error");
    jcrPreviewFiles = [];
    renderJcrPreview();
    jcrImportBtn.disabled = true;
    return;
  }
  jcrStatusEl.classList.remove("error");
  if (!jcrFileEl.files.length) {
    jcrPreviewFiles = [];
    renderJcrPreview();
    jcrImportBtn.disabled = true;
    return;
  }
  await buildJcrPreview();
});
// The preview is for the selected year: changing the year
// re-parses the chosen files, so the preview and the commit
// can never disagree about which year the file covers.
if (jcrYearEl) {
  jcrYearEl.addEventListener("change", () => {
    if (jcrFileEl.files && jcrFileEl.files.length) buildJcrPreview();
  });
}
sjrFileEl.addEventListener("change", () => {
  sjrFileNameEl.textContent = fileNameOf(sjrFileEl) || "No file chosen.";
  const bad = Array.from(sjrFileEl.files || []).find((f) => wrongTypeMessage(f, SJR_FILE_TYPES, "the SJR import"));
  if (bad) {
    sjrStatusEl.textContent = wrongTypeMessage(bad, SJR_FILE_TYPES, "the SJR import");
    sjrStatusEl.classList.add("error");
    sjrImportBtn.disabled = true;
    return;
  }
  sjrStatusEl.classList.remove("error");
  sjrImportBtn.disabled = !sjrFileEl.files.length;
});
mjlFileEl.addEventListener("change", () => {
  mjlFileNameEl.textContent = fileNameOf(mjlFileEl) || "No file chosen.";
  const bad = Array.from(mjlFileEl.files || []).find((f) => wrongTypeMessage(f, MJL_FILE_TYPES, "the WoS list import"));
  if (bad) {
    mjlStatusEl.textContent = wrongTypeMessage(bad, MJL_FILE_TYPES, "the WoS list import");
    mjlStatusEl.classList.add("error");
    mjlImportBtn.disabled = true;
    return;
  }
  mjlStatusEl.classList.remove("error");
  mjlImportBtn.disabled = !mjlFileEl.files.length;
});

hecFileEl.addEventListener("change", () => {
  hecFileNameEl.textContent = fileNameOf(hecFileEl) || "No file chosen.";
  const bad = Array.from(hecFileEl.files || []).find((f) => wrongTypeMessage(f, HEC_FILE_TYPES, "the HEC import"));
  if (bad) {
    hecStatusEl.textContent = wrongTypeMessage(bad, HEC_FILE_TYPES, "the HEC import");
    hecStatusEl.classList.add("error");
    hecImportBtn.disabled = true;
    return;
  }
  hecStatusEl.classList.remove("error");
  hecImportBtn.disabled = !hecFileEl.files.length;
});

jcrImportBtn.addEventListener("click", async () => {
  // Commits only what the preview approved: files refused in
  // the preview (wrong year, no usable rows) are never stored.
  const ready = jcrPreviewFiles.filter((f) => f.ok && f.parsed.rows.length);
  if (!ready.length) return;
  const editionYear = parseInt(jcrYearEl.value, 10);
  jcrImportBtn.disabled = true;
  jcrStatusEl.textContent = `Importing ${ready.length} JCR file(s) for data year ${editionYear}…`;
  let total = 0, skipped = 0, imported = false;
  const warnings = [];
  try {
    for (const f of ready) {
      const importedAt = new Date().toISOString();
      await getStore().putJcr(f.parsed.rows, { fileName: f.fileName, editionYear: f.editionYear, rows: f.parsed.rows.length, importedAt, expires: DATA.sjrExpiresAt(importedAt) });
      total += f.parsed.rows.length;
      skipped += f.parsed.skipped;
      f.parsed.warnings.forEach((w) => warnings.push(`${f.fileName}: ${w}`));
    }
    imported = true;
    const refused = jcrPreviewFiles.length - ready.length;
    jcrStatusEl.textContent = total
      ? `Imported ${total} rows for data year ${editionYear} (${skipped} skipped).${refused ? " " + refused + " file(s) refused in the preview and not imported." : ""} ${warnings.length ? "Warnings: " + warnings.join(" ") : ""} Check the numbers against the JCR export. This importer has not yet been tested against a real JCR file.`
      : `Nothing imported, no usable rows found. ${warnings.join(" ")} Check the file is a JCR export with ISSN, quartile and Impact Factor columns.`;
    if (!total) jcrStatusEl.classList.add("error"); else jcrStatusEl.classList.remove("error");
  } catch (err) {
    jcrStatusEl.textContent = `Import failed: ${err.message}`;
    jcrStatusEl.classList.add("error");
  } finally {
    if (imported) {
      // The preview is consumed: clear it and the picker, so
      // a second tap cannot import the same rows again.
      jcrPreviewFiles = [];
      renderJcrPreview();
      jcrFileEl.value = "";
      jcrFileNameEl.textContent = "No file chosen.";
      jcrImportBtn.disabled = true;
    } else {
      jcrImportBtn.disabled = false;
    }
    refreshImportStatus();
  }
});

sjrImportBtn.addEventListener("click", async () => {
  const files = Array.from(sjrFileEl.files || []);
  if (!files.length) return;
  sjrImportBtn.disabled = true;
  const bad = files.find((f) => wrongTypeMessage(f, SJR_FILE_TYPES, "the SJR import"));
  if (bad) {
    sjrStatusEl.textContent = wrongTypeMessage(bad, SJR_FILE_TYPES, "the SJR import");
    sjrStatusEl.classList.add("error");
    sjrImportBtn.disabled = false;
    return;
  }
  sjrStatusEl.textContent = "Importing SJR file…";
  try {
    let total = 0, skipped = 0;
    const warnings = [];
    for (const file of files) {
      const text = await file.text();
      // Year from the file name when the file itself has none
      // (the real SCImago export has no Year column — the year
      // is in the headers or the file name, e.g. scimagojr_2025).
      const parsed = DATA.parseSjrText(text, { fileName: file.name, year: DATA.parseYear(file.name) });
      if (parsed.rows.length) {
        const importedAt = new Date().toISOString();
        // The year this file covers (most common row year) and its
        // expiry (next June release): stored until expiry, reused
        // for every lookup until then, like the auto-fetch path.
        const yearCounts = {};
        parsed.rows.forEach((r) => { if (r.year) yearCounts[r.year] = (yearCounts[r.year] || 0) + 1; });
        const topYear = Object.keys(yearCounts).sort((a, b) => yearCounts[b] - yearCounts[a])[0];
        await getStore().putSjr(parsed.rows, { fileName: file.name, year: topYear ? parseInt(topYear, 10) : null, rows: parsed.rows.length, importedAt, expires: DATA.sjrExpiresAt(importedAt) });
        total += parsed.rows.length;
      }
      skipped += parsed.skipped;
      parsed.warnings.forEach((w) => warnings.push(`${file.name}: ${w}`));
    }
    sjrStatusEl.textContent = total
      ? `Imported ${total} SJR rows (${skipped} skipped). Fallback only, always labelled NOT JCR. ${warnings.join(" ")}`
      : `Nothing imported — ${skipped} row(s) read but skipped. ${warnings.join(" ")} Check the file is an SJR CSV with ISSN and SJR Best Quartile columns.`;
    if (!total) sjrStatusEl.classList.add("error"); else sjrStatusEl.classList.remove("error");
  } catch (err) {
    sjrStatusEl.textContent = `Import failed: ${err.message}`;
    sjrStatusEl.classList.add("error");
  } finally {
    sjrImportBtn.disabled = false;
    refreshImportStatus();
  }
});

mjlImportBtn.addEventListener("click", async () => {
  const files = Array.from(mjlFileEl.files || []);
  if (!files.length) return;
  mjlImportBtn.disabled = true;
  mjlStatusEl.textContent = "Importing WoS journal list…";
  try {
    let total = 0, skipped = 0;
    const warnings = [];
    for (const file of files) {
      const text = await readSpreadsheetFile(file);
      const parsed = DATA.parseMJLText(text, { fileName: file.name });
      if (parsed.rows.length) {
        const importedAt = new Date().toISOString();
        await getStore().putMjl(parsed.rows, { fileName: file.name, rows: parsed.rows.length, importedAt, expires: DATA.mjlExpiresAt(importedAt) });
        total += parsed.rows.length;
      }
      skipped += parsed.skipped;
      parsed.warnings.forEach((w) => warnings.push(`${file.name}: ${w}`));
    }
    mjlStatusEl.textContent = total
      ? `Imported ${total} journals. W = SCIE/SSCI/AHCI, X = ESCI (Emerging). ${warnings.join(" ")}`
      : `Nothing imported. ${warnings.join(" ")} Check the file is a Master Journal List export with an index column (SCIE / SSCI / AHCI / ESCI).`;
    if (!total) mjlStatusEl.classList.add("error"); else mjlStatusEl.classList.remove("error");
  } catch (err) {
    mjlStatusEl.textContent = `Import failed: ${err.message}`;
    mjlStatusEl.classList.add("error");
  } finally {
    mjlImportBtn.disabled = false;
    refreshImportStatus();
  }
});

hecImportBtn.addEventListener("click", async () => {
  const files = Array.from(hecFileEl.files || []);
  if (!files.length) return;
  hecImportBtn.disabled = true;
  hecStatusEl.textContent = "Importing HEC recognised-journals list…";
  try {
    let total = 0, skipped = 0;
    const warnings = [];
    for (const file of files) {
      const text = await readSpreadsheetFile(file);
      const parsed = DATA.parseHecText(text, { fileName: file.name });
      if (parsed.rows.length) {
        const importedAt = new Date().toISOString();
        await getStore().putHec(parsed.rows, { fileName: file.name, rows: parsed.rows.length, importedAt, expires: DATA.mjlExpiresAt(importedAt) });
        total += parsed.rows.length;
      }
      skipped += parsed.skipped;
      parsed.warnings.forEach((w) => warnings.push(`${file.name}: ${w}`));
    }
    hecStatusEl.textContent = total
      ? `Imported ${total} HEC journals. Shown only as "HEC W/X/Y — fallback, NOT JCR/WoS", never as a quartile. ${warnings.join(" ")}`
      : `Nothing imported. ${warnings.join(" ")} Check the file is an HEC recognised-journals list with Title, ISSN and Category (W/X/Y) columns.`;
    if (!total) hecStatusEl.classList.add("error"); else hecStatusEl.classList.remove("error");
  } catch (err) {
    hecStatusEl.textContent = `Import failed: ${err.message}`;
    hecStatusEl.classList.add("error");
  } finally {
    hecImportBtn.disabled = false;
    refreshImportStatus();
  }
});

// ---------- Auto-fetch free data (on by default) ----------
// First run, and once a year after, the background worker fetches
// the free SJR CSV and the WoS list itself and stores them until
// they expire. No user action, no server. Turning it off stops
// future fetches; already stored data stays until expiry.
function loadAutoFetchToggle() {
  if (!autoFetchToggleEl) return;
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
  chrome.storage.local.get(["autoFetchFreeData", "autoFreeData", "autoFetchFreeDataLastRun"], (r) => {
    autoFetchToggleEl.checked = !r || r.autoFetchFreeData === undefined ? true : !!r.autoFetchFreeData;
    // First run: nothing fetched yet — trigger it now so the
    // status lines fill in without waiting for a worker wake.
    if (autoFetchToggleEl.checked && r && !r.autoFreeData && !r.autoFetchFreeDataLastRun) {
      sendBackgroundMessage({ type: "autoFetchFreeData" }, 120000).then(() => refreshImportStatus());
    }
  });
}
if (autoFetchToggleEl) {
  autoFetchToggleEl.addEventListener("change", () => {
    const enabled = autoFetchToggleEl.checked;
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
    chrome.storage.local.set({ autoFetchFreeData: enabled }, () => {
      if (enabled) {
        if (freeDataStatusEl) freeDataStatusEl.innerHTML = "WoS list: checking…<br>SJR: checking…";
        sendBackgroundMessage({ type: "autoFetchFreeData" }, 120000).then(() => refreshImportStatus());
      }
      refreshImportStatus();
    });
  });
  loadAutoFetchToggle();
}

// "Get free SJR data": auto-fetch first (background fetch), then
// one-click download in the user's browser (imported
// automatically), then manual import as last resort. Data from
// any path is stored until expiry and reused for every lookup —
// never used once and discarded. Re-fetch happens only after
// expiry.
if (sjrFetchBtn) {
  sjrFetchBtn.addEventListener("click", async () => {
    const year = parseInt(sjrYearEl.value, 10) || new Date().getFullYear() - 1;
    sjrFetchBtn.disabled = true;
    try {
      const meta = await getStore().getMeta();
      // Already stored for the chosen year (any file, not just the
      // latest)? Then there is nothing to fetch for that year.
      if (DATA.sjrFilesCoverYear(meta, year)) {
        const file = meta.sjrFiles.find((f) => DATA.sjrFileYear(f) === year);
        sjrStatusEl.textContent = `SJR ${year} data already stored. ${DATA.validUntilText(file.importedAt, "sjr")}.`;
        sjrStatusEl.classList.remove("error");
        return;
      }
    } catch (err) { /* fall through and try the fetch */ }
    try {
      sjrStatusEl.textContent = `Getting free SJR data for ${year}…`;
      let res = await sendBackgroundMessage({ type: "fetchSjrExport", year }, 90000);
      if (res && res.rows) {
        sjrStatusEl.textContent = `SJR data: ${res.rows} rows for ${year}, saved. ${DATA.validUntilText(new Date().toISOString(), "sjr")}.`;
        sjrStatusEl.classList.remove("error");
        refreshImportStatus();
        return;
      }
      if (res && (res.error === "blocked" || res.error === "not-csv" || res.error === "failed" || res.error === "timeout")) {
        sjrStatusEl.textContent = "Direct download blocked. Trying the download in your browser…";
        res = await sendBackgroundMessage({ type: "fetchSjrViaTab", year }, 180000);
        if (res && res.rows) {
          sjrStatusEl.textContent = `SJR data: ${res.rows} rows for ${year}, saved from the browser download. ${DATA.validUntilText(new Date().toISOString(), "sjr")}.`;
          sjrStatusEl.classList.remove("error");
          refreshImportStatus();
          return;
        }
        // The message may have timed out while the worker kept
        // going and stored the file late: re-check the store
        // before reporting a failure.
        try {
          const meta2 = await getStore().getMeta();
          if (DATA.sjrFilesCoverYear(meta2, year)) {
            const file2 = meta2.sjrFiles.find((f) => DATA.sjrFileYear(f) === year);
            // The year's own rows, not the total across all saved
            // years (28 Nov 2026: this line used to report the
            // store total, e.g. 538,583 rows, as "rows for 2017").
            sjrStatusEl.textContent = `SJR data: ${file2.rows} rows for ${year}, saved from the browser download. ${DATA.validUntilText(file2.importedAt, "sjr")}.`;
            sjrStatusEl.classList.remove("error");
            refreshImportStatus();
            return;
          }
        } catch (err) { /* fall through to the failure message */ }
      }
      // Every failure now names its real reason and the one
      // working next step: open the SJR download page, download
      // the CSV for this year, then use Import SJR file below.
      // "challenge" = the human check never cleared in the tab;
      // anything else = the CSV fetch itself failed, and the
      // worker's detail says why (wrong year, timeout, ...).
      const failReason = res && res.detail ? DATA.sjrBlockReason(res.detail) : "";
      sjrStatusEl.textContent = res && res.error === "challenge"
        ? `SJR asked for a human check that did not clear. Tap “Open SJR download page”, download the CSV for ${year}, then use Import SJR file below.`
        : `${failReason ? failReason + ". " : "SJR blocked the download (bot check). "}Tap “Open SJR download page”, download the CSV for ${year}, then use Import SJR file below.`;
      sjrStatusEl.classList.add("error");
      refreshImportStatus();
    } finally {
      sjrFetchBtn.disabled = false;
      // The shared SJR tab is done being used by this fetch:
      // close it now instead of leaving it for the next sweep.
      sendSweepTabs();
    }
  });
}

// "Open SJR download page": the one-click manual fallback when
// the automatic fetch is blocked. Opens the SJR journal ranking
// page for the chosen year in a VISIBLE tab, so the user can
// pass the human check themselves and download the CSV, then
// import it with "Choose SJR file" + "Import SJR file" below.
if (sjrOpenPageBtn) {
  sjrOpenPageBtn.addEventListener("click", () => {
    const year = parseInt(sjrYearEl.value, 10) || new Date().getFullYear() - 1;
    const url = `https://www.scimagojr.com/journalrank.php?year=${year}`;
    if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.create) {
      chrome.tabs.create({ url, active: true });
    } else {
      window.open(url, "_blank");
    }
    sjrStatusEl.textContent = `Opened the SJR download page for ${year}. Download the CSV, then use Import SJR file below.`;
    sjrStatusEl.classList.remove("error");
  });
}

// "Get WoS category (free)": re-check the category for the
// article shown above, from the free public MJL search. The
// answer is stored, so the next lookup for the journal is instant.
if (mjlFetchBtn) {
  mjlFetchBtn.addEventListener("click", async () => {
    if (!lastShown || !lastShown.data || !lastShown.data.issns || !lastShown.data.issns.length) {
      mjlStatusEl.textContent = "Look up an article first, then tap this button.";
      return;
    }
    mjlStatusEl.textContent = "Checking the free WoS list…";
    await updateWosCategory(lastShown.data, lastShown.rank);
    mjlStatusEl.textContent = "WoS category checked for the article above.";
    refreshImportStatus();
  });
}

clearDataBtn.addEventListener("click", async () => {
  if (!window.confirm("Clear all imported data? This deletes every imported JCR, SJR and WoS row from the extension.")) return;
  try {
    await getStore().clear();
    refreshImportStatus();
    jcrStatusEl.textContent = "No JCR data yet. Import a JCR export to see quartiles and Impact Factors.";
    sjrStatusEl.textContent = "No SJR data imported yet.";
    mjlStatusEl.textContent = "No WoS list imported yet.";
    // The last-lookup snapshot goes with the data (3 Dec
    // 2026): the stored card claimed a quartile the cleared
    // store can no longer support, so the snapshot is
    // removed and the on-screen card is put away. A
    // reopened panel opens clean instead of restoring a
    // rank whose source data is gone, and the open panel
    // stops showing a quartile with nothing behind it.
    // (The restore itself already re-reads the rank via
    // safeGetRank and never trusts the snapshot's rank;
    // this is the half that was missing: Clear left the
    // snapshot and the card in place.)
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      try { chrome.storage.local.remove("lastLookup"); } catch (err) { /* ignore */ }
    }
    lastShown = null;
    if (resultEl) { resultEl.hidden = true; resultEl.innerHTML = ""; }
    if (copyResultBtn) copyResultBtn.hidden = true;
    if (skeletonEl) skeletonEl.hidden = true;
  } catch (err) {
    jcrStatusEl.textContent = `Could not clear the data: ${err.message}`;
  }
});

// ---------- Batch progress: saved after every row, resumable ----------
// A batch runs in the side-panel page: if the panel closes, the
// tab reloads, or the browser restarts mid-batch, the in-page
// loop dies. The rows already checked are saved to
// chrome.storage.local after every row, so the panel can offer
// to resume from the exact row it stopped at instead of starting
// over. The saved state is validated by DATA.batchResumePoint
// (rows + results must agree), and cleared when the batch
// finishes. Batch data never lives only in a global.
function saveBatchState(rows, results, nextIndex, elapsedMs) {
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
  try {
    chrome.storage.local.set({ batchState: { rows: rows, results: results, nextIndex: nextIndex, elapsedMs: elapsedMs || 0, savedAt: new Date().toISOString() } });
  } catch (err) { /* storage unavailable: the batch still runs, resume just will not be offered */ }
}
function clearBatchState() {
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
  try { chrome.storage.local.remove("batchState"); } catch (err) { /* ignore */ }
}

// Set by the user tapping "Stop batch": the loop finishes the
// row it is on, then stops. Partial results are real results,
// so the download is shown, labelled partial in the status.
let batchStopRequested = false;
let pendingBatchState = null;
// Batch entry state (28 Nov 2026): whether a batch loop is
// running, and whether the user asked to start a new batch
// instead of resuming the saved one. updateBatchEntryVisibility
// below is the only place that shows or hides the picker,
// the test-set button, the new-batch control, and the Run
// button's disabled state — see DATA.batchEntryState.
let batchRunning = false;
let batchNewMode = false;
let batchNewFileChosen = false;
// Stopped-batch line pieces (3 Dec 2026): when a batch is
// stopped, the stopped branch stores the line's opening
// ("Batch stopped at N of M articles in T — results are
// partial. ") and any SJR recovery clause here. A manual WoS
// re-check rebuilds the stopped line from them with fresh
// WoS counts instead of flipping the phase to "done" and
// wiping the line. Both empty when no batch is stopped.
let batchStoppedLinePrefix = "";
let batchStoppedLineRecovery = "";

function offerBatchResume(saved) {
  const next = DATA.batchResumePoint(saved);
  if (next < 0) return false;
  pendingBatchState = saved;
  batchFileRows = saved.rows;
  if (batchFileNameEl) batchFileNameEl.textContent = "Saved batch: " + saved.rows.length + " articles.";
  batchStatusEl.textContent = `Batch stopped at ${next} of ${saved.rows.length} articles. Resume to continue from where it stopped.`;
  updateBatchEntryVisibility();
  return true;
}

// Does a saved batch belong to the rows currently loaded?
// Returns { startIndex, existingResults, saved } or null.
function savedBatchResumeArgs() {
  const saved = pendingBatchState;
  if (!saved || !batchFileRows) return null;
  const next = DATA.batchResumePoint(saved);
  if (next < 0) return null;
  if (!DATA.batchRowsMatch(saved.rows, batchFileRows)) return null;
  return { startIndex: next, existingResults: saved.results, saved };
}

// Resume the saved batch for the currently loaded rows, if
// there is one. Shared by the Run button and the test-set
// button (28 Nov 2026: the Run button used to restart from
// article 1 even with a saved batch of 65 articles on
// screen). Returns true when it resumed.
async function resumeSavedBatch() {
  const args = savedBatchResumeArgs();
  if (!args) return false;
  pendingBatchState = null;
  batchStatusEl.textContent = `Resuming batch at article ${args.startIndex + 1} of ${args.saved.rows.length}…`;
  await runBatch(args.saved.rows, { startIndex: args.startIndex, existingResults: args.existingResults, elapsedMs: args.saved.elapsedMs || 0 });
  return true;
}

// The Run button says what it will do (28 Nov 2026): when it
// will resume a saved batch it reads as a resume, with the
// article it continues from; only a genuine fresh start reads
// as upload/check-all. A button label must always name the
// action it will actually take. While the user is picking a
// new file instead of resuming, the Run button will upload
// the new file, so it reads as a fresh start even though a
// saved batch still waits.
function updateBatchRunButton() {
  if (!batchRunBtn) return;
  const args = batchNewMode ? null : savedBatchResumeArgs();
  batchRunBtn.textContent = args
    ? `Resume batch, from article ${args.startIndex + 1} of ${args.saved.rows.length}`
    : "Upload and check all articles";
}

// The single owner of the batch entry controls (28 Nov 2026):
// the Run button is the ONLY resume control — the separate
// "Resume batch" button is gone, it used to show next to a
// Run button that already read as a resume. The file picker
// and the test-set button hide completely once a batch has
// started (running, or stopped with a resume waiting), and
// come back only for a fresh start, after a batch finishes,
// or in new-batch mode. Run stays disabled until a file is
// chosen. Called after every state change; the rule itself
// lives in DATA.batchEntryState (jcr.js) and is unit-tested.
function updateBatchEntryVisibility() {
  const args = savedBatchResumeArgs();
  const state = DATA.batchEntryState({
    running: batchRunning,
    hasResume: !!args,
    newMode: batchNewMode,
    hasRows: !!(batchFileRows && batchFileRows.length),
    newFileChosen: batchNewFileChosen,
  });
  if (batchFileControlsEl) batchFileControlsEl.hidden = state.pickerHidden;
  if (batchTestsetBtn) {
    batchTestsetBtn.hidden = state.testsetHidden;
    batchTestsetBtn.disabled = batchRunning;
  }
  if (batchNewBtn) batchNewBtn.hidden = state.newBatchHidden;
  if (batchRunBtn) batchRunBtn.disabled = state.runDisabled;
  // Empty state that guides (30 Nov 2026): while Run is
  // disabled because no file is chosen yet, say so under the
  // button. Hidden once a file is chosen, while a batch runs,
  // and whenever a resume is offered (Run is enabled then).
  if (batchRunHintEl) {
    const needsFile = batchNewMode ? !batchNewFileChosen : !(batchFileRows && batchFileRows.length);
    batchRunHintEl.hidden = !(state.runDisabled && !batchRunning && needsFile);
  }
  updateBatchRunButton();
}

// "Start a new batch instead": on a stopped batch, reveal the
// file picker (and the test-set button) so the user can pick
// a new file and start over. The saved batch stays available
// until the new file replaces it: picking the same file
// again restores the resume offer, picking a different valid
// file clears it. The picker input is cleared first, so
// picking the same file again still fires a change event.
if (batchNewBtn) {
  batchNewBtn.addEventListener("click", () => {
    // Starting over also winds down a running WoS pass (2 Dec
    // 2026): the pass checks batchStopRequested between rows,
    // so no new MJL tab fetch starts for the old batch. The
    // flag is cleared by the next runBatch.
    batchStopRequested = true;
    batchNewMode = true;
    batchNewFileChosen = false;
    if (batchFileEl) batchFileEl.value = "";
    if (batchFileNameEl) batchFileNameEl.textContent = "No file chosen.";
    updateBatchEntryVisibility();
  });
}
if (batchStopBtn) {
  batchStopBtn.addEventListener("click", () => {
    batchStopRequested = true;
    batchStopBtn.disabled = true;
    batchStopBtn.textContent = "Stopping…";
  });
}
// Offer a resume when the panel opens with an unfinished batch
// saved (panel closed mid-batch, or browser restarted).
if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
  chrome.storage.local.get("batchState", (result) => {
    const saved = result && result.batchState;
    if (saved) offerBatchResume(saved);
  });
}

// ---------- Batch: upload a list of articles ----------
let batchResults = [];
let batchFileRows = null;

batchFileEl.addEventListener("change", async () => {
  const file = batchFileEl.files && batchFileEl.files[0];
  batchFileNameEl.textContent = file ? file.name : "No file chosen.";
  // The saved batch survives until a valid file replaces it:
  // a wrong file, a read error, clearing the picker, or a
  // file with no usable rows must NOT wipe the resume point
  // (28 Nov 2026: picking a wrong file by mistake used to
  // destroy the saved batch for good). The saved batch is
  // cleared only by a valid different file, or by a valid
  // same file in new-batch mode (3 Dec 2026), and the status
  // says so.
  const previousSaved = pendingBatchState;
  batchFileRows = null;
  if (!file) { updateBatchEntryVisibility(); return; }
  const typeError = wrongTypeMessage(file, ARTICLE_FILE_TYPES, "the article list");
  if (typeError) {
    batchStatusEl.textContent = typeError;
    batchStatusEl.classList.add("error");
    updateBatchEntryVisibility();
    return;
  }
  try {
    const text = await readSpreadsheetFile(file);
    const parsed = DATA.parseArticleListText(text);
    batchFileRows = parsed.rows;
    // A valid file starts a new batch: the old problems list
    // belongs to the previous batch.
    if (batchProblemsEl) { batchProblemsEl.hidden = true; batchProblemsEl.innerHTML = ""; }
    // "Start a new batch" always wins (3 Dec 2026): in new-batch
    // mode the same file starts fresh and the saved batch is
    // discarded, instead of restoring the resume. Without it,
    // the old rule stands: the same file restores the resume,
    // a different file starts fresh.
    const fileDecision = (parsed.rows.length && previousSaved) ? DATA.batchFreshStartDecision({
      newMode: batchNewMode,
      rowsMatch: DATA.batchRowsMatch(previousSaved.rows, parsed.rows),
      hasSaved: true,
    }) : { resume: false, clearSaved: false };
    if (parsed.rows.length && previousSaved && fileDecision.resume) {
      // Re-picking the saved batch's file restores the resume:
      // new-batch mode ends, the Run button goes back to the
      // resume label, and the picker hides again.
      pendingBatchState = previousSaved;
      batchNewMode = false;
      batchNewFileChosen = false;
      const next = DATA.batchResumePoint(previousSaved);
      batchStatusEl.textContent = `${parsed.rows.length} article(s) in ${file.name}. Saved batch matches this file — press “Resume batch, from article ${next + 1} of ${parsed.rows.length}” to continue.`;
    } else if (parsed.rows.length) {
      // A valid file replaces the saved batch; a file with no
      // usable rows leaves it alone (see the note above).
      // New-batch mode stays on here when it was on: ending it
      // would hand the Run button back to the resume label.
      pendingBatchState = null;
      batchNewFileChosen = true;
      if (previousSaved) {
        clearBatchState();
        batchStatusEl.textContent = batchNewMode
          ? `${parsed.rows.length} article(s) in ${file.name}. Starting fresh from article 1, saved batch discarded. Press “Upload and check all articles”.`
          : `${parsed.rows.length} article(s) in ${file.name}. Different file from the saved batch — starting fresh. Press “Upload and check all articles”.`;
      } else {
        batchStatusEl.textContent = `${parsed.rows.length} article(s) in ${file.name}. Press “Upload and check all articles”.`;
      }
    } else {
      batchStatusEl.textContent = `No articles found in ${file.name}. ${parsed.warnings.join(" ")} Check the columns: title, journal, year, DOI.`;
    }
    batchStatusEl.classList.toggle("error", !parsed.rows.length);
    updateBatchEntryVisibility();
  } catch (err) {
    batchStatusEl.textContent = `Could not read ${file.name}: ${err.message}`;
    batchStatusEl.classList.add("error");
    updateBatchEntryVisibility();
  }
});

function batchRowToResult(row, found, rank, note, sjrState) {
  const data = found ? found.data : null;
  return {
    title: (data && data.title) || row.title || "",
    journal: (data && data.journal) || row.journal || "",
    year: (data && data.year) || (row.year ? String(row.year) : ""),
    issn: (data && data.issn) || (row.issn ? DATA.formatIssn(row.issn) : ""),
    issns: (data && data.issns) || (row.issn ? [row.issn] : []),
    doi: (data && data.doi) || row.doi || "",
    rank: rank || { source: "none", quartile: "", jif: null, wosCategory: "" },
    note: note || "",
    // Row outcome for the CSV "Status / note" column and the
    // finished summary: "found", "duplicate" (same DOI as an
    // earlier row), or "not-found" with notFoundKind naming why
    // ("no-title-match" / "no-doi-record" / "no-doi-or-title" /
    // "network"). No skipped row is left unexplained.
    status: found ? "found" : "not-found",
    notFoundKind: "",
    // Whether the WoS pass gave this row a DEFINITIVE answer
    // (a category, or a stable not-indexed). Errors and timeouts
    // leave it false, so the manual re-check button stays
    // available for exactly those rows.
    wosChecked: false,
    // How this row's SJR year was obtained ("ready" = already
    // stored, "fetched" = fresh download, "blocked" etc.) — the
    // SJR cell says so instead of going blank.
    sjrState: sjrState || "",
  };
}

// No per-row table in the panel (user, 27 Nov 2026: the long
// table just makes scrolling too much). Batch results live only
// in the downloaded CSV — see DATA.resultsToCsv.

// Single SJR tag under the batch status: ONE label that is
// replaced each time a year's data resolves — never a paragraph
// listing every saved year (user, 27 Nov 2026). The tag lives
// in the status area only, never in the article results. It
// shows only the plain outcome, no seconds: the per-year timer
// was removed 28 Nov 2026, once the diagnosis was done.
function updateBatchSjrStatus(outcomes) {
  if (batchSjrStatusEl) batchSjrStatusEl.textContent = DATA.sjrLatestPlainOutcomeText(outcomes);
}

// SJR-poor row recovery (3 Dec 2026): a row checked while
// its year's SJR file was still fetching or blocked keeps a
// blank SJR even after the file lands, because the row loop
// never looks again. Once the years have landed (batch end,
// or a stop after the WoS pass), re-run getRank for every
// found row whose rank.source is "none" and whose year is
// now covered by a stored SJR file, and write the recovered
// rank into the stored result. The "Not ranked" note is
// dropped when a rank is recovered, so the CSV says what
// the row really is. Returns how many ranks were recovered.
// A "none" rank for a year still uncovered stays blank:
// that year genuinely has no SJR data yet, not a missed
// fetch.
async function recoverMissingSjrRanks() {
  let recovered = 0;
  let meta = null;
  try { meta = await getStore().getMeta(); } catch (err) { return 0; }
  for (const r of batchResults) {
    if (!r || (r.status !== "found" && r.status !== "duplicate") || !r.rank || r.rank.source !== "none") continue;
    const year = parseInt(r.year, 10);
    if (!year || !DATA.sjrFilesCoverYear(meta, year)) continue;
    const issns = (r.issns && r.issns.length) ? r.issns : (r.issn ? [r.issn] : []);
    if (!issns.length) continue;
    let rank = null;
    try { rank = await safeGetRank(issns, year); } catch (err) { rank = null; }
    if (rank && rank.source === "SJR") {
      r.rank = rank;
      r.sjrState = "ready";
      if (r.note) {
        r.note = r.note.replace(". Not ranked (not in WoS or Scopus)", "").replace("Not ranked (not in WoS or Scopus)", "").trim();
      }
      recovered++;
    }
  }
  return recovered;
}

async function runBatch(rows, opts) {
  const startIndex = (opts && opts.startIndex) | 0;
  const resuming = startIndex > 0 && opts && Array.isArray(opts.existingResults);
  batchResults = resuming ? opts.existingResults.slice() : [];
  // This page now owns the shared batch live state: the full
  // tab follows it (see saveBatchLiveState).
  batchLiveOwner = true;
  // A fresh run discards any saved state from an earlier batch;
  // a resume keeps it until this run finishes or stops again.
  if (!resuming) clearBatchState();
  pendingBatchState = null;
  batchRunning = true;
  batchNewMode = false;
  batchNewFileChosen = false;
  batchStopRequested = false;
  batchStoppedLinePrefix = "";
  batchStoppedLineRecovery = "";
  if (batchStopBtn) { batchStopBtn.hidden = false; batchStopBtn.disabled = false; batchStopBtn.textContent = "Stop batch"; }
  // No per-row table in the panel: during a batch the panel shows
  // only the status line and progress bar. The results section
  // (download button) stays hidden until the whole file finishes.
  batchResultsEl.hidden = true;
  // The problems list belongs to the previous batch: hide it
  // while this one runs, it is rebuilt when this one finishes.
  if (batchProblemsEl) { batchProblemsEl.hidden = true; batchProblemsEl.innerHTML = ""; }
  batchProgressEl.hidden = false;
  setBatchPhase("checking");
  // The pill shows the article being checked, not the finished
  // count: at row start the status says "Checking article N"
  // and the pill must say "N of M" too, or it reads behind
  // (30 Nov 2026: status 11, pill 10). The finished count
  // still belongs in the completion line at the end.
  setBatchProgress(Math.min(startIndex + 1, rows.length), rows.length);
  // The download button must not be there until the whole file
  // finishes: hiding it here also hides the previous batch's
  // button when a new batch starts.
  batchDownloadBtn.hidden = true;
  if (batchMjlBtn) batchMjlBtn.hidden = true;
  if (batchMjlNoteEl) batchMjlNoteEl.textContent = "";
  if (batchSjrStatusEl) batchSjrStatusEl.textContent = "";
  updateBatchEntryVisibility();
  let resolvedDoi = 0, found = 0;
  const seenDois = new Map(); // DOI -> first row number (Scholar lists some works twice)
  // On resume, rebuild the duplicate map from the rows already
  // checked, so a resumed row is not counted as new.
  if (resuming) batchResults.forEach((r, idx) => {
    const k = (r.doi || "").toLowerCase();
    if (k && !seenDois.has(k)) seenDois.set(k, idx + 1);
  });
  const sjrYearOutcomes = new Map(); // year -> ensureSjrYear outcome (one attempt per distinct year)
  // Prefetch SJR for every distinct year in the file, in
  // parallel (at most 3 at once): the years are in the rows
  // themselves, so the fetches start before the first row is
  // checked instead of one year at a time as rows arrive.
  // ensureSjrYear dedupes per year, so the row loop reuses the
  // same in-flight promise. Fire and forget: the row loop
  // awaits the year it needs, and the outcomes land in the
  // same map the tag reads.
  const batchYears = [...new Set(rows.map((r) => r.year).filter((y) => y && parseInt(y, 10) <= sjrLatestYear()))];
  let prefetchIdx = 0;
  const prefetchNext = () => {
    if (prefetchIdx >= batchYears.length) return Promise.resolve();
    const y = batchYears[prefetchIdx++];
    return ensureSjrYear(y).then((o) => {
      sjrYearOutcomes.set(y, o);
      updateBatchSjrStatus(sjrYearOutcomes);
      saveBatchLiveState(false);
    }).catch(() => {}).then(prefetchNext);
  };
  for (let k = 0; k < 3; k++) prefetchNext();
  let finished = false;
  let stopped = false;
  // Batch completion time (28 Nov 2026): the clock starts when
  // this run starts. On a resume it continues from the elapsed
  // time already saved, so the pause between stop and resume
  // does not count — only the time the batch actually ran.
  const batchElapsedBaseMs = (opts && opts.elapsedMs) || 0;
  const batchSegmentStartedAt = Date.now();
  const batchElapsedMs = () => batchElapsedBaseMs + (Date.now() - batchSegmentStartedAt);
  try {
  for (let i = startIndex; i < rows.length; i++) {
    const row = rows[i];
    setBatchStatus("Checking article " + (i + 1) + " of " + rows.length + ": " + String(row.title || "").slice(0, 60) + "…");
    setBatchProgress(i + 1, rows.length);
    saveBatchLiveState(false);
    let result;
    try {
      let article = null;
      let notFoundReason = null; // { kind, detail } — every
      // skipped row keeps its real reason, through to the CSV.
      if (row.doi) {
        const byDoi = await fetchArticleByDoi(row.doi);
        if (byDoi && byDoi.data) { article = byDoi; resolvedDoi++; }
        else if (byDoi && byDoi.notFound) {
          notFoundReason = byDoi.reason === "no-record"
            ? { kind: "no-doi-record", detail: "no record for this DOI in Crossref or OpenAlex" }
            : { kind: "network", detail: "could not reach Crossref or OpenAlex to check this DOI" };
        }
      }
      if (!article && row.title) {
        const byTitle = await fetchArticleByTitle(row.title, row.journal, row.year);
        if (byTitle && byTitle.data) { article = byTitle; resolvedDoi++; }
        else if (byTitle && byTitle.notFound) {
          // Scholar list titles are sometimes truncated on the
          // profile page — a truncated title can never match, so
          // say so instead of a bare "not found". A network
          // failure is not a no-match (3 Dec 2026): the search
          // could not complete, so the row is marked "network"
          // and retried once at batch end instead of frozen as
          // "article doesn't exist". The 0.40 overlap guard is
          // untouched.
          const truncated = /[…\u2026]$|\.\.\.$/.test(String(row.title || "").trim());
          notFoundReason = byTitle.reason === "network"
            ? { kind: "network", detail: "title search could not complete (network error), retried at batch end" }
            : {
            kind: "no-title-match",
            detail: "no title match" + (byTitle.bestOverlap
              ? " (best " + byTitle.bestOverlap.toFixed(2) + " overlap, needs 0.40)"
              : " (no candidates returned)") + (truncated ? " — title looks truncated, try the full title" : ""),
          };
        }
      }
      if (!article && !row.doi && !row.title) {
        notFoundReason = { kind: "no-doi-or-title", detail: "row has no DOI and no title to search" };
      }
      if (article) {
        found++;
        const issns = (article.data.issns && article.data.issns.length)
          ? article.data.issns
          : (row.issn ? [row.issn] : []);
        const year = article.data.year ? parseInt(article.data.year, 10) : (row.year || null);
        let rank = (issns.length && year) ? await safeGetRank(issns, year) : null;
        let sjrState = "";
        if (rank && rank.source === "SJR") sjrState = "ready";
        else if (rank && rank.source === "JCR") sjrState = "jcr";
        // No SJR row for this row's publication year? Fetch that
        // year now — the year comes from the article, never from
        // the user. ensureSjrYear fetches each distinct year once
        // per run and skips years already stored; a year already
        // tried in this run (e.g. blocked) is NOT tried again,
        // so a blocked year does not open one SJR tab per article.
        // DATA.resolveBatchSjrRank also awaits a year the
        // prefetch is still fetching and re-reads the rank once
        // it lands, instead of keeping a blank SJR for a year
        // that was only seconds away.
        if (rank && rank.source === "none" && year) {
          // The row waits on this year's SJR file: name the
          // phase and pulse the bar until the fetch lands, then
          // back to checking. A stored year resolves at once,
          // so the phase never paints.
          setBatchPhase("sjr", year);
          const resolved = await DATA.resolveBatchSjrRank(safeGetRank, ensureSjrYear, sjrYearOutcomes, issns, year, rank, sjrYearCoveredNow);
          setBatchPhase("checking");
          rank = resolved.rank;
          sjrState = resolved.sjrState;
          updateBatchSjrStatus(sjrYearOutcomes);
          saveBatchLiveState(false);
        }
        let note = article.resolvedBy || "Found by DOI";
        const doiKey = (article.data.doi || "").toLowerCase();
        let isDuplicate = false;
        if (doiKey) {
          if (seenDois.has(doiKey)) {
            isDuplicate = true;
            note = (note ? note + ". " : "") + `Same article as row ${seenDois.get(doiKey)} (same DOI) — Scholar lists it twice`;
          } else {
            seenDois.set(doiKey, i + 1);
          }
        }
        result = batchRowToResult(row, article, rank, note, sjrState);
        if (isDuplicate) result.status = "duplicate";
      } else {
        result = batchRowToResult(row, null, null, "Not found — " + (notFoundReason ? notFoundReason.detail : "no record in Crossref or OpenAlex"));
        result.notFoundKind = notFoundReason ? notFoundReason.kind : "no-title-match";
      }
    } catch (err) {
      result = batchRowToResult(row, null, null, "Network error: " + String(err.message || err));
      result.notFoundKind = "network";
    }
    batchResults.push(result);
    // Persist after every row: if the panel closes, the tab
    // reloads, or the browser restarts, the rows already checked
    // survive in chrome.storage.local and the batch can resume
    // from the next row instead of starting over. The elapsed
    // time rides along, so a resumed batch's completion line
    // counts the whole batch, not just the last run.
    saveBatchState(rows, batchResults, i + 1, batchElapsedMs());
    // No table row: the panel just counts — "12 of 65 articles
    // done" — and the per-row results live only in the CSV.
    setBatchStatus(`${i + 1} of ${rows.length} articles done`);
    await sleep(500); // polite pacing for the Crossref polite pool
    // Stop finishes the row it is on, then stops here.
    if (batchStopRequested) { stopped = true; break; }
  }
    finished = true;
  } finally {
    // The batch is still "running" through the WoS pass in the
    // stopped/finished branches below, so the entry controls
    // stay hidden and Run stays disabled until the branch ends
    // and sets batchRunning = false.
    updateBatchEntryVisibility();
  }
  if (!finished) {
    // The loop stopped early (unexpected error outside a row):
    // results are incomplete, so the download stays hidden.
    // The rows already checked are still saved: offer the
    // resume again, or the Run button would restart from
    // article 1 and wipe them (28 Nov 2026).
    batchRunning = false;
    setBatchPhase("stopped");
    setBatchStatus("Batch stopped early — results are incomplete, download is hidden.");
    saveBatchLiveState(true);
    sendSweepTabs();
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get("batchState", (result) => {
        const saved = result && result.batchState;
        if (saved) offerBatchResume(saved);
      });
    }
    updateBatchEntryVisibility();
    return;
  }
  if (stopped) {
    // Stopped by the user: partial results are real results, so
    // the WoS pass runs over them too (27 Nov 2026: the
    // download is shown only once WoS categories are fetched),
    // but the pass winds down on the same stop (2 Dec 2026):
    // no new journal is checked once the flag is set, and the
    // stopped line says the pass stopped early. Then the
    // download is shown and the saved state offers resume from
    // the next row. The state stays saved until the batch
    // finishes or a new file replaces it.
    if (batchStopBtn) batchStopBtn.hidden = true;
    batchResultsEl.hidden = false;
    // The button stays hidden while the automatic WoS pass
    // runs (28 Nov 2026): it is a manual re-check, shown only
    // after the pass, and only when rows still need a check
    // (updateBatchMjlButton below).
    if (batchMjlBtn) { batchMjlBtn.hidden = true; batchMjlBtn.disabled = true; }
    setBatchProgress(batchResults.length, rows.length);
    const stoppedPrefix = `Batch stopped at ${batchResults.length} of ${rows.length} articles — results are partial.`;
    setBatchStatus(stoppedPrefix + " Fetching WoS categories…");
    setBatchPhase("wos");
    const wosStopped = await fetchBatchWoSCategories((p) => {
      // The bar moves with the WoS pass too (28 Nov 2026): it
      // used to stay full from the article phase and not move
      // at all while WoS categories were fetching.
      if (p.total > 0) setBatchProgress(p.checked, p.total);
      setBatchStatus(stoppedPrefix + " " + DATA.wosProgressText(p.checked, p.total, p.hecFound, p.cached));
    }, { shouldStop: () => batchStopRequested });
    // SJR-poor rows get their rank once the years have landed
    // (3 Dec 2026): the stop may have caught rows checked
    // while their year was still fetching, so re-read them
    // before the partial CSV is offered, and keep the
    // recovered ranks in the saved state for the resume.
    const sjrRecovered = await recoverMissingSjrRanks();
    if (sjrRecovered) saveBatchState(rows, batchResults, batchResults.length, batchElapsedMs());
    // Back to the partial article fraction once the pass ends.
    setBatchProgress(batchResults.length, rows.length);
    setBatchPhase("stopped");
    batchDownloadBtn.hidden = false;
    updateBatchMjlButton();
    // The stopped line carries the time the batch actually ran
    // (28 Nov 2026), matching the finished completion line.
    // Its opening and any SJR recovery clause are kept in
    // batchStoppedLinePrefix / batchStoppedLineRecovery, so
    // a manual WoS re-check can rebuild the stopped line
    // with fresh WoS counts instead of flipping the phase
    // to "done" (3 Dec 2026).
    batchStoppedLinePrefix = `Batch stopped at ${batchResults.length} of ${rows.length} articles in ${DATA.formatBatchDuration(batchElapsedMs())} — results are partial. `;
    batchStoppedLineRecovery = sjrRecovered ? ` ${sjrRecovered} SJR rank${sjrRecovered === 1 ? "" : "s"} recovered once the data landed.` : "";
    setBatchStatus(batchStoppedLinePrefix + DATA.wosPassText(wosStopped) + batchStoppedLineRecovery + " Resume to continue from where it stopped.");
    // The Import section must show what the pass actually
    // saved, not the text from when the panel opened.
    refreshImportStatus();
    saveBatchLiveState(true);
    sendSweepTabs();
    pendingBatchState = { rows: rows, results: batchResults.slice(), nextIndex: batchResults.length, elapsedMs: batchElapsedMs(), savedAt: new Date().toISOString() };
    batchRunning = false;
    updateBatchEntryVisibility();
    saveBatchLiveState(true);
    return;
  }
  // Finished: no resume state to keep.
  clearBatchState();
  batchStoppedLinePrefix = "";
  batchStoppedLineRecovery = "";
  if (batchStopBtn) batchStopBtn.hidden = true;
  batchResultsEl.hidden = false;
  // The button stays hidden while the automatic WoS pass runs
  // (28 Nov 2026): it is a manual re-check, shown only after
  // the pass, and only when rows still need a check
  // (updateBatchMjlButton below).
  if (batchMjlBtn) { batchMjlBtn.hidden = true; batchMjlBtn.disabled = true; }
  setBatchProgress(rows.length, rows.length);
  updateBatchSjrStatus(sjrYearOutcomes);
  // Network rows get one retry at batch end (3 Dec 2026):
  // a search that never completed must not freeze an
  // article as not found. A row that still fails keeps its
  // network reason and stays in the problems list, so it is
  // listed distinctly from a genuine no-match. The retry
  // re-runs the row's own DOI first, then its title, and
  // rebuilds the result exactly as the row loop does
  // (rank, SJR state, duplicate check).
  let networkRetried = 0, networkFixed = 0;
  const networkRows = batchResults.filter((r) => r && r.status === "not-found" && r.notFoundKind === "network");
  if (networkRows.length) setBatchStatus(`Retrying ${networkRows.length} network row${networkRows.length === 1 ? "" : "s"}…`);
  for (let i = 0; i < batchResults.length; i++) {
    const r = batchResults[i];
    if (!r || r.status !== "not-found" || r.notFoundKind !== "network") continue;
    const row = rows[i];
    if (!row) continue;
    networkRetried++;
    let article = null;
    try {
      if (row.doi) {
        const byDoi = await fetchArticleByDoi(row.doi);
        if (byDoi && byDoi.data) article = byDoi;
      }
      if (!article && row.title) {
        const byTitle = await fetchArticleByTitle(row.title, row.journal, row.year);
        if (byTitle && byTitle.data) article = byTitle;
      }
    } catch (err) { article = null; }
    if (!article) continue;
    networkFixed++;
    const issns = (article.data.issns && article.data.issns.length) ? article.data.issns : (row.issn ? [row.issn] : []);
    const year = article.data.year ? parseInt(article.data.year, 10) : (row.year || null);
    let rank = (issns.length && year) ? await safeGetRank(issns, year) : null;
    let sjrState = "";
    if (rank && rank.source === "SJR") sjrState = "ready";
    else if (rank && rank.source === "JCR") sjrState = "jcr";
    if (rank && rank.source === "none" && year) {
      const resolved = await DATA.resolveBatchSjrRank(safeGetRank, ensureSjrYear, sjrYearOutcomes, issns, year, rank, sjrYearCoveredNow);
      rank = resolved.rank;
      sjrState = resolved.sjrState;
    }
    let note = article.resolvedBy || "Found by DOI";
    const doiKey = (article.data.doi || "").toLowerCase();
    let isDuplicate = false;
    if (doiKey) {
      if (seenDois.has(doiKey)) {
        isDuplicate = true;
        note = (note ? note + ". " : "") + `Same article as row ${seenDois.get(doiKey)} (same DOI). Scholar lists it twice`;
      } else {
        seenDois.set(doiKey, i + 1);
      }
    }
    const result = batchRowToResult(row, article, rank, note, sjrState);
    if (isDuplicate) result.status = "duplicate";
    batchResults[i] = result;
  }
  // SJR-poor rows get their rank once the years have landed
  // (3 Dec 2026): a row checked while its year was still
  // fetching or blocked is re-read now, so a transient
  // fetch failure does not become permanent data loss.
  const sjrRecovered = await recoverMissingSjrRanks();
  // The summary adds up: found rows split into JCR / SJR /
  // found-but-no-ranking, then every not-found row broken down
  // by its real reason, then duplicates named separately.
  const foundRows = batchResults.filter((r) => r.status === "found" || r.status === "duplicate");
  const jcrCount = foundRows.filter((r) => r.rank && r.rank.source === "JCR").length;
  const sjrCount = foundRows.filter((r) => r.rank && r.rank.source === "SJR").length;
  const noRankCount = foundRows.length - jcrCount - sjrCount;
  const notFoundText = DATA.notFoundBreakdown(batchResults);
  const dupCount = batchResults.filter((r) => r.status === "duplicate").length;
  let batchSummary = `Done: ${rows.length} articles. ${foundRows.length} found (${jcrCount} JCR, ${sjrCount} SJR fallback, ${noRankCount} found but no ranking data)${notFoundText ? ", " + notFoundText : ""}.${dupCount ? ` ${dupCount} duplicate row${dupCount === 1 ? "" : "s"} of earlier rows.` : ""}`;
  // The summary stays honest about what the end-of-batch
  // passes recovered (3 Dec 2026): a recovered rank counts
  // in the found split above, and the clause names it.
  if (networkFixed) batchSummary += ` ${networkFixed} network row${networkFixed === 1 ? "" : "s"} found on retry.`;
  if (sjrRecovered) batchSummary += ` ${sjrRecovered} SJR rank${sjrRecovered === 1 ? "" : "s"} recovered once the data landed.`;
  // WoS categories fetch AUTOMATICALLY once the SJR phase
  // finishes — no click needed (27 Nov 2026). The download
  // stays hidden until this pass finishes, so the CSV never
  // has blank WoS columns because the fetch had not run.
  // The pass reports live progress in the same status area.
  setBatchStatus(batchSummary + " Fetching WoS categories…");
  setBatchPhase("wos");
  const wos = await fetchBatchWoSCategories((p) => {
    // The bar moves with the WoS pass too (28 Nov 2026): it
    // used to stay full from the article phase and not move at
    // all while WoS categories were fetching.
    if (p.total > 0) setBatchProgress(p.checked, p.total);
    setBatchStatus(batchSummary + " " + DATA.wosProgressText(p.checked, p.total, p.hecFound, p.cached));
  }, { shouldStop: () => batchStopRequested });
  setBatchProgress(rows.length, rows.length);
  setBatchPhase("done");
  batchDownloadBtn.hidden = false;
  updateBatchMjlButton();
  // The batch is done: the picker and the test-set button come
  // back, and Run is enabled again for the loaded file.
  batchRunning = false;
  updateBatchEntryVisibility();
  // One plain completion line (28 Nov 2026, user's word):
  // how many articles, in how much time. This is the only
  // time shown anywhere in the panel.
  setBatchStatus(batchSummary + " " + DATA.wosPassText(wos) + ` Completed ${rows.length} articles in ${DATA.formatBatchDuration(batchElapsedMs())}.`);
  // The Import section must show what the pass actually saved,
  // not the text from when the panel opened (the "not saved"
  // report, 28 Nov 2026: the rows WERE in the store, the
  // status line was never refreshed after the pass).
  refreshImportStatus();
  saveBatchLiveState(true);
  sendSweepTabs();
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.set({ lastBatch: batchResults });
  }
  // Problems-only list (30 Nov 2026): only the rows that need
  // a human, with a Paste DOI or article link fix per row. Found
  // rows stay in the CSV only.
  renderBatchProblems(batchResults);
}

// ---------- Problems-only list (30 Nov 2026) ----------
// After a batch finishes, only the rows that need a human
// show in the panel: not-found rows with their real reason
// and a "Paste DOI or article link" field that re-runs that
// one row. Found rows stay out of the panel, in the CSV only
// — the standing rule of no per-row table still holds.
function renderBatchProblems(results) {
  if (!batchProblemsEl) return;
  const problems = DATA.batchProblemRows(results || batchResults);
  if (!problems.length) {
    batchProblemsEl.hidden = true;
    batchProblemsEl.innerHTML = "";
    return;
  }
  batchProblemsEl.hidden = false;
  batchProblemsEl.innerHTML = "";
  const heading = document.createElement("p");
  heading.className = "problems-heading";
  heading.textContent = problems.length + (problems.length === 1 ? " article needs attention. " : " articles need attention. ") + "The rest are in the downloaded CSV.";
  batchProblemsEl.appendChild(heading);
  problems.forEach((p) => {
    const item = document.createElement("div");
    item.className = "problem-item";
    const titleEl = document.createElement("p");
    titleEl.className = "problem-title";
    titleEl.textContent = p.title || "(no title)";
    const metaEl = document.createElement("p");
    metaEl.className = "problem-meta";
    metaEl.textContent = [p.journal, p.year].filter(Boolean).join(" · ");
    const reasonEl = document.createElement("p");
    reasonEl.className = "problem-reason";
    reasonEl.textContent = p.reason;
    const rowEl = document.createElement("div");
    rowEl.className = "problem-fix";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "problem-doi";
    input.placeholder = "Paste DOI or article link";
    input.setAttribute("aria-label", "Paste DOI or article link for this article");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ghost";
    btn.textContent = "Re-check";
    const manualBtn = document.createElement("button");
    manualBtn.type = "button";
    manualBtn.className = "ghost";
    manualBtn.textContent = "Rank by journal and year";
    const status = document.createElement("span");
    status.className = "problem-status";
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      manualBtn.disabled = true;
      input.disabled = true;
      await recheckProblemRow(p.index, input.value.trim(), status);
      btn.disabled = false;
      manualBtn.disabled = false;
      input.disabled = false;
    });
    manualBtn.addEventListener("click", async () => {
      manualBtn.disabled = true;
      btn.disabled = true;
      input.disabled = true;
      await rankProblemRowByJournal(p.index, status);
      manualBtn.disabled = false;
      btn.disabled = false;
      input.disabled = false;
    });
    rowEl.appendChild(input);
    rowEl.appendChild(btn);
    rowEl.appendChild(manualBtn);
    rowEl.appendChild(status);
    item.appendChild(titleEl);
    if (metaEl.textContent) item.appendChild(metaEl);
    item.appendChild(reasonEl);
    item.appendChild(rowEl);
    batchProblemsEl.appendChild(item);
  });
}

// Resolve the text pasted into a problem row's fix field into a
// DOI (3 Dec 2026). A bare DOI or a doi.org link is used as-is;
// a publisher article URL goes through the same path as the
// single-lookup link mode (resolveDoiFromUrl), so a DOI in the
// URL itself needs no fetch and an OJS page resolves through its
// citation_doi tag. Returns { doi } on success, or { message }
// when the row must stay put with a plain explanation instead of
// re-checking. Never throws. resolveUrl is injectable for tests;
// callers pass nothing and get resolveDoiFromUrl.
async function resolveProblemRowDoi(pasted, resolveUrl) {
  const text = (pasted || "").trim();
  if (!text) return { doi: "" };
  const direct = extractDoi(text);
  if (direct) return { doi: direct };
  if (!/^https?:\/\//i.test(text)) return { doi: "" };
  const resolved = await (resolveUrl || resolveDoiFromUrl)(text);
  if (resolved && resolved.doi) return { doi: resolved.doi };
  if (resolved && resolved.blocked) return { message: "That publisher blocked the page read." };
  if (resolved && resolved.fetchFailed) return { message: "Could not fetch that page. Check the link and try again." };
  return { message: "No DOI found on that page." };
}

// Re-runs one problem row: the pasted DOI first, then the
// row's own DOI, then the title. Uses the same resolution
// building blocks as the batch loop (fetchArticleByDoi,
// fetchArticleByTitle, safeGetRank, resolveBatchSjrRank,
// batchRowToResult), then the same WoS pass for the fixed
// row. A fixed row leaves the problems list; a row that
// still fails stays, with the fresh reason.
async function recheckProblemRow(index, doiText, statusEl) {
  const row = (batchFileRows && batchFileRows[index]) || null;
  const stored = batchResults[index];
  if (!stored && !row) return;
  const title = row ? row.title : stored.title;
  const journal = row ? row.journal : stored.journal;
  const year = row ? row.year : stored.year;
  // The pasted fix may be a DOI or a publisher article link:
  // a link resolves first, and a link that yields no DOI stops
  // here with a plain message. The row is not re-rendered, so
  // the pasted link and the message stay on screen for a retry.
  let doi = "";
  if (doiText) {
    const resolved = await resolveProblemRowDoi(doiText);
    if (resolved.message) {
      if (statusEl) statusEl.textContent = resolved.message;
      return;
    }
    doi = resolved.doi;
  }
  if (!doi) doi = (row ? row.doi : stored.doi) || "";
  if (statusEl) statusEl.textContent = "Checking…";
  let article = null;
  let notFoundReason = null;
  try {
    if (doi) {
      const byDoi = await fetchArticleByDoi(doi);
      if (byDoi && byDoi.data) article = byDoi;
      else if (byDoi && byDoi.notFound) {
        notFoundReason = byDoi.reason === "no-record"
          ? { kind: "no-doi-record", detail: "no record for this DOI in Crossref or OpenAlex" }
          : { kind: "network", detail: "could not reach Crossref or OpenAlex to check this DOI" };
      }
    }
    if (!article && title) {
      const byTitle = await fetchArticleByTitle(title, journal, year);
      if (byTitle && byTitle.data) article = byTitle;
      else if (byTitle && byTitle.notFound) {
        // A network failure is not a no-match (3 Dec 2026):
        // the row stays listed as a network row, not frozen
        // as "article doesn't exist".
        notFoundReason = byTitle.reason === "network"
          ? { kind: "network", detail: "title search could not complete (network error)" }
          : {
          kind: "no-title-match",
          detail: "no title match" + (byTitle.bestOverlap ? " (best " + byTitle.bestOverlap.toFixed(2) + " overlap, needs 0.40)" : " (no candidates returned)"),
        };
      }
    }
    if (!article && !doi && !title) {
      notFoundReason = { kind: "no-doi-or-title", detail: "row has no DOI and no title to search" };
    }
  } catch (err) {
    notFoundReason = { kind: "network", detail: "could not reach Crossref or OpenAlex" };
  }
  if (!article) {
    if (statusEl) statusEl.textContent = "Still not found: " + (notFoundReason ? notFoundReason.detail : "no record in Crossref or OpenAlex");
    const fresh = batchResults[index];
    if (fresh) {
      fresh.note = "Not found — " + (notFoundReason ? notFoundReason.detail : "no record in Crossref or OpenAlex");
      fresh.notFoundKind = notFoundReason ? notFoundReason.kind : "no-title-match";
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        try { chrome.storage.local.set({ lastBatch: batchResults }); } catch (err) { /* best-effort */ }
      }
    }
    renderBatchProblems(batchResults);
    return;
  }
  const issns = (article.data.issns && article.data.issns.length) ? article.data.issns : (row && row.issn ? [row.issn] : []);
  const artYear = article.data.year ? parseInt(article.data.year, 10) : (year || null);
  let rank = (issns.length && artYear) ? await safeGetRank(issns, artYear) : null;
  let sjrState = "";
  if (rank && rank.source === "SJR") sjrState = "ready";
  else if (rank && rank.source === "JCR") sjrState = "jcr";
  if (rank && rank.source === "none" && artYear) {
    const resolved = await DATA.resolveBatchSjrRank(safeGetRank, ensureSjrYear, new Map(), issns, artYear, rank, sjrYearCoveredNow);
    rank = resolved.rank;
    sjrState = resolved.sjrState;
  }
  const result = batchRowToResult(row || { title, journal, year, doi }, article, rank, article.resolvedBy || "Found by DOI", sjrState);
  const doiKey = (article.data.doi || "").toLowerCase();
  if (doiKey) {
    const dupIdx = batchResults.findIndex((r, i) => i !== index && (r.doi || "").toLowerCase() === doiKey);
    if (dupIdx !== -1) {
      result.status = "duplicate";
      result.note = (result.note ? result.note + ". " : "") + "Same article as row " + (dupIdx + 1) + " (same DOI), Scholar lists it twice";
    }
  }
  batchResults[index] = result;
  if (statusEl) statusEl.textContent = "Found. Checking WoS category…";
  // No stop check here on purpose: a manual re-check runs to
  // completion even if a stop flag from an earlier batch is
  // still set. Only the two batch-run callers pass shouldStop.
  await fetchBatchWoSCategories();
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    try { chrome.storage.local.set({ lastBatch: batchResults }); } catch (err) { /* best-effort */ }
  }
  refreshImportStatus();
  renderBatchProblems(batchResults);
}

// Manual fix for a DOI-less problem row (3 Dec 2026): rank
// the row from the journal name and year already in it. The
// journal name is matched exactly (after normalisation)
// against the stored data to get the ISSNs, then the row runs
// the same rank lookup and the same WoS pass as a DOI-fixed
// row. A near match is never used: no match, or more than one
// journal, leaves the row in the list with a plain message and
// no re-render, so the message stays on screen. A journal
// verified absent from every source is recorded as not ranked
// by the WoS pass and leaves the list, since the problem is
// answered, not left unknown. No name field: the row's own
// journal name and year are used as-is.
async function rankProblemRowByJournal(index, statusEl) {
  const row = (batchFileRows && batchFileRows[index]) || null;
  const stored = batchResults[index];
  if (!stored && !row) return;
  const title = row ? row.title : stored.title;
  const journal = row ? row.journal : stored.journal;
  const year = row ? row.year : stored.year;
  const yearNum = parseInt(year, 10);
  if (!journal || !yearNum) {
    if (statusEl) statusEl.textContent = "This row has no journal name or year to rank by.";
    return;
  }
  if (statusEl) statusEl.textContent = "Matching journal…";
  let match = null;
  try {
    match = await getStore().findJournalByTitle(yearNum, journal);
  } catch (err) {
    match = null;
  }
  if (!match || match.status === "none") {
    if (statusEl) statusEl.textContent = "No matching journal in the stored data.";
    return;
  }
  if (match.status === "many") {
    if (statusEl) statusEl.textContent = "More than one journal matches that name, check the journal name.";
    return;
  }
  const issns = [];
  (match.issns || []).forEach((issn) => { if (issn && issns.indexOf(issn) === -1) issns.push(issn); });
  if (row && row.issn) {
    const extra = DATA.normaliseIssn(row.issn);
    if (extra && issns.indexOf(extra) === -1) issns.push(extra);
  }
  if (!issns.length) {
    if (statusEl) statusEl.textContent = "No matching journal in the stored data.";
    return;
  }
  if (statusEl) statusEl.textContent = "Checking…";
  let rank = await safeGetRank(issns, yearNum);
  let sjrState = "";
  if (rank && rank.source === "SJR") sjrState = "ready";
  else if (rank && rank.source === "JCR") sjrState = "jcr";
  if (rank && rank.source === "none" && yearNum) {
    const resolved = await DATA.resolveBatchSjrRank(safeGetRank, ensureSjrYear, new Map(), issns, yearNum, rank, sjrYearCoveredNow);
    rank = resolved.rank;
    sjrState = resolved.sjrState;
  }
  const found = { data: { title: title, journal: journal, year: String(yearNum), issns: issns, issn: issns[0] ? DATA.formatIssn(issns[0]) : "", doi: "" }, resolvedBy: "Rank by journal and year" };
  const result = batchRowToResult(row || { title: title, journal: journal, year: year, doi: "" }, found, rank, found.resolvedBy, sjrState);
  batchResults[index] = result;
  if (statusEl) statusEl.textContent = "Found. Checking WoS category…";
  // No stop check here on purpose, like recheckProblemRow: a
  // manual fix runs to completion even if a stop flag from an
  // earlier batch is still set.
  await fetchBatchWoSCategories();
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    try { chrome.storage.local.set({ lastBatch: batchResults }); } catch (err) { /* best-effort */ }
  }
  refreshImportStatus();
  renderBatchProblems(batchResults);
}

// ---- Batch live state (28 Nov 2026) ----
// The side panel and the full tab are two pages: batch progress
// used to live only in the panel page's memory, so the full tab
// opened fresh. The page that runs the batch now writes this
// small state to chrome.storage.local as the batch runs, and any
// other page renders it on open and on change (see
// restoreBatchLiveState + the storage listener below).
let batchLiveOwner = false;

function buildCurrentBatchLiveState(finished) {
  return DATA.buildBatchLiveState({
    status: batchStatusEl ? batchStatusEl.textContent : "",
    sjrTag: batchSjrStatusEl ? batchSjrStatusEl.textContent : "",
    mjlNote: batchMjlNoteEl ? batchMjlNoteEl.textContent : "",
    progressPct: batchProgressBarEl ? parseFloat(batchProgressBarEl.style.width) || 0 : 0,
    phaseLabel: batchPhaseEl ? batchPhaseEl.textContent : "",
    countText: batchCountEl ? batchCountEl.textContent : "",
    waiting: batchProgressEl ? batchProgressEl.classList.contains("waiting") : false,
    resultsHidden: batchResultsEl ? !!batchResultsEl.hidden : true,
    downloadHidden: batchDownloadBtn ? !!batchDownloadBtn.hidden : true,
    mjlHidden: batchMjlBtn ? !!batchMjlBtn.hidden : true,
    stopHidden: batchStopBtn ? !!batchStopBtn.hidden : true,
    pickerHidden: batchFileControlsEl ? !!batchFileControlsEl.hidden : true,
    testsetHidden: batchTestsetBtn ? !!batchTestsetBtn.hidden : true,
    newBatchHidden: batchNewBtn ? !!batchNewBtn.hidden : true,
    runDisabled: batchRunBtn ? !!batchRunBtn.disabled : true,
    progressHidden: batchProgressEl ? !!batchProgressEl.hidden : true,
    finished: !!finished,
  });
}

function saveBatchLiveState(finished) {
  if (!batchLiveOwner) return;
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
  try { chrome.storage.local.set({ batchLive: buildCurrentBatchLiveState(finished) }, () => {}); } catch (err) { /* best-effort */ }
}

// ---------- Batch progress that talks (29 Nov 2026) ----------
// Phase label above the bar ("Checking articles", "Fetching SJR
// data for 2019", "Fetching WoS categories", "Done") and a count
// pill riding the bar's leading edge ("12 of 65"). The bar
// pulses while a phase waits on the network (SJR tab, MJL tab)
// and goes solid when rows are moving. The completion line and
// download gating are untouched.
function setBatchPhase(phase, year) {
  const label = DATA.batchPhaseLabel(phase, year);
  if (batchPhaseEl) { batchPhaseEl.textContent = label; batchPhaseEl.hidden = !label; }
  if (batchProgressEl) batchProgressEl.classList.toggle("waiting", phase === "sjr" || phase === "wos");
  saveBatchLiveState(false);
}
function setBatchProgress(done, total) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  if (batchProgressBarEl) batchProgressBarEl.style.width = pct + "%";
  if (batchCountEl) {
    batchCountEl.textContent = DATA.batchCountText(done, total);
    batchCountEl.hidden = false;
    // Ride the leading edge, clamped so the pill never hangs
    // off either end of the bar.
    batchCountEl.style.left = Math.max(7, Math.min(93, pct)) + "%";
  }
  saveBatchLiveState(false);
}

// Set the batch status line AND publish it to the shared live
// state, so the full tab shows the same line at the same time.
function setBatchStatus(text) {
  if (batchStatusEl) batchStatusEl.textContent = text;
  saveBatchLiveState(false);
}

function renderBatchLiveState(state) {
  if (!state) return;
  if (batchStatusEl && typeof state.status === "string") batchStatusEl.textContent = state.status;
  if (batchSjrStatusEl && typeof state.sjrTag === "string") batchSjrStatusEl.textContent = state.sjrTag;
  if (batchMjlNoteEl && typeof state.mjlNote === "string") batchMjlNoteEl.textContent = state.mjlNote;
  if (batchProgressBarEl && typeof state.progressPct === "number") batchProgressBarEl.style.width = state.progressPct + "%";
  if (batchPhaseEl && typeof state.phaseLabel === "string") { batchPhaseEl.textContent = state.phaseLabel; batchPhaseEl.hidden = !state.phaseLabel; }
  if (batchCountEl && typeof state.countText === "string") {
    batchCountEl.textContent = state.countText;
    batchCountEl.hidden = !state.countText;
    if (typeof state.progressPct === "number") batchCountEl.style.left = Math.max(7, Math.min(93, state.progressPct)) + "%";
  }
  if (batchProgressEl && typeof state.waiting === "boolean") batchProgressEl.classList.toggle("waiting", state.waiting);
  if (batchResultsEl) batchResultsEl.hidden = !!state.resultsHidden;
  if (batchDownloadBtn) batchDownloadBtn.hidden = !!state.downloadHidden;
  if (batchMjlBtn) batchMjlBtn.hidden = !!state.mjlHidden;
  if (batchStopBtn) batchStopBtn.hidden = !!state.stopHidden;
  if (batchFileControlsEl) batchFileControlsEl.hidden = !!state.pickerHidden;
  if (batchTestsetBtn) batchTestsetBtn.hidden = !!state.testsetHidden;
  if (batchNewBtn) batchNewBtn.hidden = !!state.newBatchHidden;
  if (batchRunBtn) batchRunBtn.disabled = !!state.runDisabled;
  if (batchProgressEl) batchProgressEl.hidden = !!state.progressHidden;
}

function restoreBatchLiveState() {
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
  try {
    chrome.storage.local.get(["batchLive", "lastBatch", "batchState"], (r) => {
      const state = r && r.batchLive;
      if (!state || !DATA.batchLiveStateIsFresh(state, Date.now())) return;
      // A mid-batch state with a saved resume point is stale:
      // the owner stopped (panel closed, browser restarted) and
      // the resume offer owns the status, not this snapshot.
      // A finished state has no resume point, so it renders.
      if (!state.finished && r.batchState) return;
      renderBatchLiveState(state);
      // A finished batch's results come back too, so the
      // Download button works in the full tab as well.
      if (state.finished && Array.isArray(r.lastBatch) && r.lastBatch.length && !batchResults.length) {
        batchResults = r.lastBatch;
        // The problems list comes back with the finished batch.
        renderBatchProblems(batchResults);
      }
    });
  } catch (err) { /* best-effort */ }
}

// A page that is NOT running the batch follows the shared state
// live: opening the full tab mid-batch shows live progress,
// opening it after shows the finished results.
if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.batchLive || batchLiveOwner) return;
    renderBatchLiveState(changes.batchLive.newValue);
  });
}

// The manual re-check button only ever shows when some row
// still needs a check (has ISSNs, no category, never
// definitively checked). After the automatic WoS pass it is
// hidden unless a row failed or timed out.
function updateBatchMjlButton() {
  if (!batchMjlBtn) return;
  const need = DATA.batchRowsNeedingWosCheck(batchResults);
  batchMjlBtn.hidden = need === 0;
  batchMjlBtn.disabled = false;
  // The button is a manual re-check after the automatic pass:
  // say so under it, with how many rows still need a check
  // (28 Nov 2026).
  if (batchMjlNoteEl) batchMjlNoteEl.textContent = DATA.mjlRecheckNoteText(need);
}

// Close any leftover SJR/MJL tab the extension opened (the
// first-tab leak safety net): at batch end, after the WoS pass
// has finished, so no fetch is still using a tab.
function sendSweepTabs() {
  sendBackgroundMessage({ type: "sweepTabs" }, 10000).catch(() => {});
}

batchRunBtn.addEventListener("click", async () => {
  if (!batchFileRows || !batchFileRows.length) {
    batchStatusEl.textContent = "Choose an Excel or CSV file first.";
    return;
  }
  // "Start a new batch" always wins (3 Dec 2026): never resume
  // when the user asked for a fresh start. The Run label
  // already reads as a fresh start in new-batch mode; this
  // guard keeps the action from disagreeing with it.
  if (!batchNewMode && (await resumeSavedBatch())) return;
  await runBatch(batchFileRows);
});

batchTestsetBtn.addEventListener("click", async () => {
  batchStatusEl.textContent = "Loading the Naqqash test set (67 articles)…";
  try {
    const url = (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL)
      ? chrome.runtime.getURL("test-set.csv")
      : "test-set.csv";
    const text = await (await fetch(url)).text();
    const parsed = DATA.parseArticleListText(text);
    // Dedupe the Scholar duplicates (same title twice): keep first.
    const seen = new Set();
    const unique = parsed.rows.filter((r) => {
      const key = r.title.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    batchFileRows = unique;
    // "Start a new batch" always wins (3 Dec 2026): in new-batch
    // mode the test set starts fresh from article 1 and the
    // saved batch is discarded, instead of resuming from where
    // it stopped. Without it, a saved batch of this test set
    // resumes as before (28 Nov 2026).
    const testsetDecision = DATA.batchFreshStartDecision({
      newMode: batchNewMode,
      rowsMatch: pendingBatchState ? DATA.batchRowsMatch(pendingBatchState.rows, unique) : false,
      hasSaved: !!pendingBatchState,
    });
    if (testsetDecision.clearSaved) {
      pendingBatchState = null;
      clearBatchState();
    }
    if (testsetDecision.resume) {
      batchStatusEl.textContent = `Naqqash test set loaded: ${parsed.rows.length} rows, ${unique.length} unique by title. Running now.`;
      batchNewMode = false;
      batchNewFileChosen = false;
      updateBatchEntryVisibility();
      // A saved batch of this test set resumes instead of
      // restarting from article 1 (28 Nov 2026).
      if (await resumeSavedBatch()) return;
      await runBatch(unique);
      return;
    }
    batchStatusEl.textContent = testsetDecision.clearSaved
      ? `Naqqash test set loaded: ${parsed.rows.length} rows, ${unique.length} unique by title. Starting fresh from article 1, saved batch discarded.`
      : `Naqqash test set loaded: ${parsed.rows.length} rows, ${unique.length} unique by title. Running now.`;
    batchNewFileChosen = false;
    updateBatchEntryVisibility();
    await runBatch(unique);
  } catch (err) {
    batchStatusEl.textContent = `Could not load the built-in test set: ${err.message}`;
    batchStatusEl.classList.add("error");
  }
});

batchDownloadBtn.addEventListener("click", () => {
  if (!batchResults.length) return;
  const csv = DATA.resultsToCsv(batchResults);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "journal-quartile-results.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// WoS + HEC pass over the batch rows (shared by the automatic
// run at the end of a batch and the manual button): check the
// category for every row that has an ISSN and no category yet,
// from the free public MJL search, then the HEC fallback (DOAJ
// check) for rows still without a category or quartile. Answers
// are stored until expiry, so the next batch for the same
// journals is instant.
// Rows whose category is already stored are skipped before
// this runs (their rank already carries wosCategory from
// getRank, see shared.js) — so a repeat batch only fetches
// the genuinely missing ones. The stored-first check also
// lives inside fetchMjlCategory (worker), which returns
// fromCache: true on a store hit.
// Returns { checked, found, saved, hecFound, cached } —
// cached counts rows whose category came from the stored WoS
// list (no MJL fetch at all); fetched = found - cached.
// onProgress, when given, is called after every checked row
// with { checked, total, hecFound, cached }, so the batch status can
// show the WoS pass progressing live in the same status area.
async function fetchBatchWoSCategories(onProgress, opts) {
  // Stop winds the pass down (2 Dec 2026): opts.shouldStop is a
  // live check, and the batch-run callers pass
  // batchStopRequested. Workers check it before taking the next
  // row, and checkOneRow checks it before each fetch. A fetch
  // already in flight still finishes, since tab fetches are
  // message-based and cannot be aborted, but no new row starts
  // once the flag is set.
  const shouldStop = (opts && typeof opts.shouldStop === "function") ? opts.shouldStop : null;
  let checked = 0, found = 0, saved = 0, hecFound = 0, cached = 0, stoppedEarly = false;
  const rowsToCheck = batchResults.filter((r) => r.issns && r.issns.length && !(r.rank && r.rank.wosCategory));
  const totalToCheck = rowsToCheck.length;
  // Pass-only memo (28 Nov 2026): the list repeats journals
  // (same ISSNs on several rows — Biotechnology Journal
  // International four times in the Naqqash set, for one).
  // A journal checked once in this pass is not re-checked for
  // its other rows: the slow not-indexed wait especially must
  // not be paid once per duplicate row. The memo lives only
  // for this pass, so a later manual re-check still checks
  // live. A "not indexed" answer IS stored now (30 days,
  // tab-confirmed only — see background.js), so a repeat
  // pass answers it from the store with no tab opened.
  // The memo holds in-flight promises, so the three workers
  // below share one check for a repeated ISSN set instead of
  // racing to fetch it twice.
  const passMemo = new Map();
  if (typeof onProgress === "function") onProgress({ checked: 0, total: totalToCheck, hecFound: 0, cached: 0 });
  async function checkOneRow(r) {
    // No new row starts once Stop is set. Returns false so the
    // worker winds down too.
    if (shouldStop && shouldStop()) return false;
    const memoKey = r.issns.join(",");
    let memo = passMemo.get(memoKey);
    if (!memo) { memo = {}; passMemo.set(memoKey, memo); }
    if (memo.mjlPromise === undefined) memo.mjlPromise = fetchMjlCategory(r.issns, r.journal);
    const res = await memo.mjlPromise;
    checked++;
    // A category OR a stable not-indexed is a definitive
    // answer: the row was checked. An error or timeout is not,
    // so the manual re-check button stays available for it.
    r.wosChecked = !!(res && (res.category || res.notIndexed));
    if (res && res.category) {
      found++;
      // stored is true for a store hit AND for a live fetch
      // whose save succeeded — fromCache separates them, so
      // "saved" only counts categories this pass actually
      // fetched and stored.
      if (res.fromCache) cached++; else if (res.stored) saved++;
      r.rank = r.rank || { source: "none", quartile: "", jif: null, wosCategory: "" };
      r.rank.wosCategory = res.category;
      // A WoS category supersedes any earlier HEC fallback on
      // this row: HEC is only ever shown when there is no W/X.
      delete r.rank.hecCategory;
      delete r.rank.hecSource;
      // Saved by the worker as it fetched (the single save
      // point) — no panel-side save here any more.
      // No panel table any more: the enriched category lives
      // in the downloaded CSV, not in a row on screen.
    } else if (!r.rank.wosCategory && (!r.rank || r.rank.source === "none") && !(shouldStop && shouldStop())) {
      // HEC fallback: a DOAJ listing gives HEC Y. Only for rows
      // with no WoS category and no quartile, never an override.
      // The stop check above skips only this fallback fetch: the
      // row was already MJL-checked, so it still counts.
      // Memoised per ISSN set like the MJL check above.
      if (memo.hecPromise === undefined) memo.hecPromise = fetchHecCategory(r.issns, r.journal);
      const hec = await memo.hecPromise;
      if (hec && hec.category) {
        hecFound++;
        r.rank = r.rank || { source: "none", quartile: "", jif: null, wosCategory: "" };
        r.rank.hecCategory = hec.category;
        r.rank.hecSource = hec.source || "DOAJ";
      }
    }
    // A found row with no ranking anywhere gets its honest
    // label in the CSV note — a blank must never look like a
    // missed fetch. (Checked after the HEC pass above, so a
    // DOAJ-listed journal never gets this label.)
    if (r.status === "found" && r.rank && r.rank.source === "none"
        && !r.rank.wosCategory && !r.rank.hecCategory
        && r.note.indexOf("Not ranked (not in WoS or Scopus)") === -1) {
      r.note = (r.note ? r.note + ". " : "") + "Not ranked (not in WoS or Scopus)";
    }
    if (typeof onProgress === "function") onProgress({ checked, total: totalToCheck, hecFound, cached });
    await sleep(300); // polite pacing for the MJL search
    return true;
  }
  // Three workers at a time (28 Nov 2026): the pass was fully
  // sequential, so the handful of uncached not-indexed journals
  // (each 25-60s: tab load, stability wait, second-ISSN tab,
  // fresh-tab retry) set the whole pass time. Three at once
  // cuts that to about a third; the MJL search is a public
  // page load, and three background tabs are well within what
  // Chrome handles. Each worker owns one row at a time — rows
  // are never shared between workers.
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < rowsToCheck.length) {
      if (shouldStop && shouldStop()) { stoppedEarly = true; break; }
      const r = rowsToCheck[nextIndex++];
      const started = await checkOneRow(r);
      if (!started) { stoppedEarly = true; break; }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return { checked, found, saved, hecFound, cached, stoppedEarly };
}

// "Get WoS categories (free)": manual re-check for rows still
// missing a category. The automatic pass at the end of every
// batch (see runBatch) already fetches them — this button is
// only needed when some rows are still blank afterwards.
if (batchMjlBtn) {
  batchMjlBtn.addEventListener("click", async () => {
    if (!batchResults.length) return;
    batchMjlBtn.disabled = true;
    setBatchPhase("wos");
    try {
      // No stop check here on purpose, same as the problems
      // re-check above: a manual re-check runs to completion
      // even if a stop flag from an earlier batch is still set.
      const wos = await fetchBatchWoSCategories();
      // A stopped batch stays stopped (3 Dec 2026): the
      // re-check updates the categories, but the phase stays
      // "stopped" and the stopped line is rebuilt from its
      // stored opening with the fresh WoS counts, so the
      // line is never wiped and its numbers stay honest.
      // Only a finished batch gets the plain WoS pass line.
      if (batchStoppedLinePrefix) {
        batchStatusEl.textContent = batchStoppedLinePrefix + DATA.wosPassText(wos) + batchStoppedLineRecovery + " Resume to continue from where it stopped.";
      } else {
        batchStatusEl.textContent = DATA.wosPassText(wos);
      }
      updateBatchMjlButton();
      saveBatchLiveState(false);
    } finally {
      batchMjlBtn.disabled = false;
      setBatchPhase(batchStoppedLinePrefix ? "stopped" : "done");
      refreshImportStatus();
    }
  });
}

// ---------- Update notifier (2 Dec 2026) ----------
// The extension is loaded unpacked, so Chrome never updates
// it. On panel open, at most once every 15 minutes, the panel
// asks GitHub for the latest commit and shows a slim banner
// when a newer version is ready. The user still pulls and
// reloads by hand; the banner only says there is something
// new. Any failure (offline, rate limit, API error) fails
// silently: the panel works exactly as before.
//
// UPDATE_KNOWN_SHA is the SHA of the commit this code was
// pushed from. The parent updates it at every push to the new
// head SHA, so the installed code always knows which commit
// it came from. See DEV-NOTES.md section 49 for the rule.
//
// One subtlety: a baked SHA can never equal its own commit's
// SHA (a hash of the content it sits in), so the check also
// accepts the case where the latest commit's parent is the
// baked SHA. That is the steady state after a fresh pull:
// the only newer commit is the push that carried this code,
// or the SHA-bump commit itself.
const UPDATE_KNOWN_SHA = "8f61b91c1be71b4f8d7e1a17f5ff8ca3645bdff0";
const UPDATE_REPO_URL = "https://github.com/mobeennasir/Journal-Quartile-Extension";
const UPDATE_COMMITS_URL = "https://api.github.com/repos/mobeennasir/Journal-Quartile-Extension/commits?per_page=1";
const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;

// Pure: should the banner show for this latest commit?
function updateBannerShouldShow(knownSha, latestSha, latestParentSha, dismissedSha) {
  if (!latestSha || typeof latestSha !== "string") return false;
  if (latestSha === knownSha) return false;
  // The only newer commit is the push carrying this code (or
  // the SHA-bump commit): the user already has the latest code.
  if (latestParentSha && latestParentSha === knownSha) return false;
  if (dismissedSha && dismissedSha === latestSha) return false;
  return true;
}
// Pure: is the 15-minute check due?
function updateCheckIsDue(lastCheckedAt, now) {
  if (!lastCheckedAt) return true;
  return (now - lastCheckedAt) >= UPDATE_CHECK_INTERVAL_MS;
}
function showUpdateBanner(latestSha) {
  if (!updateBannerEl) return;
  updateBannerEl.hidden = false;
  updateBannerEl.dataset.latestSha = latestSha || "";
}
function hideUpdateBanner() {
  if (!updateBannerEl) return;
  updateBannerEl.hidden = true;
}
async function checkForUpdate() {
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
  let saved = {};
  try {
    saved = await new Promise((resolve) => {
      chrome.storage.local.get("updateCheck", (r) => resolve(r && r.updateCheck ? r.updateCheck : {}));
    });
  } catch (err) { return; }
  const now = Date.now();
  if (!updateCheckIsDue(saved.lastCheckedAt, now)) {
    // Within the 15 minutes: re-show a banner for a newer SHA we
    // already know about, unless it was dismissed.
    if (updateBannerShouldShow(UPDATE_KNOWN_SHA, saved.latestSha, saved.latestParentSha, saved.dismissedSha)) showUpdateBanner(saved.latestSha);
    return;
  }
  let latestSha = "";
  let latestParentSha = "";
  try {
    const commits = await fetchJson(UPDATE_COMMITS_URL);
    if (Array.isArray(commits) && commits.length && commits[0] && commits[0].sha) {
      latestSha = commits[0].sha;
      if (commits[0].parents && commits[0].parents.length && commits[0].parents[0].sha) latestParentSha = commits[0].parents[0].sha;
    }
  } catch (err) { return; } // offline, rate limit, API error: silent
  try {
    chrome.storage.local.set({ updateCheck: { lastCheckedAt: now, latestSha: latestSha || saved.latestSha || "", latestParentSha: latestParentSha || saved.latestParentSha || "", dismissedSha: saved.dismissedSha || "" } });
  } catch (err) { /* best-effort */ }
  if (updateBannerShouldShow(UPDATE_KNOWN_SHA, latestSha, latestParentSha, saved.dismissedSha)) showUpdateBanner(latestSha);
}
if (updateDismissBtn) {
  updateDismissBtn.addEventListener("click", () => {
    const latestSha = updateBannerEl ? (updateBannerEl.dataset.latestSha || "") : "";
    hideUpdateBanner();
    try {
      chrome.storage.local.get("updateCheck", (r) => {
        const saved = (r && r.updateCheck) || {};
        chrome.storage.local.set({ updateCheck: { lastCheckedAt: saved.lastCheckedAt || 0, latestSha: saved.latestSha || latestSha, latestParentSha: saved.latestParentSha || "", dismissedSha: latestSha } });
      });
    } catch (err) { /* best-effort */ }
  });
}

// Show the current import status when the panel opens.
refreshImportStatus();

// Show the shared batch progress when this page opens: the
// full tab renders the same batch the side panel is running
// (mid-batch progress, or the finished results + download).
restoreBatchLiveState();

// Check every 15 minutes whether a newer version is on GitHub.
checkForUpdate();
