"""Render the app's own simple train mark into platform icon sizes."""
from pathlib import Path
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parent.parent / 'web'
for filename, size, masked in [
    ('icon-192.png', 192, False),
    ('icon-512.png', 512, False),
    ('icon-maskable-512.png', 512, True),
    ('apple-touch-icon.png', 180, False),
]:
    scale = size * 4 / 48
    image = Image.new('RGB', (size * 4, size * 4), '#173e36')
    draw = ImageDraw.Draw(image)
    factor = 0.82 if masked else 1.0
    def point(x, y):
        return ((24 + (x - 24) * factor) * scale, (24 + (y - 24) * factor) * scale)
    width = round(2 * scale * factor)
    draw.rounded_rectangle((*point(12, 8), *point(36, 35)), radius=7 * scale * factor, outline='white', width=width)
    for a, b in [((12, 21), (36, 21)), ((20, 14), (28, 14)), ((17, 41), (21, 35)), ((31, 41), (27, 35))]:
        draw.line([point(*a), point(*b)], fill='white', width=width)
    for x in (19, 29):
        draw.ellipse((*point(x - 1.5, 26.5), *point(x + 1.5, 29.5)), outline='white', width=width)
    image.resize((size, size), Image.Resampling.LANCZOS).save(root / filename, optimize=True)
print('Rendered four app icons.')
