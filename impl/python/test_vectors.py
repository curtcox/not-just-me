"""Checks the Python implementation against the conformance vectors (R8.7, STATUS PL4).

    python3 -m unittest discover impl/python
"""

import json
import unittest
from pathlib import Path

from notjustme_check import entry_hash, evaluate, request_state, verify_chain

VECTORS = Path(__file__).resolve().parents[2] / "spec" / "vectors"


def load(name):
    return json.loads((VECTORS / name).read_text())


class EvaluationVectors(unittest.TestCase):
    def test_every_case(self):
        cases = load("evaluate.json")["cases"]
        self.assertGreaterEqual(len(cases), 20)
        for c in cases:
            with self.subTest(c["name"]):
                result = evaluate(c["procedure"], c["evidence"])
                self.assertEqual(result["ok"], c["ok"])
                self.assertEqual(result["failures"], c["failures"])


class RequestVectors(unittest.TestCase):
    def test_every_case(self):
        for c in load("requests.json")["cases"]:
            with self.subTest(c["name"]):
                result = request_state(c["procedure"], c["request"], c["statements"], c["now"])
                self.assertEqual(result["state"], c["state"])
                self.assertEqual(result["expires_at"], c["expires_at"])
                self.assertEqual(result["failures"], c["failures"])


class AuditVectors(unittest.TestCase):
    def test_hashes(self):
        v = load("audit.json")
        for entry in v["entries"]:
            self.assertEqual(entry_hash(entry), entry["hash"])

    def test_runs(self):
        for c in load("audit.json")["checks"]:
            with self.subTest(c["name"]):
                result = verify_chain(c["entries"], c.get("known"))
                self.assertEqual(result["ok"], c["ok"])
                if c["ok"]:
                    self.assertEqual(result["head"], c["head"])
                else:
                    self.assertEqual(result["index"], c["index"])


if __name__ == "__main__":
    unittest.main()
