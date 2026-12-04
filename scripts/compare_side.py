from PIL import Image, ImageDraw, ImageFont

shots = [("200", "shots/15-side-200.png"), ("224", "shots/14-overview-224.png"), ("248", "shots/15-side-248.png")]
CROP_W, H = 470, 900
GAP, LABEL_H = 16, 40
W = CROP_W * 3 + GAP * 2
canvas = Image.new("RGB", (W, H + LABEL_H), (230, 228, 222))
draw = ImageDraw.Draw(canvas)
try:
    font = ImageFont.truetype("C:/Windows/Fonts/segoeui.ttf", 20)
except OSError:
    font = ImageFont.load_default()

for i, (label, path) in enumerate(shots):
    img = Image.open(path).convert("RGB")
    img = img.crop((0, 0, CROP_W, min(H, img.height)))
    x = i * (CROP_W + GAP)
    canvas.paste(img, (x, LABEL_H))
    draw.text((x + 6, 8), f"侧栏 {label}px", fill=(60, 62, 58), font=font)

canvas.save("shots/17-side-compare.png")
print("ok", canvas.size)
