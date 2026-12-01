# VenueGrid Studio

[![CI](https://github.com/AnkitSharma-007/angular-webmcp-venuegrid/actions/workflows/ci.yml/badge.svg)](https://github.com/AnkitSharma-007/angular-webmcp-venuegrid/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Live demo:** <https://angular-webmcp-venuegrid.vercel.app/>

**An event floor-plan studio that people and AI agents operate together, with the organizer always in control.**

VenueGrid Studio is a demo app for [WebMCP](https://github.com/webmachinelearning/webmcp), a proposed web
standard that lets a web page publish **tools** for AI agents to call. The page plans a gala: an organizer
drags tables around a metric floor plan, seats attendees and sees every rule problem with a plain-language
fix. An AI agent can do the same work by calling the page's tools. It does so through a zero-trust guard
that validates every call, enforces a session policy and asks the organizer before anything big happens.

> **Why it exists:** most WebMCP demos show an agent clicking a button. VenueGrid shows the harder half of
> the story: what a real app has to do so that handing an agent the keys is _safe_.

It is built with Angular (zoneless, signals, Signal Forms), Angular Material, Zod and the
`@mcp-b/webmcp-polyfill`.

![The Floor Studio showing the Summit Gala 2026 floor plan with four rule issues](screenshots/floor-studio.png)

_The Floor Studio at launch: four rule issues to fix, including a walkway that is 0.65 m wide instead of 1.2 m
and a pinned VIP table (T1) with 7 guests for 6 seats._

## What you will see

| Idea                            | How the app shows it                                                                                                                                      |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One app, two kinds of user**  | Everything an agent can do, a person can do with a control (drag, button, form). The agent's actions appear in the same Activity timeline and undo stack. |
| **Tools follow the page**       | Tools are registered and removed as you move between views, and even when you focus a table. The WebMCP Inspector shows the list changing live.           |
| **Bad input is rejected**       | Every tool uses a strict schema. Unknown properties, wrong types and out-of-range numbers are refused before any code runs.                               |
| **The organizer holds the key** | A session policy limits what agents may do and expires on its own. Bulk or destructive actions wait for an on-screen **Approve** or **Decline**.          |
| **Everything is auditable**     | Each call, allowed or blocked, is written to an audit log you can search and export.                                                                      |

## Quick start

### Try it online

Open the live demo at <https://angular-webmcp-venuegrid.vercel.app/> in a recent Chrome-based browser. There
is nothing to install, and everything you change stays in your browser.

### Run it locally

**You need:** Node.js 22.22.3 or later in the 22.x line, 24.15.0 or later in the 24.x line, or 26.0.0 or later
(the versions Angular CLI 22 supports), and npm. Node.js 24 is recommended; it is the version CI uses. A
recent Chrome-based browser is best (see [Runtime modes](#runtime-modes)).

```bash
git clone https://github.com/AnkitSharma-007/angular-webmcp-venuegrid.git
cd angular-webmcp-venuegrid
npm install
npm start
```

Open <http://localhost:4200/>.

### Your first visit

A **Getting started** dialog appears on the first visit. Close it with **Start designing**. You can reopen it
any time from the **Help** menu.

Agent access starts when the app first loads: a 15-minute **Floor & Attendees** policy, saved in your
browser. If you come back after it has expired, tools that change the plan return `POLICY_BLOCKED` until you
open **Access Controls** and press **Activate Policy**.

Useful first keys: `I` opens the WebMCP Inspector, `?` shows every keyboard shortcut and `Shift+T` switches
between the light (drafting vellum) and dark (graphite blueprint) themes.

## The Summit Gala 2026 scenario

The app starts with a fixed, deliberately broken scenario so that every demo begins in the same place. The
job is to get from **4 rule issues** to **Layout Clear · 0 Issues**.

- **The room:** 20 m × 14 m with a keynote stage, a lounge bar, a grand entrance and a structural column.
  Walkways must be at least 1.2 m wide.
- **The tables:** six tables (T1 and T2 are VIP zones, T1 is pinned so it cannot be moved).
- **The people:** 24 attendees, 21 of them seated and **3 unassigned** (Maya Lin, Lucas Silva, Zara Ahmed).
- **The four problems to solve:**

  | #   | Problem (card title in the app)                           | Why it is a problem                                                |
  | --- | --------------------------------------------------------- | ------------------------------------------------------------------ |
  | 1   | **Walkway too narrow**: T5 is too close to T4             | The gap between them is 0.65 m and the minimum is 1.2 m.           |
  | 2   | **Too many guests**: T1 is over capacity                  | 7 guests are seated at a 6-seat table.                             |
  | 3   | **Pair seated together**: two founders share T2           | Priya Nair and Rohan Mehta have a _keep apart_ rule.               |
  | 4   | **Pair split up**: two co-authors sit at different tables | Elena Vance (T3) and Marcus Chen (T4) have a _seat together_ rule. |

  A fifth pairing rule (the two podcast co-hosts at T6) is already satisfied.

You can return to this state at any time with **Help → Reset scenario…**.

When all four are fixed, the pill turns green and the side panel says the layout is clear:

![Layout Clear 0 Issues: every guest seated and no rule violations](screenshots/layout-clear.png)

## A tour of the app

The top bar has the app name, three views, a **Rule Issues** pill (it turns into **Layout Clear · 0 Issues**
when the plan is valid), the **WebMCP · n** button (n is the number of tools currently registered), the policy
chip, the theme switch and the **Help** menu.

| View                | Path         | What it is for                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Floor Studio**    | `/studio`    | The SVG floor plan. Drag tables (hold `Shift` for 5 cm precision, tables snap and pinned ones stay put). Click a table to focus it and edit it in the table inspector. The side panel has **Rule Issues** (with **Apply fix**), **Unassigned** (with **Suggest seats**) and **Activity**. A floating toolbar offers zoom, clearance overlay, labels, seat key, add table, undo and redo. |
| **Attendees**       | `/attendees` | The roster with search and filters, the **Pairing rules** panel (add _seat together_ or _keep apart_ rules) and the **Enroll attendee** form.                                                                                                                                                                                                                                            |
| **Access Controls** | `/controls`  | The session policy (tier, duration of 5m, 15m, 30m or No Expiry, **Renew Policy**, which reads **Activate Policy** when no policy is active, and **Revoke Agent Access**), security telemetry and the searchable audit history with **Export Audit JSON**.                                                                                                                               |

Two shell features are available on every view:

- **WebMCP Inspector** (button in the top bar, or press `I`): a side drawer with three tabs.
  **Active Tools** lists the tools registered right now with their JSON schemas. **Simulator** lets you call
  any active tool with a JSON payload, so you can test the tools without an agent. **Live Audit Feed**
  streams every call and its outcome.
- **Approval bar:** a sticky bar at the top of the app. When a tool needs consent, the agent waits while you
  choose **Approve & Commit** or **Decline**.

  ![The approval bar asking the organizer to approve an auto-seating plan for three guests](screenshots/approval-bar.png)

Anything done by an agent also glows on the canvas (a halo around the affected tables), shows in an activity
toast and is recorded in the Activity timeline with **Undo** (`Ctrl/⌘+Z`).

## Try it in 10 minutes (no agent needed)

The Inspector's **Simulator** calls the real tools through the real guard, exactly as an agent would, so you
can check every feature with nothing but a browser. It marks its calls as `dev_simulator` in the audit log.

> The Simulator lists only the tools that are registered for the view you are on. Switch views to see the
> list change. Pick a tool, edit the JSON if you like and press **Execute Tool**.

### 1. Fix the room as a person (2 minutes)

1. Open the **Floor Studio** and look at the **Rule Issues** panel: four cards, each with a plain-language
   explanation and an **Apply fix** button. The same problems are marked on the floor plan.
2. Press **Apply fix** on the first card. The pill drops to 3 issues. Press `Ctrl/⌘+Z` to undo it.
3. Open the **Unassigned** tab and press **Suggest seats**. A preview shows where the 3 unassigned guests
   would sit. Apply it and watch the VIP guest (Maya Lin) land at a VIP table.
4. Drag **T5** to the right to clear the walkway yourself (hold `Shift` for fine control). Press `C` to
   toggle the clearance overlay and see the 1.2 m minimum.

### 2. Watch the tools appear and disappear (1 minute)

1. Open the Inspector (`I`) and look at **Active Tools**. On **Floor Studio** there are **8** tools, and the count
   on the **WebMCP** button matches.
2. Click a table to focus it. A ninth tool, `edit_focused_table`, appears in its own **Ephemeral** group.
   Press `Esc` and it is gone.
3. Switch to **Attendees**. The studio tools disappear and `query_attendees`, `define_pairing_rule` and
   `enroll_attendee` arrive (**6** tools). On **Access Controls** only the **3** app-wide tools remain.

### 3. Call tools from the Simulator (3 minutes)

Part 1 moved T5 and seated the unassigned guests, so first choose **Help → Reset scenario…** to start from
the scenario again; the results below assume it. Then go back to **Floor Studio**, open the Inspector and
choose the **Simulator** tab. Paste each payload and press **Execute Tool**.

| Step | Tool                   | Payload                                                                                                                             | What you should see                                                                                                     |
| ---- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1    | `check_layout_rules`   | `{ "severity": "error" }`                                                                                                           | The list of errors with a metric explanation and a suggested fix for each.                                              |
| 2    | `reposition_table`     | `{ "tableId": "table_5", "x": 15.2, "y": 7.8 }`                                                                                     | `Moved T5 to 15.20m, 7.80m.` and `remainingIssues: 3`. T5 slides on the canvas with a halo.                             |
| 3    | `seat_attendee`        | `{ "attendeeId": "att_22", "tableId": "table_2" }`                                                                                  | Maya Lin is seated. `triggeredIssues` lists any rule the move breaks.                                                   |
| 4    | `add_floor_table`      | `{ "label": "T7", "shape": "round", "x": 10, "y": 10, "widthMeters": 2.4, "heightMeters": 2.4, "capacity": 8, "isVipZone": false }` | A new table appears, and any spatial warnings come back in the result.                                                  |
| 5    | `propose_auto_seating` | `{ "groupByDietary": true }`                                                                                                        | The **approval bar** appears and the call waits. Press **Approve & Commit** or **Decline** and watch the result change. |

This is what step 2 looks like: the result in the Simulator, the table moved on the canvas with a halo, the
issue count down to 3 and an activity toast naming the agent's call.

![The Simulator after reposition_table: success result, three rule issues left and an activity toast](screenshots/simulator.png)

Every call shows up in the **Live Audit Feed** tab, newest first, with its outcome, duration and source.

### 4. Try to break the guard (3 minutes)

| Attack                    | How to try it                                                                                                                                | What should happen                                                                                                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Malformed input**       | Press **Run Malformed Payload Test** (wrong types, a missing field and an `injected` property).                                              | Rejected with a `VALIDATION_ERROR` and a retry hint. Nothing changes on the floor.                                                                                                                   |
| **Unknown property**      | Add `"admin": true` to any payload.                                                                                                          | Rejected. Schemas are strict, so extra properties are never ignored.                                                                                                                                 |
| **Pinned table**          | Call `reposition_table` with `"tableId": "table_1"` (it is pinned).                                                                          | `success: false` with "pinned by the organizer" and a hint to move a neighboring table. The table stays put. The audit row still reads `SUCCESS` because the call ran; the refusal is in its result. |
| **Too much power**        | Run `reset_venue_layout` with `{ "mode": "restore_seed_scenario" }`.                                                                         | `POLICY_BLOCKED`. It needs the **Full Supervised** tier and the default session grants less.                                                                                                         |
| **Raise the tier, then…** | In **Access Controls** choose **Full Supervised** and press **Renew Policy**, then go back to **Floor Studio** and run the same call.        | The approval bar asks you first. **Decline** and nothing is reset.                                                                                                                                   |
| **Revoke**                | In **Access Controls** press **Revoke Agent Access**, then go back to **Floor Studio** and run `reposition_table` and `inspect_venue_state`. | The write is `POLICY_BLOCKED`. The read-only call still works. In **Access Controls** press **Activate Policy** to restore access.                                                                   |
| **Expiry**                | Choose the **5m** duration, press **Renew Policy** and wait it out.                                                                          | The policy expires on its own and only read-only tools keep working.                                                                                                                                 |

The malformed payload test sends `"x": "twelve"`, drops `tableId` and adds an `injected` property. The guard
names every problem and tells the caller how to retry.

After a few attempts, the **Live Audit Feed** holds the whole story: an approved auto-seating, a call blocked by
policy, a refused move of a pinned table and a rejected payload.

![The Live Audit Feed listing SUCCESS, POLICY_BLOCKED and VALIDATION_ERROR rows](screenshots/audit-feed.png)

Open **Access Controls** to see the telemetry counters and the audit history. Filter by outcome, expand a row
to see the arguments and a result preview, and press **Export Audit JSON** to download the log.

## Use a real AI agent

The Simulator exercises the same code path as an agent. To connect an actual agent, use a browser and agent
that understand WebMCP:

1. **Native (best):** use Chrome **146.0.7672.0 or later** (check `chrome://version`) and enable
   `chrome://flags/#enable-webmcp-testing`. Restart, open the app and confirm the Inspector header says
   **Native Chrome WebMCP**. Browser-connected agents can now list and call VenueGrid's tools. The same
   applies to the [live demo](https://angular-webmcp-venuegrid.vercel.app/): it has no WebMCP origin-trial
   token, so the flag is needed there too.
2. **Polyfill:** in any other browser, or in Chrome without the flag, the app installs a polyfill
   automatically (the header reads **Polyfill runtime**), so the tools live in the page for agents or
   extensions that read them there. The live demo is served over HTTPS, so the polyfill works there as well
   as on `localhost`.
3. **Prompt it.** The Getting started dialog has copy buttons for three starter prompts:
   - _Inspect the Summit Gala floor and list every rule issue with its fix._
   - _Fix the walkway problem next to T5 without moving pinned tables._
   - _Suggest seats for everyone still unassigned and wait for my approval._

Keep the **Live Audit Feed** open while the agent works. You will see each call arrive, which ones were
rejected and which ones waited for you.

> **Browser requirements last checked: 1 December 2026**, against Chrome's
> [WebMCP guide](https://developer.chrome.com/docs/modern-web-guidance/guides/webmcp/webmcp). WebMCP is
> still an early preview and the spec is a draft, so if the version or flag has changed, check that guide and
> the [WebMCP repository](https://github.com/webmachinelearning/webmcp).

## How the zero-trust guard works

Agents are treated as untrusted callers. Eleven tools are built with `defineVgTool` and run through
**ToolGuard**. No tool can skip a step.

The twelfth, `enroll_attendee`, is published by Angular Signal Forms from the enrollment form, so it does not
use `defineVgTool`. Its form action runs every agent call, even one with a blank required field, and repeats
ToolGuard's checks in the same order: the policy first (`POLICY_BLOCKED`), then strict Zod validation
(`VALIDATION_ERROR`). Each call writes one audit line, and the agent's values are cleared from the form
afterwards.

```
agent call
   │
   ▼
1. Check the policy  is the session active, and is the tier high enough? → POLICY_BLOCKED
   │                  (this comes first, so a blocked caller learns nothing about the schemas)
   ▼
2. Validate input    strict Zod schema: unknown keys, wrong types, bad ranges → VALIDATION_ERROR
   │
   ▼
3. Ask the organizer if the tool needs it → wait for Approve or Decline → DECLINED_BY_USER
   │                  (a Revoke while waiting also stops the call)
   ▼
4. Run the handler   through the same commands the UI uses (undoable, shown in Activity)
   │
   ▼
5. Validate output   and keep it within the 1,500-character budget
   │
   ▼
6. Write the audit record   SUCCESS, VALIDATION_ERROR, POLICY_BLOCKED, PENDING_APPROVAL,
                            DECLINED_BY_USER, CANCELLED or RUNTIME_ERROR
```

**Session policy tiers** (each includes the one before it):

| Tier                   | An agent may…                                                                   |
| ---------------------- | ------------------------------------------------------------------------------- |
| **Observe Only**       | Read the floor, check rules, search attendees and switch views.                 |
| **Attendees Unlocked** | …also seat guests, enroll them and write pairing rules.                         |
| **Floor & Attendees**  | …also move, add and edit tables. This is the **default** grant, for 15 minutes. |
| **Full Supervised**    | …also reset the whole layout (always with your approval).                       |

Other limits: tool names are at most 30 characters, descriptions 500, parameter descriptions 150 and every
result 1,500 characters, so an agent's context is not flooded. Pinned tables and attendees cannot be moved by
any tool.

## The 12 tools

Tools belong to a scope. **App** tools are always registered. **Route** tools exist only while their view is
open and disappear when you leave it. **Ephemeral** and **Signal Form** tools follow the page state. A tool
runs only when the session policy allows its tier.

| Tool                   | Scope       | Minimum policy tier | Approval                 | What it does                                                      |
| ---------------------- | ----------- | ------------------- | ------------------------ | ----------------------------------------------------------------- |
| `inspect_venue_state`  | App         | Observe Only        | none                     | Compact snapshot of the floor, policy and issue counts.           |
| `check_layout_rules`   | App         | Observe Only        | none                     | Every rule issue with a metric explanation and a fix.             |
| `switch_studio_view`   | App         | Observe Only        | none                     | Opens the studio, attendees or controls view.                     |
| `reposition_table`     | Studio      | Floor & Attendees   | none                     | Moves one unpinned table to a new center point.                   |
| `add_floor_table`      | Studio      | Floor & Attendees   | none                     | Adds a table (up to 12) and reports spatial warnings.             |
| `seat_attendee`        | Studio      | Attendees Unlocked  | none                     | Seats or unassigns one unpinned attendee.                         |
| `propose_auto_seating` | Studio      | Attendees Unlocked  | always                   | Plans seats for everyone unassigned; applies only if approved.    |
| `reset_venue_layout`   | Studio      | Full Supervised     | always                   | Restores the seed scenario or removes unpinned tables.            |
| `edit_focused_table`   | Ephemeral   | Floor & Attendees   | only when `remove: true` | Edits or removes the focused table (exists while one is focused). |
| `query_attendees`      | Attendees   | Observe Only        | none                     | Searches the roster; up to 10 compact records.                    |
| `define_pairing_rule`  | Attendees   | Attendees Unlocked  | none                     | Creates a seat-together or keep-apart rule.                       |
| `enroll_attendee`      | Signal Form | Attendees Unlocked  | none                     | Enrolls an attendee through the on-page form.                     |

Example payloads for the Attendees view (open it, then use the Simulator):

```jsonc
// query_attendees: who still needs a table?
{ "onlyUnassigned": true }

// define_pairing_rule: keep two people apart
{ "type": "keep_apart", "attendeeIdA": "att_05", "attendeeIdB": "att_10", "reason": "Scheduling conflict" }

// enroll_attendee: runs through the on-page Signal Form
{ "firstName": "Nadia", "lastName": "Okoro", "company": "Northwind Labs", "role": "Product Lead",
  "dietaryOption": "vegetarian", "isVip": false, "tags": ["Speaker"] }
```

Focus a table on the Floor Studio first, then try `edit_focused_table`: `{ "capacity": 8 }` updates it at
once, while `{ "remove": true }` waits for your approval.

## Runtime modes

VenueGrid picks a WebMCP runtime when the page loads. The Inspector header and the Getting started guide show
which one is active.

| Mode            | When                                                                                                                                | What you get                                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Native**      | Chrome 146.0.7672.0 or later with `chrome://flags/#enable-webmcp-testing` enabled (see [Use a real AI agent](#use-a-real-ai-agent)) | The browser exposes the page's tools to connected agents.                                                                                  |
| **Polyfill**    | Automatic when the browser has no native WebMCP. Needs a secure context: `localhost` and HTTPS both qualify.                        | The tools run in the page through the polyfill. Use the Inspector's tool simulator to call them, or connect an agent through the polyfill. |
| **Unavailable** | An insecure origin (plain HTTP on a real host)                                                                                      | The studio still works for people; no tools are published. Open the app on `localhost` or HTTPS.                                           |

## Storage and reset

VenueGrid keeps its state in `localStorage` under these keys. Every value is validated when it is loaded.
Before an invalid value is replaced, its original text is copied to `venuegrid.v1.backup`. A floor plan or
roster keeps every table, attendee and rule that is still valid, and falls back to the scenario only when
nothing can be kept. Other invalid values are replaced by their default, except the session policy: an invalid
saved policy loads as revoked, never as a fresh grant. Nothing leaves your browser.

| Key                       | Content                                         |
| ------------------------- | ----------------------------------------------- |
| `venuegrid.v1.floorPlan`  | Venue, fixtures and tables                      |
| `venuegrid.v1.attendees`  | Attendees and pairing rules                     |
| `venuegrid.v1.policy`     | The session policy                              |
| `venuegrid.v1.audit`      | The tool audit log (newest 200 calls)           |
| `venuegrid.v1.theme`      | `"light"` or `"dark"`                           |
| `venuegrid.v1.ui`         | Canvas display preferences                      |
| `venuegrid.v1.onboarding` | Whether the Getting started guide was dismissed |
| `venuegrid.v1.backup`     | The original text of values that failed to load |

To restore the scenario, use **Help → Reset scenario…** in the top bar. This replaces the floor plan and
seating; the access policy and audit log are kept. To clear everything, delete every `localStorage` key that
starts with `venuegrid.v1.` (in your browser's developer tools under Application → Local storage), then
reload. If `localStorage` is not available, or a save fails (for example when storage is full), the app keeps
its state in memory for the session and the top bar shows **Not saving**. If another tab of the app saves
the floor plan, roster, policy or audit log, the top bar shows **Changed in another tab**; reload to see
those changes, because saving in this tab replaces them.

Browser storage belongs to each site, so the live demo and a local copy on `localhost:4200` keep separate
state. Resetting or clearing one does not affect the other, and each starts its own 15-minute policy on its
first load.

## Project layout

```
src/app/
├── core/
│   ├── domain/    Types and Zod models: venue, attendees, access policy, tool registry
│   ├── engine/    Pure logic: metric geometry, layout rules, deterministic auto-seating
│   ├── state/     Signal stores: floor plan (with undo), attendees, access control, activity log, seed
│   └── webmcp/    Runtime bootstrap, bridge, tool catalog and schemas, ToolGuard, app-wide tools
├── features/
│   ├── studio/    Floor canvas, rule issues panel, timeline, table inspector, studio tools
│   ├── attendees/ Roster, pairing rules, Signal Form, attendee tools
│   └── controls/  Policy configurator, telemetry, audit history and export
└── shell/         Top bar, approval bar, agent toast, WebMCP Inspector, onboarding, shortcuts
```

The three views are lazy-loaded routes, and dialogs and the Inspector load on demand, which keeps the first
paint small. The seed data is asserted by `seed-scenario.spec.ts`, so the scenario above is guaranteed.

## Development

```bash
npm start          # dev server on http://localhost:4200
npm test           # unit tests (Angular unit-test builder, Vitest and jsdom)
npm run gate       # everything below, in order
```

The gate runs the Prettier check, ESLint, a production build (no errors and no budget warning), the unit tests, the
experimental API verification and the design token checks. Run it before every commit. CI runs a subset on
every pull request and push to `main`: the Prettier check, lint, build and unit tests.

| Command                 | What it does                                                             |
| ----------------------- | ------------------------------------------------------------------------ |
| `npm run gate`          | Format check, lint, build, unit tests, API verification and token checks |
| `npm run format`        | Formats every file with Prettier (run after editing files)               |
| `npm run format:check`  | Checks formatting without changing any file                              |
| `npm run lint`          | Runs ESLint (with angular-eslint) on the TypeScript and templates        |
| `npm run build`         | Production build into `dist/`                                            |
| `npm run watch`         | Development build that rebuilds on every change                          |
| `npm test`              | Unit tests only                                                          |
| `npm run verify:apis`   | Checks the experimental Angular and WebMCP APIs the app depends on       |
| `npm run verify:tokens` | Checks the light and dark design tokens: parity, contrast and colors     |

There are no end-to-end or browser tests in this repository. The manual checklist below covers what unit
tests cannot see.

### Manual smoke checklist

1. **Themes.** Switch themes with the theme button (or `Shift+T`). In both Light and Dark the floor, panels,
   approval bar and Inspector are readable, and the choice survives a reload.
2. **Rule issues.** Reset the scenario if needed. The top bar shows **4 Rule Issues**. Press `Apply fix` on the
   first card four times. The pill changes to **Layout Clear · 0 Issues**.
3. **Seats.** Choose **Suggest seats**, review the plan and apply it. All 24 attendees are seated, the layout
   stays clear and the VIP guest sits at a VIP zone table. **Undo** (`Ctrl/⌘+Z`) steps back.
4. **Inspector tool counts.** Floor Studio shows **8** tools (**9** while a table is focused), Attendees **6**
   and Access Controls **3**.
5. **Agent safety.** On the Simulator tab press **Run Malformed Payload Test**: it is rejected and appears in
   the Live Audit Feed. Revoke access in Access Controls and confirm that write tools are blocked while
   `inspect_venue_state` still works.

## Troubleshooting

| Symptom                                           | Fix                                                                                                                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inspector says **Unavailable** and lists no tools | Open the app on `http://localhost:4200`, over HTTPS, or use the [live demo](https://angular-webmcp-venuegrid.vercel.app/). WebMCP needs a secure context. |
| Write tools return `POLICY_BLOCKED`               | The 15-minute policy expired or was revoked. In **Access Controls** press **Activate Policy** (or **Renew Policy**).                                      |
| `reset_venue_layout` is blocked                   | It needs the **Full Supervised** tier. Raise the tier in **Access Controls**.                                                                             |
| A tool is missing in the Simulator                | Tools follow the view. Switch to the view that owns the tool (see [The 12 tools](#the-12-tools)).                                                         |
| `edit_focused_table` is missing                   | Click a table on the Floor Studio so it has focus.                                                                                                        |
| The app looks stuck in an odd state               | **Help → Reset scenario…**, or delete the `venuegrid.v1.*` keys in local storage and reload.                                                              |
| `npm install` or `npm start` fails                | Check `node -v` against the supported versions in [Quick start](#quick-start). Node.js 24 is recommended.                                                 |

## License

Released under the MIT License. See [LICENSE](LICENSE).
