# VenueGrid Studio

VenueGrid Studio is an event floor-plan studio for people and AI agents. An organizer lays out tables
on a metric floor plan, seats attendees, and sees every rule problem (walkways, capacity, VIP zones,
keep-apart and seat-together pairs) with a plain-language fix. The same studio is exposed to agents
through [WebMCP](https://github.com/webmachinelearning/webmcp): twelve tools that an agent can call
in the page. Every agent action is checked by a zero-trust guard, limited by a session policy the
organizer controls, and shown on screen. Anything an agent can do, a person can do with a control.

The app ships with the **Summit Gala 2026** scenario: 6 tables, 24 attendees and 4 rule issues for
you (or an agent) to resolve.

Built with Angular 22 (zoneless, signals, Signal Forms), Angular Material 3, Zod 4 and the
`@mcp-b/webmcp-polyfill`.

## Getting started

```bash
npm install
npm start
```

Open `http://localhost:4200/`. The studio opens on the Floor Studio. Use the **WebMCP · n** button in the
top bar (or press `I`) to open the WebMCP Inspector, and press `?` for the keyboard shortcuts.

## Runtime modes

VenueGrid picks a WebMCP runtime when the page loads. The Inspector header and the Getting Started
guide show which one is active.

| Mode            | When                                                                                                         | What you get                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Native**      | Chrome 149 or newer with `chrome://flags/#enable-webmcp-testing` enabled                                     | The browser exposes the page's tools to connected agents.                                                                                  |
| **Polyfill**    | Automatic when the browser has no native WebMCP. Needs a secure context: `localhost` and HTTPS both qualify. | The tools run in the page through the polyfill. Use the Inspector's tool simulator to call them, or connect an agent through the polyfill. |
| **Unavailable** | An insecure origin (plain HTTP on a real host)                                                               | The studio still works for people; no tools are published. Open the app on `localhost` or HTTPS.                                           |

## The 12 tools

Tools belong to a scope. **App** tools are always registered. **Route** tools exist only while their
view is open and disappear when you leave it. **Ephemeral** and **Signal Form** tools follow the page
state. A tool runs only when the session policy allows its tier.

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

Every tool validates its input with a strict Zod schema (unknown properties are rejected, nothing is
coerced), validates its output, stays within the output budget and writes a line to the audit log.
Approvals appear in a sticky bar at the top of the app; the agent waits until you approve or decline.

### Session policy

Agents start with a 15-minute **Floor & Attendees** grant. In **Access Controls** you can choose a tier
(Observe Only, Attendees Unlocked, Floor & Attendees, Full Supervised) and a duration, renew it, or
revoke it at once. An expired or revoked policy leaves only the read-only tools available.

## Storage and reset

VenueGrid keeps its state in `localStorage` under these keys. Every value is validated when it is
loaded; an invalid value is replaced by its default.

| Key                       | Content                                         |
| ------------------------- | ----------------------------------------------- |
| `venuegrid.v1.floorPlan`  | Venue, fixtures and tables                      |
| `venuegrid.v1.attendees`  | Attendees and pairing rules                     |
| `venuegrid.v1.policy`     | The session policy                              |
| `venuegrid.v1.audit`      | The tool audit log (newest 200 calls)           |
| `venuegrid.v1.theme`      | `"light"` or `"dark"`                           |
| `venuegrid.v1.ui`         | Canvas display preferences                      |
| `venuegrid.v1.onboarding` | Whether the Getting Started guide was dismissed |

To restore the scenario, use **Help → Reset scenario…** in the top bar. This replaces the floor plan
and seating; the access policy and audit log are kept. To clear everything, delete every
`localStorage` key that starts with `venuegrid.v1.` (for example in your browser's developer tools
under Application → Local storage), then reload. If `localStorage` is not available, the app keeps its
state in memory for the session.

## Verification

```bash
npm run gate
```

The gate runs, in order: the Prettier check, ESLint, a production build (a zero-error build with no
budget warning), the unit tests, the experimental API verification and the design token checks.
Run it before every commit.

| Command                 | What it does                                                             |
| ----------------------- | ------------------------------------------------------------------------ |
| `npm run gate`          | Format check, lint, build, unit tests, API verification and token checks |
| `npm run format`        | Formats every file with Prettier (run after editing files)               |
| `npm run format:check`  | Checks formatting without changing any file                              |
| `npm test`              | Unit tests only (Angular unit-test builder, Vitest and jsdom)            |
| `npm run verify:apis`   | Checks the experimental Angular and WebMCP APIs the app depends on       |
| `npm run verify:tokens` | Checks the light and dark design tokens: parity, contrast and colors     |

There are no end-to-end or browser tests in this repository.

## Manual smoke checklist

These steps are for people to run in a browser. They are not automated.

1. **Themes.** Open the app and switch themes with the theme button in the top bar (or `Shift+T`). In both Light
   and Dark the floor, panels, approval bar and Inspector are readable, and the choice survives a reload.
2. **Rule issues.** Reset the scenario if needed. The top bar shows **4 Rule Issues**. In the Rule
   Issues panel apply the fixes one after another (`Apply fix` on the first card, four times):
   move T5 east so the walkway clears, move one guest from T1 to an open table, move one of the keep-apart
   pair away from T2, and seat the seat-together pair at the same table. The pill changes to
   **Layout Clear · 0 Issues**.
3. **Seats.** Choose **Suggest seats**, review the plan and apply it. All 24 attendees are seated, the
   layout stays clear, and the VIP guest sits at the VIP zone table. **Undo** (`Ctrl/⌘+Z`) steps back.
4. **Inspector tool counts.** Open the WebMCP Inspector (the **Active Tools** tab, and the `WebMCP · n` count on its button) on each view:
   - Floor Studio: **8** tools, or **9** while a table is focused (`edit_focused_table` appears).
   - Attendees: **6** tools (3 app tools, 2 route tools and the enrollment form).
   - Access Controls: **3** tools (the app tools only).
5. **Agent safety.** On the Inspector's **Simulator** tab, press **Run Malformed Payload Test**: the call is
   rejected with a validation error and shows up in the **Live Audit Feed** tab. Revoke access in Access Controls
   and confirm that write tools are blocked while `inspect_venue_state` still works.

## License

Released under the MIT License. See [LICENSE](LICENSE).
