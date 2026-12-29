# Editing an existing .pptx

Both commands read `<in>`, change it in memory and write `<out>`; every other part of
the file keeps its content. `<in>` and `<out>` can be the same file. Always read the
result back before delivering it.

## Replace text

```bash
pptx replace in.pptx out.pptx "Old Title" "New Title"
pptx read out.pptx
```

- It replaces every occurrence on every slide and prints how many it replaced.
- It matches the text as you see it: `R&D` finds what the file stores as `R&amp;D`.
- PowerPoint splits a sentence into runs where the formatting changes. Text that spans
  two runs is not found. `pptx read` prints ` | ` between runs, so use a phrase that
  has none in it.
- When nothing matches, it writes no file and exits 1.
- Notes, comments, charts and slide masters are not searched.

## Add a text slide

```bash
pptx add-slide in.pptx out.pptx "Slide Title" "Body text"
pptx read out.pptx   # one slide more, with the new title
```

The slide goes at the end and uses the deck's first layout. Its title and body take
their place and style from that layout when it has a title and a body placeholder.
When it has none, as in the decks that `pptx run` makes, they get a fixed position.

For anything richer than a title and a body, build a new deck with `pptx run`.
