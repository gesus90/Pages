# DESIGN.md

Design rules for the Pages interface. Coding rules stay in
[`GUIDELINES.md`](GUIDELINES.md); colors, radii and shadows are theme tokens in
`app/styles/tailwind.css`.

## 1. Corner Radii

### Theme radii

Use the theme radii through their Tailwind utilities. Do not add a literal
radius when a theme step fits.

| Utility        | Token          | Value           | Typical role                                     |
| -------------- | -------------- | --------------- | ------------------------------------------------ |
| `rounded-sm`   | `--radius-sm`  | 0.375rem (6 px) | Text links, color marks and highlights in a row  |
| `rounded-md`   | `--radius-md`  | 0.5rem (8 px)   | Checkboxes, small code and log blocks            |
| `rounded-lg`   | `--radius-lg`  | 0.75rem (12 px) | Buttons, small fields, menu items, tooltips      |
| `rounded-xl`   | `--radius-xl`  | 1rem (16 px)    | Fields, selects, menus, popovers, bordered lists |
| `rounded-2xl`  | `--radius-2xl` | 1.25rem (20 px) | Dialogs, content cards, tables on the page       |
| `rounded-3xl`  | `--radius-3xl` | 1.5rem (24 px)  | Large stage surfaces: Kanban columns, auth card  |
| `rounded-full` | –              | 9999px          | Avatars, pills and the scrollbar thumb           |

### Inner radii

A surface inside a rounded surface takes a smaller radius, so both curves stay
parallel:

- The inner radius is the outer radius minus the inset between both edges,
  rounded to the nearest theme step and never larger than the outer radius.
- With a small inset of 4 px (`p-1`), the inner surface is one step smaller:
  a menu or segmented control with `rounded-xl` holds items with `rounded-lg`.
- With a large inset, as the 24 px padding (`p-6`) of a dialog with
  `rounded-2xl`, the content keeps the radius of its own role: fields
  `rounded-xl` or `rounded-lg`, buttons `rounded-lg`.
- A nested surface never repeats or exceeds the radius of the surface around it.

## 2. Rounded Scroll Surfaces

Every surface with a radius that can scroll is a shell around a scrolling
viewport. Use the shell of `ScrollViewport`
(`app/components/ui/scroll-viewport.tsx`) with `isShell`; `VerticalScrollArea`
and `HorizontalScrollArea` pass `isShell` on to it.

- **The shell** (`containerClassName`, or `className` of the scroll-area
  wrappers) carries radius, fill, border or ring, and shadow. It clips the
  viewport.
- **The viewport** (`className`, or `viewportClassName` of the wrappers)
  carries padding, layout and overflow only: no radius, fill, border, ring or
  shadow.
- **The scrollbar stays inside the rounding.** A native scrollbar column paints
  square over the radius of the scrolling element itself, so a radius on the
  viewport shows round corners on one side and square corners where the
  scrollbar runs. The clipping shell keeps all four corners round.
- **Edge fades** inside a shell with a fill use `fadeMode="mask"`, so the
  content fades into the shell's fill instead of a fade painted in the page
  color.
- **Focus** of a focusable viewport stays visible: the shell clips, so the
  viewport draws its outline inside its own edge.

`DialogContent` (`app/components/ui/dialog.tsx`) follows this rule for every
dialog: size, radius, fill, ring and shadow classes of its `className` go to the
shell, all other classes to the scrolling viewport.

```tsx
<ScrollViewport
  axis="horizontal"
  isShell
  containerClassName="rounded-2xl bg-surface shadow-card"
  className="overflow-x-auto"
>
  <table>…</table>
</ScrollViewport>
```

Avoid:

```tsx
<ScrollViewport
  axis="horizontal"
  className="overflow-x-auto rounded-2xl bg-surface shadow-card"
>
  <table>…</table>
</ScrollViewport>
```

## 3. Agent Terminal Sidebar

The sidebar of the agent terminal looks the same for every provider. A new
provider changes the data, never the layout.

- **Blocks:** To-dos, Context, Usage, Session, always in this order, separated
  by a 1 px `border-border` line.
- **Rhythm:** Each block has 12 px padding above and below (`py-3`). The space
  between blocks comes from the block alone, never from an extra margin.
  A block title is 24 px high (`h-6`, 14 px, weight 650) with an optional value
  on the right (13 px, muted). Rows are 28 px high (`h-7`), rows with a badge
  32 px (`h-8`). Numbers use tabular figures and the locale's thousands
  separator.
- **To-dos:** Title, counter on the right, then one muted line `step · ticket`.
  The list takes the remaining height and scrolls inside the block with a mask
  fade. Without to-dos the counter is `–`, with no list and no text.
- **Context:** Exactly 60 px high: 12 px, title 24 px, 6 px gap, 6 px bar, 12 px.
  The height does not change with or without a value. No fixed height.
- **Usage:** Input, Output, Cache, Cost. Input counts the whole input, every
  token once: uncached input, cache reads and cache writes. Its tooltip names
  these three parts. Cache counts tokens read from the cache only, a part of
  the input; its tooltip says "Read from cache" and, once the whole input is
  known, that it is included in the input. There is no row for cache writes;
  the input tooltip names them, and they stay measured data for the cost.
  Cost is labelled "Cost" only, in the chosen currency with exactly two
  decimals (`0.00`) and no prefix such as "approx."; a tooltip says whether it
  is an estimate or a partial estimate and names the conversion rate and day.
- **Missing values:** One placeholder, a muted `–`, until a value is reported.
  A reported zero shows `0`. Never use "unknown" or explanatory text. A row is
  omitted only when a provider never delivers that number.
- **Live:** Every value updates while the run is working. Rows exist from the
  start, so nothing moves when the first value arrives.
- **Check:** A new or changed provider needs a browser check in light and dark
  with a value, with `–` and with a reported zero, and the Context block
  measures 60 px.
