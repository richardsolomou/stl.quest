---
name: STL Quest website
description: The hosted landing pages, set on the application's own pass at marketing scale.
colors:
  thermal-red: '#cf3119'
  thermal-red-night: '#ff6447'
  thermal-ink: '#17181a'
  shell-ink-night: '#0b0c0d'
  shell-bone: '#f2f1ec'
  shell-graphite: '#a9adb0'
  brushed-steel: '#dcdfdd'
  steel-plate: '#eef0ee'
  steel-recess: '#cdd1cf'
  steel-rule: '#b7bcba'
  steel-input: '#9fa5a3'
  field-white: '#fbfbfa'
  popover-paper: '#f6f7f5'
  rail-steel: '#8d9391'
  worn-graphite: '#4a4f53'
  ticket-paper: '#fbfaf5'
  ticket-graphite: '#575b5e'
  focus-blue: '#1f5fd1'
  night-steel: '#131517'
  night-plate: '#1b1e21'
  night-paper: '#26292d'
  night-bone: '#ecebe5'
  night-graphite: '#a2a8ad'
  night-rule: '#33383d'
  night-rail: '#5a6066'
  stage-queue: '#6c7175'
  stage-up-next: '#2360c4'
  stage-printing: '#f0a40f'
  stage-finishing: '#7c4cc4'
  stage-ready: '#1f7a43'
  stage-queue-night: '#858b90'
  stage-up-next-night: '#5b8ff0'
  stage-printing-night: '#f2ad25'
  stage-finishing-night: '#a57ee8'
  stage-ready-night: '#4cb873'
typography:
  display:
    fontFamily: "'Oswald', system-ui, sans-serif"
    fontSize: '4.5rem'
    fontWeight: 700
    lineHeight: 0.9
    letterSpacing: '-0.015em'
  headline:
    fontFamily: "'Oswald', system-ui, sans-serif"
    fontSize: '2.6rem'
    fontWeight: 700
    lineHeight: 0.95
    letterSpacing: '-0.01em'
  close:
    fontFamily: "'Oswald', system-ui, sans-serif"
    fontSize: '3.25rem'
    fontWeight: 700
    lineHeight: 0.9
    letterSpacing: '-0.01em'
  feature-title:
    fontFamily: "'Oswald', system-ui, sans-serif"
    fontSize: '1.55rem'
    fontWeight: 700
    lineHeight: 1
    letterSpacing: 'normal'
  ticket-title:
    fontFamily: "'Oswald', system-ui, sans-serif"
    fontSize: '1.35rem'
    fontWeight: 700
    lineHeight: 1
    letterSpacing: 'normal'
  lede:
    fontFamily: "'IBM Plex Sans', system-ui, sans-serif"
    fontSize: '1.125rem'
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 'normal'
  body:
    fontFamily: "'IBM Plex Sans', system-ui, sans-serif"
    fontSize: '1rem'
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 'normal'
  purpose:
    fontFamily: "'IBM Plex Sans', system-ui, sans-serif"
    fontSize: '0.95rem'
    fontWeight: 400
    lineHeight: 1.625
    letterSpacing: 'normal'
  point-title:
    fontFamily: "'IBM Plex Sans', system-ui, sans-serif"
    fontSize: '1rem'
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: 'normal'
  command:
    fontFamily: "'IBM Plex Mono', ui-monospace, monospace"
    fontSize: '0.75rem'
    fontWeight: 400
    lineHeight: 1.625
    letterSpacing: 'normal'
  stub:
    fontFamily: "'IBM Plex Mono', ui-monospace, monospace"
    fontSize: '11px'
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 'normal'
rounded:
  cell: '2px'
  paper: '3px'
  control: '0.28125rem'
  plate: '0.375rem'
  phone: '1.4rem'
spacing:
  column: 'min(72rem, calc(100% - 2rem))'
  bar: '3.25rem'
  section: '5rem'
  section-narrow: '3.5rem'
  strip: '3rem'
  ticket-pad: '1.5rem'
  rail: '0.375rem'
components:
  button-commit:
    backgroundColor: '{colors.thermal-red}'
    textColor: '#ffffff'
    rounded: '{rounded.control}'
    padding: '0 1rem'
    height: '2.75rem'
  button-commit-hover:
    backgroundColor: 'color-mix(in oklch, #cf3119, #17181a 14%)'
  button-commit-night:
    backgroundColor: '{colors.thermal-red-night}'
    textColor: '{colors.thermal-ink}'
  button-outline:
    backgroundColor: '{colors.field-white}'
    textColor: '{colors.thermal-ink}'
    rounded: '{rounded.control}'
    padding: '0 0.625rem'
    height: '2rem'
  button-outline-hover:
    backgroundColor: '{colors.steel-recess}'
  hung-ticket:
    backgroundColor: '{colors.ticket-paper}'
    textColor: '{colors.thermal-ink}'
    rounded: '{rounded.paper}'
    padding: '1.5rem 1.5rem 1.25rem'
  hung-ticket-night:
    backgroundColor: '{colors.night-paper}'
    textColor: '{colors.night-bone}'
  command-plate:
    backgroundColor: '{colors.thermal-ink}'
    textColor: '{colors.shell-bone}'
    typography: '{typography.command}'
    rounded: '{rounded.control}'
    padding: '0.75rem'
  steel-plate:
    backgroundColor: '{colors.steel-plate}'
    textColor: '{colors.thermal-ink}'
    rounded: '{rounded.plate}'
    padding: '1.25rem'
  copy-cell:
    backgroundColor: '{colors.stage-up-next}'
    rounded: '{rounded.cell}'
    size: '0.5rem'
  stage-count-chip:
    backgroundColor: '{colors.stage-up-next}'
    textColor: '#ffffff'
    typography: '{typography.stub}'
    rounded: '{rounded.paper}'
    padding: '0.125rem 0.375rem'
  spec-chip:
    backgroundColor: '{colors.steel-plate}'
    textColor: '{colors.thermal-ink}'
    rounded: '{rounded.paper}'
    padding: '0.25rem 0.5rem'
  ghost-chip:
    backgroundColor: 'transparent'
    textColor: '{colors.worn-graphite}'
    rounded: '{rounded.paper}'
    padding: '0.375rem 0.625rem'
  icon-tile:
    backgroundColor: '{colors.steel-recess}'
    textColor: '{colors.thermal-ink}'
    rounded: '{rounded.paper}'
    size: '2rem'
  site-bar:
    backgroundColor: '{colors.brushed-steel}'
    textColor: '{colors.worn-graphite}'
    height: '{spacing.bar}'
  closing-band:
    backgroundColor: '{colors.thermal-ink}'
    textColor: '{colors.shell-bone}'
    padding: '5rem 0'
---

<!-- markdownlint-disable MD024 MD036 MD025 -->
<!-- The DESIGN.md spec requires the bolded North Star line (MD036), a "Named Rules" heading per section (MD024),
     and typography role keys that markdownlint can mistake for a front-matter document title (MD025). -->

# Design System: STL Quest website

## Overview

**Creative North Star: "The pass, seen from the counter"**

The hosted landing pages (`/`, `/home`, `/terms`, `/privacy`) do not have a marketing world of their own. They stand on the application's pass: brushed steel by day and night steel after dark, paper tickets hung from a steel rail, black thermal ink, red as the second ink, and five stage colours that own whole regions. The decision is deliberate. The site is a surface of one product whose name, palette, and type are not the website's to reinterpret (`docs/landing/PRODUCT.md`, Brand Commitments); a visitor who signs up should land in the world they were just shown; and real screenshots only read as evidence when the page around them speaks the same language as the pixels inside them. A separate landing palette would make every screenshot look like a quotation from somewhere else.

Like the application, the pages follow the visitor's light or dark scheme. Every colour comes from `src/theme.css` through `src/styles.css`, swapped by `:root[data-theme='dark']`; nothing locks `color-scheme` and the head carries no `theme-color` meta. What the landing adds is scale and argument, not material: the same tokens spent on fewer, larger elements. The hero is an ink band with the running board breaking out over its rail; the three ways in hang as tickets on one rail; every claim after that is a section head over its evidence; what the product refuses is drawn as empty chips.

The page reads top to bottom as one pass: the ink hero with the board, three ways in, the copy ticket the visitor can move, a feature grid (quotes, the request form, catalogues, usage), where files live, a strip of what it leaves to other tools, and an ink band to close. Each section says one thing in a line or two and lets a screenshot or a chip row carry the detail. Product facts come from `src/core` (stages and their order, plans, model formats, storage providers), never restated in prose.

**Key Characteristics:**

- The application's Pass tokens, unchanged, in both schemes.
- An ink hero with the real board breaking out of it, not a split hero over icon cards.
- One solid red per view, on Create a free workspace.
- Stage colours as flat fills, in board order, sourced from `data-stage`.
- Section heads over their evidence, with one-line points and chips rather than paragraphs.
- Real screenshots of the running app in the visitor's theme.
- Mono only for what a machine prints or reads.

## Colors

The application's palette, read live from `src/theme.css`; this file names the values the landing pages actually render. Each light token has a night counterpart under `data-theme='dark'`.

### Primary

- **Thermal Red** (`{colors.thermal-red}`, night `{colors.thermal-red-night}`): The commit ink. On the landing pages it fills exactly one control per view: Create a free workspace in the hero, in the Start in your browser ticket, and in the closing band, never two in one view. Every other path, including the same action in the site bar and the hosted ticket, is an outline button.

### Secondary

- **Stage colours** (Queue `{colors.stage-queue}`, Up next `{colors.stage-up-next}`, Printing `{colors.stage-printing}`, Finishing `{colors.stage-finishing}`, Ready `{colors.stage-ready}`; night variants alongside): The five stages in production order, applied through `[data-stage]` so the hero's stage bars, the copy ticket's cells and count chips all share one source. The Up next blue also tints text selection.

### Tertiary

- **Focus Blue** (`{colors.focus-blue}`): Focus rings only (3px at 50%). Never a fill.

### Neutral

- **Brushed Steel** (`{colors.brushed-steel}`; night `{colors.night-steel}`): The page ground and the site bar.
- **Steel Plate** (`{colors.steel-plate}`; night `{colors.night-plate}`): Evidence plates: the copy-ticket frame, feature tiles, spec chips.
- **Steel Recess** (`{colors.steel-recess}`): Hover fill for outline and ghost controls, and the icon tile.
- **Steel Rule** (`{colors.steel-rule}`; night `{colors.night-rule}`): Section rules, plate and screenshot outlines, point dividers.
- **Steel Input** (`{colors.steel-input}`) and **Field White** (`{colors.field-white}`): The outline button's stroke and fill.
- **Popover Paper** (`{colors.popover-paper}`): The narrow-width navigation sheet.
- **Rail Steel** (`{colors.rail-steel}`; night `{colors.night-rail}`): The rail strip tickets hang from (at 70%), the hanger tab, and the closing band's top edge.
- **Thermal Ink** (`{colors.thermal-ink}`; night `{colors.night-bone}` as text): Headings and body. As the shell (`{colors.thermal-ink}`, night `{colors.shell-ink-night}`) it is the hero band, the command plate, the docket's ink bar, the phone bezel, and the closing band, with Shell Bone (`{colors.shell-bone}`) and Shell Graphite (`{colors.shell-graphite}`) text inside `.on-shell`.
- **Worn Graphite** (`{colors.worn-graphite}`; night `{colors.night-graphite}`): Purpose paragraphs, captions, the footer, ghost chips.
- **Ticket Paper** (`{colors.ticket-paper}`; night `{colors.night-paper}`) and **Ticket Graphite** (`{colors.ticket-graphite}`): Hung tickets and the copy ticket's paper slips, with their muted text.

### Named Rules

**The One Red Rule.** A view carries at most one solid Thermal Red control, and it is always Create a free workspace. The site bar's copy of that action is an outline so the hero keeps the only red above the fold; the Start in your browser ticket sits below the board, out of the hero's view.

**The Stage Owns the Region Rule.** A stage colour is a flat fill read from `data-stage`, in board order, and only where it means that stage. Never a gradient, a tint for decoration, or a sixth hue.

**The No Marketing Palette Rule.** The landing pages introduce no colour the application does not have. A new need is met from `src/theme.css` or not at all.

## Typography

**Display Font:** Oswald 700 (with `system-ui, sans-serif`), through `--face-heading`
**Body Font:** IBM Plex Sans 400 and 600 (with `system-ui, sans-serif`), through `--face-sans`
**Label/Mono Font:** IBM Plex Mono 400 (with `ui-monospace, monospace`), through `--face-mono`

**Character:** Condensed uppercase Oswald is the ticket name and the section head: a printed order, not a startup headline. Plex Sans carries every sentence; Plex Mono carries only what a machine prints or reads. These are the faces that ship; the root `DESIGN.md` frontmatter still names Archivo and Martian Mono, which no longer match the `--face-*` tokens.

The root is 18px (`src/styles.css`), so every rem here is 18px and numbers are tabular throughout. `landing.css`, loaded only by the landing routes, redeclares the four faces above the fold with `font-display: optional`, and `landingHead` preloads them, trading a small chance of fallback for no layout shift.

### Hierarchy

- **Display** (Oswald 700, 2.5rem → 3.75rem at 40rem → `{typography.display}` at 80rem, 0.9, -0.015em, uppercase, balanced, max 18ch so it sets in two lines): The H1, once, in the hero band.
- **Close** (Oswald 700, 2.2rem → `{typography.close}` at 40rem, 0.9, uppercase): The closing band's head. Legal pages use 2.6rem for their H1.
- **Headline** (Oswald 700, 2rem → `{typography.headline}` at 40rem, 0.95, uppercase, balanced): Section heads. Three ways in uses 1.75rem → 2rem; the Left to other tools strip 1.35rem.
- **Feature title** (Oswald 700, 1.35rem → `{typography.feature-title}` at 40rem, uppercase): Feature tile names.
- **Ticket title** (Oswald 700, `{typography.ticket-title}`, uppercase): Names on hung tickets; legal section heads at 1.25rem. The copy ticket's stage labels are 0.875rem tracked 0.015em, as on the board.
- **Lede** (Plex Sans 400, 1rem → `{typography.lede}` at 40rem, max 38rem): The hero paragraph, section ledes, and the closing band's line.
- **Body** (Plex Sans 400, 1rem/1.5): Prose; legal text runs at 55ch, about 73 characters a line.
- **Purpose** (Plex Sans 400, 0.95rem/1.625): Tile paragraphs and point descriptions, one line each where the width allows.
- **Point title** (Plex Sans 600, 1rem): Points, files headings, plan names. Catalogue and ghost chips use 0.875rem.
- **Command** (Plex Mono 400, 0.75rem/1.625): The Docker command.
- **Stub** (Plex Mono 400, 11px, uppercase): Ticket stubs (Free · AGPL-3.0, SQLite or PostgreSQL), demo captions, the optional tag, the legal effective date, stage count chips. Plan figures are 0.8rem mono; spec chips 0.75rem mono; the footer 0.75rem mono uppercase.

### Named Rules

**The Machine Voice Rule.** Mono is for what a machine prints or reads: the command, plan sizes and prices, counts, captions, ticket stubs, storage and format names, and the footer colophon. Never for prose, and never to make a sentence look technical.

**The One Eyebrow Rule.** Only the H1 carries a stub above it (Free and open source · AGPL-3.0 · One printer to a print farm), because it names the licence before the claim. Every other stub or caption belongs at the foot of the thing it labels, as the hero's demo caption sits under the board.

## Layout

One measure for every band: `{spacing.column}`, so the page keeps a single left edge from bar to footer. The site bar is `{spacing.bar}` tall over a hairline rule; below 64rem its links fold into a sheet.

The hero is an `.on-shell` ink band over a `{spacing.rail}` rail edge: the stub, the H1, the lede, five stage bars, and the two buttons, then the board capture with the phone capture overlapping its corner. The figure hangs below the band by a negative margin (5rem, 8rem at 40rem, 11rem at 64rem), and the next section's top padding makes room for it. Below 40rem only the phone capture shows.

Three ways in hang as three tickets on one rail: two across from 48rem with Take it with you spanning both, three across from 80rem with Run it yourself the widest. Every section after it has a top rule in Steel Rule and `{spacing.section-narrow}` of vertical padding rising to `{spacing.section}` at 40rem: a section head (headline and a lede up to 44rem), then its evidence 2.5rem below. The feature grid runs six tracks from 64rem: Quote it (four) beside Take requests (two), then Pick it from a catalogue and Know what it used across all six. Where files live runs three columns from 64rem (two from 48rem). Left to other tools is a strip with `{spacing.strip}` of padding: its head in an 18rem track beside a row of ghost chips from 64rem. Legal pages keep a 15rem margin column beside a 55ch body, with the header sticky from 64rem.

Breakpoints are Tailwind's rem media queries, which resolve against the browser's 16px default: 40rem (640px), 48rem (768px), 64rem (1024px), 80rem (1280px).

### Named Rules

**The One Column Rule.** Every band shares the one measure. Only the closing band's ink runs edge to edge, and its content still sits in the column.

**The Say It Once Rule.** A section states its claim in its head and lede, then shows it. Points are one line, lists of equivalent things are chips, and a section that would only repeat another (a second self-hosting pitch, a stage legend beside the copy ticket) is cut rather than shortened.

## Elevation & Depth

Flat steel, lifted paper. The ground, plates, rules, and bands carry no shadow; depth is tonal (steel, plate, paper) plus hairline rules. Paper hangs: a hung ticket and each copy-ticket slip carry the board's paper hang. The only other shadows belong to things that float over the page.

### Shadow Vocabulary

- **Paper hang** (`box-shadow: 0 1px 0 rgb(0 0 0 / 0.08), 0 10px 18px -12px rgb(0 0 0 / 0.5)`): Hung tickets and copy-ticket slips, as if the paper curls off the rail.
- **Float** (`box-shadow: 0 25px 50px -12px rgb(0 0 0 / 0.25)`): The phone screenshot overlapping the board screenshot, and the narrow navigation sheet (with a 10% ink ring).

### Named Rules

**The Paper Lifts Rule.** Only paper casts a resting shadow. Steel plates, screenshot frames, the bar, and the closing band are flat.

## Shapes

Small, mechanical corners from the app's scale (`--radius` 0.375rem). Plates and screenshot frames use `{rounded.plate}`; buttons and the command plate `{rounded.control}`; paper, chips, ghost chips, icon tiles, and count chips are cut at `{rounded.paper}`; copy cells and stage swatches are `{rounded.cell}` squares. The phone capture sits in a `{rounded.phone}` bezel of 5px shell ink, the one soft corner, because it is a device.

A ticket is drawn from parts: a rail strip (`{spacing.rail}`, rail steel at 70%) overhanging the paper by 0.75rem each side, a 2rem by 1rem rail-steel hanger tab, a `{spacing.rail}` bar across the paper's top (the Up next stage for an offer, shell ink for a docket), and a dashed perforation at 25% ink between what a ticket is and what it carries. Dashes mean "not here yet" or "torn here": perforations, ghost chips and their icons (30% ink), the optional tag (40% ink), and the copy ticket's empty stages (25% ink).

### Named Rules

**The Dashed Means Absent Rule.** A dashed outline is a perforation or an empty slot. Never draw a solid thing with dashes.

## Components

### Buttons

The app's `Button` and `ButtonLink` (`src/components/ui/button.tsx`), unchanged. Links that look like buttons are `ButtonLink`, because Base UI's button forces button semantics on what it renders.

- **Shape:** `{rounded.control}`, Plex Sans 600 at 0.875rem.
- **Commit (default):** Thermal Red, white text (thermal ink at night), `xl` size (2.75rem, 1rem padding) for the hero and close. Hover mixes 14% ink into the red.
- **Outline:** Field White on a Steel Input stroke, hover to Steel Recess. Every secondary path: site bar action, hosted ticket, guides, catalogue links, Move a copy on, Run it yourself.
- **Ghost:** The copy icon on the command plate and the menu toggle.
- **Focus / Active:** 3px Focus Blue ring at 50%; a 1px press translate.

### Hung Ticket (signature)

Paper on a stretch of rail (`HungTicket`, `Ticket.tsx`), three under Three ways in. Start in your browser carries the Up next bar, a line on the hosted workspace, a perforation, the Free · AGPL-3.0 stub, and the red commit. Run it yourself (`#docker`) carries the command plate, a perforation, and outline links to the self-hosting guide, TrueNAS, and Unraid. Take it with you (`#apps`) carries the store badges. Tickets settle onto the rail with `card-settle` (420ms, `cubic-bezier(0.16, 1, 0.3, 1)`), each 90ms after the last, motion-safe only.

### Command Plate

An `.on-shell` ink plate holding the Docker command in Command mono with a ghost copy button. The copy result swaps the icon to a success tick or a destructive alert, and the button's label says which, for two seconds.

### Copy Ticket (signature interaction)

`CopyDemo.tsx`: one request for six copies spread across the five stages on a steel plate. Each stage shows a stage swatch, Oswald label, and mono count chip, then a paper slip with the print name, ×n of 6, and the app's `CopyCells`. Move a copy on advances the copy nearest done; the landing slip replays `card-settle` (320ms) and its cells restamp with `cell-stamp` (320ms, 25ms stagger). Empty stages are dashed slots reading No copies here. A polite live region announces each move. Reduced motion turns off settle and stamp.

### Icon Tile

A `{rounded.paper}` square of `{components.icon-tile.size}` in Steel Recess (`bg-muted`) holding a 1rem lucide icon, beside each feature point and each heading in the files section. It is decorative (`aria-hidden`): the heading beside it carries the meaning. Catalogue and ghost chips carry the bare icon inside the chip instead.

### Themed Screenshot

`Shot.tsx` renders both captures into the markup; `landing.css` hides the other theme's with `display: none`, so its lazy image is never fetched. Wide captures add a 1200px `srcset` copy. Frames are a `{rounded.plate}` Steel Rule outline, flat. Images are `public/landing-{board,phone,quote,filament,spend}-{light,dark}.webp` (board also `-1200`): real screenshots of the running application in the demo print-farm workspace (`scripts/seedPowerUser.ts`), captured 2026-11-20 with Chrome DevTools at 2x and converted with cwebp. `landing-form-{light,dark}.webp` is the demo workspace's public request form after a visitor uploads a model, captured 2026-12-22 at 2x with Playwright, cropped below the estimate, and converted with sharp. `public/social-card.png` is a crop of the light board capture. Each carries alt text describing what it shows.

### Demo Caption

A mono 11px uppercase `figcaption` in Worn Graphite under each screenshot, naming it as demo data (A demo print farm · 27 printers · on desktop and phone).

### Ghost Chip

What the product leaves to other tools, drawn as empty chips: a dashed 30% ink outline with no fill, a muted icon, and the job. Who does it instead is the chip's `title`. The list is `OUTSIDE_THE_PRODUCT` in `site.ts`, which `llms.txt` also reads in full.

### Spec Chip

Storage providers and model formats as uniform mono chips on Steel Plate with a Steel Rule outline. Uniform because the items are equivalent; colour would invent a distinction. The catalogues are the same chip in Plex Sans with a muted icon, because they are names, not machine values.

### Navigation

The site bar is the app's bar seen from outside: the `Brand` lockup, section links in Plex Sans 600 Worn Graphite turning to ink on hover, GitHub, Sign in, and an outline Create a free workspace. Below 64rem the links fold into a Popover Paper sheet with the float shadow, closed by Escape or the scrim. A skip link precedes it.

### Closing Band

An `.on-shell` band of shell ink edge to edge, topped by a `{spacing.rail}` rail-steel edge: the close head, one line, the red commit, an outline Run it yourself back to the Docker command, and the store badges.

## Do's and Don'ts

### Do:

- **Do** take every colour, face, radius, and keyframe from `src/theme.css` and `src/styles.css`; follow the visitor's scheme.
- **Do** keep Thermal Red to Create a free workspace, once per view; every other action is an outline.
- **Do** apply stage colour through `data-stage`, in board order, from `workflow` in `src/core`.
- **Do** hang the three ways in as tickets on the rail, and give every later section a head over its evidence.
- **Do** show the product with real screenshots in both themes through `Shot`, captioned as demo data.
- **Do** draw what the product will not do as ghost chips from `OUTSIDE_THE_PRODUCT`.
- **Do** read stages, plans, model formats, and storage providers from `src/core`.
- **Do** keep landing faces on `font-display: optional` with their preloads in `landingHead`.

### Don't:

- **Don't** introduce a marketing palette, a gradient, or any colour the application lacks.
- **Don't** lock `color-scheme` or add a `theme-color` meta.
- **Don't** put a second solid red in a view, or use red for anything but the commit.
- **Don't** set prose in mono or put an eyebrow or kicker above a heading.
- **Don't** shadow steel, plates, or screenshot frames; only paper and floating layers lift.
- **Don't** colour a set of equivalent items such as storage providers.
- **Don't** add testimonials, logos, metrics, or star counts; none exist.
- **Don't** use a split hero over a row of equal icon cards.
