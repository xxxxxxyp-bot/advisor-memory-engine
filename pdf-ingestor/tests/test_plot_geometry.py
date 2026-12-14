"""Native PDF plot measurements, using in-memory fixtures and no private PDF."""

from __future__ import annotations

import importlib.util
import json
import unittest
from pathlib import Path

import pymupdf as fitz

MODULE = Path(__file__).resolve().parents[2] / 'engine/src/plot_geometry.py'
spec = importlib.util.spec_from_file_location('plot_geometry', MODULE)
plot_geometry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plot_geometry)


def _panel(page, offset=0, *, draw_box=True):
    if draw_box:
        page.draw_rect((offset+65, 50, offset+276, 190))
    else:
        page.draw_line((offset+65, 50), (offset+65, 190))
        page.draw_line((offset+65, 190), (offset+276, 190))
    for x, exp in [(65, -2), (150, -1), (235, 0)]:
        page.draw_line((offset+x, 190), (offset+x, 187))
        page.insert_text((offset+x-8, 212), '10', fontsize=10)
        page.insert_text((offset+x+3, 208), str(exp), fontsize=7)
    for y, value in [(190, 0), (132, 20), (74, 40)]:
        page.draw_line((offset+65, y), (offset+68, y))
        page.insert_text((offset+44, y+3), str(value), fontsize=10)
    for x, y in [(65, 190), (100, 128), (210, 145), (276, 74)]:
        page.draw_circle((offset+x, y), 3, color=(0, 0, 1))
    for x, y in [(65, 190), (100, 178), (210, 126), (276, 93)]:
        page.draw_rect((offset+x-2, y-2, offset+x+2, y+2), color=(1, .3, .1))


class TestPlotGeometry(unittest.TestCase):
    def setUp(self):
        self.pdf = fitz.open()
        self.addCleanup(self.pdf.close)
        self.page = self.pdf.new_page(width=650, height=250)

    def test_log_labels_distinguished_from_plain_digits_and_frame_limits(self):
        _panel(self.page)
        result = plot_geometry.measure(self.page, fitz.Rect(32, 21, 316, 226))
        self.assertEqual(result['frame'], [65, 50, 276, 190])
        ticks = result['ticks']
        self.assertEqual([t['label'] for t in ticks['x']], ['10^-2', '10^-1', '10^0'])
        self.assertEqual([t['value'] for t in ticks['x']], [.01, .1, 1])
        self.assertEqual([t['position'] for t in ticks['x']], [65, 150, 235])
        self.assertEqual([t['position'] for t in ticks['y']], [74, 132, 190])
        self.assertEqual([t['value'] for t in ticks['y']], [40, 20, 0])
        json.dumps(result, allow_nan=False)

    def test_outline_markers_on_plot_edges_and_separate_axis_strokes(self):
        _panel(self.page, offset=300, draw_box=False)
        data = plot_geometry.measure(self.page, fitz.Rect(320, 20, 600, 235))
        circles, squares = data['series']
        self.assertEqual(circles['shape'], 'circle')
        self.assertEqual(circles['color'], '#0000ff')
        self.assertEqual(circles['points'], [[365, 190], [400, 128], [510, 145], [576, 74]])
        self.assertEqual(squares['shape'], 'square')
        self.assertEqual(squares['points'], [[365, 190], [400, 178], [510, 126], [576, 93]])

    def test_hidden_paths_of_nested_form_are_not_observations(self):
        _panel(self.page)
        expected = plot_geometry.measure(self.page, self.page.rect)
        self.assertEqual(len(expected['series']), 2)
        with fitz.open() as source:
            other = source.new_page(width=650, height=250)
            for x in (76, 122, 180, 255):
                other.draw_circle((x, 117), 2, color=None, fill=(1, 0, 0))
            # The embedded sheet contains red markers in the chart area,
            # but only a corner outside the chart is actually painted.
            corner = fitz.Rect(15, 15, 45, 45)
            self.page.show_pdf_page(corner, source, 0, clip=corner)
        self.assertEqual(plot_geometry.measure(self.page, self.page.rect), expected)

    def test_filled_dots_counted_and_single_legend_symbol_ignored(self):
        _panel(self.page)
        for x in (76, 122, 180, 255):
            self.page.draw_circle((x, 117), 2, color=None, fill=(1, 0, 0))
            self.page.draw_circle((x, 137), 2, color=None, fill=(1, 0, 0), fill_opacity=0)
        self.page.draw_circle((92, 68), 2, color=None, fill=(0, 1, 0))
        result = plot_geometry.measure(self.page, self.page.rect)
        self.assertEqual(len(result['series']), 3)
        self.assertEqual(result['series'][2]['points'], [[76, 117], [122, 117], [180, 117], [255, 117]])

    def test_two_panels_require_separate_clips(self):
        _panel(self.page)
        _panel(self.page, offset=300)
        self.assertEqual(plot_geometry.measure(self.page, self.page.rect), {})
        for x in (0, 300):
            result = plot_geometry.measure(self.page, fitz.Rect(x, 0, x+300, 240))
            self.assertEqual(result['frame'][0], x+65)

    def test_unsupported_or_partial_panels_are_not_extrapolated(self):
        self.assertEqual(plot_geometry.measure(self.page, self.page.rect), {})
        _panel(self.page)
        self.assertEqual(plot_geometry.measure(self.page, fitz.Rect(100, 80, 279, 225)), {})
