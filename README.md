# ToScale

A Supernote plugin for drawing to scale. Draw a straight line, type the real-world length it
stands for, and ToScale resizes the line to that length at the page's scale and writes the
dimension beside it. Or draft lines in [Draft mode](#draft-mode), with each line's length shown
live as you draw. Change a page's scale later and the whole drawing resizes with it.

Made for the Supernote Nomad.

## Install

1. Download ToScale from **InkHub** and install it on your Supernote.
2. **Allow its permissions.** In Settings > Apps > Plugins, tap **ToScale**, tap **Permissions**
   and allow all of them.

> [!IMPORTANT]
> Don't skip step 2. Until ToScale has its permissions, drawing a line does nothing. If you
> skipped it, open ToScale's settings in a note (see [Settings](#settings)): ToScale asks for
> them there. Choose **Always allow**; "Allow this time only" lasts only until ToScale closes.

For the measuring template (optional, see [The template](#the-template)), copy
[`assets/template/ToScaleAxes.png`](assets/template/ToScaleAxes.png) into the `MyStyle` folder on
your Supernote.

## Your first line

1. Open a note and draw a straight line, holding the pen at the end so it snaps straight.
2. A keypad appears next to the line. The small line under the display shows how long the line
   is now at the page's scale, for example `now 4 ft 2 in · 1:50`.
3. Type the length the line should be and tap **Set**.

The line keeps its start point and direction and is stretched or shortened to the new length.
A label such as `12ft 6in` is written beside it.

To leave the line as you drew it, tap **✕** or anywhere outside the keypad.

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
then a little further out, so labels stay clear of other lines, pen strokes and labels.

You can drag a label somewhere else by hand. As long as it stays close to its line, ToScale still
knows which line it belongs to.

## Resize a line that's already drawn

1. Lasso the line, just that one line.
2. In the lasso toolbar, open the **⋯** menu and tap **Set length**.
3. Type the new length and tap **Set**.

The line is resized and its label is rewritten. This also works with the automatic keypad turned
off, and on lines you drew without ToScale.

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
- **into line with a corner**: a flat, upright or 45° line stops where it lines up with another
  line's end (a dotted guide shows which), so a rectangle's last corner lands under its first;
- **to straight angles**: flat, upright and 45° when you're close to them; otherwise the label also
  shows the angle;
- **to whole lengths**: a step that suits the scale, shown in the bar (2 in at 1:150, 1 in at 1:48,
  20 mm at 1:50).

Lines are drawn in the pen you have selected. Each one is a separate step for Undo. Tap
**Labels on** in the bar to write each new line's length beside it, the same label Set writes; the
choice is remembered. Only the pen's tip draws: a finger or the pen's eraser end doesn't.

## Page scale

Every page has its own scale: a preset from 1:5 to 1:100, or any custom 1:N. The first time you
set a line on a page, ToScale writes the page's scale in the bottom bar, for example `SCALE 1:50`,
using your default scale. Everything on that page is measured at that scale from then on.

## Settings

Open a note's toolbar **Plugins** menu and tap **ToScale**. If ToScale doesn't have its
permissions yet, it asks for them first.

### Scale for this page

The presets are 1:5, 1:12, 1:24, 1:30, 1:48, 1:50, 1:70, 1:96 and 1:100. For any other scale, tap
**Custom**, type N for 1:N on the keypad and tap **Set**. If the page is already at a scale that
isn't a preset, the Custom button shows it.

Tap a scale to change the page to it. The whole drawing (everything above the bottom bar) is
resized to match:

- Going from 1:48 to 1:24 doubles the drawing; going from 1:50 to 1:100 halves it.
- Lines and shapes keep their real-world lengths, so every label stays true.
- Text keeps its size. Labels go back beside their lines, clear of the ink.
- The drawing resizes about the template's corner (bottom left), so positions keep their
  readings on the template's axes.

A preset is greyed out when the page can't take it, and the caption says why. A custom scale is
checked the same way when you tap Set, and the keypad card says why if the page can't take it:

- the drawing would run off the page or under the toolbar,
- a line would become too short to draw,
- a label would have nowhere clear to go, or
- ink covers a piece of text completely, so it can't be lifted off while the drawing resizes.
  Move one of them apart and reopen the settings.

Undo reverses a change of scale one step at a time (see [Known limitations](#known-limitations)).

### Default scale, for new pages

The scale a page gets when you set its first line. It starts at 1:50; **Custom** sets any other
1:N.

### Units

**ft + in** or **mm**: what you type on the keypad. Labels you've already written keep their
units.

### Prompt after a snapped line

**On** shows the keypad every time you snap a straight line. **Off** leaves your lines alone; use
the lasso's **Set length** when you want one.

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
- ToScale asks for its permissions when you open its settings, not when you draw a line. Allow
  them after installing (see [Install](#install)).
- Only snapped straight lines can be set; shapes, curves and pen strokes can't.
- Draft mode draws straight lines only, and the page must not be zoomed while you draft.
- Changing a page's scale takes several seconds, and undoing it takes several taps of Undo: two
  for each text box on the page (lifted off, put back), one for the resize and one for the scale
  note.
- Line weights grow and shrink with the drawing.
