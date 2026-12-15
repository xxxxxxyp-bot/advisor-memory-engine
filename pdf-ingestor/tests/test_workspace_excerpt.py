"""Retain a PDF line ending in a genuine hyphen, including the full quote."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import pymupdf as fitz


class ExcerptTest(unittest.TestCase):
    def test_highlight_wrap(self):
        tool = Path(__file__).resolve().parents[2] / 'engine/src/workspace_pdf.py'
        with tempfile.TemporaryDirectory() as folder:
            src, spec, out = (Path(folder) / name for name in ['raw.pdf', 'notes.json', 'marked.pdf'])
            excerpt = 'The controller uses a cali-'
            with fitz.open() as d:
                d.new_page().insert_text((50, 70), excerpt + '\nbrated measurement.')
                d.save(src)
            spec.write_text(json.dumps({'annotations': [
                {'source': 'manual', 'status': 'saved', 'page': 1, 'excerpt': excerpt, 'text': 'Describe calibration.'}]}))
            subprocess.run([sys.executable, str(tool), '--export', src, spec, out], check=True)
            with fitz.open(out) as d:
                page = d[0]
                self.assertCountEqual([a.type[1] for a in page.annots()], ['Highlight', 'Text'])
                self.assertIn(excerpt, page.get_text())

    def test_export_requires_all_comments_to_be_approved(self):
        tool = Path(__file__).resolve().parents[2] / 'engine/src/workspace_pdf.py'
        with tempfile.TemporaryDirectory() as folder:
            src, spec, out = (Path(folder) / name for name in ['raw.pdf', 'notes.json', 'marked.pdf'])
            with fitz.open() as d:
                d.new_page().insert_text((50, 70), 'Synthetic manuscript.')
                d.save(src)
            original = src.read_bytes()
            approved = {'source': 'ai', 'status': 'accepted', 'page': 1, 'text': 'Explain the method.'}
            for fields in [{'source': 'ai', 'status': 'pending'}, {'source': 'ai'},
                           {'source': 'ai', 'status': 'rejected'}, {'status': 'accepted'},
                           {'source': 'manual', 'status': 'pending'}, {'source': 'ai', 'status': 'saved'}]:
                with self.subTest(fields=fields):
                    invalid = dict(fields, page=1, text='Unapproved suggestion.')
                    spec.write_text(json.dumps({'annotations': [approved, invalid]}))
                    result = subprocess.run([sys.executable, str(tool), '--export', src, spec, out],
                                            capture_output=True, text=True)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('Only mentor-approved comments', result.stderr)
                    self.assertFalse(out.exists())
                    self.assertEqual(src.read_bytes(), original)
            spec.write_text(json.dumps({'annotations': [approved]}))
            result = subprocess.run([sys.executable, str(tool), '--export', src, spec, src],
                                    capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('Refusing to overwrite', result.stderr)
            self.assertEqual(src.read_bytes(), original)
            os.link(src, out)
            result = subprocess.run([sys.executable, str(tool), '--export', src, spec, out],
                                    capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('Refusing to overwrite', result.stderr)
            self.assertEqual(src.read_bytes(), original)
