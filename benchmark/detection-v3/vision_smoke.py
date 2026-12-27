"""Exercise the Poppler-to-PDF coordinate boundary without corpus inputs."""

import argparse
import io
from pathlib import Path
import tempfile
import unittest

from PIL import Image

from vision import BUILD, SIZE, page_geometry, poppler


def write_pdf(path, rotations):
    content = b"1 0 0 rg 47 87 50 64 re f\n"
    pages = [f"{number} 0 R" for number in range(4, 4 + len(rotations))]
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Count {len(pages)} /Kids [{' '.join(pages)}] >>".encode(),
        f"<< /Length {len(content)} >>\nstream\n".encode() + content + b"endstream",
    ]
    objects.extend(
        ("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 320] /CropBox [20 40 220 300] "
         f"/Rotate {rotation} /Contents 3 0 R >>").encode()
        for rotation in rotations
    )
    data = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, obj in enumerate(objects, 1):
        offsets.append(len(data))
        data.extend(f"{number} 0 obj\n".encode() + obj + b"\nendobj\n")
    xref = len(data)
    data.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    for offset in offsets:
        data.extend(f"{offset:010} 00000 n \n".encode())
    data.extend(f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    path.write_bytes(data)


class GeometrySmoke(unittest.TestCase):
    def test_pdf_pixels_round_trip_to_absolute_unrotated_box(self):
        BUILD.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=BUILD) as directory:
            path = Path(directory) / "crop-rotate.pdf"
            write_pdf(path, (0, 90, 180, 270))
            geometries = page_geometry(path)
            self.assertEqual(len(geometries), 4)
            for page, geometry in geometries.items():
                with self.subTest(page=page):
                    raster = poppler("pdftoppm", "-f", str(page), "-l", str(page), "-singlefile",
                                     "-cropbox", "-scale-to", str(SIZE), str(path))
                    with Image.open(io.BytesIO(raster)) as original:
                        image = original.resize((SIZE, SIZE), Image.Resampling.BICUBIC)
                        green = image.getchannel("G")
                        left, top, right, bottom = green.point(lambda shade: 255 if shade <= 100 else 0).getbbox()
                    self.assertGreater(right - left, 50)
                    self.assertGreater(bottom - top, 50)
                    actual = geometry.from_pixels((left, top, right, bottom))
                    for found, expected in zip(actual, (47, 87, 97, 151)):
                        self.assertAlmostEqual(found, expected, delta=0.8)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write-one-page", type=Path, help="export the synthetic 90-degree PDF for a full-stack smoke")
    args = parser.parse_args()
    if args.write_one_page:
        write_pdf(args.write_one_page, (90,))
    unittest.main(argv=[__file__])
