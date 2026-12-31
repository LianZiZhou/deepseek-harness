"""Package from the selected checkout and exercise the extracted, relocatable CLI."""

import base64
import binascii
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile

from release import CLI, DESKTOP, FEED_PAYLOADS, HANDOFF_FIELDS, UPDATES, update_handoff
import runtime_pack

MAC_BUILD = Path("apps/desktop/.desktop-build/targets/mac-arm64")
MAC_INPUT = "unsigned-macos.tar.gz"
# Desktop's texture addons and build records; electron-builder's beforePack verifies them here.
MAC_NATIVE = Path("apps/desktop/lib/native/darwin-arm64")
# Host 构建时写入包内的工作格式记录。
HANDOFF_RECORD = runtime_pack.RUNTIME_ROOT + "handoff-formats.json"


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def prepare_macos_helpers():
    """Compile the selected source's Computer Use applications before packing its provider."""
    web_app = Path("packages/bundle/web-app/package.json")
    if web_app.exists():
        providers = json.loads(web_app.read_text(encoding="utf-8")).get("optionalDependencies", {})
        if "@deepseek-ai/dsh-cua-macos" in providers:
            prepare_native(Path("packages/computer-use/cua-macos/native"))
            return
    # Sources before Computer Use left experimental ship the provider through the CLI's cua-bundle dependency.
    cli = json.loads(Path("apps/cli/package.json").read_text(encoding="utf-8"))
    if "@deepseek-ai/dsh-cua-bundle" in cli.get("dependencies", {}):
        prepare_native(Path("packages/experimental/cua-macos/native"))


def prepare_native(native):
    """Build the helper application of the released Apple Silicon target from a clean ``native`` directory."""
    if (native / "bin").exists():
        raise ValueError("Build the fork release from a clean Computer Use native/bin directory")
    run("/usr/bin/xcrun", "python3", str(native / "build_app.py"), "--arch", "arm64", "--identity", "-")


def stage_macos(application, output):
    """只为整包构建准备独立签名任务的输入。"""
    with tempfile.TemporaryDirectory(prefix="dsh-fork-macos-input-") as directory:
        shell = Path(directory) / "shell"
        run(str(application / "MacOS/DeepSeek Harness"), "--expose-internals",
            str(Path(__file__).with_name("stage-macos-shell.cjs")), str(application / "Resources/app.asar"), str(shell),
            env={**os.environ, "ELECTRON_RUN_AS_NODE": "1"})
        alignment = subprocess.check_output([
            "node", "--import", "tsx/esm", str(Path(__file__).with_name("align-package-versions.mjs")),
            "--verify-checkout",
        ], text=True)
        (shell / "checkout-alignment.json").write_text(alignment, encoding="utf-8")
        run("tar", "-czf", str((output / MAC_INPUT).resolve()), "-C", str(MAC_BUILD.resolve()),
            "dsh", "runtime", "electron", "-C", str(MAC_NATIVE.parent.resolve()), MAC_NATIVE.name, "-C", directory, "shell",
            env={**os.environ, "COPYFILE_DISABLE": "1"})


def unpack_macos(archive):
    MAC_BUILD.mkdir(parents=True)
    with tarfile.open(archive, "r:gz") as source:
        source.extractall(MAC_BUILD, filter="data")
    entries = {"dsh", "electron", "runtime", "shell", MAC_NATIVE.name}
    if {path.name for path in MAC_BUILD.iterdir()} != entries:
        raise ValueError("The unsigned macOS input has unexpected entries")
    if any((MAC_BUILD / name).is_symlink() or not (MAC_BUILD / name).is_dir() for name in entries):
        raise ValueError("The unsigned macOS input must contain independent directories")
    MAC_NATIVE.parent.mkdir(parents=True, exist_ok=True)
    (MAC_BUILD / MAC_NATIVE.name).rename(MAC_NATIVE)


def sign_macos(pnpm, output):
    environment = dict(os.environ)
    settings = {name: environment.pop(name, "") for name in (
        "FORK_MACOS_SIGNING_ENV", "FORK_MACOS_CERTIFICATE_BASE64", "FORK_MACOS_NOTARY_KEY_BASE64",
    )}
    if missing := [name for name, value in settings.items() if not value.strip()]:
        raise ValueError(f"Configure the fork's repository Actions secrets: {', '.join(missing)}")
    with tempfile.TemporaryDirectory(prefix="dsh-fork-macos-signing-") as directory:
        root = Path(directory)
        (root / "presets").mkdir()
        (root / "secrets").mkdir()
        (root / "certificates").mkdir()
        (root / "presets/fork.env").write_text(
            "DSH_DESKTOP_APP_ID=com.deepseek.dsh\nDSH_DESKTOP_AUTO_UPDATE_ENV=fork\n", encoding="utf-8")
        (root / "secrets/macos-signing.env").write_text(settings["FORK_MACOS_SIGNING_ENV"], encoding="utf-8")
        for name, path in (
            ("FORK_MACOS_CERTIFICATE_BASE64", root / "certificates/developer-id.p12"),
            ("FORK_MACOS_NOTARY_KEY_BASE64", root / "certificates/notarization.p8"),
        ):
            try:
                contents = base64.b64decode("".join(settings[name].split()), validate=True)
            except (binascii.Error, ValueError):
                raise ValueError(f"{name} must contain a base64-encoded file") from None
            path.write_bytes(contents)

        environment.update(DSH_PACKAGING_PRESET="fork", DSH_PACKAGING_CONFIG_DIR=str(root))
        run(pnpm, "exec", "tsx", "apps/desktop/scripts/sign-fork-macos.ts", str(output.resolve()), env=environment)


def load_yaml(path):
    """用所选源码安装的 js-yaml 解析元数据；构建机的 Python 没有 YAML 库。"""
    script = 'JSON.stringify(require("js-yaml").load(require("fs").readFileSync(process.argv[1], "utf8")))'
    return json.loads(subprocess.check_output(["node", "--input-type=commonjs", "-p", script, str(path.resolve())],
                                              cwd="apps/desktop", encoding="utf-8"))


def packaged_formats(resources, version):
    """读取应用内的格式记录；早于交接协议的应用没有记录，返回 None。"""
    archive = runtime_pack.Asar(resources / "app.asar")
    files = dict(archive.files())
    packaged = json.loads(archive.read("package.json", files["package.json"])).get("version")
    if packaged != version:
        raise ValueError(f"The packaged application reports {packaged} instead of {version}")
    return json.loads(archive.read(HANDOFF_RECORD, files[HANDOFF_RECORD])) if HANDOFF_RECORD in files else None


def write_update(source, installer, target, release, resources, output):
    """核对 electron-builder 的元数据、安装包和包内记录，再以发布文件名写出更新元数据。

    格式只取自元数据的声明。声明与包内记录不一致时拒绝，不推测任何一方的格式。
    """
    metadata = load_yaml(source)
    name, = (name for item, name, _ in FEED_PAYLOADS if item == target)
    with installer.open("rb") as stream:
        digest = base64.b64encode(hashlib.file_digest(stream, "sha512").digest()).decode()
    files = metadata.get("files") or []
    if ([file.get("url") for file in files] != [installer.name]
            or metadata.get("path", installer.name) != installer.name or metadata.get("sha512", digest) != digest):
        raise ValueError(f"{source.name} must reference only {installer.name}")
    path = output / UPDATES[target]
    path.write_text(json.dumps({
        "version": metadata.get("version"), "files": [{**files[0], "url": name}],
        **{field: metadata[field] for field in HANDOFF_FIELDS if field in metadata},
    }, indent=2) + "\n", encoding="utf-8")
    fields = update_handoff(release, path, {"name": name, "size": installer.stat().st_size, "sha512": digest})
    if fields.get("desktopHandoffFormats") != packaged_formats(resources, release["version"]):
        raise ValueError(f"{source.name} does not declare the handoff formats of the packaged Host")


def collect_installer(folder, target, release, resources, output):
    installer, = folder.glob("*." + DESKTOP[target])
    suffix, = (suffix for item, _, suffix in FEED_PAYLOADS if item == target)
    write_update(folder / f"{release['channel']}{suffix}.yml", installer, target, release, resources, output)
    name = f"dsh-desktop-{target}.{DESKTOP[target]}"
    shutil.move(installer, output / name)
    blockmap = installer.with_name(installer.name + ".blockmap")
    if target == "win-x64" and blockmap.exists():
        shutil.move(blockmap, output / (name + ".blockmap"))


def desktop(target, release, output, pnpm, *, runtime_only=False):
    """整包和增量包共用未签名应用；增量包只生成运行时索引和数据。"""
    if target not in DESKTOP:
        raise ValueError(f"Unsupported desktop target: {target}")
    if target == "mac-arm64":
        prepare_macos_helpers()
    elif target == "win-x64":
        Path("apps/desktop/.env.windows").write_text(
            "DSH_DESKTOP_APP_ID=io.github.lianzizhou.dsh-desktop\nDSH_DESKTOP_AUTO_UPDATE_ENV=fork\n", encoding="utf-8")
    options = ["--dir"] if runtime_only or target == "mac-arm64" else []
    run(pnpm, "run", "package:desktop:" + target.replace("-", ":") + ":unsigned",
        "--build-version", release["version"], "--official-branding", *options)
    folder = Path("apps/desktop/.desktop-build/targets") / target / "unsigned-artifacts"
    if target == "mac-arm64":
        # 分发签名含时间戳，但不修改 dsh。签名前的源码校验必须先于未跟踪的增量文件。
        application = folder / "mac-arm64/DeepSeek Harness.app/Contents"
        resources = application / "Resources"
        if not runtime_only:
            stage_macos(application, output)
    else:
        unpacked, = folder.glob("*-unpacked")
        resources = unpacked / "resources"
        if not runtime_only:
            collect_installer(folder, target, release, resources, output)
    key = runtime_pack.shell_key(resources, runtime_pack.electron_version("."))
    runtime_pack.build_pack(resources, target, release["version"], key, output)


def cli(target, release, output, pnpm):
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp).resolve() / "dsh"
        run(pnpm, "--filter", "dsh-python-runtime-closure", "deploy", "--prod",
            "--config.allow-unused-patches=true", "--config.node-linker=hoisted",
            f"--config.pnpmfile={Path('scripts/python-runtime-deploy.pnpmfile.mjs').resolve()}",
            "--config.link-workspace-packages=true", "--config.hoist-workspace-packages=false", str(stage))
        run("node", "--import", "tsx/esm", str(Path(__file__).with_name("prepare-cli.mjs")), str(stage), target)
        archive = output / f"dsh-cli-{target}.{CLI[target]}"
        # Native bsdtar on Windows supports ZIP; POSIX tar preserves the executable modes.
        launcher_name = "dsh.cmd" if target == "win-x64" else "dsh"
        files = ["node_modules", "runtime", "LICENSE", "fork-release.json", launcher_name]
        run("tar", "-acf" if target == "win-x64" else "-czf", str(archive), "-C", tmp,
            *("dsh/" + name for name in files))
        shutil.rmtree(stage)
        extracted = Path(tmp) / "relocated install"
        extracted.mkdir()
        run("tar", "-xf", str(archive), "-C", str(extracted))
        launcher = extracted / "dsh" / ("dsh.cmd" if target == "win-x64" else "dsh")
        env = {**os.environ, "DSH_HOME": str(Path(tmp) / "home")}
        version = subprocess.check_output([str(launcher), "--version"], text=True, cwd=tmp, env=env).strip()
        if version != release["version"]:
            raise ValueError(f"Packaged CLI reports {version} instead of {release['version']}")
        run(str(launcher), "--profile", "headless", "--dump-default-config", cwd=tmp, env=env,
            stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    if sys.argv[1] == "unpack-macos":
        unpack_macos(sys.argv[2])
        sys.exit()
    product, target = sys.argv[1:]
    host = {"darwin": "mac", "win32": "win", "linux": "linux"}[sys.platform]
    arch = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}[platform.machine().lower()]
    if target != f"{host}-{arch}":
        sys.exit(f"Requested {target} on {host}-{arch}")
    output = Path("fork-dist").resolve()
    output.mkdir()
    pnpm = shutil.which("pnpm")
    if not pnpm:
        sys.exit("pnpm is required")
    if product == "sign":
        if target != "mac-arm64":
            raise SystemExit("The isolated signer accepts only mac-arm64")
        sign_macos(pnpm, output)
    elif product in ("desktop", "runtime"):
        desktop(target, json.loads(os.environ["FORK_RELEASE"]), output, pnpm, runtime_only=product == "runtime")
    elif product == "cli":
        cli(target, json.loads(os.environ["FORK_RELEASE"]), output, pnpm)
    else:
        sys.exit(f"Unknown product: {product}")
