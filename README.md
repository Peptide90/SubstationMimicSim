# Substation Mimic Sim

This project was started by Jordan Taylor (@TheElectricBrit) as an educational resource for creating high voltage single line mimic diagrams for use in teaching and media production.

The live hub is **The Electric Brit's Grid Games** (Substation 2D Sim is one of several modes). See [docs/ROADMAP.md](docs/ROADMAP.md) for current priorities.

You can access the live version online here:

This repository holds **The Electric Brit's Grid Games** hub and its flagship mode,
**Substation 2D Sim** — a single-line mimic designer, power-system simulator and teaching
platform. Draw a substation, operate it, watch protection respond, and export the whole
thing as an animated diagram for video.

See **[docs/PLATFORM-PLAN.md](docs/PLATFORM-PLAN.md)** for where this is going, and
[docs/ROADMAP.md](docs/ROADMAP.md) for hub and multiplayer decisions.

## What it does today

The tool is organised as three workspaces over the same substation — **Design** (as built),
**Protect** (as protected and controlled) and **Operate** (as it runs, seen either as the
true substation or from the control room) — with **Learn** and **Studio** as modes that work
in any of them.

**Drawing**
- Drag-and-drop symbol library, orthogonal busbar and conductor drafting, snapping
- Single-line and three-phase views of the same document
- Substation templates: single busbar, double busbar, breaker-and-a-half, mesh corner
- Automatic BP109 nomenclature inference, with manual labels preserved
- SVG and PNG export, print view

**Simulation**
- Topology extraction, islanding and energisation tracing
- Per-phase power flow, voltage and current values, thermal state
- Earthing, live/earth conflict detection, and arcing on illegal operations
- Faults: phase-earth, phase-phase, three-phase, transient, high-impedance, hot joints
- Protection relays: functions, inputs, outputs, zones, breaker-fail and intertrip
- SCADA-style operational event log

**Teaching**
- Five learning tiers (Junior → Commissioning Engineer) that adapt vocabulary,
  visible systems, tooling and operational strictness
- Scenario runner with objectives, timed events, tiered hints, replay log and scoring
- Built-in lessons, challenges and sandbox templates

**Switching and safety**
- Switching instruction sheets worked strictly in order, with readback of checks and
  line-end colours, and out-of-sequence operations recorded
- Points of isolation (locked open, caution notice) and points of earthing (locked closed)
- Build exercises graded on what the learner constructed, not just how they operate it

**Secondary circuits**
- Generated trip and close circuits per breaker, drawn as ladder sheets in Protect with live
  wiring, switchable ANSI / IEC / plain labels
- Protection trips and control-room commands travel through the circuits: an open MCB, lost
  battery, Local/Remote at Local or an operated lockout stops them, and says which
- MCBs, the station battery and Local/Remote selectors operable from the sheet
- Generated interlocking for every disconnector and earth switch, drawn on its own sheet: a
  refused operation names the contact that held it, and the control room links to the rung.
  An override key defeats it (logged and graded), and the physics still arcs if that was wrong
- Standing alarms from the secondary side: trip circuit supervision, DC supply fail, bay in
  Local, interlocking supply lost, interlock defeated
- Protection runs in real time while the simulation runs or a lesson is loaded

**Protection in depth**
- Fault current from source fault levels and plant impedances (per unit, through
  transformers), so overcurrent relays trip on faults and earth fault relays on residual
- IEC inverse and definite-time curves with TMS and CT ratios; the same curves time the
  trips and draw the time–current grading sheet
- Grading sheet: place a study fault anywhere, see each relay's operating point and margin,
  edit settings, and get discrimination problems flagged
- Intertrip with a failable signalling channel, lockout (86), blocking schemes
- Commissioning: trip test links and secondary injection, which trips the breaker for real if
  the links were left in

**Authoring**
- In-app scenario editor with live validation, "try it" as a learner, and shareable
  lesson-pack files

**Animation**
- Step sequencer for switching operations with per-step timing
- Animated SVG export for use in videos

## Known gaps

Tracked in [docs/PLATFORM-PLAN.md](docs/PLATFORM-PLAN.md):

- The protection engine is far richer than the UI exposes (the relay input/output
  manager panels are currently disabled in the build)
- Trip and close circuits use a generic standard scheme until real scheme drawings replace
  it; there is no DC distribution sheet yet (one battery, one MCB per circuit)
- Interlocks are electrical permissives with override keys; trapped-key schemes are not modelled
- Fault current is a teaching approximation (sources add independently, sequence
  impedances equal); no distance, directional or auto-reclose protection yet
- Animation has no camera or annotation keyframes
- Timed scenario events are not yet editable in the scenario editor

## How to Build

The Vite frontend lives in `web/`. From the repository root:

```bash
npm run build
```

Or from `web/` directly:

```bash
cd web
npm install
npm run build
```

The production bundle is written to `web/dist/`.

### Cloudflare Pages

The app must be built from a branch that includes the `web/` directory. On GitHub, **`master` has the full app**; **`main` does not include `web/`**, so a Pages project with root directory `web` will fail on `main` with:

`Error: Cannot find cwd: /opt/buildhome/repo/web`

**Recommended Pages settings (either approach):**

**Option A — build from `master` with root directory `web` (current layout):**

| Setting | Value |
| --- | --- |
| Production branch | `master` |
| Root directory | `web` |
| Build command | `npm ci && npm run build` |
| Build output directory | `dist` |

**Option B — build from repository root:**

| Setting | Value |
| --- | --- |
| Production branch | `master` |
| Root directory | *(leave empty)* |
| Build command | `npm run build` |
| Build output directory | `web/dist` |

`wrangler.toml` files are included at the repo root and in `web/` for Wrangler/Pages tooling.

## How to Run Locally (Multiplayer MVP)

From the `web/` directory (recommended so the server can reuse the same node_modules):

```bash
npm install
npm run dev:client
```

To start the multiplayer server in a separate terminal (this script will ensure the server dependencies are installed):

```bash
npm run dev:server
```

If you prefer running the server directly from the `server/` directory instead:

```bash
cd server
npm install
npm run dev
```

Or run both together:

```bash
npm install
npm run dev:mp
```

By default, the multiplayer server listens on `http://localhost:3001`. Set `VITE_MP_SERVER_URL` to point the client at a different endpoint if needed.
