"""Regression checks use only new files below this invocation's test directory."""
import io
import os
from pathlib import Path
import sys
import tarfile
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import isolated as runner

root = Path(os.environ['TEST_ROOT'])
assert Path.home() == root / 'home'
assert Path(os.environ['DSH_HOME']) == root / 'dsh'


class Isolation(unittest.TestCase):
    def test_conflicting_owner(self):
        path = root / 'test.lock'
        with runner.lock(path):
            with self.assertRaisesRegex(RuntimeError, 'already owns'):
                with runner.lock(path):
                    self.fail()
        with runner.lock(path):
            pass

    def test_order_and_repeated_cases(self):
        cases = lambda *names: runner.cases_for(SimpleNamespace(cases=names))
        self.assertEqual(cases('web', 'host', 'web'), cases('host', 'web'))
        self.assertEqual(cases('enhanced'), ['unit', 'enhanced'])
        self.assertNotIn('smoke', cases('all'))
        self.assertNotIn('sdk', cases('all'))
        self.assertRaises(RuntimeError, cases, 'invalid')

    def test_content_not_name_and_private_writes(self):
        src = root / 'original'
        src.mkdir()
        (src / 'file').write_text('first')
        before = runner.tree(src)
        dst = root / 'writable'
        runner.copy_private(src, dst)
        self.assertEqual(before, runner.tree(dst))
        self.assertFalse((src/'file').samefile(dst/'file'))
        (dst / 'file').write_text('other')
        self.assertEqual(before, runner.tree(src))
        self.assertNotEqual(before, runner.tree(dst))

    def test_tampered_archive_and_invalid_paths(self):
        build = root / 'record' / 'trial'
        stage = build / 'package'
        stage.mkdir(parents=True)
        (stage / 'x').write_bytes(b'a')
        for i, name in enumerate(['package/x', 'package/../x']):
            archive = build / f'{i}.tgz'
            with tarfile.open(archive, 'x:gz') as tar:
                member = tarfile.TarInfo(name)
                member.size = 1
                tar.addfile(member, io.BytesIO(b'a'))
        archive = build / '0.tgz'
        files = runner.verify(archive, stage)
        sha = runner.digest(archive)
        runner.save(build / 'boundary.json', dict(sha256=sha))
        runner.save(build / 'build.json', dict(input={}, archive=archive.name, files=files, sha256=sha))
        self.assertEqual(runner.reusable(build.parent, {}), build)
        self.assertIsNone(runner.reusable(build.parent, {'modified': True}))
        self.assertRaises(RuntimeError, runner.verify, build / '1.tgz', stage)
        with archive.open('ab') as file:
            file.write(b'b')
        self.assertRaises(RuntimeError, runner.reusable, build.parent, {})

    def test_unmatched_skip_is_not_coverage(self):
        batch = root / 'reports'
        for case in ['unit','asar','enhanced']:
            sub = batch / case
            sub.mkdir(parents=True)
            log = sub / ('enhanced.log' if case == 'enhanced' else 'run.log')
            skipped = int(case == 'unit')
            log.write_text('✔ unrelated (1ms)\n' + ('﹣ missing (2ms) # SKIP\n' if skipped else '')
                           + f'ℹ tests {1+skipped}\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped {skipped}\nℹ todo 0\n')
        self.assertRaisesRegex(RuntimeError, 'Missing coverage', runner.results, batch, ['unit','asar','enhanced'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
