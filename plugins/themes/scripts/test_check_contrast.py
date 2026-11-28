"""Mutation tests proving the gate fails closed. Modified for monorepo paths."""
import copy
import json
from pathlib import Path
import tempfile
import unittest

from check_contrast import (
    PAIRS,
    TERMINAL_PAIRS,
    THEMES,
    check_document,
    check_folder,
    luminance,
    ratio,
)

ROOT = Path(__file__).resolve().parent.parent


class ContrastTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dark_document = json.loads((ROOT / 'graphite/theme.json').read_text())
        cls.light_document = json.loads((ROOT / 'cadencr-mono-light/theme.json').read_text())

    def test_original_sources(self):
        for name in THEMES:
            with self.subTest(theme=name):
                self.assertEqual(len(check_folder(ROOT / name)), 40)

    def test_reference_colors(self):
        self.assertEqual(luminance('#000000'), 0)
        self.assertEqual(luminance('#ffffff'), 1)
        self.assertEqual(ratio('#000000', '#ffffff'), 21)

    def test_every_pair_rejects_invisible_text(self):
        for state, foreground, background, _minimum in PAIRS:
            document = copy.deepcopy(self.dark_document)
            document['cssVars'][foreground] = document['cssVars'][background]
            with self.subTest(state=state, foreground=foreground, background=background):
                with self.assertRaises(ValueError):
                    check_document(document)
        for state, foreground, background in TERMINAL_PAIRS:
            document = copy.deepcopy(self.dark_document)
            document['xterm'][foreground] = document['xterm'][background]
            with self.subTest(state=state):
                with self.assertRaises(ValueError):
                    check_document(document)

    def test_terminal_background_luminance_gates(self):
        # Dark-terminal gate rejects light xterm and CSS terminal backgrounds in either appearance.
        for appearance in ('dark', 'light'):
            for field in ('xterm', 'css'):
                document = copy.deepcopy(self.dark_document)
                document['appearance'] = appearance
                if field == 'xterm':
                    document['xterm']['background'] = '#ffffff'
                else:
                    document['cssVars']['--terminal-bg'] = '#ffffff'
                with self.subTest(mode='dark-required', appearance=appearance, field=field):
                    with self.assertRaises(ValueError):
                        check_document(document, require_dark_terminal=True)

        # Dark appearance always requires a dark terminal even when require_dark_terminal=False.
        dark_with_light_term = copy.deepcopy(self.dark_document)
        dark_with_light_term['xterm']['background'] = '#ffffff'
        with self.assertRaises(ValueError):
            check_document(dark_with_light_term, require_dark_terminal=False)

        # Light-terminal gate accepts bright light terminals and rejects dark/mid-tone ones.
        self.assertEqual(len(check_document(self.light_document, require_dark_terminal=False)), 40)
        for bad_bg in ('#101923', '#808080'):
            for field in ('xterm', 'css'):
                document = copy.deepcopy(self.light_document)
                if field == 'xterm':
                    document['xterm']['background'] = bad_bg
                else:
                    document['cssVars']['--terminal-bg'] = bad_bg
                with self.subTest(mode='light-terminal', field=field, bad_bg=bad_bg):
                    with self.assertRaises(ValueError):
                        check_document(document, require_dark_terminal=False)

    def test_source_constraints(self):
        for key, value in [
            ('chrome', None),
            ('chrome', 'rail'),
            ('chrome', []),
            ('chrome', {}),
            ('chrome', {'asset': 'texture.png'}),
            ('chrome', {'chassis': 'rail', 'texture': {'base': '#000000'}}),
            ('chrome', {'chassis': 'unknown'}),
            ('chrome', {'tabs': 'pill'}),
            ('chrome', {'chassis': 123}),
            ('script', 'evil'),
            ('number', float('inf')),
        ]:
            document = {**self.dark_document, key: value}
            with self.subTest(key=key, value=value):
                with self.assertRaises(ValueError):
                    check_document(document)
        valid_chrome = {**self.dark_document, 'chrome': {'chassis': 'rail', 'tabs': 'segmented'}}
        self.assertEqual(len(check_document(valid_chrome)), 40)
        for value in ('url(file:///private/image)', '#fff', 'rgba(0,0,0,.5)', float('nan')):
            document = copy.deepcopy(self.dark_document)
            document['cssVars']['--foreground'] = value
            with self.assertRaises(ValueError):
                check_document(document)

    def test_missing_token(self):
        document = copy.deepcopy(self.dark_document)
        del document['cssVars']['--foreground']
        with self.assertRaises(KeyError):
            check_document(document)

    def test_folder_rejects_assets_executable_symlink_duplicate_nonfinite_and_nondict(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            source = folder / 'theme.json'
            source.write_text(json.dumps(self.dark_document))
            source.chmod(0o644)
            self.assertEqual(len(check_folder(folder)), 40)
            asset = folder / 'texture.png'
            asset.write_bytes(b'image')
            with self.assertRaises(ValueError):
                check_folder(folder)
            asset.unlink()
            source.chmod(0o755)
            with self.assertRaises(ValueError):
                check_folder(folder)
            source.chmod(0o644)
            for content in ('{"label":"a","label":"b"}', '{"value":NaN}', '{"value":1e999}', '[]', '"str"'):
                source.write_text(content)
                with self.assertRaises(ValueError):
                    check_folder(folder)
            source.unlink()
            source.symlink_to(ROOT / 'graphite/theme.json')
            with self.assertRaises(ValueError):
                check_folder(folder)


if __name__ == '__main__':
    unittest.main()
