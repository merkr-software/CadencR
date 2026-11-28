"""Source facts and package identity checks; no network, authority, or legal attestation."""
import hashlib
import json
from pathlib import Path
import unittest

from check_contrast import REQUIRED_KEYS, THEMES

ROOT = Path(__file__).resolve().parent.parent
CHROME_KEYS = REQUIRED_KEYS | {'chrome'}


class SourceReadinessTests(unittest.TestCase):
    def test_source_facts_and_package_identities(self):
        facts = json.loads((ROOT / 'readiness.json').read_text())
        self.assertEqual(facts['schema_version'], 1)
        self.assertEqual(facts['archive_contract'], ['theme.json'])
        license_facts = facts['source_license']
        self.assertEqual(license_facts['declared_spdx'], 'Apache-2.0')
        self.assertEqual(license_facts['sha256'], hashlib.sha256((ROOT / 'LICENSE').read_bytes()).hexdigest())
        readme = (ROOT / 'README.md').read_text()
        on_disk = sorted(path.parent.name for path in ROOT.glob('*/theme.json'))
        self.assertEqual(sorted(THEMES), on_disk)
        self.assertEqual([theme['id'] for theme in facts['themes']], list(THEMES))
        for theme in facts['themes']:
            with self.subTest(theme=theme['id']):
                source = ROOT / theme['source']
                self.assertEqual(source, ROOT / theme['id'] / 'theme.json')
                raw = source.read_bytes()
                self.assertEqual(theme['sha256'], hashlib.sha256(raw).hexdigest())
                self.assertRegex(theme['archive_sha256'], r'^[a-f0-9]{64}$')
                self.assertIn(theme['archive_sha256'], readme)
                document = json.loads(raw)
                has_chrome = theme['id'].startswith('cadencr-')
                self.assertEqual(set(document), CHROME_KEYS if has_chrome else REQUIRED_KEYS)
                if has_chrome:
                    self.assertEqual(document['chrome'], {'chassis': 'rail', 'tabs': 'segmented'})
                template = json.loads((ROOT / theme['package_template']).read_text())
                self.assertEqual(template['kind'], 'theme')
                package = template['package']
                identity = package['theme']
                self.assertEqual(identity['id'], theme['id'])
                self.assertEqual(identity['version'], theme['version'])
                self.assertEqual(identity['name'], document['label'])
                self.assertEqual(identity['license'], license_facts['declared_spdx'])
                self.assertEqual(identity['document_version'], 1)
                self.assertEqual(identity['repository'], 'https://github.com/merkr-software/CadencR')
                self.assertEqual(identity['distribution'], {'archive': 'PENDING', 'sha256': '0' * 64})
                self.assertEqual(package['host'], {'publisher': 'cadencr', 'compatibility': {'min_app_version': '0.15.0'}})


if __name__ == '__main__':
    unittest.main()
