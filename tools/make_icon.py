"""Build MeowLify app icons from the user-provided Gemini icon."""

from PIL import Image
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "assets")
SRC = r"G:\Downloads\Gemini_Generated_Image_213a693e3f150627.ico"

os.makedirs(ASSETS, exist_ok=True)


def square_icon():
    im = Image.open(SRC).convert("RGBA")
    bbox = im.getbbox()
    if bbox:
        im = im.crop(bbox)
    im = im.resize((256, 256), Image.LANCZOS)
    return im


def build():
    sq = square_icon()
    sq.save(os.path.join(ASSETS, "icon.png"))
    sq.save(
        os.path.join(ASSETS, "icon.ico"),
        sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40),
               (48, 48), (64, 64), (96, 96), (128, 128), (256, 256)],
    )
    sq.save(
        os.path.join(ASSETS, ".fold11_icon.ico"),
        sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    sq.save(os.path.join(ASSETS, "logo.png"))
    print("icons written to", ASSETS, "size", sq.size)


if __name__ == "__main__":
    build()
