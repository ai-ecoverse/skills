# Adding images to slides

Two approaches: **positioned image** or **full-bleed background**. Use `picShape()`
for most images, and `imageSlideXml()` for a dramatic full-slide visual.

Only PNG and JPEG are supported. Convert SVG, WebP, GIF and other formats first.

## Getting the bytes

From a URL:

```javascript
const photo = await fetchImage('https://example.com/photo.jpg');   // {bytes, ext} or null
```

`fetchImage` returns `null` on a network error, a non-2xx status, or bytes that are
not PNG (`89 50 4E 47`) or JPEG (`FF D8 FF`), such as an HTML error page.

From a file:

```javascript
const bytes = fs.readFileSync('photo.png');
const photo = {bytes, ext: imageType(bytes)};
```

## Positioned images (recommended)

Use `picShape(x, y, w, h, rId)` in a `slideWithImagesXml` slide. The image is
stretched to the width and height you give, so keep its aspect ratio. `rId` is `rId2`
for `mediaIndex: 1`, `rId3` for `mediaIndex: 2`, and so on.

```bash
pptx run - <<'EOF'
const photo = await fetchImage('https://example.com/photo.jpg');
const slides = [];

slides.push(slideXml(T.dark, [
  textBox(1, 2, 11, 1, para(textRun('My Deck', {size: 4000, color: 'FFFFFF', bold: true}), {align: 'center'})),
].join('')));

slides.push(slideWithImagesXml(T.light.bg, [
  textBox(0.6, 0.5, 12, 0.6, para(textRun('Photo Gallery', {size: 2400, color: T.light.text, bold: true}))),
  photo ? picShape(4, 1.5, 5, 4, 'rId2') : rectShape(4, 1.5, 5, 4, T.light.cardBorder),
  textBox(0.6, 6, 12, 0.5, para(textRun('Caption text', {size: 1200, color: T.light.textMuted}), {align: 'center'})),
].join('')));

const images = photo ? [{slideIndex: 2, mediaIndex: 1, ...photo}] : [];
await writePptx(assemblePptxWithImages(slides, images, {title: 'Photo Deck'}), 'photo-deck.pptx');
EOF
```

## Full-bleed background image

`imageSlideXml(caption, rId)` stretches the image over the whole slide. `rId` follows the
same rule as for `picShape` and defaults to `rId2`, the image with `mediaIndex: 1`. For a
second full-bleed slide pass `'rId3'` and give its image `mediaIndex: 2`.

```bash
pptx run - <<'EOF'
const bytes = fs.readFileSync('photo.jpg');
const slides = [
  slideXml(T.dark, textBox(1, 3, 11, 1, para(textRun('Title', {size: 4000, color: 'FFFFFF', bold: true}), {align: 'center'}))),
  imageSlideXml('Optional caption overlay'),
];
const images = [{slideIndex: 2, mediaIndex: 1, bytes, ext: imageType(bytes)}];
await writePptx(assemblePptxWithImages(slides, images, {title: 'Deck'}), 'deck.pptx');
EOF
```

## Verify the output

Run `pptx read` on the deck and check that the slide count matches what you generated.
