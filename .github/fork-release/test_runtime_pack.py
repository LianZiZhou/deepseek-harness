"""Runtime packs and shell keys built from synthetic packaged applications."""

import base64
import gzip
import hashlib
import json
from pathlib import Path
import struct
import tempfile
import unittest

import runtime_pack


def write_asar(path, files, unpacked=()):
    """Write an ASAR archive holding ``files`` and place ``unpacked`` paths in its ``.unpacked`` sibling."""
    header, payload = {"files": {}}, b""
    for name, body in sorted(files.items()):
        *parents, leaf = name.split("/")
        node = header
        for parent in parents:
            node = node["files"].setdefault(parent, {"files": {}})
        if name in unpacked:
            node["files"][leaf] = {"size": len(body), "unpacked": True}
            target = path.with_name(path.name + ".unpacked") / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(body)
        else:
            node["files"][leaf] = {"size": len(body), "offset": str(len(payload))}
            payload += body
    text = json.dumps(header).encode()
    padded = text + b"\0" * (-len(text) % 4)
    pickle = struct.pack("<II", len(padded) + 4, len(text)) + padded
    path.write_bytes(struct.pack("<II", 4, len(pickle)) + pickle + payload)


def application(root, runtime, shell="shell", version="1.0.0", platform="linux", arch="x64"):
    """Create a packaged ``resources`` directory whose runtime descriptor records ``runtime``."""
    resources = Path(root) / ("Resources" if platform == "darwin" else "resources")
    (resources / "runtime/primary-runtime").mkdir(parents=True)
    (resources / "runtime/primary-runtime/runtime.json").write_text(json.dumps({"payloadDigest": "1" * 64}))
    (resources / "runtime/primary-runtime/python").write_text("build " + version)
    (resources / "app-update.yml").write_text("provider: generic\n")
    descriptor = {"platform": platform, "arch": arch, "files": [
        {"path": path, "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest(), "executable": False}
        for path, body in sorted(runtime.items())]}
    metadata = {"name": "app", "version": version, "dshBuildCommit": version, "dshBuildDirty": version == "1.0.0"}
    files = {"main.js": shell.encode(), "package.json": json.dumps(metadata).encode(),
             "dsh/desktop-runtime.json": json.dumps(descriptor).encode(),
             **{"dsh/" + path: body for path, body in runtime.items()}}
    write_asar(resources / "app.asar", files, unpacked={"dsh/native.node"} & files.keys())
    return resources


class RuntimePackTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_shell_key_ignores_runtime_files_build_fields_and_primary_runtime_payload(self):
        first = application(self.root / "a", {"a.js": b"one", "native.node": b"addon"}, version="1.0.0")
        second = application(self.root / "b", {"a.js": b"two", "b.js": b"new"}, version="1.0.1")
        self.assertEqual(runtime_pack.shell_key(first, "44.0.0"), runtime_pack.shell_key(second, "44.0.0"))
        self.assertNotEqual(runtime_pack.shell_key(first, "44.0.0"), runtime_pack.shell_key(first, "44.0.1"))
        changed = application(self.root / "c", {"a.js": b"one"}, shell="other shell")
        self.assertNotEqual(runtime_pack.shell_key(first, "44.0.0"), runtime_pack.shell_key(changed, "44.0.0"))
        (first / "runtime/primary-runtime/runtime.json").write_text(json.dumps({"payloadDigest": "2" * 64}))
        self.assertNotEqual(runtime_pack.shell_key(first, "44.0.0"), runtime_pack.shell_key(second, "44.0.0"))

    def test_shell_key_compares_unlocked_interpreters_and_installer_resources(self):
        resources = application(self.root, {"a.js": b"one"})
        (resources / "runtime/primary-runtime/runtime.json").write_text("{}")
        for path in ("runtime/primary-runtime/python", "app-update.yml", "elevate.exe"):
            with self.subTest(path=path):
                before = runtime_pack.shell_key(resources, "44.0.0")
                (resources / path).write_bytes(b"changed")
                self.assertNotEqual(runtime_pack.shell_key(resources, "44.0.0"), before)

    def test_pack_stores_each_distinct_body_once_and_indexes_its_range(self):
        runtime = {"a.js": b"same", "copy.js": b"same", "native.node": b"addon" * 100}
        resources = application(self.root, runtime)
        output = self.root / "out"
        output.mkdir()
        index = runtime_pack.build_pack(resources, "linux-x64", "1.0.0", "k" * 64, output)
        pack = (output / "dsh-runtime-linux-x64.pack").read_bytes()
        self.assertEqual(json.loads((output / "dsh-runtime-linux-x64.json").read_text()), index)
        self.assertEqual(index["pack"], {"name": "dsh-runtime-linux-x64.pack", "bytes": len(pack),
                                         "sha512": base64.b64encode(hashlib.sha512(pack).digest()).decode()})
        self.assertEqual(len(index["blobs"]), 3)
        for digest, (offset, length) in index["blobs"].items():
            self.assertEqual(hashlib.sha256(gzip.decompress(pack[offset:offset + length])).hexdigest(), digest)
        self.assertIn(index["descriptor"], index["blobs"])
        self.assertEqual((index["version"], index["shellKey"], index["target"]),
                         ("1.0.0", "k" * 64, {"platform": "linux", "arch": "x64"}))

    def test_pack_rejects_runtime_files_that_differ_from_the_descriptor(self):
        resources = application(self.root, {"a.js": b"one"})
        archive = runtime_pack.Asar(resources / "app.asar")
        data = bytearray((resources / "app.asar").read_bytes())
        entry = archive.header["files"]["dsh"]["files"]["a.js"]
        data[archive.base + int(entry["offset"])] ^= 1
        (resources / "app.asar").write_bytes(bytes(data))
        with self.assertRaisesRegex(ValueError, "a.js differs"):
            runtime_pack.build_pack(resources, "linux-x64", "1.0.0", "k" * 64, self.root)
        with self.assertRaisesRegex(ValueError, "targets linux-x64, not win-x64"):
            runtime_pack.build_pack(resources, "win-x64", "1.0.0", "k" * 64, self.root)


if __name__ == "__main__":
    unittest.main()
