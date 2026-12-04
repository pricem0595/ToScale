# ToScale

A Supernote plugin for drawing to scale. Draft lines with each line's real-world length shown
live as you draw, snapping to corners, walls, straight angles and whole lengths. Then fix the lines
that should stay put and set exact lengths on the rest: lasso a line that meets a fixed line, type
its length, and ToScale stretches it away from the fixed line and writes the dimension beside it.

Made for the Supernote Nomad.

## Install

1. Download ToScale from **InkHub** and install it on your Supernote.
2. **Allow its permissions.** In Settings > Apps > Plugins, tap **ToScale**, tap **Permissions**
   and allow all of them.

> [!IMPORTANT]
> Don't skip step 2. ToScale can't read or change your lines without its permissions. If you
> skipped it, ToScale asks the first time you use one of its buttons. Choose **Always allow**;
> "Allow this time only" lasts only until ToScale closes.

For the measuring template (optional, see [The template](#the-template)), copy
[`assets/template/ToScaleAxes.png`](assets/template/ToScaleAxes.png) into the `MyStyle` folder on
your Supernote.

## Draft mode

Draw lines with their real-world length showing as you go, like a CAD line tool.

1. In a note, open the toolbar's **Plugins** menu and tap **Draft**. A bar appears along the
   bottom of the screen; the page stays visible.
2. Put the pen down where the line starts and drag. A dashed line follows the pen, with its
   length at the page's scale, for example `12ft 6in`.
3. Lift the pen. The line goes into the note.
4. Draw as many lines as you like, then tap **Done**.

While you drag, the line snaps:

- **to line ends**: a line starting or ending near the end of another line joins it exactly, so
  corners meet (a small ring shows it);
- **onto lines**: a line starting or ending near any part of another line starts or ends exactly on
  it, so a wall can start partway along another wall. A flat, upright or 45° line ends where it
  crosses the line, keeping its angle;
- **into line with a corner**: a flat, upright or 45° line stops where it lines up with another
  line's end (a dotted guide shows which), so a rectangle's last corner lands under its first;
- **to straight angles**: flat, upright and 45° when you're close to them; otherwise the label also
  shows the angle;
- **to whole lengths**: a step that suits the scale, shown in the bar (2 in at 1:150, 1 in at 1:48,
  20 mm at 1:50).

Lines are drawn in the pen you have selected. Each one is a separate step for Undo. Tap
**Labels on** in the bar to write each new line's length beside it; the choice is remembered. Only
the pen's tip draws: a finger or the pen's eraser end doesn't.

## Fixed lines and exact lengths

To give a line an exact length, ToScale needs to know which end stays put. That's the end on a
**fixed** line.

1. **Fix a line.** Lasso it, open the lasso toolbar's **⋯** menu and tap **Set fixed**. A small
   anchor (⚓) is written beside it.
2. **Set the length of a line that meets it.** Lasso a line whose end lies on the fixed line (at
   its end or anywhere along it), open **⋯** and tap **Set length**.
3. Type the length and tap **Set**.

The end on the fixed line stays where it is; the other end moves, keeping the line's direction.
A label such as `12ft 6in` is written beside the line, or its old label is rewritten. To leave
the line as it is, tap **✕** or anywhere outside the keypad.

The **⋯** menu offers only what fits the line you lassoed:

| The lassoed line | ToScale's buttons |
| --- | --- |
| meets no fixed line | **Set fixed** |
| has an end on a fixed line | **Set length** and **Set fixed** |
| is fixed | **Unfix** |

So you can work round a room: fix one wall, set the length of the next, fix that one, and so on.

The anchor is what makes a line fixed. **Unfix** removes it, and so does deleting it by hand. If
you move a fixed line, lasso its anchor with it. A line with both ends on fixed lines can't be set
(neither end could move): unfix one of them first.

### Typing a length

- **Feet and inches:** type the feet, tap **ft**, then type the inches. `10` **ft** `6.5` gives
  10 ft 6.5 in. A number without **ft** is inches: `126` is 126 in.
- **Millimetres:** just type the number. There is no **ft** key in mm.
- Decimals are fine; fractions aren't. **⌫** deletes the last digit, and right after **ft** it
  takes the **ft** back off.

### Labels

The label keeps the kind of unit you typed, tidied up:

| You type | Label |
| --- | --- |
| `24` | `24in` (inches stay inches, never `2ft`) |
| `1` **ft** `34` | `3ft 10in` (feet and inches are normalised) |
| `34` in mm | `34mm` |

Values are rounded to two decimal places.

ToScale puts the label beside the middle of the line: to the left of an upright line, above a
flat one. If something is already there it tries the other side, then further along the line,
then a little further out, so labels stay clear of other lines, pen strokes, labels and anchors.

You can drag a label somewhere else by hand. As long as it stays close to its line, ToScale still
knows which line it belongs to.

## Page scale

Every page has its own scale: a preset from 1:5 to 1:100, or any custom 1:N. Pick it in the
settings before you draw (see [Scale for this page](#scale-for-this-page)); new pages start at the
scale you picked last. The first time ToScale draws or sets a line on a page, it writes the page's
scale in the bottom bar, for example `SCALE 1:50`, and everything on that page is measured at that
scale from then on.

## Settings

Open a note's toolbar **Plugins** menu and tap **ToScale**. If ToScale doesn't have its
permissions yet, it asks for them first.

### Active

**On** (the default): ToScale watches the pen, so that after each lasso the **⋯** menu offers
only the buttons that fit the line.

**Off**: all of ToScale is off. **Draft** leaves the Plugins menu, the **⋯** menu has no ToScale
buttons, and nothing of ToScale's runs while you write. Use it for sessions where you don't need
ToScale. Only these settings still open, so you can turn it back on. ToScale stays off, even after
a restart, until you do.

### Scale for this page

The presets are 1:5, 1:12, 1:24, 1:30, 1:48, 1:50, 1:70, 1:96 and 1:100. For any other scale, tap
**Custom**, type N for 1:N on the keypad and tap **Set**. If the page is at a scale that isn't a
preset, the Custom button shows it.

The scale you pick is also the one new pages start at (1:50 until you pick another).

Until ToScale has drawn or set a line on a page, you can change its scale at any time, even with
handwriting on it. After that, the scale can be changed only while nothing is drawn on the page:
once it has a drawing, its scale stays, so every label stays true. For another scale, start a new
page.

### Units

**ft + in** or **mm**: what Draft measures in and what you type on the keypad. Labels you've
already written keep their units.

### Convert labels to

Rewrites every ToScale label on the page as **in**, **ft + in** or **mm**, for example `24in` to
`2ft` or `609.6mm`. The lines don't change. Undo reverses one label at a time.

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
- Only straight lines can be set or fixed; shapes, curves and pen strokes can't.
- Draft mode draws straight lines only, and the page must not be zoomed while you draft.
- Setting a line's length moves only that line: a line that met its moving end no longer does.
- A page's scale can't change once ToScale has drawn on it.
