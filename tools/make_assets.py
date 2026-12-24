"""Builds the app/tray icons and the fake camera scenes (run once; the results are committed).

    python tools/make_assets.py icons
    python tools/make_assets.py scenes <folder with the CC0 source photos>
"""
import os
import sys

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BLUE = (0, 111, 255, 255)
WHITE = (255, 255, 255, 255)


def glyph(d, s, fill, lens):
    """A camera over a doorbell button: body, lens, foot. s = icon size."""
    d.rounded_rectangle([s * .20, s * .26, s * .80, s * .62], radius=s * .18, fill=fill)
    d.ellipse([s * .37, s * .31, s * .63, s * .57], fill=lens)
    d.ellipse([s * .44, s * .38, s * .56, s * .50], fill=fill)
    d.rounded_rectangle([s * .46, s * .60, s * .54, s * .72], radius=s * .02, fill=fill)
    d.rounded_rectangle([s * .32, s * .70, s * .68, s * .77], radius=s * .035, fill=fill)


def icons():
    out = os.path.join(ROOT, "src", "assets")
    os.makedirs(out, exist_ok=True)
    big = 1024
    im = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([40, 40, big - 40, big - 40], radius=230, fill=BLUE)
    glyph(d, big, WHITE, BLUE)
    app = im.resize((256, 256), Image.LANCZOS)
    app.save(os.path.join(out, "icon.png"))
    im.save(os.path.join(out, "icon.ico"), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)])
    # tray: same badge; grey = not connected, small red dot = muted
    for name, bg, dot in (("tray", BLUE, None), ("tray-off", (110, 114, 122, 255), None), ("tray-mute", BLUE, (240, 56, 59, 255))):
        t = Image.new("RGBA", (big, big), (0, 0, 0, 0))
        d = ImageDraw.Draw(t)
        d.rounded_rectangle([0, 0, big, big], radius=230, fill=bg)
        glyph(d, big, WHITE, bg)
        if dot:
            d.ellipse([600, 600, 1024, 1024], fill=(0, 0, 0, 0))
            d.ellipse([650, 650, 1010, 1010], fill=dot)
        t.resize((16, 16), Image.LANCZOS).save(os.path.join(out, name + ".png"))
        t.resize((32, 32), Image.LANCZOS).save(os.path.join(out, name + "@2x.png"))


# id: (source, crop box as fractions of the photo, brightness, saturation)
SCENES = {
    "front_door": ("src-no42.jpg", (.60, .02, 1.0, .98), .92, .75),
    "hallway": ("src-dulles2.jpg", (.17, .17, .80, .97), .88, .6),
    "stairs": ("src-stairB.jpg", (.08, .02, .92, .98), 1.05, .5),
    "garden": ("src-bell.jpg", (.06, .06, .98, 1.0), .9, .7),
    "backyard": ("src-gardC.jpg", (.10, .0, .90, 1.0), .9, .7),
}


def scenes(src):
    out = os.path.join(ROOT, "tests", "fixtures")
    os.makedirs(out, exist_ok=True)
    for cam, (name, box, br, sat) in SCENES.items():
        im = Image.open(os.path.join(src, name)).convert("RGB")
        w, h = im.size
        x0, y0, x1, y1 = box[0] * w, box[1] * h, box[2] * w, box[3] * h
        cw, ch = x1 - x0, y1 - y0
        if cw / ch > 4 / 3:                                   # keep a true 4:3 cut, like the PAL cameras
            d = (cw - ch * 4 / 3) / 2
            x0, x1 = x0 + d, x1 - d
        else:
            d = (ch - cw * 3 / 4) / 2
            y0, y1 = y0 + d, y1 - d
        im = im.crop((int(x0), int(y0), int(x1), int(y1))).resize((768, 576), Image.LANCZOS)
        im = ImageEnhance.Color(im).enhance(sat)
        im = ImageEnhance.Brightness(im).enhance(br)
        im = ImageEnhance.Contrast(im).enhance(1.08)
        vig = Image.new("L", (768, 576), 0)                   # lens vignette
        ImageDraw.Draw(vig).ellipse([-150, -130, 918, 706], fill=255)
        vig = vig.filter(ImageFilter.GaussianBlur(110))
        im = Image.composite(im, ImageEnhance.Brightness(im).enhance(.42), vig)
        im.save(os.path.join(out, cam + ".jpg"), quality=88)
    # a soft passing shadow: the thing that moves in the fake picture
    sh = Image.new("RGBA", (300, 576), (0, 0, 0, 0))
    ImageDraw.Draw(sh).ellipse([90, 40, 210, 620], fill=(0, 0, 0, 120))
    sh.filter(ImageFilter.GaussianBlur(28)).save(os.path.join(out, "shadow.png"))


if __name__ == "__main__":
    if sys.argv[1:2] == ["icons"]:
        icons()
    elif sys.argv[1:2] == ["scenes"]:
        scenes(sys.argv[2])
    else:
        sys.exit(__doc__)
