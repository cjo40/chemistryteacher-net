# Visit counter and private stats page

Counts only. No cookies, no IDs, no names, no IP addresses, no user-agent strings are stored.
Nothing is shown to visitors about it, and no page of the site changes.

## How it works

| Part | File | What it does |
|---|---|---|
| Page views & worksheet downloads | `lib/collect.js` | At most every 15 minutes (whenever a visit comes in or the stats page is opened) it asks Cloudflare for the totals it already keeps for the site: views per page per 15 minutes, by country, device type and `?topic=`-style link. Cloudflare keeps ~30 days, so missed time is filled in later. |
| Sections, modes, time | `counter/tracker.js` (put into every activity by `build.py`) | Watches the activity's own progress save. When a student leaves the page it sends ONE short message: which activity, sections finished, mode switches, minutes the tab was in view. |
| Receiver | `functions/api/visit.js` | Checks the message (known activity, short, no bots), adds country / US state / device type from the network, stores counts. |
| Storage | Cloudflare D1 database (binding `DB`) | Table `c2` of small summary rows by kind (views per 15 min; place, device, links, downloads, visits per hour), kept forever. Table `cache` remembers stats-page answers for 10 minutes so the free daily read allowance (5 million rows) is never used up. |
| Stats page | `functions/data/[[path]].js`, `counter/dashboard.html` | `https://chemistryteacher.net/data/<DASHBOARD_KEY>/dashboard`. Opens only from an allowed state AND with the right key; anything else gets the normal "Page not found". |

## Cloudflare settings (Pages project chemistryteacher-net → Settings)

| Name | Kind | Value |
|---|---|---|
| `DB` | D1 binding | database `chemistryteacher-counts` |
| `DASHBOARD_KEY` | Variable (text) | the secret part of the stats link. Change it to make the old link stop working. |
| `DASHBOARD_ALLOWED_REGIONS` | Variable (text) | `US-AZ`. Add a state when traveling: `US-AZ,US-CA`. |
| `ZONE_ID` | Variable (text) | chemistryteacher.net's zone ID |
| `CF_API_TOKEN` | Secret | read-only token: Zone → Analytics → Read for chemistryteacher.net only |
| `CF_REGION_FIELD` | Variable (text, optional) | name of the US-state field in Cloudflare's request data, if the plan has one |

After changing a variable, redeploy (Deployments → … → Retry deployment) for it to take effect.

## New activities

Nothing to do: `build.py` adds the counter to every activity. Sections are detected from the activity's
progress save in `localStorage` (JSON). These shapes are recognized:

- arrays of 0/1 per step named `done`, `labs`, `partDone`, `learn`, `g` → finished when all are 1 (e.g. `learn.done: [1,1,1]` → "learn")
- `done: {L1:1}` maps inside `prac`, `guided`, `lab` → one milestone per level; any key turning on inside `unl` → "unlocked …"
- flags like `done`, `finished`, `solved`, `mastered`, `youDone`, `doneAt` turning true
- quiz results (`quiz.best`, `quiz.last`, `quizLast`, `quizBest`, `lastScore`) appearing or changing → "quiz"
- `topic`, `mode`, `combo`, `level`, `dir`, `type` changing (top level or one level down) → a mode switch

An activity that saves nothing (free-play labs) still gets page views, time and region.

## Editing the stats page

Edit `counter/dashboard.html`, then run `python3 counter/make_dashboard.py` and commit both it and `lib/dashboard_html.js`.
Charts use d3, topojson and map outlines saved in `assets/vendor/` (school filters often block outside sites).
