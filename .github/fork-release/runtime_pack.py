"""Build Desktop runtime packs that let a compatible installed shell replace only its dsh runtime files.

A runtime pack is the concatenation of one gzip member per distinct file body of the packaged ``dsh`` tree
(``app.asar/dsh`` plus its ``app.asar.unpacked`` files). Its JSON index maps each body's SHA-256 to the
member's byte range, so a client downloads only bodies that its current runtime lacks. The shell key hashes
every packaged file outside that tree, after dropping per-build package.json fields, plus the Electron version;
two releases with equal shell keys differ only in their runtime.
"""

import base64
import gzip
import hashlib
import json
from pathlib import Path
import re
import struct

SCHEMA_VERSION = 1
RUNTIME_ROOT = "dsh/"
DESCRIPTOR = "desktop-runtime.json"
# Per-build package.json fields that do not change shell behavior.
BUILD_FIELDS = ("version", "dshBuildCommit", "dshBuildDirty")
# Primary-runtime interpreters embed build-time bytecode; runtime.json records their locked payload digest.
PRIMARY_RUNTIME = "runtime/primary-runtime/"
PRIMARY_RUNTIME_RECORD = "runtime/primary-runtime/runtime.json"


def pack_name(target):
    return f"dsh-runtime-{target}.pack"


def index_name(target):
    return f"dsh-runtime-{target}.json"


class Asar:
    """Read file entries of an Electron ASAR archive and its ``.unpacked`` sibling directory."""

    def __init__(self, path):
        self.path = Path(path)
        with self.path.open("rb") as stream:
            size_pickle, header_pickle, _payload, json_size = struct.unpack("<4I", stream.read(16))
            if size_pickle != 4:
                raise ValueError(f"{self.path.name} is not an ASAR archive")
            self.header = json.loads(stream.read(json_size))
        self.base = 8 + header_pickle

    def files(self):
        """Yield ``(path, entry)`` for every regular file, in header order; links are rejected."""
        def visit(node, prefix):
            for name, entry in node["files"].items():
                path = prefix + name
                if "files" in entry:
                    yield from visit(entry, path + "/")
                elif "link" in entry:
                    raise ValueError(f"{self.path.name} contains a link at {path}")
                else:
                    yield path, entry
        yield from visit(self.header, "")

    def read(self, path, entry):
        if entry.get("unpacked"):
            return (self.path.parent / (self.path.name + ".unpacked") / path).read_bytes()
        with self.path.open("rb") as stream:
            stream.seek(self.base + int(entry["offset"]))
            body = stream.read(entry["size"])
        if len(body) != entry["size"]:
            raise ValueError(f"{self.path.name} is truncated at {path}")
        return body


def sha256(body):
    return hashlib.sha256(body).hexdigest()


def shell_key(resources, electron_version):
    """计算实际应用资源的壳摘要，排除可替换的 app.asar/dsh。

    仅在 runtime.json 记录了锁定的解释器摘要时，才用该记录代表含编译时间的解释器文件。
    """
    resources = Path(resources)
    record = resources / PRIMARY_RUNTIME_RECORD
    locked = False
    if record.is_file() and not record.is_symlink():
        digest = json.loads(record.read_bytes()).get("payloadDigest")
        locked = isinstance(digest, str) and re.fullmatch("[0-9a-f]{64}", digest) is not None
    records = []
    for path in sorted(resources.rglob("*")):
        relative = path.relative_to(resources).as_posix()
        if relative == "app.asar" or relative.startswith("app.asar.unpacked/"):
            continue
        if locked and relative.startswith(PRIMARY_RUNTIME) and relative != PRIMARY_RUNTIME_RECORD:
            continue
        if path.is_symlink():
            records.append([relative, "link:" + str(path.readlink())])
        elif path.is_file():
            records.append([relative, sha256(path.read_bytes())])
    archive = Asar(resources / "app.asar")
    for path, entry in archive.files():
        if path.startswith(RUNTIME_ROOT):
            continue
        body = archive.read(path, entry)
        if path == "package.json":
            manifest = json.loads(body)
            for field in BUILD_FIELDS:
                manifest.pop(field, None)
            body = json.dumps(manifest, sort_keys=True).encode()
        records.append(["app.asar/" + path, sha256(body)])
    records.sort()
    material = json.dumps({"electron": electron_version, "files": records}, separators=(",", ":")).encode()
    return sha256(material)


def runtime_bodies(resources):
    """Return the runtime descriptor bytes and ``{relative path: body}`` for every packaged runtime file."""
    archive = Asar(Path(resources) / "app.asar")
    bodies = {}
    for path, entry in archive.files():
        if path.startswith(RUNTIME_ROOT):
            bodies[path[len(RUNTIME_ROOT):]] = archive.read(path, entry)
    descriptor = bodies.pop(DESCRIPTOR, None)
    if descriptor is None:
        raise ValueError(f"The packaged runtime has no {DESCRIPTOR}")
    return descriptor, bodies


def build_pack(resources, target, version, key, output):
    """Write the runtime pack and index for one packaged application and return the index.

    Every runtime file must match the size and SHA-256 recorded by the packaged descriptor.
    """
    platform, arch = {"linux-x64": ("linux", "x64"), "win-x64": ("win32", "x64"), "mac-arm64": ("darwin", "arm64")}[target]
    descriptor_bytes, bodies = runtime_bodies(resources)
    descriptor = json.loads(descriptor_bytes)
    if descriptor.get("platform") != platform or descriptor.get("arch") != arch:
        raise ValueError(f"The packaged runtime targets {descriptor.get('platform')}-{descriptor.get('arch')}, not {target}")
    recorded = {entry["path"]: entry for entry in descriptor["files"]}
    if recorded.keys() != bodies.keys():
        raise ValueError(f"The packaged runtime files differ from {DESCRIPTOR}: {sorted(recorded.keys() ^ bodies.keys())[:5]}")
    output = Path(output)
    pack = output / pack_name(target)
    blobs = {}
    pack_sha512 = hashlib.sha512()
    offset = 0
    with pack.open("wb") as stream:
        def append(body):
            nonlocal offset
            digest = sha256(body)
            if digest in blobs:
                return digest
            member = gzip.compress(body, compresslevel=9, mtime=0)
            stream.write(member)
            pack_sha512.update(member)
            blobs[digest] = [offset, len(member)]
            offset += len(member)
            return digest
        for path in sorted(bodies):
            body = bodies[path]
            entry = recorded[path]
            if entry["bytes"] != len(body) or append(body) != entry["sha256"]:
                raise ValueError(f"{path} differs from {DESCRIPTOR}")
        descriptor_digest = append(descriptor_bytes)
    index = {
        "schemaVersion": SCHEMA_VERSION,
        "version": version,
        "target": {"platform": platform, "arch": arch},
        "shellKey": key,
        "descriptor": descriptor_digest,
        "pack": {"name": pack.name, "bytes": offset, "sha512": base64.b64encode(pack_sha512.digest()).decode()},
        "blobs": blobs,
    }
    (output / index_name(target)).write_text(json.dumps(index, separators=(",", ":")) + "\n", encoding="utf-8")
    return index


def electron_version(checkout):
    """Read the Electron version installed for the Desktop app in ``checkout``."""
    manifest = Path(checkout) / "apps/desktop/node_modules/electron/package.json"
    return json.loads(manifest.read_text(encoding="utf-8"))["version"]
