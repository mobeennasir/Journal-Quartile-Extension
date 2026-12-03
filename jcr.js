// jcr.js — Phase 2 ranking data for the Journal Quartile Extension.
//
// What this file does (pure data logic, no DOM, no network):
//   * Parse JCR export files (category export, per-journal "All Years"
//     export, and a simple canonical format) into rows keyed by
//     ISSN + data year: { quartile, JIF, WoS category, journal }.
//   * Parse SJR CSV exports (scimagojr.com download) into the same
//     keyed shape, clearly marked as SJR, never as JCR.
//
// REAL SJR FORMAT — verified 27 Nov 2026 against the user's own
// download (scimagojr_2025_0_ipmx.csv, 11.25 MB, 32,193 journals):
// semicolon-separated, quoted fields, decimal commas in numbers
// (SJR 104,065 = 104.065), header
// "Rank;Sourceid;Title;Type;Issn;Publisher;...;SJR;SJR Best
// Quartile;H index;Total Docs. (2025);...;Categories;Areas",
// Issn holds TWO ISSNs ("15424863, 00079235"), Categories holds
// e.g. "Hematology (Q1); Oncology (Q1)", and there is NO Year
// column — the year comes from the headers ("Total Docs.
// (2025)") or the file name. The parser auto-detects the
// delimiter and reads the year from the headers, so a real
// export imports as-is. SJR rows are stored BY YEAR (one stored
// set per data year, expiry next June); a lookup uses the
// article's year and never another year's quartile.
//   * Parse a Web of Science Master Journal List (MJL) export into
//     ISSN -> WoS index (SCIE/SSCI/AHCI/ESCI) -> category W/X.
//   * Look a journal/year up in those stores: JCR first, SJR only
//     as a labelled fallback, never another year's rank.
//   * Parse an article-list CSV (title/journal/year/DOI/ISSN) and
//     build a results CSV for export.
//
// Loaded by the lookup page (sidepanel.html, plain <script>) and by
// the Node unit tests (module.exports guard at the bottom). It must
// stay dependency-free and MV3-safe: no remote code, no fetch.
//
// JCR FORMAT WARNING — read before trusting an import:
//   No real JCR export file has been seen yet (Naqqash has not sent
//   a sample). The importer therefore matches columns by name, not
//   by position, and accepts several known JCR column spellings —
//   but the exact columns of a real JCR category export / "All
//   Years" export are NOT verified against a real file. The first
//   real import must be checked row by row (the UI shows how many
//   rows were read, how many skipped, and a sample of what was
//   stored). See README "Phase 2 — JCR import, untested format".
//   Do NOT scrape JCR. Do NOT hard-code any credential. JCR data
//   comes only from a file the user uploads themselves.

(function (root) {
  "use strict";

  // ---------- ISSN helpers ----------

  // "0028-0836" -> "00280836"; "0028 0836" -> "00280836"; "" -> "".
  function normaliseIssn(value) {
    if (value === null || value === undefined) return "";
    const s = String(value).trim().toUpperCase().replace(/[^0-9X]/g, "");
    return s.length === 8 ? s : "";
  }

  function formatIssn(compact) {
    if (!compact || compact.length !== 8) return compact || "";
    return compact.slice(0, 4) + "-" + compact.slice(4);
  }

  // "0028-0836 (print), 1476-4687 (electronic)" -> ["00280836","14764687"]
  function parseIssnList(value) {
    if (!value) return [];
    const out = [];
    String(value).split(/[,;]/).forEach((part) => {
      const issn = normaliseIssn(part);
      if (issn && out.indexOf(issn) === -1) out.push(issn);
    });
    return out;
  }

  // ---------- CSV parsing (quoted fields, CRLF, BOM) ----------

  // The real SCImago export (seen 27 Nov 2026, scimagojr_2025
  // file, 32,193 journals) is SEMICOLON-separated with quoted
  // fields and decimal commas ("104,065" = 104.065) — NOT the
  // comma CSV the parser first assumed. So the delimiter is
  // auto-detected from the first line: separators outside quotes
  // are counted, and ';' wins when it outnumbers ','. Comma
  // files (JCR, MJL, article lists, synthetic tests) are
  // unaffected — their first lines have more commas than
  // semicolons outside quotes.
  function detectDelimiter(line) {
    let commas = 0, semis = 0, inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) { if (ch === '"') inQuotes = false; }
      else if (ch === '"') { inQuotes = true; }
      else if (ch === ",") { commas++; }
      else if (ch === ";") { semis++; }
    }
    return semis > commas ? ";" : ",";
  }

  function parseCsv(text) {
    if (!text) return [];
    let s = String(text).replace(/^\uFEFF/, "");
    const firstLine = s.split(/\r?\n/)[0] || "";
    const delim = detectDelimiter(firstLine);
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inQuotes) {
        if (ch === '"') {
          if (s[i + 1] === '"') { field += '"'; i++; }
          else { inQuotes = false; }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(field); field = "";
      } else if (ch === "\n") {
        row.push(field); field = "";
        rows.push(row); row = [];
      } else if (ch === "\r") {
        // CRLF: the \n that follows ends the row; lone \r is ignored.
      } else {
        field += ch;
      }
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    // Drop trailing empty rows.
    while (rows.length && rows[rows.length - 1].every((c) => String(c).trim() === "")) rows.pop();
    return rows;
  }

  // Formula injection: a cell that starts with =, +, - or @ runs
  // as a formula when the downloaded CSV is opened in Excel, so a
  // hostile article title or journal name from an API could
  // execute code on the user's machine. Prefix such a cell with
  // a single quote so Excel treats it as plain text. A plain
  // negative number ("-5") is left alone — it is not a formula.
  function csvEscape(value) {
    let s = value === null || value === undefined ? "" : String(value);
    if (/^\s*[=+\-@]/.test(s) && !/^\s*-?\d+(\.\d+)?\s*$/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function rowsToCsv(header, rows) {
    const lines = [header.map(csvEscape).join(",")];
    rows.forEach((r) => lines.push(r.map(csvEscape).join(",")));
    return lines.join("\r\n") + "\r\n";
  }

  // ---------- Header matching ----------

  function normaliseHeader(h) {
    return String(h || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  // headers: raw header strings. candidates: normalised fragments to
  // look for, in priority order. Returns the column index or -1.
  // Exact matches win over substring matches — so a search for
  // "year" does not grab a "5 Year Impact Factor" column, and a
  // search for "issn" does not grab "eissn" when a real ISSN
  // column exists.
  function findColumn(headers, candidates) {
    const norm = headers.map(normaliseHeader);
    for (const cand of candidates) {
      for (let i = 0; i < norm.length; i++) {
        if (norm[i] === cand) return i;
      }
    }
    for (const cand of candidates) {
      for (let i = 0; i < norm.length; i++) {
        if (norm[i].indexOf(cand) !== -1) return i;
      }
    }
    return -1;
  }

  // JCR metric columns: exact names win, then substrings, but a
  // header naming a different metric must never be grabbed —
  // "JCI Quartile" contains "quartile", "5 Year JIF" contains
  // "journalimpactfactor", "JCI Rank" contains "rank". exclude
  // lists normalised substrings the chosen header must not
  // contain.
  function findJcrColumn(headers, candidates, exclude) {
    const norm = headers.map(normaliseHeader);
    const blocked = (h) => (exclude || []).some((x) => h.indexOf(x) !== -1);
    for (const cand of candidates) {
      for (let i = 0; i < norm.length; i++) {
        if (norm[i] === cand && !blocked(norm[i])) return i;
      }
    }
    for (const cand of candidates) {
      for (let i = 0; i < norm.length; i++) {
        if (norm[i].indexOf(cand) !== -1 && !blocked(norm[i])) return i;
      }
    }
    return -1;
  }

  // ---------- Value parsing ----------

  function parseQuartile(value) {
    if (value === null || value === undefined) return "";
    const m = String(value).trim().toUpperCase().match(/Q\s*([1-4])/);
    if (m) return "Q" + m[1];
    const n = String(value).trim().match(/^([1-4])$/);
    return n ? "Q" + n[1] : "";
  }

  function parseJif(value) {
    if (value === null || value === undefined) return null;
    const n = parseFloat(String(value).replace(/,/g, "").trim());
    return Number.isFinite(n) ? n : null;
  }

  // A whole-number count (total citations, citable items): commas
  // are thousands separators here, not decimal commas, so they
  // are stripped and the result is rounded to a whole number.
  function parseCount(value) {
    const n = parseJif(value);
    return n === null ? null : Math.round(n);
  }

  // A stored metric that may be absent on old rows: null when
  // the row simply does not carry the field, so old rows read
  // as blank instead of breaking the lookup.
  function metricOrNull(v) {
    return (v === null || v === undefined) ? null : v;
  }

  // SJR score from the real SCImago export: a DECIMAL COMMA
  // ("104,065" = 104.065, "0,85" = 0.85). Do NOT use parseJif
  // here — it strips commas, which would store 104065 instead
  // of 104.065. A value with a dot is Anglo format ("17.5") and
  // is parsed as-is, commas stripped.
  function parseSjrScore(value) {
    if (value === null || value === undefined) return null;
    const s = String(value).trim();
    if (!s) return null;
    const n = parseFloat(s.indexOf(".") === -1 ? s.replace(",", ".") : s.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }

  function parseYear(value) {
    if (value === null || value === undefined) return null;
    const m = String(value).match(/(19|20)\d{2}/);
    return m ? parseInt(m[0], 10) : null;
  }

  // ---------- WoS category (HEC W/X, HEC part otherwise skipped) ----------
  // W = SCIE / SSCI / AHCI. X = ESCI (Emerging). Settled 26 Nov 2026
  // against HEC Policy 2024 v2.0 (WoS/JCR primary, NOT SJR; the
  // relayed "Emerging = Y" was a mishearing — X is correct).
  // NOTE: HEC's X also covers some Pakistani Scopus journals that
  // meet extra criteria; that part is skipped for now, per plan.

  function wosCategoryFromIndex(indexValue) {
    if (!indexValue) return "";
    const v = String(indexValue).trim().toUpperCase();
    if (v === "SCIE" || v === "SSCI" || v === "AHCI" ||
        v.indexOf("SCIENCE CITATION INDEX EXPANDED") !== -1 ||
        v.indexOf("SOCIAL SCIENCES CITATION INDEX") !== -1 ||
        v.indexOf("ARTS & HUMANITIES CITATION INDEX") !== -1 ||
        v.indexOf("ARTS AND HUMANITIES CITATION INDEX") !== -1) return "W";
    if (v === "ESCI" || v.indexOf("EMERGING SOURCES CITATION INDEX") !== -1) return "X";
    return "";
  }

  // Journal-title column: a plain substring search for "journal"
  // would wrongly grab "Journal Impact Factor". Exact names win;
  // a substring hit must not contain "impact" or "citation".
  function findJournalColumn(headers) {
    const norm = headers.map(normaliseHeader);
    const exact = ["journaltitle", "journalname", "journal", "sourcetitle", "title"];
    for (const cand of exact) {
      for (let i = 0; i < norm.length; i++) if (norm[i] === cand) return i;
    }
    for (let i = 0; i < norm.length; i++) {
      if (norm[i].indexOf("journal") !== -1 &&
          norm[i].indexOf("impact") === -1 &&
          norm[i].indexOf("citation") === -1) return i;
    }
    return -1;
  }

  // ---------- JCR parsing ----------

  // Accepts three shapes (detected by header, never by position):
  //  A. Canonical simple format (documented in README, for a user
  //     who pastes JCR numbers into a spreadsheet themselves):
  //     issn, year, quartile, jif, category, journal, wos_index
  //  B. JCR category export (Clarivate): Journal name, ISSN, eISSN,
  //     Journal Impact Factor, JIF Quartile, Journal Citation
  //     Indicator, Category, Edition/Index... Year comes from the
  //     "data year this export covers" the user picks in the UI,
  //     because a category export is one JCR edition (one data year).
  //  C. Per-journal "All Years" export: Year, Journal Impact
  //     Factor, Journal Citation Indicator, ... (quartile column
  //     if present). ISSN comes from the file name / a column if
  //     present; if the file has no ISSN at all, rows are stored
  //     under the journal title and matched by title, flagged as
  //     title-matched (less reliable than ISSN).
  //  D. MJL export (no JIF/quartile columns, but a WoS index
  //     column): handled by parseMJLText below, not here.
  //
  // Returns { kind: "jcr", rows, skipped, warnings }.
  // A row: { issn, journal, year, quartile, jif, wosIndex,
  //          wosCategory, category, sourceFile, editionYear,
  //          jifRank, jifPercentile, jci, jciRank, jciQuartile,
  //          jciPercentile, fiveYearJif, totalCitations,
  //          citableItems, immediacyIndex, eigenfactor,
  //          articleInfluence }.
  // Every metric column is header-detected, never positional,
  // and every metric is optional: a column may be absent and
  // the field simply stays empty, never guessed. Numbers use
  // the same decimal-comma tolerance as the SJR parser; a rank
  // like "12/167" is kept as plain text, not split. A row is
  // skipped only when it has no key, no year, or no value at
  // all — quartile, JIF (including 5-year JIF), JCI or a rank
  // counts as a value.
  function parseJcrText(text, opts) {
    opts = opts || {};
    const editionYear = opts.editionYear || null; // data year the export covers
    const sourceFile = opts.fileName || "";
    const table = parseCsv(text);
    const out = { kind: "jcr", rows: [], skipped: 0, skippedReasons: { noKey: 0, noYear: 0, noValue: 0 }, warnings: [] };
    if (!table.length) { out.warnings.push("File is empty."); return out; }

    // Find the header row: first row containing an ISSN-like or
    // journal-like header. JCR exports sometimes have title lines
    // above the header row.
    let headerIdx = -1;
    for (let i = 0; i < Math.min(table.length, 10); i++) {
      const norm = table[i].map(normaliseHeader);
      if (norm.indexOf("issn") !== -1 || norm.indexOf("eissn") !== -1 ||
          norm.some((h) => h.indexOf("journal") !== -1 && h.indexOf("impactfactor") === -1) ||
          norm.indexOf("year") !== -1) { headerIdx = i; break; }
    }
    if (headerIdx === -1) {
      out.warnings.push("No header row found (looked for ISSN / journal / year columns).");
      out.skipped = table.length;
      return out;
    }
    const headers = table[headerIdx];
    const colIssn = findColumn(headers, ["issn", "eissn"]);
    const colEissn = findColumn(headers, ["eissn"]);
    const colJournal = findJournalColumn(headers);
    const colYear = findColumn(headers, ["jcryear", "year", "datayear"]);
    const colQuartile = findJcrColumn(headers, ["jifquartile", "quartile", "jcrquartile"], ["jci"]);
    const colJif = findJcrColumn(headers, ["journalimpactfactor", "impactfactor", "jif"], ["5year", "fiveyear"]);
    const colCategory = findColumn(headers, ["category", "woscategory", "subjectcategory"]);
    const colIndex = findColumn(headers, ["wosindex", "edition", "index", "woscollection"]);
    const colIssnL = findColumn(headers, ["issnl"]);
    // The full JCR record (2 Dec 2026): rank, percentile, JCI
    // and the rest, each header-detected and optional.
    const colJifRank = findJcrColumn(headers, ["jifrank", "journalimpactfactorrank", "rank"], ["jci"]);
    const colJifPct = findJcrColumn(headers, ["jifpercentile", "percentile"], ["jci"]);
    const colJci = findJcrColumn(headers, ["journalcitationindicator", "jci"], ["quartile", "percentile", "rank"]);
    const colJciRank = findJcrColumn(headers, ["jcirank"], []);
    const colJciQuartile = findJcrColumn(headers, ["jciquartile"], []);
    const colJciPct = findJcrColumn(headers, ["jcipercentile"], []);
    const colFiveYearJif = findJcrColumn(headers, ["5yearjournalimpactfactor", "5yearjif", "fiveyearjournalimpactfactor", "fiveyearjif"], []);
    const colTotalCites = findColumn(headers, ["totalcitations", "totalcites"]);
    const colCitableItems = findColumn(headers, ["citableitems"]);
    const colImmediacy = findColumn(headers, ["immediacyindex"]);
    const colEigenfactor = findColumn(headers, ["eigenfactorscore", "eigenfactor"]);
    const colArticleInfluence = findColumn(headers, ["articleinfluencescore"]);

    if (colIssn === -1 && colJournal === -1) {
      out.warnings.push("No ISSN column and no journal-title column found — cannot key the rows.");
      out.skipped = table.length - headerIdx - 1;
      return out;
    }
    if (colQuartile === -1 && colJif === -1 && colJci === -1 && colJifRank === -1 && colJciRank === -1 && colJciQuartile === -1 && colFiveYearJif === -1) {
      out.warnings.push("No quartile, Impact Factor, JCI or rank column found — nothing to store. (If this is a Master Journal List export, use the WoS journal list import instead.)");
      out.skipped = table.length - headerIdx - 1;
      return out;
    }

    for (let r = headerIdx + 1; r < table.length; r++) {
      const row = table[r];
      if (!row || row.every((c) => String(c).trim() === "")) continue;
      const cell = (i) => (i >= 0 && i < row.length ? String(row[i]).trim() : "");
      const issns = [];
      [colIssn, colEissn, colIssnL].forEach((c) => {
        parseIssnList(cell(c)).forEach((x) => { if (issns.indexOf(x) === -1) issns.push(x); });
      });
      const journal = cell(colJournal);
      const year = colYear >= 0 ? parseYear(cell(colYear)) : editionYear;
      const quartile = parseQuartile(cell(colQuartile));
      const jif = parseJif(cell(colJif));
      const wosIndex = cell(colIndex);
      const wosCategory = wosCategoryFromIndex(wosIndex) || "";
      const category = cell(colCategory);
      // The rest of the JCR record: rank text is kept whole
      // ("12/167"), decimals use the SJR decimal-comma rule,
      // counts strip thousands commas. Absent columns read
      // blank, never guessed.
      const jifRank = cell(colJifRank);
      const jifPercentile = parseSjrScore(cell(colJifPct));
      const jci = parseSjrScore(cell(colJci));
      const jciRank = cell(colJciRank);
      const jciQuartile = parseQuartile(cell(colJciQuartile));
      const jciPercentile = parseSjrScore(cell(colJciPct));
      const fiveYearJif = parseSjrScore(cell(colFiveYearJif));
      const totalCitations = parseCount(cell(colTotalCites));
      const citableItems = parseCount(cell(colCitableItems));
      const immediacyIndex = parseSjrScore(cell(colImmediacy));
      const eigenfactor = parseSjrScore(cell(colEigenfactor));
      const articleInfluence = parseSjrScore(cell(colArticleInfluence));
      if (!issns.length && !journal) { out.skipped++; out.skippedReasons.noKey++; continue; }
      if (!year) { out.skipped++; out.skippedReasons.noYear++; continue; }
      if (!quartile && jif === null && jci === null && !jifRank && !jciRank && !jciQuartile && fiveYearJif === null) { out.skipped++; out.skippedReasons.noValue++; continue; }
      // One stored row per ISSN so lookup by either ISSN works.
      // Rows with no ISSN are stored once, keyed by journal title.
      const keys = issns.length ? issns : [""];
      keys.forEach((issn) => {
        out.rows.push({
          issn: issn, journal: journal, year: year,
          quartile: quartile, jif: jif,
          wosIndex: wosIndex, wosCategory: wosCategory,
          category: category, sourceFile: sourceFile,
          editionYear: editionYear || year,
          jifRank: jifRank, jifPercentile: jifPercentile,
          jci: jci, jciRank: jciRank, jciQuartile: jciQuartile,
          jciPercentile: jciPercentile, fiveYearJif: fiveYearJif,
          totalCitations: totalCitations, citableItems: citableItems,
          immediacyIndex: immediacyIndex, eigenfactor: eigenfactor,
          articleInfluence: articleInfluence,
        });
      });
    }
    return out;
  }

  // ---------- MJL parsing (WoS index only, no metrics) ----------
  // Columns (Clarivate Master Journal List export): Journal Title,
  // ISSN, eISSN, Web of Science Index (SCIE/SSCI/AHCI/ESCI), ...
  function parseMJLText(text, opts) {
    opts = opts || {};
    const sourceFile = opts.fileName || "";
    const table = parseCsv(text);
    const out = { kind: "mjl", rows: [], skipped: 0, warnings: [] };
    if (!table.length) { out.warnings.push("File is empty."); return out; }
    let headerIdx = -1;
    for (let i = 0; i < Math.min(table.length, 10); i++) {
      const norm = table[i].map(normaliseHeader);
      if (norm.some((h) => h.indexOf("index") !== -1) ||
          norm.indexOf("issn") !== -1) { headerIdx = i; break; }
    }
    if (headerIdx === -1) {
      out.warnings.push("No header row found (looked for an index / ISSN column).");
      out.skipped = table.length;
      return out;
    }
    const headers = table[headerIdx];
    const colIssn = findColumn(headers, ["issn", "eissn"]);
    const colEissn = findColumn(headers, ["eissn"]);
    const colJournal = findJournalColumn(headers);
    const colIndex = findColumn(headers, ["webofscienceindex", "wosindex", "index", "edition"]);
    if (colIndex === -1) {
      out.warnings.push("No WoS index column found — this does not look like a Master Journal List export.");
      out.skipped = table.length - headerIdx - 1;
      return out;
    }
    for (let r = headerIdx + 1; r < table.length; r++) {
      const row = table[r];
      if (!row || row.every((c) => String(c).trim() === "")) continue;
      const cell = (i) => (i >= 0 && i < row.length ? String(row[i]).trim() : "");
      const issns = [];
      [colIssn, colEissn].forEach((c) => {
        parseIssnList(cell(c)).forEach((x) => { if (issns.indexOf(x) === -1) issns.push(x); });
      });
      const wosCategory = wosCategoryFromIndex(cell(colIndex));
      if (!issns.length && !cell(colJournal)) { out.skipped++; continue; }
      if (!wosCategory) { out.skipped++; continue; }
      (issns.length ? issns : [""]).forEach((issn) => {
        out.rows.push({
          issn: issn, journal: cell(colJournal), year: null,
          quartile: "", jif: null, wosIndex: cell(colIndex),
          wosCategory: wosCategory, category: "", sourceFile: sourceFile,
          editionYear: null,
        });
      });
    }
    return out;
  }

  // ---------- HEC parsing (HJRS list import, manual) ----------
  // HEC Recognized National Research Journals list (HEC
  // publishes it as a PDF table; the user exports it to
  // CSV/Excel themselves): Title of the Journal, ISSN P,
  // ISSN E, Publisher, Subject, Category ("W category",
  // "X category", "Y category" or bare W/X/Y). One stored row
  // per ISSN, keyed by ISSN alone (no year — the category is
  // current, like the WoS list). A row: { issn, journal,
  // hecCategory, hecSource: "HJRS import", sourceFile }.
  // The HEC category is a FALLBACK only: it is never a
  // quartile and never a WoS category, and it is only shown
  // when the journal has no WoS category and no SJR quartile.
  function parseHecCategoryCell(value) {
    if (!value) return "";
    const v = String(value).trim().toUpperCase();
    if (v === "W" || v.indexOf("W CATEGORY") === 0 || v === "W-CATEGORY") return "W";
    if (v === "X" || v.indexOf("X CATEGORY") === 0 || v === "X-CATEGORY") return "X";
    if (v === "Y" || v.indexOf("Y CATEGORY") === 0 || v === "Y-CATEGORY") return "Y";
    return "";
  }

  function parseHecText(text, opts) {
    opts = opts || {};
    const sourceFile = opts.fileName || "";
    const table = parseCsv(text);
    const out = { kind: "hec", rows: [], skipped: 0, warnings: [] };
    if (!table.length) { out.warnings.push("File is empty."); return out; }
    let headerIdx = -1;
    for (let i = 0; i < Math.min(table.length, 10); i++) {
      const norm = table[i].map(normaliseHeader);
      if (norm.indexOf("category") !== -1 ||
          norm.some((h) => h.indexOf("category") !== -1) ||
          norm.indexOf("issn") !== -1) { headerIdx = i; break; }
    }
    if (headerIdx === -1) {
      out.warnings.push("No header row found (looked for a category / ISSN column).");
      out.skipped = table.length;
      return out;
    }
    const headers = table[headerIdx];
    const colIssn = findColumn(headers, ["issnp", "issn", "eissn"]);
    const colEissn = findColumn(headers, ["issne", "eissn"]);
    const colJournal = findJournalColumn(headers);
    const colCategory = findColumn(headers, ["category", "heccategory"]);
    if (colCategory === -1) {
      out.warnings.push("No category column found — this does not look like an HEC recognised-journals list.");
      out.skipped = table.length - headerIdx - 1;
      return out;
    }
    for (let r = headerIdx + 1; r < table.length; r++) {
      const row = table[r];
      if (!row || row.every((c) => String(c).trim() === "")) continue;
      const cell = (i) => (i >= 0 && i < row.length ? String(row[i]).trim() : "");
      const issns = [];
      [colIssn, colEissn].forEach((c) => {
        parseIssnList(cell(c)).forEach((x) => { if (issns.indexOf(x) === -1) issns.push(x); });
      });
      const hecCategory = parseHecCategoryCell(cell(colCategory));
      if (!issns.length && !cell(colJournal)) { out.skipped++; continue; }
      if (!hecCategory) { out.skipped++; continue; }
      (issns.length ? issns : [""]).forEach((issn) => {
        out.rows.push({
          issn: issn, journal: cell(colJournal),
          hecCategory: hecCategory, hecSource: "HJRS import",
          sourceFile: sourceFile,
        });
      });
    }
    return out;
  }

  // ---------- SJR parsing ----------
  // SJR CSV (scimagojr.com download, human download in a browser —
  // automated fetch is Cloudflare-blocked, verified 27 Nov 2026):
  // columns include Title, Issn, SJR, SJR Best Quartile, H index,
  // Total Docs., Categories, Area, Year (in the sjrdata republish:
  // year, rank, sourceid, title, type, issn, publisher, sjr,
  // sjr_best_quartile, h_index, categories, area).
  // A row: { issn, journal, year, quartile (best), sjr, categories }.
  function parseSjrText(text, opts) {
    opts = opts || {};
    const sourceFile = opts.fileName || "";
    const table = parseCsv(text);
    const out = { kind: "sjr", rows: [], skipped: 0, warnings: [] };
    if (!table.length) { out.warnings.push("File is empty."); return out; }
    let headerIdx = -1;
    for (let i = 0; i < Math.min(table.length, 10); i++) {
      const norm = table[i].map(normaliseHeader);
      if (norm.indexOf("issn") !== -1 || norm.some((h) => h.indexOf("sjrbestquartile") !== -1)) { headerIdx = i; break; }
    }
    if (headerIdx === -1) {
      out.warnings.push("No header row found (looked for ISSN / SJR Best Quartile columns).");
      out.skipped = table.length;
      return out;
    }
    const headers = table[headerIdx];
    const colIssn = findColumn(headers, ["issn"]);
    const colJournal = findJournalColumn(headers);
    // Year column: EXACT match only. The real SJR headers contain
    // "Total Docs. (3years)", whose normalised form contains
    // "year" — a substring search would take that column and read
    // document counts (1955, 1971, ...) as years. The real export
    // has no Year column at all; the year comes from the headers
    // ("Total Docs. (2025)") or the file name instead (below).
    const colYear = headers.findIndex((h) => normaliseHeader(h) === "year");
    const colQuartile = findColumn(headers, ["sjrbestquartile", "bestquartile", "quartile"]);
    const colSjr = findColumn(headers, ["sjr"]);
    const colCategories = findColumn(headers, ["categories", "category"]);
    if (colQuartile === -1) {
      out.warnings.push("No quartile column found (looked for SJR Best Quartile).");
      out.skipped = table.length - headerIdx - 1;
      return out;
    }
    // The year these rows describe. The real SCImago export has
    // NO Year column — the year lives in the headers ("Total
    // Docs. (2025)") — so: Year column first, then the year
    // passed in (file name / year select / auto-fetch), then a
    // year found in any header cell. Without a year the rows
    // cannot be stored year-correctly, so they are skipped and
    // the warning says why instead of a silent "no data".
    let fileYear = opts.year ? parseYear(String(opts.year)) : null;
    if (!fileYear) {
      for (const h of headers) {
        const y = parseYear(h);
        if (y) { fileYear = y; break; }
      }
    }
    if (colYear === -1 && !fileYear) {
      out.warnings.push("No year in this file: no Year column, and no year in the headers or file name. SJR data is stored by year, so the rows were skipped.");
    }
    for (let r = headerIdx + 1; r < table.length; r++) {
      const row = table[r];
      if (!row || row.every((c) => String(c).trim() === "")) continue;
      const cell = (i) => (i >= 0 && i < row.length ? String(row[i]).trim() : "");
      const issns = parseIssnList(cell(colIssn));
      const year = colYear >= 0 ? parseYear(cell(colYear)) : fileYear;
      const quartile = parseQuartile(cell(colQuartile));
      if (!issns.length || !year || !quartile) { out.skipped++; continue; }
      issns.forEach((issn) => {
        out.rows.push({
          issn: issn, journal: cell(colJournal), year: year,
          quartile: quartile, sjr: parseSjrScore(cell(colSjr)),
          categories: cell(colCategories), sourceFile: sourceFile,
        });
      });
    }
    return out;
  }

  // ---------- Article-list parsing (batch upload) ----------
  // Columns understood (any subset; missing columns are tolerated):
  // title, journal, year, doi, issn, volume/pages. Fuzzy header
  // match, so the Naqqash Scholar CSV (n,title,journal,volume_pages,
  // year,doi) works as-is, and so does a hand-made sheet.
  function parseArticleListText(text) {
    const table = parseCsv(text);
    const out = { rows: [], skipped: 0, warnings: [] };
    if (!table.length) { out.warnings.push("File is empty."); return out; }
    let headerIdx = -1;
    for (let i = 0; i < Math.min(table.length, 5); i++) {
      const norm = table[i].map(normaliseHeader);
      if (norm.indexOf("title") !== -1 || norm.indexOf("journal") !== -1) { headerIdx = i; break; }
    }
    if (headerIdx === -1) {
      out.warnings.push("No header row found (looked for a title / journal column). First row is treated as data only if it has a title.");
      // Fall back: treat every row as [title, journal, year, doi].
      table.forEach((row) => {
        if (!row || row.every((c) => String(c).trim() === "")) return;
        out.rows.push({
          title: String(row[0] || "").trim(),
          journal: String(row[1] || "").trim(),
          year: parseYear(row[2]), doi: "",
          issn: "", volumePages: String(row[3] || "").trim(),
        });
      });
      return out;
    }
    const headers = table[headerIdx];
    const colTitle = findColumn(headers, ["title", "articletitle", "paper"]);
    const colJournal = findColumn(headers, ["journal", "journaltitle", "sourcetitle", "publication"]);
    const colYear = findColumn(headers, ["year", "publicationyear", "pubyear"]);
    const colDoi = findColumn(headers, ["doi"]);
    const colIssn = findColumn(headers, ["issn"]);
    const colVol = findColumn(headers, ["volumepages", "volume", "pages", "volumeissuepages"]);
    for (let r = headerIdx + 1; r < table.length; r++) {
      const row = table[r];
      if (!row || row.every((c) => String(c).trim() === "")) continue;
      const cell = (i) => (i >= 0 && i < row.length ? String(row[i]).trim() : "");
      const title = cell(colTitle);
      if (!title) { out.skipped++; continue; }
      out.rows.push({
        title: title,
        journal: cell(colJournal),
        year: parseYear(cell(colYear)),
        doi: (cell(colDoi).match(/10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i) || [""])[0],
        issn: normaliseIssn(cell(colIssn)),
        volumePages: cell(colVol),
      });
    }
    return out;
  }

  // ---------- Stores (same interface, memory + IndexedDB) ----------

  function jcrKey(issn, year) { return (issn || "") + "|" + (year || ""); }
  function sjrKey(issn, year) { return (issn || "") + "|" + (year || ""); }

  // In-memory store: used by the Node tests and as a fallback.
  function MemoryStore() {
    this.jcr = new Map();   // key issn|year -> row
    this.sjr = new Map();
    this.hec = new Map();   // key ISSN alone -> HEC row (no year)
    this.meta = { jcrFiles: [], sjrFiles: [], mjlFiles: [], hecFiles: [], importedAt: null };
  }
  MemoryStore.prototype.putJcr = function (rows, fileMeta) {
    rows.forEach((row) => { this.jcr.set(jcrKey(row.issn, row.year), row); });
    if (fileMeta) this.meta.jcrFiles.push(fileMeta);
    this.meta.importedAt = new Date().toISOString();
    return Promise.resolve(rows.length);
  };
  MemoryStore.prototype.putSjr = function (rows, fileMeta) {
    rows.forEach((row) => { this.sjr.set(sjrKey(row.issn, row.year), row); });
    if (fileMeta) this.meta.sjrFiles.push(fileMeta);
    this.meta.importedAt = new Date().toISOString();
    return Promise.resolve(rows.length);
  };
  MemoryStore.prototype.putMjl = function (rows, fileMeta) {
    // MJL rows have no year: store under every year key is wrong.
    // Instead they live in a separate map keyed by ISSN alone.
    if (!this.mjl) this.mjl = new Map();
    rows.forEach((row) => { if (row.issn) this.mjl.set(row.issn, row); });
    // One meta entry per file name: repeated auto-saves of the
    // same list replace the entry instead of appending one per
    // article (the batch used to append dozens).
    if (fileMeta) {
      const list = this.meta.mjlFiles;
      const last = list[list.length - 1];
      if (last && last.fileName === fileMeta.fileName) list[list.length - 1] = fileMeta;
      else list.push(fileMeta);
    }
    this.meta.importedAt = new Date().toISOString();
    return Promise.resolve(rows.length);
  };
  MemoryStore.prototype.putHec = function (rows, fileMeta) {
    // HEC rows have no year: they live in a separate map keyed
    // by ISSN alone, like the MJL rows. One meta entry per file
    // name, like the MJL store.
    rows.forEach((row) => { if (row.issn) this.hec.set(row.issn, row); });
    if (fileMeta) {
      const list = this.meta.hecFiles;
      const last = list[list.length - 1];
      if (last && last.fileName === fileMeta.fileName) list[list.length - 1] = fileMeta;
      else list.push(fileMeta);
    }
    this.meta.importedAt = new Date().toISOString();
    return Promise.resolve(rows.length);
  };
  // One stored HEC category by ISSN, or null. Same expiry rule
  // as the MJL store: rows stamped with an expiry (automatic
  // DOAJ checks) are honoured; rows without one (manual HJRS
  // imports) are always valid.
  MemoryStore.prototype.getHec = function (issns) {
    const list = (issns || []).filter(Boolean);
    for (const issn of list) {
      const row = this.hec ? this.hec.get(issn) : null;
      if (row && row.hecCategory) {
        if (!row.expires || new Date(row.expires).getTime() > Date.now()) {
          return Promise.resolve({ category: row.hecCategory, source: row.hecSource || "HJRS import", issn });
        }
      }
    }
    return Promise.resolve(null);
  };
  // One stored WoS category by ISSN, or a stored "not
  // indexed" answer, or null. Rows stamped with an expiry
  // (automatic per-article saves) are honoured; rows
  // without one (manual file imports) are always valid. A
  // stored negative is a distinct answer, not a category:
  // it carries notIndexed: true and an empty category, so
  // it can never read as a W/X. Categories are checked
  // across all ISSNs first, so a category on any ISSN wins
  // over a negative on another. This is the store-first
  // read: a journal fetched before is answered here with
  // no tab opened.
  MemoryStore.prototype.getMjl = function (issns) {
    const list = (issns || []).filter(Boolean);
    const valid = (row) => row && (!row.expires || new Date(row.expires).getTime() > Date.now());
    for (const issn of list) {
      const row = this.mjl ? this.mjl.get(issn) : null;
      if (row && row.wosCategory && valid(row)) {
        return Promise.resolve({ category: row.wosCategory, index: row.wosIndex || "", issn });
      }
    }
    for (const issn of list) {
      const row = this.mjl ? this.mjl.get(issn) : null;
      if (row && row.notIndexed && valid(row)) {
        return Promise.resolve({ category: "", index: "", issn, notIndexed: true });
      }
    }
    return Promise.resolve(null);
  };
  MemoryStore.prototype.getRank = function (issns, year) {
    return Promise.resolve(lookupRankSync(this, issns, year));
  };
  // Journal titles by exact normalised match (3 Dec 2026):
  // SJR and JCR rows for the year, MJL and HEC rows without
  // one. The match is the pure matchJournalTitles helper, so
  // both stores answer the same way. A full-store scan is a
  // user-triggered one-off, not a per-row cost.
  MemoryStore.prototype.findJournalByTitle = function (year, title) {
    const rows = [];
    const take = (map, yearFilter) => {
      if (!map) return;
      map.forEach((row) => {
        if (!row) return;
        if (yearFilter && row.year !== year) return;
        rows.push(row);
      });
    };
    take(this.sjr, true);
    take(this.jcr, true);
    take(this.mjl, false);
    take(this.hec, false);
    return Promise.resolve(matchJournalTitles(rows, title));
  };
  MemoryStore.prototype.getMeta = function () {
    return Promise.resolve({
      jcrFiles: this.meta.jcrFiles.slice(),
      sjrFiles: this.meta.sjrFiles.slice(),
      mjlFiles: this.meta.mjlFiles.slice(),
      hecFiles: this.meta.hecFiles.slice(),
      importedAt: this.meta.importedAt,
      jcrRows: this.jcr.size, sjrRows: this.sjr.size,
      // Stored "not indexed" answers live in the same map
      // but are not journals with a category: the count
      // (and the "N journals stored" status) counts
      // categorised rows only.
      mjlRows: this.mjl ? Array.from(this.mjl.values()).filter((r) => r && r.wosCategory).length : 0,
      hecRows: this.hec ? this.hec.size : 0,
    });
  };
  MemoryStore.prototype.clear = function () {
    this.jcr.clear(); this.sjr.clear();
    if (this.mjl) this.mjl.clear();
    if (this.hec) this.hec.clear();
    this.meta = { jcrFiles: [], sjrFiles: [], mjlFiles: [], hecFiles: [], importedAt: null };
    return Promise.resolve();
  };

  // Synchronous core of the lookup, shared by both stores.
  // issns: array of compact ISSNs (print/online/ISSN-L, any order).
  // Returns null when nothing is known for that ISSN+year — the
  // caller must say "no data", never substitute another year.
  // A WoS category already stored for one of these ISSNs
  // (per-article MJL check or MJL file import). Category is
  // current, not year-correct, so it is returned alongside any
  // quartile, never as one. An expired automatic row does not
  // count; a row without an expiry is always valid.
  // (28 Nov 2026: the SJR/JCR branches below used to drop this
  // and return wosCategory "", so every SJR row re-entered the
  // WoS pass on every batch even though its category was
  // already stored — the pass is what felt slow.)
  function storedMjlCategory(store, list) {
    if (!store || !store.mjl) return "";
    for (const issn of list) {
      const row = store.mjl.get(issn);
      if (row && row.wosCategory && (!row.expires || new Date(row.expires).getTime() > Date.now())) return row.wosCategory;
    }
    return "";
  }

  function lookupRankSync(store, issns, year) {
    const list = (issns || []).filter(Boolean);
    if (!list.length || !year) return null;
    // 1. JCR, exact ISSN + exact year.
    for (const issn of list) {
      const row = store.jcr.get(jcrKey(issn, year));
      if (row) {
        return {
          source: "JCR", quartile: row.quartile || "",
          jif: (row.jif === null || row.jif === undefined) ? null : row.jif,
          wosCategory: row.wosCategory || storedMjlCategory(store, list),
          wosIndex: row.wosIndex || "",
          category: row.category || "",
          journal: row.journal || "", year: year,
          editionYear: row.editionYear || year,
          sourceFile: row.sourceFile || "",
          // The full JCR record (2 Dec 2026). Old stored rows
          // do not carry these fields: they read as blank, so
          // an old row still renders exactly as before.
          jifRank: row.jifRank || "",
          jifPercentile: metricOrNull(row.jifPercentile),
          jci: metricOrNull(row.jci),
          jciRank: row.jciRank || "",
          jciQuartile: row.jciQuartile || "",
          jciPercentile: metricOrNull(row.jciPercentile),
          fiveYearJif: metricOrNull(row.fiveYearJif),
          totalCitations: metricOrNull(row.totalCitations),
          citableItems: metricOrNull(row.citableItems),
          immediacyIndex: metricOrNull(row.immediacyIndex),
          eigenfactor: metricOrNull(row.eigenfactor),
          articleInfluence: metricOrNull(row.articleInfluence),
        };
      }
    }
    // 2. JCR by journal title is NOT attempted here — title matching
    //    is too fuzzy for a submission list. ISSN is the key.
    // 3. SJR fallback, exact ISSN + exact year, labelled as SJR.
    for (const issn of list) {
      const row = store.sjr.get(sjrKey(issn, year));
      if (row) {
        return {
          source: "SJR", quartile: row.quartile || "",
          jif: null, sjr: (row.sjr === null || row.sjr === undefined) ? null : row.sjr,
          wosCategory: storedMjlCategory(store, list), wosIndex: "", category: row.categories || "",
          journal: row.journal || "", year: year,
          editionYear: null, sourceFile: row.sourceFile || "",
        };
      }
    }
    // 4. Nothing for this ISSN+year — but a WoS category may still
    //    be known from the MJL import (category is current, not
    //    year-correct, so it is returned separately and labelled).
    //    An expired automatic row does not count (same rule as
    //    getMjl); a row without an expiry is always valid.
    const wosCategory = storedMjlCategory(store, list);
    // 5. HEC fallback, last: only when there is NO WoS category
    //    and NO quartile at all. A DOAJ listing (or an imported
    //    HJRS row) gives HEC Y. It is returned separately and
    //    labelled "HEC Y — fallback, NOT JCR/WoS" — it is never
    //    a quartile and never a WoS category, and it never
    //    overrides a W/X above.
    let hecCategory = "", hecSource = "";
    if (!wosCategory && store.hec) {
      for (const issn of list) {
        const row = store.hec.get(issn);
        if (row && row.hecCategory && (!row.expires || new Date(row.expires).getTime() > Date.now())) {
          hecCategory = row.hecCategory; hecSource = row.hecSource || "HJRS import"; break;
        }
      }
    }
    return { source: "none", quartile: "", jif: null, wosCategory: wosCategory,
             wosIndex: "", category: "", journal: "", year: year,
             hecCategory: hecCategory, hecSource: hecSource,
             editionYear: null, sourceFile: "" };
  }

  // ---------- Journal title matching (3 Dec 2026) ----------
  // DOI-less problem rows are ranked by journal name + year.
  // Journal names are unreliable as a key, so the match is
  // exact after normalisation only: case, punctuation and
  // whitespace are ignored, but a near match is not a match
  // (Phytopharmacology Research Journal is not Phytotherapy
  // Research; Journal of Biotech Research is not Research
  // Journal of Biotechnology). Rows are { journal, issn } from
  // any title-carrying store: SJR and JCR for the year, MJL and
  // HEC without a year. Returns { status, issns, titles }:
  // "one" carries every ISSN of the one matched journal (print
  // + online, and the same title in several stores), "many"
  // when the matched rows carry more than one distinct loose
  // title, "none" when nothing matches.
  function normaliseJournalTitle(title) {
    return String(title || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  }
  function looseJournalTitle(title) {
    return String(title || "").toLowerCase().replace(/\s+/g, " ").trim();
  }
  function matchJournalTitles(rows, title) {
    const want = normaliseJournalTitle(title);
    const out = { status: "none", issns: [], titles: [] };
    if (!want) return out;
    const matches = (rows || []).filter((r) => r && r.issn && normaliseJournalTitle(r.journal) === want);
    if (!matches.length) return out;
    const loose = [];
    const issns = [];
    matches.forEach((r) => {
      const l = looseJournalTitle(r.journal);
      if (loose.indexOf(l) === -1) loose.push(l);
      if (issns.indexOf(r.issn) === -1) issns.push(r.issn);
    });
    out.issns = issns;
    out.titles = loose;
    out.status = loose.length > 1 ? "many" : "one";
    return out;
  }

  // IndexedDB store (browser only). Same interface as MemoryStore.
  // DB: journal-quartile-db v2; stores jcr, sjr (keyPath "key"),
  // mjl, hec (keyPath "issn"), meta (keyPath "id", one row id "meta").
  // v2 adds the hec store (27 Nov 2026, HEC fallback); existing
  // v1 databases upgrade in place, keeping their jcr/sjr/mjl rows.
  function IdbStore() { this._db = null; }
  IdbStore.prototype._open = function () {
    const self = this;
    if (self._db) return Promise.resolve(self._db);
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB is not available in this context.")); return; }
      const req = indexedDB.open("journal-quartile-db", 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("jcr")) db.createObjectStore("jcr", { keyPath: "key" });
        if (!db.objectStoreNames.contains("sjr")) db.createObjectStore("sjr", { keyPath: "key" });
        if (!db.objectStoreNames.contains("mjl")) db.createObjectStore("mjl", { keyPath: "issn" });
        if (!db.objectStoreNames.contains("hec")) db.createObjectStore("hec", { keyPath: "issn" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "id" });
      };
      req.onsuccess = () => { self._db = req.result; resolve(self._db); };
      req.onerror = () => reject(req.error || new Error("IndexedDB open failed."));
    });
  };
  IdbStore.prototype._tx = function (storeNames, mode, fn) {
    return this._open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(storeNames, mode);
      const done = fn(tx);
      tx.oncomplete = () => resolve(done);
      tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed."));
    }));
  };
  IdbStore.prototype._putRows = function (storeName, rows, keyFn) {
    return this._tx([storeName], "readwrite", (tx) => {
      const os = tx.objectStore(storeName);
      rows.forEach((row) => { const r = Object.assign({}, row); r.key = keyFn(row); os.put(r); });
      return rows.length;
    });
  };
  IdbStore.prototype.putJcr = function (rows, fileMeta) {
    const self = this;
    return self._putRows("jcr", rows, (r) => jcrKey(r.issn, r.year))
      .then((n) => self._saveMeta("jcr", fileMeta).then(() => n));
  };
  IdbStore.prototype.putSjr = function (rows, fileMeta) {
    const self = this;
    return self._putRows("sjr", rows, (r) => sjrKey(r.issn, r.year))
      .then((n) => self._saveMeta("sjr", fileMeta).then(() => n));
  };
  IdbStore.prototype.putMjl = function (rows, fileMeta) {
    const self = this;
    return self._tx(["mjl"], "readwrite", (tx) => {
      const os = tx.objectStore("mjl");
      rows.forEach((row) => { if (row.issn) os.put(row); });
      return rows.length;
    }).then((n) => self._saveMeta("mjl", fileMeta).then(() => n));
  };
  IdbStore.prototype.putHec = function (rows, fileMeta) {
    const self = this;
    return self._tx(["hec"], "readwrite", (tx) => {
      const os = tx.objectStore("hec");
      rows.forEach((row) => { if (row.issn) os.put(row); });
      return rows.length;
    }).then((n) => self._saveMeta("hec", fileMeta).then(() => n));
  };
  IdbStore.prototype.getHec = function (issns) {
    const self = this;
    const list = (issns || []).filter(Boolean);
    if (!list.length) return Promise.resolve(null);
    return self._open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(["hec"], "readonly");
      let pending = list.length, done = false;
      list.forEach((issn) => {
        const req = tx.objectStore("hec").get(issn);
        req.onsuccess = () => {
          const row = req.result;
          if (!done && row && row.hecCategory && (!row.expires || new Date(row.expires).getTime() > Date.now())) {
            done = true;
            resolve({ category: row.hecCategory, source: row.hecSource || "HJRS import", issn });
          } else if (--pending === 0 && !done) resolve(null);
        };
        req.onerror = () => { if (--pending === 0 && !done) resolve(null); };
      });
      tx.onerror = () => reject(tx.error || new Error("IndexedDB read failed."));
    }));
  };
  IdbStore.prototype._saveMeta = function (kind, fileMeta) {
    if (!fileMeta) return Promise.resolve();
    return this._tx(["meta"], "readwrite", (tx) => {
      const os = tx.objectStore("meta");
      const get = os.get("meta");
      get.onsuccess = () => {
        const meta = get.result || { id: "meta", jcrFiles: [], sjrFiles: [], mjlFiles: [], hecFiles: [], importedAt: null };
        const key = kind + "Files";
        // One meta entry per file name: repeated auto-saves of the
        // same list replace the entry instead of appending one
        // per article.
        const list = meta[key] || [];
        const last = list[list.length - 1];
        if (last && last.fileName === fileMeta.fileName) list[list.length - 1] = fileMeta;
        else list.push(fileMeta);
        meta[key] = list;
        meta.importedAt = new Date().toISOString();
        os.put(meta);
      };
      return null;
    });
  };
  // One stored WoS category by ISSN, or a stored "not
  // indexed" answer, or null. Same rule as the MemoryStore
  // twin: an expired automatic row does not count, a row
  // without an expiry is always valid. A stored negative
  // carries notIndexed: true and an empty category, so it
  // can never read as a W/X. Categories are checked across
  // all ISSNs first, so a category on any ISSN wins over a
  // negative on another.
  IdbStore.prototype.getMjl = function (issns) {
    const self = this;
    const list = (issns || []).filter(Boolean);
    if (!list.length) return Promise.resolve(null);
    return self._open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(["mjl"], "readonly");
      const rows = [];
      let pending = list.length;
      list.forEach((issn) => {
        const req = tx.objectStore("mjl").get(issn);
        const done = () => {
          if (--pending === 0) {
            const valid = (row) => row && (!row.expires || new Date(row.expires).getTime() > Date.now());
            for (const row of rows) {
              if (row && row.wosCategory && valid(row)) {
                resolve({ category: row.wosCategory, index: row.wosIndex || "", issn: row.issn });
                return;
              }
            }
            for (const row of rows) {
              if (row && row.notIndexed && valid(row)) {
                resolve({ category: "", index: "", issn: row.issn, notIndexed: true });
                return;
              }
            }
            resolve(null);
          }
        };
        req.onsuccess = () => { rows.push(req.result || null); done(); };
        req.onerror = done;
      });
      tx.onerror = () => reject(tx.error || new Error("IndexedDB read failed."));
    }));
  };
  IdbStore.prototype.getRank = function (issns, year) {
    const self = this;
    const list = (issns || []).filter(Boolean);
    if (!list.length || !year) return Promise.resolve(null);
    return self._open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(["jcr", "sjr", "mjl", "hec"], "readonly");
      const out = { jcr: null, sjr: null, mjl: null, hec: null };
      let pending = 0;
      const check = () => {
        if (pending > 0) return;
        if (out.jcr) {
          resolve({ source: "JCR", quartile: out.jcr.quartile || "",
            jif: (out.jcr.jif === null || out.jcr.jif === undefined) ? null : out.jcr.jif,
            wosCategory: out.jcr.wosCategory || out.mjl || "", wosIndex: out.jcr.wosIndex || "",
            category: out.jcr.category || "", journal: out.jcr.journal || "",
            year: year, editionYear: out.jcr.editionYear || year,
            sourceFile: out.jcr.sourceFile || "" });
        } else if (out.sjr) {
          resolve({ source: "SJR", quartile: out.sjr.quartile || "", jif: null,
            sjr: (out.sjr.sjr === null || out.sjr.sjr === undefined) ? null : out.sjr.sjr,
            // 28 Nov 2026: a stored MJL category rides on the
            // SJR rank too — it used to be dropped here, so
            // every SJR row re-entered the WoS pass on every
            // batch even though its category was already stored.
            wosCategory: out.mjl || "", wosIndex: "", category: out.sjr.categories || "",
            journal: out.sjr.journal || "", year: year,
            editionYear: null, sourceFile: out.sjr.sourceFile || "" });
        } else {
          resolve({ source: "none", quartile: "", jif: null,
            wosCategory: out.mjl || "", wosIndex: "", category: "",
            journal: "", year: year,
            hecCategory: (out.hec && !out.mjl) ? (out.hec.hecCategory || "") : "",
            hecSource: (out.hec && !out.mjl) ? (out.hec.hecSource || "") : "",
            editionYear: null, sourceFile: "" });
        }
      };
      // JCR first, in ISSN order.
      const tryJcr = (i) => {
        if (out.jcr || i >= list.length) { trySjr(0); return; }
        pending++;
        const req = tx.objectStore("jcr").get(jcrKey(list[i], year));
        req.onsuccess = () => { pending--; if (req.result) out.jcr = req.result; tryJcr(i + 1); };
        req.onerror = () => { pending--; tryJcr(i + 1); };
      };
      const trySjr = (i) => {
        if (out.sjr || i >= list.length) { tryMjl(0); return; }
        pending++;
        const req = tx.objectStore("sjr").get(sjrKey(list[i], year));
        req.onsuccess = () => { pending--; if (req.result) out.sjr = req.result; trySjr(i + 1); };
        req.onerror = () => { pending--; trySjr(i + 1); };
      };
      const tryMjl = (i) => {
        if (out.mjl || i >= list.length) { tryHec(0); return; }
        pending++;
        const req = tx.objectStore("mjl").get(list[i]);
        req.onsuccess = () => { pending--; if (req.result && req.result.wosCategory && (!req.result.expires || new Date(req.result.expires).getTime() > Date.now())) out.mjl = req.result.wosCategory; tryMjl(i + 1); };
        req.onerror = () => { pending--; tryMjl(i + 1); };
      };
      // HEC fallback, last and only when there is no WoS
      // category: a stored HEC row (DOAJ check or HJRS import)
      // gives HEC Y. It never overrides W/X and never becomes
      // a quartile.
      const tryHec = (i) => {
        if (out.hec || i >= list.length) { check(); return; }
        pending++;
        const req = tx.objectStore("hec").get(list[i]);
        req.onsuccess = () => { pending--; if (req.result && req.result.hecCategory && (!req.result.expires || new Date(req.result.expires).getTime() > Date.now())) out.hec = req.result; tryHec(i + 1); };
        req.onerror = () => { pending--; tryHec(i + 1); };
      };
      tx.onerror = () => reject(tx.error || new Error("IndexedDB read failed."));
      tryJcr(0);
    }));
  };
  // Journal titles by exact normalised match (3 Dec 2026):
  // same scan as the MemoryStore, one getAll per title-carrying
  // store in a single readonly transaction. A user-triggered
  // one-off, not a per-row cost.
  IdbStore.prototype.findJournalByTitle = function (year, title) {
    const self = this;
    return self._open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(["sjr", "jcr", "mjl", "hec"], "readonly");
      const rows = [];
      let pending = 4;
      const done = () => { if (--pending === 0) resolve(matchJournalTitles(rows, title)); };
      const collect = (name, yearFilter) => {
        const req = tx.objectStore(name).getAll();
        req.onsuccess = () => {
          (req.result || []).forEach((row) => {
            if (!row) return;
            if (yearFilter && row.year !== year) return;
            rows.push(row);
          });
          done();
        };
        req.onerror = done;
      };
      collect("sjr", true);
      collect("jcr", true);
      collect("mjl", false);
      collect("hec", false);
      tx.onerror = () => reject(tx.error || new Error("IndexedDB read failed."));
    }));
  };
  IdbStore.prototype.getMeta = function () {
    return this._open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(["meta", "jcr", "sjr", "mjl", "hec"], "readonly");
      const meta = { jcrFiles: [], sjrFiles: [], mjlFiles: [], hecFiles: [], importedAt: null, jcrRows: 0, sjrRows: 0, mjlRows: 0, hecRows: 0 };
      const getMeta = tx.objectStore("meta").get("meta");
      getMeta.onsuccess = () => {
        if (getMeta.result) {
          meta.jcrFiles = getMeta.result.jcrFiles || [];
          meta.sjrFiles = getMeta.result.sjrFiles || [];
          meta.mjlFiles = getMeta.result.mjlFiles || [];
          meta.hecFiles = getMeta.result.hecFiles || [];
          meta.importedAt = getMeta.result.importedAt || null;
        }
      };
      ["jcr", "sjr", "mjl", "hec"].forEach((name) => {
        if (name === "mjl") {
          // Stored "not indexed" answers live in the same
          // store but are not journals with a category: the
          // count (and the "N journals stored" status) counts
          // categorised rows only, via a cursor walk.
          let n = 0;
          const cursorReq = tx.objectStore("mjl").openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (cursor) {
              if (cursor.value && cursor.value.wosCategory) n++;
              cursor.continue();
            } else {
              meta.mjlRows = n;
            }
          };
          return;
        }
        const count = tx.objectStore(name).count();
        count.onsuccess = () => { meta[name + "Rows"] = count.result; };
      });
      tx.oncomplete = () => resolve(meta);
      tx.onerror = () => reject(tx.error || new Error("IndexedDB read failed."));
    }));
  };
  IdbStore.prototype.clear = function () {
    const self = this;
    return self._open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(["jcr", "sjr", "mjl", "hec", "meta"], "readwrite");
      ["jcr", "sjr", "mjl", "hec", "meta"].forEach((n) => tx.objectStore(n).clear());
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB clear failed."));
    }));
  };

  // ---------- Results CSV export ----------

  var RESULTS_HEADER = ["Title", "Journal", "Year", "ISSN", "DOI",
    "JCR quartile (year)", "Impact Factor - JCR (year)",
    "JIF rank (year)", "JIF percentile (year)", "JCI (year)", "JCI rank (year)",
    "JCI quartile (year)", "JCI percentile (year)", "5-year JIF (year)",
    "Total citations (year)", "Citable items (year)", "Immediacy index (year)",
    "Eigenfactor (year)", "Article influence (year)",
    "WoS category",
    "HEC category",
    "SJR quartile - fallback NOT JCR (year)", "Source", "Status / note"];

  function resultRowToCsv(result) {
    const rank = result.rank || {};
    const isJcr = rank.source === "JCR";
    const isSjr = rank.source === "SJR";
    // HEC cell: the HEC category, always labelled as a fallback
    // that is NOT JCR and NOT WoS — never a quartile, never W/X.
    const hec = rank.hecCategory
      ? "HEC " + rank.hecCategory + " (fallback, NOT JCR/WoS; " + (rank.hecSource || "DOAJ") + ")"
      : "";
    // The full JCR record (2 Dec 2026): one column per field,
    // right after the existing JCR columns, filled only for
    // JCR rows — an SJR or no-data row leaves them blank.
    const jcrNum = (v) => (isJcr && v !== null && v !== undefined) ? String(v) : "";
    const jcrText = (v) => isJcr ? (v || "") : "";
    return [
      result.title || "", result.journal || "", result.year || "",
      result.issn || "", result.doi || "",
      isJcr ? (rank.quartile || "") : "",
      isJcr ? (rank.jif === null || rank.jif === undefined ? "" : String(rank.jif)) : "",
      jcrText(rank.jifRank), jcrNum(rank.jifPercentile),
      jcrNum(rank.jci), jcrText(rank.jciRank),
      jcrText(rank.jciQuartile), jcrNum(rank.jciPercentile),
      jcrNum(rank.fiveYearJif), jcrNum(rank.totalCitations),
      jcrNum(rank.citableItems), jcrNum(rank.immediacyIndex),
      jcrNum(rank.eigenfactor), jcrNum(rank.articleInfluence),
      rank.wosCategory || "",
      hec,
      isSjr ? (rank.quartile || "") : "",
      rank.source || "none",
      result.note || "",
    ];
  }

  function resultsToCsv(results) {
    return rowsToCsv(RESULTS_HEADER, (results || []).map(resultRowToCsv));
  }

  // ---------- Batch SJR outcome text (pure, unit-tested) ----------
  // One short line per SJR year outcome in a batch: whether that
  // year's data came from the store, a fresh download, or is
  // missing — so the user can see the auto-fetch actually worked
  // instead of watching tabs open and close.
  // Short plain reason for a failed SJR auto-fetch, from the
  // worker's detail (the per-candidate "tried" list: kinds like
  // wrong-year, http-error 403, timeout, html, not-csv). The
  // panel shows this one short phrase, never the raw URLs.
  // Returns "" when the detail names no known cause.
  function sjrBlockReason(detail) {
    if (!detail) return "";
    const d = String(detail).toLowerCase();
    if (d.indexOf("wrong-year") !== -1) return "SJR returned another year's file";
    if (d.indexOf("http-error 403") !== -1 || d.indexOf("http-error 429") !== -1) return "SJR blocked the download (bot check)";
    if (d.indexOf("challenge") !== -1) return "SJR asked for a human check that did not clear";
    if (d.indexOf("timeout") !== -1 || d.indexOf("budget") !== -1) return "SJR download timed out";
    if (d.indexOf("html") !== -1) return "SJR returned a page, not the file";
    if (d.indexOf("not-csv") !== -1) return "SJR did not return a CSV file";
    if (d.indexOf("empty") !== -1) return "SJR returned an empty file";
    if (d.indexOf("http-error") !== -1 || d.indexOf("error") !== -1) return "SJR download failed";
    return "";
  }

  // ---------- Single SJR tag (pure, unit-tested) ----------
  // ONE tag, updated — never a paragraph listing every saved
  // year (user, 27 Nov 2026). outcomes is the Map year ->
  // outcome, in the order years resolved; the tag shows only
  // the latest resolved one and is replaced when the next year
  // saves ("SJR 2022 saved, 46,790 rows"). No seconds anywhere:
  // the per-year timer was removed 28 Nov 2026, on the user's
  // word, once the diagnosis was done — the only time shown
  // is the single batch completion line.
  function sjrPlainOutcomeText(state, year, rows, detail) {
    switch (state) {
      case "ready": return "SJR " + year + " from cache";
      case "fetched": return "SJR " + year + " saved" + (rows ? ", " + Number(rows).toLocaleString("en-US") + " rows" : "");
      case "blocked": case "challenge": case "failed": {
        const reason = detail ? sjrBlockReason(detail) : "";
        return "SJR " + year + " could not be downloaded automatically — tap Get free SJR data or Open SJR download page" + (reason ? " (" + reason + ")" : "");
      }
      case "not-released": return "No SJR data for " + year + " yet";
      default: return "";
    }
  }

  function sjrLatestPlainOutcomeText(outcomes) {
    if (!outcomes) return "";
    const entries = outcomes instanceof Map
      ? [...outcomes.entries()]
      : (Array.isArray(outcomes) ? outcomes : []);
    for (let i = entries.length - 1; i >= 0; i--) {
      const o = entries[i][1];
      if (!o || !o.state || o.state === "fetching") continue;
      return sjrPlainOutcomeText(o.state, entries[i][0], o.rows, o.detail);
    }
    return "";
  }

  // Batch completion time (28 Nov 2026): whole seconds,
  // minutes and seconds, no decimals — "52s", "4m 12s".
  // 499 ms reads as 0s, 500 ms as 1s.
  function formatBatchDuration(elapsedMs) {
    const total = Math.round(Number(elapsedMs) / 1000);
    const s = (total < 0 || !isFinite(total)) ? 0 : total;
    const m = Math.floor(s / 60);
    const rest = s % 60;
    return m > 0 ? m + "m " + rest + "s" : s + "s";
  }


  // Manual WoS re-check note (28 Nov 2026): when the "Get WoS
  // categories (free)" button appears, it is a manual re-check
  // after the automatic pass, and the note says how many rows
  // still need a check. need 0 gives "" (the button is hidden
  // then, so the note is hidden with it).
  function mjlRecheckNoteText(need) {
    const n = Number(need) || 0;
    if (n <= 0) return "";
    return "Manual re-check: " + n + " article" + (n === 1 ? " still needs a WoS check" : "s still need a WoS check");
  }

  // Do two article lists hold the same articles, in the same
  // order? Used to decide whether a saved batch belongs to the
  // file (or test set) currently loaded: a matching saved batch
  // resumes, a different file starts fresh (28 Nov 2026).
  // Title and journal compare trimmed and case-insensitive,
  // DOI lowercased; year compares as a string. Empty lists
  // never match.
  function batchRowsMatch(rowsA, rowsB) {
    if (!Array.isArray(rowsA) || !Array.isArray(rowsB)) return false;
    if (!rowsA.length || rowsA.length !== rowsB.length) return false;
    const norm = (v) => String(v || "").trim().toLowerCase();
    for (let i = 0; i < rowsA.length; i++) {
      const a = rowsA[i] || {}, b = rowsB[i] || {};
      if (norm(a.title) !== norm(b.title)) return false;
      if (norm(a.doi) !== norm(b.doi)) return false;
      if (String(a.year || "") !== String(b.year || "")) return false;
      if (norm(a.journal) !== norm(b.journal)) return false;
    }
    return true;
  }

  // ---------- Batch fresh-start decision (pure, unit-tested) ----------
  // "Start a new batch" always wins (3 Dec 2026): when the user
  // tapped it, loading the same rows again starts fresh from
  // article 1 and discards the saved batch, instead of resuming
  // from where it stopped. Without it, the old rule stands: a
  // saved batch whose rows match resumes, a different file
  // starts fresh and clears the saved state. hasSaved false
  // means there is nothing to resume or clear.
  function batchFreshStartDecision(opts) {
    const newMode = !!(opts && opts.newMode);
    const rowsMatch = !!(opts && opts.rowsMatch);
    const hasSaved = !!(opts && opts.hasSaved);
    if (!hasSaved) return { resume: false, clearSaved: false };
    if (newMode) return { resume: false, clearSaved: true };
    if (rowsMatch) return { resume: true, clearSaved: false };
    return { resume: false, clearSaved: true };
  }

  // ---------- Batch resume point (pure, unit-tested) ----------
  // A batch runs in the side-panel page: if the panel closes or
  // the browser reloads mid-batch, the in-page loop dies, but
  // the rows already checked are saved after every row (see
  // popup.js runBatch). This returns the row index to resume
  // from, or -1 when there is nothing safe to resume: no saved
  // state, already finished, or a saved state whose results do
  // not match its row count (corrupt or from another file).
  function batchResumePoint(saved) {
    if (!saved || !Array.isArray(saved.rows) || !Array.isArray(saved.results)) return -1;
    const next = saved.nextIndex | 0;
    if (next <= 0 || next >= saved.rows.length) return -1;
    if (saved.results.length !== next) return -1;
    return next;
  }

  // ---------- Batch not-found breakdown (pure, unit-tested) ----------
  // Short labels for the per-row not-found reasons, for the
  // finished batch summary line. kind is stored on the result as
  // notFoundKind; status "not-found" is what gets counted.
  // "8 not found: 5 no title match, 2 no record for DOI, 1 no
  // DOI or title" — or "" when nothing was not found.
  var NOT_FOUND_LABELS = {
    "no-title-match": "no title match",
    "no-doi-record": "no record for DOI",
    "no-doi-or-title": "no DOI or title",
    "network": "network error",
  };

  function notFoundBreakdown(results) {
    const counts = {};
    let total = 0;
    (results || []).forEach((r) => {
      if (r && r.status === "not-found") {
        total++;
        const k = r.notFoundKind || "no-title-match";
        counts[k] = (counts[k] || 0) + 1;
      }
    });
    if (!total) return "";
    const order = ["no-title-match", "no-doi-record", "no-doi-or-title", "network"];
    const parts = order.filter((k) => counts[k]).map((k) => counts[k] + " " + (NOT_FOUND_LABELS[k] || k));
    Object.keys(counts).filter((k) => order.indexOf(k) === -1).sort().forEach((k) => parts.push(counts[k] + " " + (NOT_FOUND_LABELS[k] || k)));
    return total + " not found: " + parts.join(", ");
  }

  // ---------- JCR expiry ----------
  // JCR releases a new edition each June. Data imported now is
  // current until the next June release; the UI shows the expiry
  // month so the user knows when to re-import.
  function nextJcrExpiry(fromDate) {
    const d = fromDate ? new Date(fromDate) : new Date();
    const year = d.getMonth() < 5 ? d.getFullYear() : d.getFullYear() + 1;
    return "June " + year;
  }

  // ---------- Free-data expiry (WoS list / SJR) ----------
  // Stored free data is reused until the next list is published,
  // about a year, and only re-fetched or re-downloaded after
  // expiry — never discarded after one use. SJR releases each
  // June, so SJR data expires at the next June 1 after import.
  // The WoS Master Journal List is annual, so it expires 12
  // months after import. Expiry is derived from the stored
  // download date, so every import path (auto-fetch, one-click
  // download, manual import) gets the same rule, and the UI can
  // show the remaining time in one short line.
  var MONTH_NAMES = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];

  function nextJuneDate(fromDate) {
    const d = fromDate ? new Date(fromDate) : new Date();
    const year = d.getMonth() < 5 ? d.getFullYear() : d.getFullYear() + 1;
    return new Date(Date.UTC(year, 5, 1));
  }

  // ISO date string for when SJR data imported at importedAt
  // expires (next June 1).
  function sjrExpiresAt(importedAt) {
    return nextJuneDate(importedAt).toISOString();
  }

  // ISO date string for when WoS list data imported at
  // importedAt expires (12 months after import).
  function mjlExpiresAt(importedAt) {
    const d = importedAt ? new Date(importedAt) : new Date();
    return new Date(Date.UTC(d.getUTCFullYear() + 1, d.getUTCMonth(), d.getUTCDate())).toISOString();
  }

  // ISO date string for when a stored "not indexed" MJL
  // answer expires: 30 days after import. Negatives are
  // deliberately short-lived (a journal can be indexed
  // later), unlike a positive category (12 months). A stored
  // negative is only ever written after a tab rendered a
  // stable not-indexed result — never on a timeout, error,
  // challenge page, or shell parse (see background.js).
  function mjlNotIndexedExpiresAt(importedAt) {
    const d = importedAt ? new Date(importedAt) : new Date();
    return new Date(d.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
  }

  // "Check this page" permission error: Chrome refuses
  // executeScript on an origin the manifest does not cover.
  // The message names the host ("Cannot access contents of
  // url ... Extension manifest must request permission to
  // access this host."). Anything else is a genuine read
  // failure, not a missing permission.
  function isHostPermissionError(message) {
    const m = String(message || "");
    return m.indexOf("Cannot access contents") !== -1
      || m.indexOf("must request permission to access this host") !== -1;
  }

  // "June 2027" / "Nov 2027" for an expiry ISO date.
  function expiryMonthLabel(expiresIso) {
    const d = new Date(expiresIso);
    if (isNaN(d.getTime())) return "";
    return MONTH_NAMES[d.getUTCMonth()] + " " + d.getUTCFullYear();
  }

  // Whole months from fromDate until expiresIso. Negative when
  // already past expiry. Coarse (month granularity), which is
  // what the UI shows.
  function monthsLeft(expiresIso, fromDate) {
    const e = new Date(expiresIso);
    const f = fromDate ? new Date(fromDate) : new Date();
    if (isNaN(e.getTime()) || isNaN(f.getTime())) return null;
    if (e.getTime() < f.getTime()) return -1;
    return (e.getUTCFullYear() - f.getUTCFullYear()) * 12
      + (e.getUTCMonth() - f.getUTCMonth());
  }

  // "7 months left" / "1 month left" / "expires this month" /
  // "expired".
  function monthsLeftText(expiresIso, fromDate) {
    const m = monthsLeft(expiresIso, fromDate);
    if (m === null) return "";
    if (m < 0) return "expired";
    if (m === 0) return "expires this month";
    if (m === 1) return "1 month left";
    return m + " months left";
  }

  // One short line: "Valid until June 2027, 7 months left".
  // kind: "sjr" (also used for JCR, same June rule) or "mjl".
  function validUntilText(importedAt, kind, fromDate) {
    const iso = kind === "mjl" ? mjlExpiresAt(importedAt) : sjrExpiresAt(importedAt);
    return "Valid until " + expiryMonthLabel(iso) + ", " + monthsLeftText(iso, fromDate);
  }

  function isExpired(importedAt, kind, fromDate) {
    const iso = kind === "mjl" ? mjlExpiresAt(importedAt) : sjrExpiresAt(importedAt);
    const m = monthsLeft(iso, fromDate);
    return m !== null && m < 0;
  }

  // The SJR year a stored file covers: recorded at import, or
  // read from an auto-fetch file name ("SJR 2025 (auto-fetch)").
  function sjrFileYear(file) {
    if (!file) return null;
    if (file.year) return file.year;
    const m = String(file.fileName || "").match(/SJR\s+(\d{4})/);
    return m ? parseInt(m[1], 10) : null;
  }

  // Does the stored SJR data cover this year (a file for that
  // year, not yet expired)? Used so a lookup fetches only the
  // years it actually needs, and never re-fetches a stored year.
  function sjrFilesCoverYear(meta, year, fromDate) {
    if (!meta || !meta.sjrFiles || !year) return false;
    return meta.sjrFiles.some((f) => sjrFileYear(f) === year && !isExpired(f.importedAt, "sjr", fromDate));
  }

  // ---------- Import status text: auto-saved data vs a list file (28 Nov 2026) ----------
  // Files are appended in import order, so the last entry is the
  // latest. (popup.js has its own latestFile; this is the pure
  // twin for the status helpers.)
  function latestMetaFile(files) {
    if (!files || !files.length) return null;
    return files[files.length - 1];
  }

  // The batch's automatic WoS/HEC pass saves rows straight into
  // the store, so "No WoS list imported yet" was wrong after a
  // batch even with 40 rows stored: no list FILE was imported,
  // but the categories were saved automatically. These helpers
  // say which one it was.
  function mjlStatusText(meta) {
    if (!meta || !meta.mjlRows) {
      return "No WoS list imported yet. Categories are checked per article (free) when you run a lookup or a batch.";
    }
    const file = latestMetaFile(meta.mjlFiles);
    const auto = !!file && file.fileName === "Master Journal List (automatic)";
    let text = "WoS list: " + meta.mjlRows + " journals stored" + (auto ? " automatically (per-article checks)" : " from an imported list file") + ".";
    if (file && file.importedAt) text += " " + validUntilText(file.importedAt, "mjl") + ".";
    return text;
  }

  function hecStatusText(meta) {
    if (!meta || !meta.hecRows) {
      return "No HEC data saved yet. The HEC Y check runs automatically from DOAJ when you run a batch.";
    }
    const file = latestMetaFile(meta.hecFiles);
    let text = "HEC data: " + meta.hecRows + " journals stored (DOAJ check, fallback only).";
    if (file && file.importedAt) text += " " + validUntilText(file.importedAt, "hec") + ".";
    return text;
  }

  // SJR years saved, not the row total (28 Nov 2026, user's
  // word: "list years, whose data is saved not total rows"):
  // every saved unexpired year, sorted, no duplicates. A file
  // whose year cannot be read (no recorded year, no "SJR
  // YYYY" in its name) is skipped here; the status line falls
  // back to the row total only when rows exist but no year
  // could be read at all.
  function savedSjrYears(meta, fromDate) {
    if (!meta || !meta.sjrFiles) return [];
    const years = [];
    for (const f of meta.sjrFiles) {
      const y = sjrFileYear(f);
      if (y && !isExpired(f.importedAt, "sjr", fromDate) && years.indexOf(y) === -1) years.push(y);
    }
    years.sort((a, b) => a - b);
    return years;
  }

  function sjrStatusText(meta, fromDate) {
    const years = savedSjrYears(meta, fromDate);
    if (!years.length) {
      // Rows exist but no year could be read (an old file
      // record with no recorded year and no "SJR YYYY" in its
      // name): fall back to the row total. Expired files do
      // not count — their data is no longer usable, so the
      // line reads as no data saved.
      const liveYearless = (meta && meta.sjrFiles || []).some((f) => !sjrFileYear(f) && !isExpired(f.importedAt, "sjr", fromDate));
      if (liveYearless && meta.sjrRows) {
        const file = latestMetaFile(meta.sjrFiles);
        let text = "SJR data: " + meta.sjrRows + " rows (fallback only, never shown as JCR).";
        if (file && file.importedAt) text += " " + validUntilText(file.importedAt, "sjr", fromDate) + ".";
        return text;
      }
      return "No SJR data imported yet.";
    }
    const file = latestMetaFile(meta.sjrFiles);
    let text = "SJR data saved for " + years.join(", ") + " (fallback only, never shown as JCR).";
    if (file && file.importedAt) text += " " + validUntilText(file.importedAt, "sjr", fromDate) + ".";
    return text;
  }

  // ---------- Batch live progress text (28 Nov 2026) ----------
  // WoS/HEC pass progress, shown in the same status area as the
  // batch summary while the pass runs.
  // Live WoS progress line: "Fetching WoS categories... N of M
  // checked", with how many came from the stored WoS list
  // (cached, no MJL fetch) when any did, and the HEC Y count.
  function wosProgressText(checked, total, hecFound, cached) {
    let text = "Fetching WoS categories... " + checked + " of " + total + " checked";
    if (cached) text += ", " + cached + " from cache";
    if (hecFound) text += " (HEC Y: " + hecFound + " found)";
    return text;
  }

  // Final WoS pass line. cached counts rows whose category came
  // from the stored WoS list (no MJL fetch at all); fetched is
  // the live-found remainder (found - cached). When nothing came
  // from cache the old shape is kept verbatim.
  function wosPassText(wos) {
    const cached = wos.cached || 0;
    const fetched = Math.max(0, (wos.found || 0) - cached);
    let text = cached
      ? "WoS categories: " + cached + " from cache, " + fetched + " fetched, " + wos.checked + " checked"
      : "WoS categories: " + wos.found + " found of " + wos.checked + " checked";
    if (wos.saved) text += ", " + wos.saved + " saved";
    text += ".";
    if (wos.hecFound) text += " HEC Y: " + wos.hecFound + " found (DOAJ).";
    // A pass wound down early by Stop names it plainly, with
    // the counts it actually reached (2 Dec 2026).
    if (wos.stoppedEarly) text += " The WoS pass stopped early.";
    return text;
  }

  // Rows that still need a manual WoS re-check: they have ISSNs,
  // no category yet, and were never definitively checked (a
  // definitive answer is a category OR a stable not-indexed;
  // errors and timeouts leave the row unchecked so a retry
  // stays possible).
  function batchRowsNeedingWosCheck(results) {
    if (!results || !results.length) return 0;
    return results.filter(function (r) {
      return r.issns && r.issns.length && !(r.rank && r.rank.wosCategory) && !r.wosChecked;
    }).length;
  }

  // Batch row SJR resolution (28 Nov 2026, fresh-batch race):
  // the first rank lookup returns "none" when the year's SJR
  // file is not stored yet. If the prefetch is still fetching
  // that year, the row must await the same in-flight fetch
  // (ensureYear dedupes per year, so no second fetch) and
  // re-read the rank once it lands. The old row loop took the
  // stale { state: "fetching" } map entry without awaiting
  // anything, so the row kept a blank SJR for a year that was
  // only seconds away — on a fresh batch (extension removed
  // and re-added, all years fetched fresh) that lost 10 early
  // rows, all in the first years the 3-at-a-time prefetch was
  // still fetching. A cached ("ready") year costs no wait; a
  // blocked, challenge or not-released year keeps the row
  // blank with no retry per row. Returns { rank, sjrState }.
  // Late-store re-check (3 Dec 2026): a cached terminal
  // failure ("blocked", "failed", "challenge") is NOT trusted
  // blindly. The worker may have stored the file seconds after
  // the popup gave up (the 180 s tab budget), so when the
  // caller passes isCovered(year) the cached failure is
  // re-checked against the store first; a year that is covered
  // now is treated as fetched and the rank is re-read, while a
  // year still uncovered keeps the failure with no second
  // fetch. "not-released" is definitive and is never re-checked.
  async function resolveBatchSjrRank(getRank, ensureYear, outcomes, issns, year, rank, isCovered) {
    let sjrState = "";
    if (rank && rank.source === "SJR") sjrState = "ready";
    else if (rank && rank.source === "JCR") sjrState = "jcr";
    if (rank && rank.source === "none" && year) {
      let ensured;
      if (outcomes.has(year)) {
        ensured = outcomes.get(year);
        if (ensured.state === "fetching") {
          ensured = await ensureYear(year);
          outcomes.set(year, ensured);
        } else if ((ensured.state === "blocked" || ensured.state === "failed" || ensured.state === "challenge")
            && typeof isCovered === "function" && await isCovered(year)) {
          // The file landed after the failure was recorded:
          // treat it as fetched so the rank below is re-read.
          ensured = { state: "fetched", year: year };
          outcomes.set(year, ensured);
        }
      } else {
        outcomes.set(year, { state: "fetching", year: year });
        ensured = await ensureYear(year);
        outcomes.set(year, ensured);
      }
      sjrState = ensured.state;
      if (ensured.state === "fetched") {
        rank = await getRank(issns, year);
      }
    }
    return { rank: rank, sjrState: sjrState };
  }

  // ---------- Batch entry controls (28 Nov 2026) ----------
  // One rule for which batch controls show, so the panel can
  // never show two ways to resume or a file picker mid-batch.
  // The Run button is the only resume control (it reads
  // "Resume batch, from article X of N" when a saved batch is
  // waiting); the file picker and the test-set button hide
  // completely once a batch has started, and come back only
  // for a fresh start, after a batch finishes, or when the
  // user taps "Start a new batch instead" on a stopped batch.
  // While a batch runs, nothing but Stop shows. Run stays
  // disabled until a file is chosen (fresh start) or a new
  // file is chosen (new-batch mode).
  function batchEntryState(opts) {
    const running = !!(opts && opts.running);
    const hasResume = !!(opts && opts.hasResume);
    const newMode = !!(opts && opts.newMode);
    const hasRows = !!(opts && opts.hasRows);
    const newFileChosen = !!(opts && opts.newFileChosen);
    const picking = !running && (!hasResume || newMode);
    return {
      pickerHidden: !picking,
      testsetHidden: !picking,
      newBatchHidden: running || !hasResume || newMode,
      runDisabled: running || (newMode ? !newFileChosen : (!hasRows && !hasResume)),
      runMode: (!newMode && hasResume) ? "resume" : "fresh",
    };
  }

  // ---------- Batch progress that talks (29 Nov 2026) ----------
  // The phase label above the progress bar names the phase in
  // plain words, and the count pill reads "N of M". Pure
  // helpers so the panel and the tests share one wording.
  function batchPhaseLabel(phase, year) {
    if (phase === "checking") return "Checking articles";
    if (phase === "sjr") return "Fetching SJR data for " + year;
    if (phase === "wos") return "Fetching WoS categories";
    if (phase === "done") return "Done";
    if (phase === "stopped") return "Stopped";
    return "";
  }
  function batchCountText(done, total) {
    return done + " of " + total;
  }

  // ---------- Problems-only list (30 Nov 2026) ----------
  // Rows that need a human after a batch: not found, with the
  // real reason. Found and duplicate rows never appear here.
  function problemRowReason(result) {
    if (!result) return "";
    const note = String(result.note || "");
    if (note.indexOf("Not found — ") === 0) return note.slice("Not found — ".length);
    if (note) return note;
    if (result.notFoundKind === "network") return "Network error: could not reach Crossref or OpenAlex";
    if (result.notFoundKind === "no-doi-or-title") return "row has no DOI and no title to search";
    if (result.notFoundKind === "no-doi-record") return "no record for this DOI in Crossref or OpenAlex";
    return "no title match";
  }
  function batchProblemRows(results) {
    if (!results || !results.length) return [];
    const out = [];
    results.forEach((r, i) => {
      if (!r || r.status !== "not-found") return;
      out.push({
        index: i,
        title: r.title || "",
        journal: r.journal || "",
        year: r.year || "",
        reason: problemRowReason(r),
        kind: r.notFoundKind || "",
      });
    });
    return out;
  }

  // ---------- Data and imports summary (30 Nov 2026) ----------
  // One line for the collapsed "Data and imports" section:
  // what is stored, in one line.
  function dataSummaryText(meta) {
    const jcrPart = (meta && meta.jcrRows) ? "JCR: " + meta.jcrRows + " rows" : "JCR: none imported";
    const years = savedSjrYears(meta);
    let sjrPart;
    if (!years.length) sjrPart = "SJR: none imported";
    else if (years.length === 1) sjrPart = "SJR: saved for " + years[0];
    else sjrPart = "SJR: saved for " + years[0] + " to " + years[years.length - 1];
    const wosPart = (meta && meta.mjlRows) ? "WoS: " + meta.mjlRows + " journals stored" : "WoS: none stored";
    return jcrPart + ". " + sjrPart + ". " + wosPart + ".";
  }

  // ---------- JCR import preview (30 Nov 2026) ----------
  // Does this file's data year match the year the user
  // selected? A file whose rows all carry one year different
  // from the selected year is refused in the preview. A file
  // spanning several years (an All Years export) is never
  // refused on year grounds.
  function jcrPreviewYearOk(rows, editionYear) {
    const years = [];
    (rows || []).forEach((r) => {
      if (r && r.year && years.indexOf(r.year) === -1) years.push(r.year);
    });
    years.sort((a, b) => a - b);
    return { ok: years.length !== 1 || years[0] === editionYear, years: years };
  }

  // ---------- Batch live state (28 Nov 2026) ----------
  // The side panel and the full tab are two pages: batch progress
  // used to live only in the panel page's memory, so the full tab
  // opened fresh. The panel that runs the batch now writes this
  // small state to chrome.storage.local as the batch runs, and
  // any other page renders it on open and on change.
  function buildBatchLiveState(fields) {
    return {
      status: fields.status || "",
      sjrTag: fields.sjrTag || "",
      mjlNote: fields.mjlNote || "",
      progressPct: typeof fields.progressPct === "number" ? fields.progressPct : 0,
      phaseLabel: fields.phaseLabel || "",
      countText: fields.countText || "",
      waiting: !!fields.waiting,
      resultsHidden: !!fields.resultsHidden,
      downloadHidden: !!fields.downloadHidden,
      mjlHidden: !!fields.mjlHidden,
      stopHidden: !!fields.stopHidden,
      pickerHidden: !!fields.pickerHidden,
      testsetHidden: !!fields.testsetHidden,
      newBatchHidden: !!fields.newBatchHidden,
      runDisabled: !!fields.runDisabled,
      progressHidden: !!fields.progressHidden,
      finished: !!fields.finished,
      updatedAt: fields.updatedAt || new Date().toISOString(),
    };
  }

  function batchLiveStateIsFresh(state, nowMs) {
    if (!state || !state.updatedAt) return false;
    const age = nowMs - new Date(state.updatedAt).getTime();
    return age >= 0 && age < 24 * 60 * 60 * 1000;
  }

  const api = {
    normaliseIssn: normaliseIssn, formatIssn: formatIssn,
    parseIssnList: parseIssnList,
    parseCsv: parseCsv, rowsToCsv: rowsToCsv,
    parseQuartile: parseQuartile, parseJif: parseJif, parseYear: parseYear, parseSjrScore: parseSjrScore,
    wosCategoryFromIndex: wosCategoryFromIndex,
    parseJcrText: parseJcrText, parseMJLText: parseMJLText, parseHecText: parseHecText,
    parseSjrText: parseSjrText, parseArticleListText: parseArticleListText,
    MemoryStore: MemoryStore, IdbStore: IdbStore,
    lookupRankSync: lookupRankSync,
    RESULTS_HEADER: RESULTS_HEADER, resultsToCsv: resultsToCsv,
    sjrPlainOutcomeText: sjrPlainOutcomeText, sjrLatestPlainOutcomeText: sjrLatestPlainOutcomeText, formatBatchDuration: formatBatchDuration, sjrBlockReason: sjrBlockReason, notFoundBreakdown: notFoundBreakdown,
    batchResumePoint: batchResumePoint, batchRowsMatch: batchRowsMatch, batchFreshStartDecision: batchFreshStartDecision,
    nextJcrExpiry: nextJcrExpiry,
    sjrExpiresAt: sjrExpiresAt, mjlExpiresAt: mjlExpiresAt, mjlNotIndexedExpiresAt: mjlNotIndexedExpiresAt,
    isHostPermissionError: isHostPermissionError,
    expiryMonthLabel: expiryMonthLabel,
    monthsLeft: monthsLeft, monthsLeftText: monthsLeftText,
    validUntilText: validUntilText, isExpired: isExpired,
    sjrFileYear: sjrFileYear, sjrFilesCoverYear: sjrFilesCoverYear,
    mjlStatusText: mjlStatusText, hecStatusText: hecStatusText, savedSjrYears: savedSjrYears, sjrStatusText: sjrStatusText,
    wosProgressText: wosProgressText, wosPassText: wosPassText, batchRowsNeedingWosCheck: batchRowsNeedingWosCheck, mjlRecheckNoteText: mjlRecheckNoteText, resolveBatchSjrRank: resolveBatchSjrRank,
    batchPhaseLabel: batchPhaseLabel, batchCountText: batchCountText,
    batchProblemRows: batchProblemRows, problemRowReason: problemRowReason,
    normaliseJournalTitle: normaliseJournalTitle, looseJournalTitle: looseJournalTitle, matchJournalTitles: matchJournalTitles,
    dataSummaryText: dataSummaryText, jcrPreviewYearOk: jcrPreviewYearOk,
    buildBatchLiveState: buildBatchLiveState, batchLiveStateIsFresh: batchLiveStateIsFresh, batchEntryState: batchEntryState,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.JournalQuartileData = api;
  }
})(typeof self !== "undefined" ? self : (typeof window !== "undefined" ? window : this));
