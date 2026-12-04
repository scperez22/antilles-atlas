# Antilles Atlas

A source-graded historical atlas of the pre-Columbian Greater Antilles
(Hispaniola, Puerto Rico, eastern Cuba, Jamaica), roughly 500 BCE to 1550 CE.

Every statement in the atlas is a **claim**, and every claim carries the
sources attached to it. The system does not decide whether a claim is true. It
makes the evidence behind each claim visible and computes how strong that
evidence is from the sources, never from the curator's opinion. A claim with no
qualifying source is shown as **unproven**, including claims that are widely
repeated.

Capstone project, MSD, Fall 2026. Mentor: Nabil Makarem.

---

## What you can do with it

- **Map with a year filter.** Show the boundaries claimed for a given year.
  Sourced boundaries are drawn solid; unproven ones are dashed.
- **Whose map?** Switch between d'Anville (1731), Rouse (1948), Veloz
  Maggiolo (1972) or all three. Each territory is labeled; click a label for
  its claim.
- **Topics.** Claims grouped by part of the culture (belief, Guarionex,
  Anacaona, population, cacicazgos), so a visitor starts from a subject, not a
  claim number.
- **Taíno objects.** Museum pieces float on the map; each opens what the
  holding museum's catalog says about it and what to keep in mind about that
  knowledge.
- **Claim pages.** Each claim shows its sources, the role each source plays
  (supports, qualifies, contradicts), how the surviving text reached us, and
  any claims that dispute it.
- **Evidence meters.** Four separate measures per claim (see the ruleset
  below), never combined into one score.
- **Competing interpretations.** Two boundaries for the same place are stored
  as two claims, each with its own sources. Where they overlap on the map,
  both are listed.
- **Source browser.** Every source, filterable by category, with its
  derivation chain in both directions and the claims that cite it.
- **Search.** Full-text search over claims and sources. Accents and case
  don't matter, and words match while you type ("guari" finds Guarionex).

## Running it

Requirements: Docker, Python 3.11+, Make.

```
cp .env.example .env          # first time only
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"

make up          # start PostGIS 16 / 3.4 in Docker (host port 54320)
make migrate     # create the tables
make load-seed   # load seed/corpus.yaml and seed/geo/*.geojson
make dev         # http://127.0.0.1:8000
```

Other targets: `make test`, `make check-seed` (validate the YAML without a
database), `make revision message="..."` (new migration), and `make reset`
(**deletes the database volume**).

## Stack

| Layer | Tools |
|---|---|
| Database | PostgreSQL 16 + PostGIS 3.4 (Docker) |
| API | FastAPI, SQLAlchemy 2.0, GeoAlchemy2, psycopg 3 |
| Migrations | Alembic, with GeoAlchemy2's `alembic_helpers` |
| Map | MapLibre GL JS, plain HTML/CSS/JS served by FastAPI |
| Geometry | QGIS (georeferencing and tracing historical maps), GeoJSON |
| Tests | pytest against a real PostGIS database |

## Repository layout

```
app/
  models.py      schema (SQLAlchemy); design notes live in the docstrings
  seed.py        strict, idempotent loader for corpus.yaml
  classify.py    evidence classification (lineage, witnesses, profile)
  sourcing.py    sourced / unproven / pending status for the map
  routes.py      API: /claims, /sources, /search, /geometries
  schemas.py     API response shapes (Pydantic)
  static/        map client (index.html, app.js, style.css)
seed/
  corpus.yaml    the corpus: entities, sources, derivations, claims, relations
  claims.yaml    Phase 2 friction log (hand-entered claims that shaped the schema)
  geo/           traced boundary polygons, one GeoJSON file per interpretation
geo-work/        georeferencing working files (scans, QGIS projects, GCPs)
alembic/         migrations
test/            61 tests
```

## Data model

| Table | What a row is |
|---|---|
| `entity` | Something claims are about: a polity, person, people, site or region. Deliberately neutral: it does not assert that the polity existed as drawn. |
| `source` | A text, map or study, with category, date and whether the original survives. |
| `source_derivation` | An edge: source B was copied, translated, excerpted, reconstructed or re-edited from source A. Transmission is a **graph**, not a column. |
| `claim` | One assertion that a single source could support or fail to support. |
| `claim_source` | A source attached to a claim, with its **role** (supports / qualifies / contradicts), evidence type, access, proximity and locus. |
| `claim_relation` | Claim-to-claim links: `disputes`, `decomposes_to`. |
| `boundary_geometry` | A polygon belonging to one claim, with its source of geometry and stated imprecision. |
| `distribution_geometry` | Point or area evidence (where material was found). Kept separate from boundaries on purpose. |

Key decisions:

- **Geometry belongs to claims, not to entities.** Two scholars' versions of
  Xaraguá are two claims with two polygons. Nothing is reconciled into one
  "true" boundary.
- **There is no classification column.** Evidence strength is computed from
  `claim_source` rows every time, so it can't drift from the sources.
- **Claim granularity.** A statement two sources could disagree about in parts
  is split into separate claims. A source supporting one part does not support
  the others.
- **Dates are ranges** (`int4range`, half-open), because archaeological and
  documentary dates are imprecise.
- **Enums are stored as VARCHAR**, so adding a value (for example `event`,
  `demographic`) needs no migration.

## Evidence classification ruleset

Computed in `app/classify.py` for each claim. The dimensions are kept
**separate** because one source can be strong on one and weak on another. Pané's
*Relación* (c. 1498) was written close to the events by someone living among
the people he described, yet the original is lost and it survives only through
later copies and a translation. A single score can't represent that.

| Dimension | Question | Values (best first) |
|---|---|---|
| Independent witnesses | How many separate voices support this? | count |
| Proximity | How close in time was it written? | contemporary, generational, distant, modern |
| Access | How did the author know? | direct, informant, secondhand |
| Transmission | How many copy steps to the surviving text? | 0, 1, 2 ... |
| Evidence type | Documentary, material, or linguistic? | listed, not ranked |

Rules:

1. **Only `supports` attachments count** toward witnesses and the meters.
   `qualifies` and `contradicts` sources are listed on the claim page but are
   never counted as corroboration.
2. **Strict independence.** Two sources are independent witnesses only if
   neither derives from the other **and** they share no ancestor in the
   derivation graph. Mártir and Las Casas both drew on Pané, so with Pané they
   count as **one** witness, not three.
3. **No known lineage is not proof of independence.** A source with no
   derivation edges is treated as its own origin because nothing else is known.
4. **Unknown is not weak.** A missing access or proximity value is skipped, not
   scored as bad. For material evidence (DNA, excavation) these two dimensions
   don't apply and the map says "not applicable".
5. **Sourcing status** (for map styling) is separate and simpler:
   *sourced* if anything supports or qualifies the claim; *unproven* if the
   claim was researched and nothing was found; *pending* if research isn't
   finished.

## Corpus

30 claims, 18 sources (as of December 2026). Highlights:

- **C004**: the widely reproduced description of Xaraguá (its borders, its
  seat, its 26 nitaínos). Researched, no qualifying source found, so it is
  shown as unproven.
- **C005**: the buried-images episode, usually assumed to be corroborated.
  Mártir and Las Casas were checked and neither tells it: Pané is the only
  witness, and his text survives only through three later copies.
- **C011**: d'Anville's 1731 boundary for the land of the cacique Behechio,
  georeferenced from a BnF scan and traced in QGIS.
- **C024 – C035**: the whole of Rouse's (1948) and Veloz Maggiolo's (1972)
  island maps, traced from Herrera Malatesta (2018, fig. 16): six territories
  each. Rouse adds a Ciguayo province; Veloz Maggiolo folds it into Maguá as a
  Ciguayo-Macorís zone. Both descend from d'Anville 1731.
- **C012 / C013, C022 / C023**: rival portraits of Guarionex and of Anacaona,
  linked as disputes, each with its author's position recorded.
- **C015 – C018**: four estimates of Hispaniola's 1492 population, from
  documentary back-projections to ancient-DNA effective population size.

Entries marked **VERIFY** in `corpus.yaml` cite a page or chapter taken from a
review or secondary account, not yet checked in the original. They are left
visible on purpose.

## Tests

```
make test
```

Covers the schema, the seed loader (including bad input it must reject), the
API, spatial-temporal queries (as-of year, bounding box, competing boundaries,
the real d'Anville polygon), search, and the classifier, including the Pané
validation case (three texts, one witness). Tests run on a separate
`antilles_atlas_test` database, never the dev data.

## Limitations

- One lineage of boundaries. All three traced maps (d'Anville 1731, Rouse 1948,
  Veloz Maggiolo 1972) descend from the same 1731 tradition, so they agree for
  a reason. Vega's (1990) independent reconstruction never arrived through
  interlibrary loan.
- The Rouse and Veloz Maggiolo polygons are traced from a reproduction, and
  their number-to-name matches are marked VERIFY until checked against the
  original legends.
- Coverage is concentrated on Hispaniola. Puerto Rico, eastern Cuba and Jamaica
  are in scope but not yet in the corpus.
- Every textual source is European. No Indigenous text survives, so every
  documentary claim is a European description of Taíno life, and the atlas
  records each author's position rather than presenting it as neutral fact.
- Single curator: entry is through versioned YAML, not a curation interface.
