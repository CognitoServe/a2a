# Design system

The dashboard, the personal history viewer and the desktop app share one dark design (D-072). The source is
`dashboard/src/index.css`; `reporter/src/personal-viewer-assets.ts` and the desktop app's `desktop/ui/style.css` repeat the
same values in plain CSS, and `dashboard/src/tokens.test.ts` fails if they differ.

## Three rules
1. **Colour means state.** Navigation, buttons, selection and focus are neutral. If something is coloured, an agent
   is telling you something.
2. **Depth comes from light.** Four surface steps and a hairline on the top edge. No glow, no coloured shadows. The
   only gradient is on panels about a state that matters, in that state's colour (`panel-lit`).
3. **One vocabulary.** Components use tokens and shared utilities only. No palette colours, no one-off text sizes.

## Tokens
| Kind | Values |
|---|---|
| Surfaces | `canvas` page, `surface` panel, `raised` hover, `control` buttons and selection |
| Lines | `line` dividers, `line-strong` control borders (translucent, so they work on every surface) |
| Text | `ink` titles and figures, `body`, `muted` secondary, `faint` labels |
| Type | `meta` 12.5, `base` 14, `title` 15, `heading` 20, `figure` 28 px. Segoe UI Variable; Cascadia Mono for commands and references |
| Space | 4 px steps: 8 and 12 inside controls, 16 to 24 inside panels, 32 between sections |
| Radius | `control` 8 px, `panel` 14 px, full for chips |
| Shadow | `panel` (edge light), `lift` (lit panels and the details panel over content) |

## States
Each state has a colour, a glyph with its own shape, and its name in words; none relies on colour alone.

| State | Colour | Glyph | Weight |
|---|---|---|---|
| Needs approval | amber | exclamation mark | strong chip, lit card |
| Failed | red | cross | strong chip, lit card |
| Lost contact | violet | dashed ring | tinted chip |
| Your turn | green | return arrow (not a tick: finished is not the same as correct) | tinted chip |
| Working | blue | dot in a ring | tinted chip |
| Idle | grey | open ring | text only |
| Ended | grey | small square | text only |

## Patterns
- **Overview** answers "do I need to do anything?" in one sentence, then shows counts, then sessions.
- **Cards** for what needs someone or is happening now; **rows** in aligned columns for everything else. Rows fold into
  two lines when their container is narrow, not when the window is.
  The short session reference shows on wide rows only; the full one is always in the session's details.
- **An empty section is one line**, not an empty box.
- **Buttons:** one `btn-primary` per view at most, `btn` for the rest, `btn-danger` for deletion, `link` in text.
- **Filters** carry their label inside the control (`SelectField`).
- **Charts** use four colours of their own (`--c1` to `--c4`), checked for colour-blind separation. State colours are
  never used for series.

## Workspace pages (D-075 to D-081)
- **Pages answer one question each.** *Today*: what needs me? *Projects*: what happened here? *Usage*: what did it take?
  Related views are tabs of one page, not new entries in the navigation.
- **Tabs** are text with a line under the open one. A filled background means a button or a selected row, never a tab.
- **How sure a number is** stands beside it as an outlined label (reported, observed, calculated, estimated). *Not reported*
  is written out; a missing number is never 0.
- **Inferred links** say *Possibly* or *Potential* with a dashed underline, and can be confirmed or refused.
- **Bars of a budget** are neutral; amber near the budget and red above it, always with the words.
- **Bookmarks** are a filled or an empty star in the text colour, because a bookmark is not a state of an agent.
- **Sending something out** takes two steps, and the second names the place and what it contains.
- **Times:** relative in lists, date and time where the exact moment matters, the day alone for periods.

## Checking a change
`npm run dev` in `dashboard/`, then open `http://127.0.0.1:5173/dev/preview.html?view=overview`. It shows the real
components with synthetic data and is not part of the build. Options: `view` (overview, live, team, history, personal,
devices, settings), `scenario` (fixtures, calm, loading, empty, disconnected, error), `mode` (team, signed_out,
development).

The viewer: `node reporter/dist/test/live/viewer-preview.js <empty folder>`; the Team page: `server/test/live/team-preview.ts`. Both use
invented data only.

## What was wrong before (audit, 2026-12-24)
- One cyan accent served navigation, buttons, links and "working", so colour carried no information.
- Seven equal number tiles with small-print definitions; the one that mattered did not stand out.
- Every session was the same large card; about four fitted on a history screen.
- Uppercase headings, coloured left borders and glows everywhere, and secondary text at about 2.5:1 contrast.
- Large dashed boxes for empty groups; browser-default selects in a wrapping row.
- Whether an agent is connected was in Settings, although the page is called Devices and connections.
- The viewer was a separate style, and its "Delete all history" button was cut off at the bottom.
