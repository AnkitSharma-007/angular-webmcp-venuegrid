# VenueGrid Studio: conference demo script

A 10-minute story that needs only a laptop, a browser and this app. To install and start the app, follow
[Quick start](README.md#quick-start) in the README.

## Before you go on stage

1. Run `npm start` and open <http://localhost:4200/>.
2. Choose **Help → Reset scenario…** so the floor starts with its four rule issues.
3. The reset keeps the access policy, so also open **Access Controls**, choose the **Floor & Attendees** tier
   and **15m**, and press **Renew Policy** (or **Activate Policy**) right before you start. The 8:00 step
   needs this tier, because it shows `reset_venue_layout` being blocked.

## The script

| Time | Do this                                                                                                                                                                    | Say this                                                                                    |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 0:00 | Show the Floor Studio. Point at the **4 Rule Issues** pill and the markers on the floor plan.                                                                              | "A real planning problem. Four rules broken, a person could fix this in a few minutes."     |
| 1:30 | Press **Apply fix** once, then `Ctrl/⌘+Z`.                                                                                                                                 | "Every change is a command with undo. That matters for what comes next."                    |
| 2:30 | Press `I`. Show **Active Tools** (8). Click a table so `edit_focused_table` appears, then `Esc`.                                                                           | "The page decides which tools exist, based on where you are and what you are doing."        |
| 4:00 | Simulator: `check_layout_rules`, then `reposition_table` for T5. Show the halo and the audit row.                                                                          | "This is the same call an agent makes. Nothing special for the demo."                       |
| 5:30 | Press **Run Malformed Payload Test**. Show the validation error and the audit row.                                                                                         | "Strict schemas. Wrong types and extra fields never reach the app code."                    |
| 6:30 | Run `propose_auto_seating`. When the approval bar appears, pause, then **Approve & Commit**.                                                                               | "Bulk changes wait for me. The agent is genuinely blocked until I answer."                  |
| 8:00 | Run `reset_venue_layout`, show `POLICY_BLOCKED`. Then in **Access Controls** press **Revoke Agent Access**, go back to **Floor Studio** and call `reposition_table` again. | "The organizer decides how much power the agent gets, and can take it back with one click." |
| 9:00 | Open **Access Controls**, show telemetry and **Export Audit JSON**.                                                                                                        | "And there is a record of everything it tried, including what was refused."                 |
| 9:30 | Optional: enable native WebMCP in Chrome and paste a starter prompt into your agent.                                                                                       | "Same tools, now driven by a real agent."                                                   |

The payloads for the Simulator steps are in [Call tools from the Simulator](README.md#3-call-tools-from-the-simulator-3-minutes).
For the optional last step, see [Use a real AI agent](README.md#use-a-real-ai-agent).

## Tips

- Use the dark theme (`Shift+T`) on a projector.
- Zoom the browser to 125% for the back row.
- Keep the app on `localhost` (a secure context) so the polyfill is available even without Chrome's flag.
