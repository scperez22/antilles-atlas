// antilles-atlas map client.
//
// Reads only from the API:
//   GET /geometries?as_of=YEAR   polygons whose claim's when_range contains YEAR
//   GET /claims                  every claim, for the list
//   GET /claims/{key}            one claim with attachments, transmission, relations
//
// The client computes nothing about evidence. sourcing_status arrives from the
// server (app/sourcing.py) so Phase 5 can replace it without touching this file.

const STATUS = {
  sourced:  { color: "#0a6fb8", label: "Sourced" },
  unproven: { color: "#e0612a", label: "Unproven" },
  pending:  { color: "#7d8c99", label: "Pending" },
};

const yearInput = document.getElementById("year");
const body = document.getElementById("panel-body");
const emptyNote = document.getElementById("map-empty");

const searchInput = document.getElementById("search");
let allClaims = [];
let onMap = new Set();   // claim keys with a polygon at the current year

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

// Everything from the database goes through esc() before it touches innerHTML.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));

const words = (s) => (s ?? "").replaceAll("_", " ");

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} returned ${r.status}`);
  return r.json();
}

function statusTag(s) {
  return `<span class="status ${esc(s)}">${esc(STATUS[s]?.label ?? s)}</span>`;
}

// ---------------------------------------------------------------------------
// map
// ---------------------------------------------------------------------------

const map = new maplibregl.Map({
  container: "map",
  style: {
    version: 8,
    sources: {
      // Land drawn from a local file, so the map needs no tile service or API key.
      // Coastline: NOAA GLOBE 30-arc-second elevation data (public domain),
      // via the global-land-mask package. See land.geojson.
      land: { type: "geojson", data: "/land.geojson",
              attribution: "Coastline: NOAA GLOBE (public domain)" },
    },
    layers: [
      { id: "sea", type: "background", paint: { "background-color": "#8fd8f2" } },
      { id: "land", type: "fill", source: "land", paint: { "fill-color": "#fbf1d0" } },
      { id: "coast", type: "line", source: "land",
        paint: { "line-color": "#5fb7d6", "line-width": ["interpolate", ["linear"], ["zoom"], 5, 1, 9, 2.5], "line-blur": 1 } },
    ],
  },
  center: [-72.4, 18.9],   // Hispaniola, nudged so Xaraguá clears the palm
  zoom: 6.6,
  maxBounds: [[-90, 13], [-60, 30]],   // the land file covers the Greater Antilles only
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");

const byStatus = (s) => ["==", ["get", "sourcing_status"], s];

map.on("load", () => {
  map.addSource("boundaries", { type: "geojson", data: { type: "FeatureCollection", features: [] } });

  map.addLayer({
    id: "boundary-fill", type: "fill", source: "boundaries",
    paint: {
      "fill-color": ["match", ["get", "sourcing_status"],
        "sourced", STATUS.sourced.color, "unproven", STATUS.unproven.color, STATUS.pending.color],
      "fill-opacity": ["match", ["get", "sourcing_status"], "sourced", 0.22, 0.1],
    },
  });

  // One line layer per status. line-dasharray can't be data-driven in
  // MapLibre 4, so the dash pattern is chosen by filter instead of by expression.
  const lines = { sourced: [1, 0], unproven: [3, 2], pending: [0.6, 1.6] };
  for (const [s, dash] of Object.entries(lines)) {
    map.addLayer({
      id: `boundary-line-${s}`, type: "line", source: "boundaries", filter: byStatus(s),
      layout: { "line-join": "round" },
      paint: { "line-color": STATUS[s].color, "line-width": 2.5, "line-dasharray": dash },
    });
  }

  // Click: competing interpretations overlap, so one click can hit several
  // polygons. One hit opens the claim; several list them all.
  map.on("click", "boundary-fill", (e) => {
    const keys = [...new Set(e.features.map((f) => f.properties.claim))];
    if (keys.length === 1) showClaim(keys[0]);
    else showList(keys, `${keys.length} boundary claims overlap here`);
  });
  map.on("mouseenter", "boundary-fill", () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", "boundary-fill", () => (map.getCanvas().style.cursor = ""));

  applyInterp();
  loadYear();
  fitIsland();
});

// Frame all of Hispaniola between the palm (left) and the object bubbles (right).
function fitIsland() {
  const w = map.getContainer().clientWidth;
  const side = w > 700 ? { left: 150, right: 140 } : { left: 20, right: 20 };
  map.fitBounds([[-74.5, 17.55], [-68.3, 19.95]], { padding: { top: 70, bottom: 90, ...side }, duration: 0 });
}
window.addEventListener("resize", () => { clearTimeout(window._fitT); window._fitT = setTimeout(fitIsland, 200); });

// ---------------------------------------------------------------------------
// whose map: show one scholar's borders at a time, so maps don't pile up
// ---------------------------------------------------------------------------

let interp = "rouse-1948";
let lastFC = { type: "FeatureCollection", features: [] };
let labelMarkers = [];

function applyInterp() {
  const only = interp === "all" ? null : ["==", ["get", "interpretation_label"], interp];
  map.setFilter("boundary-fill", only);
  for (const s of ["sourced", "unproven", "pending"]) {
    map.setFilter(`boundary-line-${s}`, only ? ["all", byStatus(s), only] : byStatus(s));
  }
  for (const b of document.querySelectorAll("[data-interp]")) {
    b.setAttribute("aria-pressed", String(b.dataset.interp === interp));
  }
  drawLabels();
}

function drawLabels() {
  labelMarkers.forEach((m) => m.remove());
  labelMarkers = [];
  const seen = new Set();
  for (const f of lastFC.features) {
    const p = f.properties;
    if (interp !== "all" && p.interpretation_label !== interp) continue;
    if (seen.has(p.subject)) continue;          // "all": one label per territory
    seen.add(p.subject);
    const el = document.createElement("button");
    el.type = "button";
    el.className = "region-label";
    el.textContent = p.subject_name;
    el.addEventListener("click", (e) => { e.stopPropagation(); showClaim(p.claim); });
    labelMarkers.push(new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat(p.label_point).addTo(map));
  }
}

document.querySelector(".mapchips").addEventListener("click", (e) => {
  const b = e.target.closest("[data-interp]");
  if (!b) return;
  interp = b.dataset.interp;
  if (map.getLayer("boundary-fill")) applyInterp();
});

async function loadYear() {
  const year = Number(yearInput.value);
  if (!Number.isInteger(year)) return;
  let fc;
  try {
    fc = await getJSON(`/geometries?as_of=${year}`);
  } catch (err) {
    emptyNote.textContent = `Couldn't load boundaries: ${err.message}. Check that the API is running.`;
    emptyNote.hidden = false;
    return;
  }
  map.getSource("boundaries")?.setData(fc);
  lastFC = fc;
  drawLabels();
  onMap = new Set(fc.features.map((f) => f.properties.claim));

  if (fc.features.length === 0) {
    emptyNote.textContent =
      `No maps are dated ${year}. The d'Anville (1731), Rouse (1948) and Veloz Maggiolo (1972) maps all show the island at contact. Set the year to 1492.`;
    emptyNote.hidden = false;
  } else {
    emptyNote.hidden = true;
  }
  // Refresh the "on map" marks if the list is showing.
  if (body.dataset.view === "list") showList();
}

// ---------------------------------------------------------------------------
// year control
// ---------------------------------------------------------------------------

let yearTimer;
yearInput.addEventListener("input", () => {
  clearTimeout(yearTimer);
  yearTimer = setTimeout(loadYear, 250);
});
function stepYear(d) {
  const min = Number(yearInput.min), max = Number(yearInput.max);
  yearInput.value = Math.min(max, Math.max(min, Number(yearInput.value) + d));
  loadYear();
}
document.getElementById("year-prev").addEventListener("click", () => stepYear(-1));
document.getElementById("year-next").addEventListener("click", () => stepYear(1));

// ---------------------------------------------------------------------------
// panel: list
// ---------------------------------------------------------------------------

function showList(onlyKeys = null, heading = null) {
  setTab("claims");
  body.dataset.view = onlyKeys ? "subset" : "list";
  const claims = onlyKeys ? allClaims.filter((c) => onlyKeys.includes(c.key)) : allClaims;
  const head = heading ?? `${allClaims.length} claims`;

  body.innerHTML = `
    ${onlyKeys ? `<button type="button" class="back" data-back>All claims</button>` : ""}
    <p class="list-head">${esc(head)}</p>
    <ul class="claim-list">
      ${claims.map((c) => `
        <li class="claim-item">
          <button type="button" data-claim="${esc(c.key)}">
            <span class="claim-meta">
              <span class="claim-key">${esc(c.key)}</span>
              ${statusTag(c.sourcing_status)}
              <span>${esc(words(c.kind))}</span>
              ${onMap.has(c.key) ? `<span class="on-map">on map</span>` : ""}
            </span>
            <span class="assertion-short">${esc(c.assertion)}</span>
          </button>
        </li>`).join("")}
    </ul>`;
}

// ---------------------------------------------------------------------------
// panel: claim detail
// ---------------------------------------------------------------------------

function dim(label, value, ifNull) {
  // What null MEANS differs by field. For access/proximity it's "not
  // applicable" (models.ClaimSource docstring); for locus it's just not entered.
  const v = value == null ? `<span class="na">${ifNull}</span>` : esc(words(value));
  return `<dt>${label}</dt><dd>${v}</dd>`;
}

function attachmentHTML(a) {
  const s = a.source;
  const chain = a.transmission.length
    ? `<ul class="chain" aria-label="Transmission">
         ${a.transmission.map((e) =>
           `<li>${esc(e.derived)} <span class="kind">${esc(words(e.kind))} of</span> ${esc(e.origin)}</li>`).join("")}
       </ul>`
    : "";
  return `
    <div class="attachment">
      <div><button type="button" class="link who" data-source="${esc(s.key)}">${esc(s.author ?? s.key)}</button> <span class="role">${esc(words(a.role))}</span></div>
      <div class="title">${esc(s.title)}${s.composed_label ? `, ${esc(s.composed_label)}` : ""}${s.original_extant ? "" : " (original lost)"}</div>
      <dl class="dims">
        ${dim("Evidence", a.evidence_type, "not recorded")}
        ${dim("Access", a.access, "not applicable")}
        ${dim("Proximity", a.proximity, "not applicable")}
        ${dim("Locus", a.locus, "not recorded")}
      </dl>
      ${chain}
      ${a.notes ? `<p class="notes attachment-notes">${esc(a.notes.trim())}</p>` : ""}
    </div>`;
}

// ---------------------------------------------------------------------------
// panel: evidence profile (Phase 5). One meter per dimension, never a total.
// ---------------------------------------------------------------------------

// Best first, matching the enum order in models.py.
const PROXIMITY = ["contemporary", "generational", "distant", "modern"];
const ACCESS = ["direct", "informant", "secondhand"];

function meter(label, value, scale, explain, ifNull = "unknown") {
  // Filled segments = how strong this ONE dimension is. Unknown = empty, not weak.
  const filled = value == null ? 0 : scale.length - scale.indexOf(value);
  const segs = scale.map((_, i) => `<span class="seg${i < filled ? " on" : ""}"></span>`).join("");
  const text = value == null ? `<span class="na">${ifNull}</span>` : esc(words(value));
  return `<div class="ev-row">
      <div class="ev-label">${label}<span class="ev-explain">${explain}</span></div>
      <div class="meter" role="img" aria-label="${label}: ${value ?? "unknown"}">${segs}</div>
      <div class="ev-value">${text}</div>
    </div>`;
}

function evidenceHTML(e) {
  if (e.independent_witnesses === 0) {
    return `<p class="empty-note">No supporting sources, so there is nothing to grade.</p>`;
  }
  const voices = e.independent_witnesses;
  const copies = e.shallowest_transmission;
  // Access and proximity describe a person reporting. With no documentary.
  // support (DNA, excavation), they don't apply' that's not the same as unknown.
  const ifNull = e.evidence_types.includes("documentary") ? "unknown" : "not applicable";
  const extra = [
    e.qualifying_sources.length ? `Hedged by: ${e.qualifying_sources.map(esc).join(", ")}` : "",
    e.contradicting_sources.length ? `Contradicted by: ${e.contradicting_sources.map(esc).join(", ")}` : "",
  ].filter(Boolean).map((t) => `<p class="empty-note">${t}</p>`).join("");
  return `
    <div class="evidence">
      <div class="ev-row">
        <div class="ev-label">Independent voices<span class="ev-explain">sources that don't copy each other</span></div>
        <div class="ev-big">${voices}</div>
        <div class="ev-value">${voices === 1 ? "one voice" : `${voices} voices`}</div>
      </div>
      ${meter("Closeness in time", e.closest_proximity, PROXIMITY, "how near the events it was written", ifNull)}
      ${meter("How the author knew", e.best_access, ACCESS, "saw it, was told, or read it", ifNull)}
      <div class="ev-row">
        <div class="ev-label">Times copied<span class="ev-explain">steps from the original text</span></div>
        <div class="ev-big">${copies ?? "?"}</div>
        <div class="ev-value">${copies === 0 ? "original (or no known copy chain)" : `${copies} cop${copies === 1 ? "y" : "ies"} away`}</div>
      </div>
      ${extra}
    </div>`;
}

async function showClaim(key) {
  setTab("claims");
  body.dataset.view = "detail";
  let c;
  try {
    c = await getJSON(`/claims/${encodeURIComponent(key)}`);
  } catch (err) {
    body.innerHTML = `<button type="button" class="back" data-back>All claims</button>
      <p class="empty-note">Couldn't load ${esc(key)}: ${esc(err.message)}</p>`;
    return;
  }

  const relations = c.relations.map((r) => {
    const other = `<button type="button" class="link" data-claim="${esc(r.claim)}">${esc(r.claim)}</button>`;
    return r.direction === "out"
      ? `<li>This claim ${esc(words(r.kind))} ${other}</li>`
      : `<li>${other} ${esc(words(r.kind))} this claim</li>`;
  }).join("");

  const boundaries = c.boundaries.map((b) => `
    <li><b>${esc(b.interpretation_label)}</b>
      ${b.source_figure ? `, traced from ${esc(b.source_figure)}` : ""}
      ${b.imprecision ? `<div class="empty-note">${esc(b.imprecision)}</div>` : ""}</li>`).join("");

  body.innerHTML = `
    <article class="detail">
      <button type="button" class="back" data-back>All claims</button>
      <div class="detail-meta">
        <span class="claim-key">${esc(c.key)}</span> ${statusTag(c.sourcing_status)}${
          c.subject ? ` about ${esc(c.subject.name)}` : ""}${
          c.when_label ? `, ${esc(c.when_label)}` : ""}
      </div>
      <p class="assertion">${esc(c.assertion)}</p>
      <div class="empty-note">${esc(words(c.kind))}; ${esc(words(c.research_status))}</div>
      <h2> Strength of evidence</h2>
      ${evidenceHTML(c.evidence)}
      <h2>Sources</h2>
      ${c.attachments.length ? c.attachments.map(attachmentHTML).join("")
        : `<p class="empty-note">No sources attached.</p>`}

      ${relations ? `<h2>Related claims</h2><ul class="claim-list relations">${relations}</ul>` : ""}
      ${boundaries ? `<h2>Boundary geometry</h2><ul class="claim-list">${boundaries}</ul>` : ""}
      ${c.notes ? `<h2>Notes</h2><p class="notes">${esc(c.notes.trim())}</p>` : ""}
    </article>`;
  body.scrollTop = 0;
}

// ---------------------------------------------------------------------------
// tabs
// ---------------------------------------------------------------------------

function setTab(name) {
  for (const b of document.querySelectorAll("[data-tab]")) {
    b.setAttribute("aria-pressed", String(b.dataset.tab === name));
  }
}

document.querySelector(".tabs").addEventListener("click", (e) => {
  const tab = e.target.closest("[data-tab]");
  if (!tab) return;
  searchInput.value = "";
  if (tab.dataset.tab === "sources") showSources();
  else if (tab.dataset.tab === "topics") showTopics();
  else if (tab.dataset.tab === "art") showArt();
  else showList();
});

// ---------------------------------------------------------------------------
// panel: source browser
// ---------------------------------------------------------------------------

// Same order as SourceCategory in models.py.
const CATEGORIES = [
  "contemporary_chronicle", "later_transmission", "peer_reviewed_archaeology",
  "modern_synthesis", "early_modern_synthesis", "site_report", "linguistic",
];
let sourceCategory = "";   // remembered while you click in and out of sources

function sourceItemHTML(s) {
  return `
    <li class="claim-item">
      <button type="button" data-source="${esc(s.key)}">
        <span class="claim-meta">
          <span>${esc(words(s.category))}</span>
          ${s.composed_label ? `<span>${esc(s.composed_label)}</span>` : ""}
          ${s.original_extant ? "" : `<span class="lost">original lost</span>`}
        </span>
        <span class="assertion-short">${esc(s.author ?? s.key)}, <i>${esc(s.title)}</i></span>
      </button>
    </li>`;
}

async function showSources() {
  setTab("sources");
  body.dataset.view = "sources";
  const url = sourceCategory ? `/sources?category=${encodeURIComponent(sourceCategory)}` : "/sources";
  let sources;
  try {
    sources = await getJSON(url);
  } catch (err) {
    body.innerHTML = `<p class="empty-note">Couldn't load sources: ${esc(err.message)}</p>`;
    return;
  }
  body.innerHTML = `
    <div class="filter">
      <label for="category">Category</label>
      <select id="category">
        <option value="">All categories</option>
        ${CATEGORIES.map((c) =>
          `<option value="${c}"${c === sourceCategory ? " selected" : ""}>${esc(words(c))}</option>`).join("")}
      </select>
    </div>
    <p class="list-head">${sources.length} source${sources.length === 1 ? "" : "s"}</p>
    ${sources.length ? `<ul class="claim-list">${sources.map(sourceItemHTML).join("")}</ul>`
      : `<p class="empty-note">No sources in this category yet.</p>`}`;
  document.getElementById("category").addEventListener("change", (e) => {
    sourceCategory = e.target.value;
    showSources();
  });
}

function edgeList(edges, mine, label) {
  // mine = "derived" lists where this source came FROM; "origin" lists what came from it.
  if (!edges.length) return "";
  const other = mine === "derived" ? "origin" : "derived";
  return `<h2>${label}</h2><ul class="claim-list relations">
    ${edges.map((e) => `<li><button type="button" class="link" data-source="${esc(e[other])}">${esc(e[other])}</button>
      <span class="kind">(${esc(words(e.kind))})</span></li>`).join("")}</ul>`;
}

async function showSource(key) {
  setTab("sources");
  body.dataset.view = "source";
  let s;
  try {
    s = await getJSON(`/sources/${encodeURIComponent(key)}`);
  } catch (err) {
    body.innerHTML = `<button type="button" class="back" data-back-sources>All sources</button>
      <p class="empty-note">Couldn't load ${esc(key)}: ${esc(err.message)}</p>`;
    return;
  }
  const facts = [
    ["Category", words(s.category)], ["Written", s.composed_label], ["Language", s.language],
    ["Publisher", s.publisher], ["Place", s.place], ["Published in", s.venue],
  ].filter(([, v]) => v);
  const link = s.doi ? `https://doi.org/${s.doi}` : s.url;

  body.innerHTML = `
    <article class="detail">
      <button type="button" class="back" data-back-sources>All sources</button>
      <div class="detail-meta">${esc(s.key)}${s.original_extant ? "" : ` <span class="lost">original lost</span>`}</div>
      <p class="assertion">${esc(s.author ?? "Unknown author")}, <i>${esc(s.title)}</i></p>
      <dl class="dims">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      ${link ? `<p><a class="link" href="${esc(link)}" target="_blank" rel="noopener">${esc(s.doi ? `doi:${s.doi}` : link)}</a></p>` : ""}
      ${s.notes ? `<h2>Notes on this source</h2><p class="notes">${esc(s.notes.trim())}</p>` : ""}
      ${edgeList(s.derived_from, "derived", "Comes from")}
      ${edgeList(s.derivatives, "origin", "Later texts that come from it")}
      <h2>Cited by</h2>
      ${s.claims.length
        ? `<ul class="claim-list relations">${s.claims.map((k) => {
            const c = allClaims.find((x) => x.key === k);
            return `<li><button type="button" class="link" data-claim="${esc(k)}">${esc(k)}</button>
              ${c ? esc(c.assertion) : ""}</li>`;
          }).join("")}</ul>`
        : `<p class="empty-note">No claim cites this source directly yet.</p>`}
    </article>`;
  body.scrollTop = 0;
}

// ---------------------------------------------------------------------------
// panel: search
// ---------------------------------------------------------------------------

let searchTimer;
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 250);
});

async function runSearch() {
  const q = searchInput.value.trim();
  if (!q) return showList();
  let r;
  try {
    r = await getJSON(`/search?q=${encodeURIComponent(q)}`);
  } catch (err) {
    body.innerHTML = `<p class="empty-note">Search failed: ${esc(err.message)}</p>`;
    return;
  }
  if (searchInput.value.trim() !== q) return;   // a newer search is already on its way
  body.dataset.view = "search";
  const claimItems = r.claims.map((c) => `
    <li class="claim-item">
      <button type="button" data-claim="${esc(c.key)}">
        <span class="claim-meta"><span class="claim-key">${esc(c.key)}</span>${statusTag(c.sourcing_status)}</span>
        <span class="assertion-short">${esc(c.assertion)}</span>
      </button>
    </li>`).join("");
  body.innerHTML = `
    <p class="list-head">${r.claims.length} claim${r.claims.length === 1 ? "" : "s"},
      ${r.sources.length} source${r.sources.length === 1 ? "" : "s"} match “${esc(q)}”</p>
    ${r.claims.length ? `<h2 class="result-head">Claims</h2><ul class="claim-list">${claimItems}</ul>` : ""}
    ${r.sources.length ? `<h2 class="result-head">Sources</h2><ul class="claim-list">${r.sources.map(sourceItemHTML).join("")}</ul>` : ""}
    ${!r.claims.length && !r.sources.length ? `<p class="empty-note">Nothing matches. Accents don't matter; try fewer words.</p>` : ""}`;
}

// One delegated handler for every link and back button in the panel.
body.addEventListener("click", (e) => {
  const claim = e.target.closest("[data-claim]");
  if (claim) return showClaim(claim.dataset.claim);
  const source = e.target.closest("[data-source]");
  if (source) return showSource(source.dataset.source);
  const topic = e.target.closest("[data-topic]");
  if (topic) { const t = TOPICS[topic.dataset.topic]; return showList(t.keys, t.title); }
  const art = e.target.closest("[data-art]");
  if (art) return openArt(art.dataset.art);
  if (e.target.closest("[data-back-sources]")) return showSources();
  if (e.target.closest("[data-back]")) showList();
});

// ---------------------------------------------------------------------------
// topics: the claims grouped by what part of the culture they are about
// ---------------------------------------------------------------------------

const TOPICS = [
  { title: "Belief and the dead", blurb: "What the chroniclers recorded about Taíno religion.",
    keys: ["C001"], art: "zemi-stone" },
  { title: "Guarionex and Pané's shrine", blurb: "One episode, one witness: a missionary whose shrine was attacked.",
    keys: ["C005", "C012", "C013"] },
  { title: "Anacaona", blurb: "Two chroniclers with opposite agendas describe the same cacica.",
    keys: ["C019", "C020", "C021", "C022", "C023"] },
  { title: "How many people", blurb: "Population estimates for 1492, and who copied whom.",
    keys: ["C015", "C016", "C017", "C018"] },
  { title: "Cacicazgos: rule and lands", blurb: "Who ruled where, and how three scholars drew the borders of the whole island.",
    keys: ["C002", "C003", "C004", "C006", "C011", "C024", "C025", "C026", "C027", "C028", "C029",
           "C030", "C031", "C032", "C033", "C034", "C035"], art: "duho" },
];

// A tile that shows the picture if it has been added to app/static/img/,
// and a big initial if it hasn't (or if it fails to load).
function thumb(src, letter, cls = "thumb") {
  return `<span class="${cls}" data-letter="${esc(letter)}">
    ${src ? `<img src="${esc(src)}" alt="" loading="lazy" onerror="this.remove()">` : ""}
  </span>`;
}

function showTopics() {
  setTab("topics");
  body.dataset.view = "topics";
  body.innerHTML = `
    <p class="list-head">Pick a part of the record to see what each source says.</p>
    <ul class="topic-grid">
      ${TOPICS.map((t, i) => {
        const n = allClaims.filter((c) => t.keys.includes(c.key)).length;
        const a = ART.find((x) => x.key === t.art);
        return `<li><button type="button" class="topic-card" data-topic="${i}">
          ${thumb(a?.img, t.title[0])}
          <span class="topic-text">
            <span class="topic-title">${esc(t.title)}</span>
            <span class="topic-blurb">${esc(t.blurb)}</span>
            <span class="topic-count">${n} claim${n === 1 ? "" : "s"}</span>
          </span>
        </button></li>`;
      }).join("")}
    </ul>`;
  body.scrollTop = 0;
}

// ---------------------------------------------------------------------------
// art: objects made by Taíno hands, and one picture drawn by an outsider.
// Every line of context is paraphrased from the holding museum's catalog;
// `page` is that catalog entry, so each statement can be checked.
// ---------------------------------------------------------------------------

const MET_CAVEAT = "The Met notes that most of what is known about Taíno ritual comes from Spanish accounts of the late 1400s and 1500s, so readings of these objects lean on outsiders' descriptions.";

const ART = [
  {
    key: "cohoba-stand",
    title: "Zemí cohoba stand",
    maker: "Taíno artist(s)", taino: true,
    date: "ca. 1000 CE",
    material: "Guaiacum wood (ironwood), shell",
    size: "68.5 cm tall",
    found: "Dominican Republic (?)",
    held: "The Metropolitan Museum of Art, 1979.206.380",
    img: "/img/zemi-cohoba-stand.jpg",
    page: "https://www.metmuseum.org/art/collection/search/312602",
    known: "A seated man with a gaunt face, oversized eyes and mouth, and hands clenched on his knees. The Met identifies the figure as a zemí and connects it to cohoba ceremonies, in which participants inhaled a hallucinogenic snuff.",
    keep: `Even the museum puts a question mark on where it was found. ${MET_CAVEAT}`,
  },
  {
    key: "zemi-stone",
    title: "Zemí figure",
    maker: "Taíno artist(s)", taino: true,
    date: "1200–1500 CE",
    material: "Stone (biocalcarenite)",
    size: "61 cm tall",
    found: "Dominican Republic (?)",
    held: "The Metropolitan Museum of Art, 1979.206.1209",
    img: "/img/zemi-stone.jpg",
    page: "https://www.metmuseum.org/art/collection/search/313384",
    known: "Probably a stand for cohoba ceremonies held at set times of the year: the snuff was placed on top and inhaled through tubes. The Met reads the thin body as fasting and the wide eyes as the snuff's effect. “Zemí” names a spiritual force of deities and ancestors, not the carving itself.",
    keep: `Reading the body as fasting is the museum's interpretation. ${MET_CAVEAT}`,
  },
  {
    key: "pendant",
    title: "Incised shell pendant",
    maker: "Taíno artist(s)", taino: true,
    date: "10th–15th century",
    material: "Shell",
    size: "5.7 cm long",
    found: "Dominican Republic",
    held: "The Metropolitan Museum of Art, 1984.519.2",
    img: "/img/shell-pendant.jpg",
    page: "https://www.metmuseum.org/art/collection/search/314815",
    known: "A small pendant for a necklace. The Met notes that zemí images were also made as small amulets worn by leaders and healers.",
    keep: `The catalog gives the country but no site, and it came to the museum as a private gift (1984). ${MET_CAVEAT}`,
  },
  {
    key: "duho",
    title: "Ceremonial seat (duho) or platter",
    maker: "Taíno artist", taino: true,
    date: "c. 1315–1416",
    material: "Guaiacum wood",
    size: "62.2 cm long",
    found: "Dominican Republic",
    held: "Saint Louis Art Museum, 168:1981",
    img: "/img/duho.jpg",
    page: "https://www.slam.org/collection/objects/10614/",
    known: "Carved from dense guaiacum wood, using the natural angles of a branch for the figure's bent legs. The museum suggests the hollow chest served as a seat or as a platter in the cohoba ritual. Duhos were seats of rank, owned by caciques and the nitaíno elite (Bowers Museum).",
    keep: "Its paper trail begins in a private collection in the Dominican Republic in the late 1860s and a merchant in Puerto Plata around 1868, not in an excavation.",
  },
  {
    key: "canoe",
    title: "A man in a canoe",
    maker: "Gonzalo Fernández de Oviedo, Spanish chronicler", taino: false,
    date: "1535",
    material: "Woodcut in a printed book",
    size: "",
    found: "Historia general de las Indias (Seville, 1535)",
    held: "Huntington Library",
    img: "/img/oviedo-canoe.jpg",
    page: "https://worldhistorycommons.org/2-prints-sole-amerindian-canoe",
    known: "One of the woodcuts in Oviedo's Historia general de las Indias. Oviedo first sailed to the Americas in 1514.",
    keep: "This is how a Spanish official chose to show Taíno life to European readers. It is the same chronicler who called Anacaona dissolute.",
    links: [["claim", "C022", "Oviedo on Anacaona (C022)"], ["source", "oviedo-historia-general", "Oviedo as a source"]],
  },
];

function showArt() {
  setTab("art");
  body.dataset.view = "art";
  body.innerHTML = `
    <p class="list-head">Four objects made by Taíno hands, and one picture drawn by an outsider. Click one for what is known about it, and who says so.</p>
    <ul class="art-grid">
      ${ART.map((a) => `<li><button type="button" class="art-card${a.taino ? "" : " outsider"}" data-art="${esc(a.key)}">
          ${thumb(a.img, a.title[0], "art-img")}
          <span class="art-badge">${a.taino ? "Made by Taíno hands" : "Drawn by an outsider"}</span>
          <span class="art-title">${esc(a.title)}</span>
          <span class="art-date">${esc(a.date)}</span>
        </button></li>`).join("")}
    </ul>`;
  body.scrollTop = 0;
}

const dialog = document.getElementById("art-dialog");

function openArt(key) {
  const a = ART.find((x) => x.key === key);
  if (!a) return;
  const facts = [["Made by", a.maker], ["Date", a.date], ["Material", a.material], ["Size", a.size],
                 [a.taino ? "Found" : "Published in", a.found], ["Held by", a.held]].filter(([, v]) => v);
  const links = (a.links ?? []).map(([kind, k, label]) =>
    `<button type="button" class="link" data-${kind}="${esc(k)}">${esc(label)}</button>`).join(" · ");
  dialog.innerHTML = `
    <div class="titlebar">
      <span class="tb-icon" aria-hidden="true"></span>
      <span class="tb-title">${esc(a.title)}: properties</span>
      <button type="button" class="art-close" aria-label="Close">×</button>
    </div>
    <div class="art-modal">
      ${thumb(a.img, a.title[0], "art-big")}
      <div class="art-info">
        <span class="art-badge${a.taino ? "" : " outsider"}">${a.taino ? "Made by Taíno hands" : "Drawn by an outsider"}</span>
        <h2>${esc(a.title)}</h2>
        <dl class="dims">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
        <h3>What is known</h3>
        <p>${esc(a.known)}</p>
        <h3>Keep in mind</h3>
        <p>${esc(a.keep)}</p>
        ${links ? `<p class="art-links">${links}</p>` : ""}
        <p class="art-cite">From the catalog entry: <a href="${esc(a.page)}" target="_blank" rel="noopener">${esc(new URL(a.page).hostname)}</a></p>
      </div>
    </div>`;
  dialog.showModal();
}

dialog.addEventListener("click", (e) => {
  // Backdrop click or the × closes. Links to claims/sources close it and open the panel.
  if (e.target === dialog || e.target.closest(".art-close")) return dialog.close();
  const claim = e.target.closest("[data-claim]");
  const source = e.target.closest("[data-source]");
  if (claim) { dialog.close(); showClaim(claim.dataset.claim); }
  if (source) { dialog.close(); showSource(source.dataset.source); }
});


// The objects float on the map as glass bubbles. Click one for what is known.
function showRelics() {
  const el = document.getElementById("relics");
  el.innerHTML = `<span class="relics-hint">Taíno objects · click one</span>` + ART.map((a, i) => `
    <button type="button" class="relic${a.taino ? "" : " outsider"}" data-art="${esc(a.key)}" style="--i:${i}"
            aria-label="${esc(a.title)}: what is known">
      ${thumb(a.img, a.title[0], "thumb relic-bubble")}
      <span class="relic-label">${esc(a.title)}<small>${a.taino ? "Made by Taíno hands" : "Drawn by an outsider"}</small></span>
    </button>`).join("");
  el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-art]");
    if (b) openArt(b.dataset.art);
  });
}
showRelics();

// ---------------------------------------------------------------------------
// coquí: plays only when clicked (browsers block autoplay anyway)
// ---------------------------------------------------------------------------

const coqui = document.getElementById("coqui");
const coquiAudio = document.getElementById("coqui-audio");
coquiAudio.volume = 0.35;
// With <source> children, a missing file fires "error" on the LAST <source>,
// not on the <audio> element, so listen there.
coquiAudio.querySelector("source:last-of-type").addEventListener("error", () => {
  document.querySelector(".player .track").textContent = "No file in app/static/audio/";
  coqui.setAttribute("aria-pressed", "false");
});
coqui.addEventListener("click", () => {
  if (coquiAudio.paused) coquiAudio.play().catch(() => {});
  else coquiAudio.pause();
});
coquiAudio.addEventListener("play", () => coqui.setAttribute("aria-pressed", "true"));
coquiAudio.addEventListener("pause", () => coqui.setAttribute("aria-pressed", "false"));

// ---------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------

getJSON("/claims")
  .then((cs) => { allClaims = cs; showTopics(); })
  .catch((err) => {
    body.innerHTML = `<p class="empty-note">Couldn't load claims: ${esc(err.message)}. Check that the API is running (make dev).</p>`;
  });
