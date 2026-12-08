# ToScale

A Supernote plugin for drawing to scale. Draft lines, rectangles, polygons, circles and doors with
their real-world size shown live as you draw, snapping to corners, midpoints, crossings, walls,
straight angles and whole lengths, then offset, trim and extend them, round or chamfer their
corners, tap a label to give it an exact size, measure distances and angles, and label rooms with
their area. Tap **Done** and it all goes
into the note, with dimension labels and the page's scale.

Made for the Supernote Nomad.

## Install

1. Download ToScale from **InkHub** and install it on your Supernote.
2. **Allow its permissions.** In Settings > Apps > Plugins, tap **ToScale**, tap **Permissions**
   and allow all of them.

> [!IMPORTANT]
> Don't skip step 2. ToScale can't read or change your lines without its permissions. If you
> skipped it, ToScale asks the first time you open it. Choose **Always allow**; "Allow this time
> only" lasts only until ToScale closes.

For a measuring template (optional, see [The template](#the-template)), copy
[`assets/template/ToScaleAxes.png`](assets/template/ToScaleAxes.png) (feet and inches) or
[`assets/template/ToScaleAxesMetric.png`](assets/template/ToScaleAxesMetric.png) (metres) into the
`MyStyle` folder on your Supernote.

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
| **Circle** | Drag from the centre outwards. Its label reads, for example, `Ø3ft 8in`, on a leader from its edge. |
| **Door** | Start on the end of a wall and drag to the door's width. The door opens at 45° or 135° to the wall, at half the pen's width, with a dotted swing back to where it shuts. |
| **Offset** | Press on a line or circle, then drag: a parallel copy (or a circle round the same centre), in the same pen, dashed if the original is. For wall thicknesses and setbacks. |
| **Trim** | Tap a line to take out its part between the lines or circles that cross it, the lines that end on it, and where a door shuts on it. While the pen is down, the part that will go shows dotted. Tap **Extend** in the bar to extend lines instead: see [Extend](#extend). |
| **Dim** | Tap a label to give what it measures an exact size: see [Dim](#dim). |
| **Measure** | Drag between two points to read the distance; tap a line or circle to read its length or diameter. It draws nothing: see [Measure](#measure). |
| **Area** | Tap inside a closed shape to label it with its area, for example `132.5 sq ft` or `12.27 m²`: see [Area](#area). |
| **Select** | Tap lines and circles, or drag a box round them, then **Move**, **Copy**, **Array**, **Mirror**, **Rotate** or **Delete** them: see [Select](#select). |
| **Corner** | Tap where two lines meet, or would meet if they went on, and type a radius to round the corner, or with **Chamfer** how far back to cut it; 0 makes a sharp corner: see [Corner](#corner). |

**Undo**, below the tools, takes back the last line, shape, trim, extend, corner, Dim, area or Select command, with its labels. It is grey when
there is nothing to take back. **Settings**, below Undo, opens the [settings](#settings).

### Dim

Tap a label with **Dim** and a keypad opens, on the half of the page away from the label. Type the
size and tap **Set**: the line or shape changes, and the label reads what you typed. In ft + in,
type the feet, tap **ft**, then the inches (`10` **ft** `6` is `10ft 6in`); a number without **ft**
is inches (`126` is `126in`). A label in mm takes mm. **✕**, or a tap beside the keypad, leaves it
as it was.

How it changes depends on what the line is joined to: another line, at its end or anywhere along
it, or a circle.

| What you tap | What changes |
| --- | --- |
| A line with one end joined | Its free end moves; the joined end stays. |
| A line with both ends free | It grows or shrinks from its middle. |
| A line with both ends joined | It grows or shrinks from its middle, and what is joined at each end moves with that end, keeping its size and angle. Lines joined to what moved stretch to stay joined. So a wall between two walls pushes them apart, and the side of a rectangle stretches the rectangle: the opposite side stretches with it, the other two move. |
| A side of a regular polygon | The polygon grows or shrinks about its centre. A square counts as a polygon only if you drew it with **Polygon**; one drawn with **Rect** stretches like any rectangle. |
| A circle's label (`Ø…`) | The circle's diameter changes about its centre. |
| A door's label | The door gets wider or narrower about its hinge, its swing with it. |

A line that only moved keeps its label, moved with it; one that stretched gets its new length.
Each Dim is one step for **Undo**. Lines and circles already in the note change at **Done**, as
Trim's do; until then ToScale shows them where they are going.

### Measure

**Measure** reads sizes without drawing anything:

- **Drag** from one point to another. The ends snap as a line's do (to ends, midpoints, crossings
  and onto lines), and the reading follows the pen: the distance, and its angle if it isn't flat,
  upright or 45°.
  - Start on one line and end on another, away from corners, and it also reads the angle between
    them, both ways round (for example `∠ 30° / 150°`).
  - If the two lines are parallel, it reads the gap between them, square across (for example
    `gap 4ft 6in`), whichever way you dragged.
- **Tap** a line to read its length, or a circle to read its diameter.

Lengths are tidied as labels are: a flat or upright distance within a pixel or so of a whole step
reads as that step. The reading stays on the screen until the pen next goes down or you pick
another tool.

### Area

Tap inside a closed shape with **Area**: a label with its area goes inside it, at its middle if
there's room there, else wherever in the shape there's most room. A shape too small for its label
gets it just outside, below or above it. It reads square feet to one decimal place
(`132.5 sq ft`), or square metres to two (`12.27 m²`) when the page is in mm. Smaller areas read
square inches below 1 sq ft (`18.5 sq in`, or `0.04 sq in` below 1), and whole square
millimetres below 0.1 m² (`765 mm²`), as at 1:1.

- A shape is closed by any lines that meet or cross, so a room drawn as separate walls counts, and
  a wall that sticks into it (or a door's leaf) doesn't change its area.
- Something drawn inside a room that doesn't touch its walls, a table say, doesn't count against
  the room's area; tap inside the table for the table's.
- A circle counts as a shape too.
- A shape whose sides are all flat or upright has its sides tidied as their labels are, so a
  30 × 25.5 mm rectangle reads 765 mm². A regular polygon's area comes from its side. Any other
  shape, one with a rounded corner say, has its overall width and height tidied the same way.
- An area label follows its shape: if a **Dim**, a line you draw, a **Trim**, an **Extend** or a
  **Corner** changes the shape,
  the label changes with it, and **Undo** puts both back. That goes for area labels already in the
  note too: Draft finds each one's shape when it opens, and **Done** rewrites any that changed.

Each area is one step for **Undo**, and goes into the note at **Done** like a label.

### Select

With **Select**, pick what to change, both what you've drawn and what's already in the note:

- **Tap** a line, circle or door to take it; tap it again to let it go. Tapping a label takes its
  line. A rectangle's or polygon's sides are separate lines.
- **Drag a box**: everything wholly inside it is taken too.
- **Tap empty paper** to let everything go. Picking another tool does too.

What's taken has a dotted outline, and the bar shows **Move**, **Copy**, **Array**, **Mirror**,
**Rotate** and **Delete**. Once you tap one, the bar shows just that one, and what to do next; tap
it again to go back:

- **Move**: tap it, then drag from a point to where it should go. The start and end snap as a
  line's do (to corners, midpoints, crossings, onto lines, whole lengths and straight angles), and
  a dashed copy follows the pen with how far it moves. Labels, a circle's leader, and the area
  labels of shapes made of what's taken move with it. What's taken stays taken, ready to move again.
- **Copy**: as Move, but the original stays. Each drag makes another copy, until you tap **Copy**
  again. With **Labels on**, each copy is labelled as its original is, and area labels are copied
  with their shapes.
- **Array**: a row of copies, such as studs at 16 in centres. Tap it, then drag the spacing as for
  Copy, from a point to where the next copy goes. A keypad asks how many copies, not counting the
  original, and shows the spacing (with its angle, if it isn't flat, upright or 45°). **Set** makes
  them all; if they won't all fit on the page, it says how many do. Up to 50 at a time.
- **Mirror**: drag the line to mirror across. It snaps as a line does, so it can run through a
  corner or a midpoint, or along a wall, and a dashed mirror image follows the pen. With **Keep
  original** beside it in the bar, it makes a mirrored copy; tap that for **Flip in place**, which
  mirrors what's taken instead.
- **Rotate**: tap the point to turn about (it snaps to corners, ends, circles' centres, midpoints
  and crossings), then type the angle in degrees on the keypad and tap **Set**. It turns
  anticlockwise; tap ⟳ on the keypad for clockwise.
- **Delete**: takes out the lines and circles you've drawn in this session.

Text can't turn or be mirrored, so after Mirror or Rotate labels stay level: each goes beside its
line on the side it turned to, and an area label is placed again for its shape.

Each is one step for **Undo**, so one Undo takes back a whole array. Lines and circles already in
the note move, turn or flip in the note at **Done**, as Dim's do; copies go in as new lines.

### Extend

With **Trim** picked, the bar shows **Trim** and **Extend**. With **Extend** on, tap near a line's
end: that end goes on, straight, to the first line or circle ahead of it, and the line's label
reads its new length. A line the end already touches doesn't count, so another tap takes it on to
the next. With nothing ahead, a hint says so, and nothing changes. Doors, and dashed lines already
in the note, can't be extended.

### Corner

Tap with **Corner** where two lines meet: at a corner, where one runs into the other, where they
cross, or where they would meet if they went on. Both lines are framed and a keypad opens, on the
half of the page away from the corner. Type the size and tap **Set**:

- **Round** (the bar's default): an arc of that radius joins the two lines, which are cut back to
  where it meets them. The arc is drawn as short straight lines, about one for every 7.5° it turns,
  and isn't labelled.
- **Chamfer**: each line is cut back that far from the corner, and a straight line joins them.
- **0**: the lines are cut or extended to meet exactly.

Where two lines cross, each keeps its part on the side you tapped. The two lines' labels read their
new lengths. **Set** with nothing typed uses the size you set last. If the size won't fit on the
shorter line, the keypad says so. Tapping a corner made this session again and setting another size
or **Chamfer** replaces its arc or chamfer. Dashed lines take a sharp corner only.

Each extend and each corner is one step for **Undo**. Lines already in the note change at **Done**,
as Dim's do; an arc or chamfer goes in as new lines.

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
remembered. A rectangle is labelled on its top and left sides, a polygon on one side. A circle's
label is its diameter, on a leader: a short line out from its edge at 45°, then a short flat one,
with the label at its end. Labels read `18ft 8in` or `4900mm`, rounded to two decimal places.

A label goes beside the middle of its line: to the left of an upright line, above a flat one. If
something is already there it tries the other side, then further along the line, then a little
further out, so labels stay clear of other lines, pen strokes and labels.

If you draw a line through a label later, the label moves clear of it, keeping its side if it
can, and **Undo** puts it back. A label already in the note moves at **Done**.

You can drag a label somewhere else by hand. As long as it stays close to its line, ToScale still
knows which line it belongs to.

### Pens and Undo in the note

Lines are drawn in the pen you have selected; dashes and a door's swing are drawn thinner. Only the
pen's tip draws: a finger or the pen's eraser end doesn't.

Nothing goes into the note until you tap **Done**, which reads **Finalizing** while ToScale writes.
The labels go in first, then all the new lines and circles together; the page shows a lasso box
for a moment while they are placed. In the note, one Undo takes back all the new lines and circles;
after that, Undo takes back one label at a time, then the page's scale note if ToScale wrote it,
then the lines and circles Trim, Extend, Corner or Dim changed.

Trim never deletes a line that was already on the page before you opened ToScale: at **Done** it
shortens it to its longest piece and rewrites its label, and draws the other pieces as new lines.
So such a line can't be trimmed away whole. Lines moved, turned or flipped with **Select** are
changed the same way, one at a time (one to two seconds each), so changing a large drawing that's
already in the note makes **Done** slower.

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
**in**, **ft + in** or **mm**, for example `24in` to `2ft` or `609.6mm`. Circles' labels (`Ø…`)
convert too, and so do area labels (`12.27 m²` to `132.1 sq ft`). The lines don't change. In the
note, Undo reverses one label at a time.

Converting back in the same Draft session gives the labels you started with: `25.5mm` reads `1in`
in inches, and `25.5mm` again in mm, not `25.4mm`.

## The template

ToScale comes with two custom note templates. Each has an origin in the bottom-left corner and
two axes that measure to scale. Pick the one that suits your units:

- **`ToScaleAxes.png`**, for feet and inches. The **X axis** has a numbered tick every 25.4 mm on
  paper, with a minor tick every 5.08 mm. The **Y axis** has a numbered tick every 1 in on paper,
  with a minor tick every quarter inch. At 1:N each numbered tick is N inches (25.4 × N mm). At
  1:20, for example, a line from 0 to 3 on the Y axis is 60 in (5 ft).
- **`ToScaleAxesMetric.png`**, for metres. Both axes have a numbered tick every 20 mm on paper, a
  longer minor tick at 10 mm and short ones every 2 mm. At 1:N each numbered tick is 20 × N mm:
  1 m at 1:50, 2 m at 1:100, 10 cm at 1:5. At 1:50, for example, a line from 0 to 3 is 3 m.

To use one, copy it to `MyStyle` (see [Install](#install)) and pick it as the template when you
create a note or add a page.

## Known limitations

- Built and tested on the Nomad only. Lengths are calibrated to the Nomad's screen.
- While you draw, lengths are whole steps of the scale, or reach a point they snap to. For any
  other length, draw it and give it its size with **Dim**.
- Dim can't change dashed lines or doors that are already in the note (they stay where they are,
  even if a line they meet moves), nor labels that aren't ToScale's.
- ToScale draws straight lines and circles only (a door's swing is dotted), and the page must not
  be zoomed while you draw.
- Trim cuts lines, not circles or doors, nor dashed lines that were already on the page. Extend
  and Corner change lines only, not doors or dashed lines already on the page.
- Once **Done** has written a rounded corner, its arc is just short lines in the note: Corner can't
  change it again in a later session (Undo in the note, or the eraser, takes it out).
- **Select** can't delete anything that's already in the note (use the note's eraser), nor move,
  turn or flip dashed lines or doors that are (it can copy them, mirrored too). A circle's label already in the note stays
  where it is at **Done** even if something new is drawn through it.
- Labels show two decimal places, so after **Done** a converted label converts back from what it
  reads: `1in` in mm is `25.4mm`, even if the line was drawn 25.5 mm long. Within one Draft
  session, converting back is exact.
- Area finds shapes made of straight lines and circles. A wall drawn dashed doesn't close a shape.
  An area label already in the note is followed only if its shape still has the area it reads.
- A page's scale can't change once it has a drawing.
