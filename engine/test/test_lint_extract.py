"""Run with the PDF ingestor's Python. Fixtures are generated in memory."""
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from lint_extract import estimate_ocr, extract_page, fitz


def bitmap():
    image = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 120, 60), False)
    image.clear_with(180)
    return image


class ExtractTest(unittest.TestCase):
    def setUp(self):
        doc = fitz.open()
        self.addCleanup(doc.close)
        self.page = doc.new_page(width=320, height=420)

    def regions(self, kind):
        result = extract_page(self.page, None)
        self.assertNotIn('Confidential', json.dumps(result))
        return [r for r in result['regions'] if r['kind'] == kind]

    def test_figure_columns_scripts_and_cross_references(self):
        p = self.page
        p.draw_rect((10, 30, 140, 150))
        p.draw_rect((165, 30, 305, 150))
        p.insert_text((20, 60), 'Confidential', fontsize=7)
        p.insert_text((20, 80), 'Temperature', fontsize=10)
        p.insert_text((20, 100), 'x = 20', fontsize=4)
        p.insert_text((20, 120), 'Invisible', fontsize=3, render_mode=3)
        p.insert_text((175, 80), 'Unrelated', fontsize=6)
        p.insert_text((10, 168), 'Fig. 2.1: Left panel', fontsize=9)
        p.insert_text((165, 168), 'Fig. 2.1: Right panel', fontsize=9)
        p.insert_text((10, 185), 'Fig. 2.1(a) shows this.', fontsize=10)
        left, right = self.regions('figure')
        self.assertEqual((left['id'], right['id']), ('2.1', '2.1~2'))
        self.assertEqual(left['method'], 'vector')
        self.assertEqual([s['font_pt'] for s in left['labels']], [7, 10])
        self.assertEqual((left['min_font_pt'], right['min_font_pt']), (7, 6))

    def test_distinct_crops_and_true_duplicate(self):
        with fitz.open() as source:
            src = source.new_page(width=120, height=60)
            src.insert_image(src.rect, pixmap=bitmap())
            for i, x in enumerate((0, 60, 0)):
                self.page.show_pdf_page(fitz.Rect(10+i*75, 10, 70+i*75, 70), source, 0,
                                        clip=fitz.Rect(x, 0, x+60, 60))
            a, b, c = self.regions('image')
            self.assertEqual(a['pixel_width'], 60)
            self.assertEqual(a['hash'], c['hash'])
            self.assertNotEqual(a['hash'], b['hash'])

    def test_rotation_overflow_and_missing_ocr(self):
        p = self.page
        p.insert_image(fitz.Rect(10, 10, 70, 130), pixmap=bitmap(), rotate=90)
        p.insert_text((10, 150), 'Figure 7: Confidential')
        p.insert_image(fitz.Rect(275, 200, 395, 260), pixmap=bitmap())
        p.insert_text((300, 290), 'Confidential')
        p.set_rotation(90)
        a, b = self.regions('image')
        self.assertEqual((a['pixel_width'], a['pixel_height']), (60, 120))
        self.assertEqual(b['box'][2], 395)
        self.assertGreater(self.regions('text')[-1]['box'][2], 320)
        figure, = self.regions('figure')
        self.assertEqual(figure['method'], 'unknown')
        self.assertNotIn('min_font_pt', figure)
        self.assertEqual(figure['labels'], [])

    def test_ocr_rejects_isolated_noise_and_projects_to_page(self):
        def measure(heights):
            tsv = '\n'.join(f'5\t1\t1\t1\t1\t{i}\t{i*45}\t10\t{h*2}\t{h}\t95\t123'
                            for i, h in enumerate(heights))
            return estimate_ocr(tsv, SimpleNamespace(x=30, y=40), 5,
                                fitz.Rect(0, 0, 320, 420), fitz.Matrix(1, 1))

        self.assertIsNone(measure([8, 14]))
        size, rect, count, labels = measure([8, 14, 14, 14, 21, 21, 21])
        self.assertAlmostEqual(size, 4)
        self.assertEqual((count, len(labels)), (3, 6))
        self.assertEqual((rect.x0, rect.y0), (15, 10))


if __name__ == '__main__':
    unittest.main()
