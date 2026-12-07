# ToScale

A Supernote plugin for drawing to scale. Draft lines, rectangles, polygons, circles and doors with
their real-world size shown live as you draw, snapping to corners, midpoints, crossings, walls,
straight angles and whole lengths, then offset and trim them. Tap **Done** and it all goes into the
note, with dimension labels and the page's scale.

Made for the Supernote Nomad.

## Install

1. Download ToScale from **InkHub** and install it on your Supernote.
2. **Allow its permissions.** In Settings > Apps > Plugins, tap **ToScale**, tap **Permissions**
   and allow all of them.

> [!IMPORTANT]
> Don't skip step 2. ToScale can't read or change your lines without its permissions. If you
> skipped it, ToScale asks the first time you open it. Choose **Always allow**; "Allow this time
> only" lasts only until ToScale closes.

For the measuring template (optional, see [The template](#the-template)), copy
[`assets/template/ToScaleAxes.png`](assets/template/ToScaleAxes.png) into the `MyStyle` folder on
your Supernote.

## Drawing

Draw lines and shapes with their real-world size showing as you go, like a CAD drawing tool.

1. In a note, open the toolbar's **Plugins** menu and tap **ToScale**. A bar appears along the
   bottom of the screen and ToScale's own toolbar down the right-hand side; the page stays visible.
2. On a page that has no scale yet, the settings open first: pick the page's scale (see
   [Page scale](#page-scale)) and tap **Start**.
3. Pick a tool in the toolbar (**Line** to start with).
4. Put the pen down and drag. A dashed outline follows the pen, with its size at the page's scale,
   for example `12ft 6in`. Lift the pen to keep it.
5. Draw as much as you like, then tap **Done**. Everything you drew goes into the note then.

Outside ToScale, nothing of it runs: the note works as it always does.

### Tools

| Tool | What it does |
| --- | --- |
| **Line** | Drag from one end to the other. |
| **Dashed** | A line written as short dashes, for overhangs and hidden edges. |
| **Rect** | Drag from one corner to the opposite one. The size by the pen reads, for example, `11ft × 7ft 8in`. |
| **Polygon** | Drag from the centre to a corner: equal sides. While Polygon is picked, a **sides** button in the bar steps through 3, 4, 5, 6 and 8 sides; the choice is remembered. |
| **Circle** | Drag from the centre outwards. Its label reads, for example, `Ø3ft 8in`. |
| **Door** | Start on the end of a wall and drag to the door's width. The door opens at 45° or 135° to the wall, at half the pen's width, with a dotted swing back to where it shuts. |
| **Offset** | Press on a line or circle, then drag: a parallel copy (or a circle round the same centre), in the same pen, dashed if the original is. For wall thicknesses and setbacks. |
| **Trim** | Tap a line to take out its part between the lines or circles that cross it, the lines that end on it, and where a door shuts on it. While the pen is down, the part that will go shows dotted. |

**Undo**, below the tools, takes back the last line, shape or trim, with its label. It is grey when
there is nothing to take back. **Settings**, below Undo, opens the [settings](#settings).

### Snapping

While you drag, ends, corners and centres snap:

- **to line ends**: a line starting or ending near the end of another line joins it exactly, so
  corners meet (a small ring shows it). A circle's centre and its top, bottom, left and right
  points count as ends;
- **to midpoints**: the middle of a line (a small triangle shows it);
- **to crossings**: where two lines, or a line and a circle, cross (a ring with a cross);
- **onto lines and circles**: a line starting or ending near any part of another line or circle
  starts or ends exactly on it, so a wall can start partway along another wall. A flat, upright or
  45° line ends where it crosses the line, keeping its angle;
- **into line with a corner**: a flat, upright or 45° line stops where it lines up with another
  line's end (a dotted guide shows which), so a rectangle's last corner lands under its first;
- **to straight angles**: flat, upright and 45° when you're close to them; otherwise the label also
  shows the angle. A polygon turns in 15° steps when you're close to one;
- **to whole lengths**: lengths, rectangle sides, polygon sides, diameters and offsets are whole
  numbers of a step that suits the scale, shown in the bar as "snaps to …" (2 in at 1:150, 1 in at
  1:48, 20 mm at 1:50). Snapping to a point wins over the step.

### Labels

Tap **Labels on** in the bar to write the size of each new line or shape beside it; the choice is
remembered. A rectangle is labelled on its top and left sides, a polygon on one side. Labels read
`18ft 8in` or `4900mm`, rounded to two decimal places.

A label goes beside the middle of its line: to the left of an upright line, above a flat one. If
something is already there it tries the other side, then further along the line, then a little
further out, so labels stay clear of other lines, pen strokes and labels.

You can drag a label somewhere else by hand. As long as it stays close to its line, ToScale still
knows which line it belongs to.

### Pens and Undo in the note

Lines are drawn in the pen you have selected; dashes and a door's swing are drawn thinner. Only the
pen's tip draws: a finger or the pen's eraser end doesn't.

Nothing goes into the note until you tap **Done**, which reads **Finalizing** while ToScale writes.
The labels go in first, then all the new lines and circles together; the page shows a lasso box
for a moment while they are placed. In the note, one Undo takes back all the new lines and circles;
after that, Undo takes back one label at a time, then the page's scale note if ToScale wrote it,
then the lines Trim shortened.

Trim never deletes a line that was already on the page before you opened ToScale: at **Done** it
shortens it to its longest piece and rewrites its label, and draws the other pieces as new lines.
So such a line can't be trimmed away whole.

## Page scale

Every page has its own scale: a preset from 1:5 to 1:100, or any custom 1:N. The first time you
draw on a page with ToScale, **Done** writes the page's scale in the bottom bar, for example
`SCALE 1:50`, and everything on that page is measured at that scale from then on. If you close
ToScale without drawing anything, the page is left as it was.

## Settings

Tap **Settings** at the bottom of ToScale's toolbar. On a page with no scale yet they open by
themselves, with a **Start** button. Closing them any way (**Start**, **Close**, **✕** or a tap
outside) keeps what they show.

### Scale for this page

The presets are 1:5, 1:12, 1:24, 1:30, 1:48, 1:50, 1:70, 1:96 and 1:100. For any other scale, tap
**Custom**, type N for 1:N on the keypad and tap **Set**. If the page is at a scale that isn't a
preset, the Custom button shows it.

The scale you pick is also the one new pages start at (1:50 until you pick another).

A page without a scale can take any scale, even with handwriting on it. Once you've drawn
something, the scale stays (Undo everything to change it again). A page that already has a scale
keeps it once it has a drawing, so every label stays true; while it's empty, its scale can still
change, and **Done** rewrites it. For another scale, start a new page.

### Units

**ft + in** or **mm**: what new lines measure in. You can change them at any time; lines you've
already drawn keep their labels.

### Convert labels to

Rewrites every ToScale label on the page, and those of what you've drawn but not yet written, as
**in**, **ft + in** or **mm**, for example `24in` to `2ft` or `609.6mm`. The lines don't change. In
the note, Undo reverses one label at a time.

## The template

`ToScaleAxes.png` is a custom note template with an origin in the bottom-left corner and two
axes that measure to scale:

- The **X axis** has a numbered tick every 25.4 mm on paper, with a minor tick every 5.08 mm.
- The **Y axis** has a numbered tick every 1 in on paper, with a minor tick every quarter inch.

At 1:N each numbered tick is N inches (25.4 × N mm). At 1:20, for example, a line from 0 to 3 on
the Y axis is 60 in (5 ft).

To use it, copy it to `MyStyle` (see [Install](#install)) and pick it as the template when you
create a note or add a page.

## Known limitations

- Built and tested on the Nomad only. Lengths are calibrated to the Nomad's screen.
- Lengths can't be typed: they are whole steps of the scale, or reach a point they snap to.
- ToScale draws straight lines and circles only (a door's swing is dotted), and the page must not
  be zoomed while you draw.
- Trim cuts lines, not circles or doors, nor dashed lines that were already on the page.
- **Convert labels to** skips circle labels (`Ø…`) already in the note; those of circles not yet
  written are converted.
- A page's scale can't change once it has a drawing.
