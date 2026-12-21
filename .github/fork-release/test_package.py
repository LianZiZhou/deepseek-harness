"""Exercise the fork packager's artifact and credential handling."""

from contextlib import chdir
import json
import os
from pathlib import Path
import runpy
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import package
from release import DESKTOP
from test_runtime_pack import application


class DesktopPackageTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(chdir(self.enterContext(tempfile.TemporaryDirectory())))
        self.output = Path("dist")
        self.output.mkdir()
        self.cli = Path("apps/cli/package.json")
        self.cli.parent.mkdir(parents=True)
        self.cli.write_text('{"dependencies": {}}')

    def prepare_artifact(self, target, folder):
        artifacts = Path("apps/desktop/.desktop-build/targets") / target / folder
        artifacts.mkdir(parents=True)
        (artifacts / f"installer.{DESKTOP[target]}").write_bytes(b"fixture")
        (artifacts / f"{target.split('-')[0]}-unpacked/resources").mkdir(parents=True)

    def test_runs_the_fork_signer_and_removes_private_inputs(self):
        settings = {
            "FORK_MACOS_SIGNING_ENV": 'CSC_KEY_PASSWORD="fixture password"\n',
            "FORK_MACOS_CERTIFICATE_BASE64": "Y2VydA==",
            "FORK_MACOS_NOTARY_KEY_BASE64": "a2V5",
        }
        commands = []
        roots = []

        def run(*args, env):
            commands.append(args)
            self.assertTrue(settings.keys().isdisjoint(env))
            self.assertEqual(env["DSH_PACKAGING_PRESET"], "fork")
            self.assertEqual(env["DSH_DESKTOP_UPDATE_CHANNEL"], "stable")
            root = Path(env["DSH_PACKAGING_CONFIG_DIR"])
            self.assertEqual((root / "presets/fork.env").read_text(),
                             "DSH_DESKTOP_APP_ID=com.deepseek.dsh\nDSH_DESKTOP_AUTO_UPDATE_ENV=fork\n")
            self.assertEqual((root / "secrets/macos-signing.env").read_text(), settings["FORK_MACOS_SIGNING_ENV"])
            self.assertEqual((root / "certificates/developer-id.p12").read_bytes(), b"cert")
            self.assertEqual((root / "certificates/notarization.p8").read_bytes(), b"key")
            roots.append(root)

        with patch.dict(os.environ, {**settings, "DSH_DESKTOP_UPDATE_CHANNEL": "stable"}, clear=True), \
                patch.object(package, "run", side_effect=run):
            package.sign_macos("pnpm", self.output)
        self.assertEqual(commands, [("pnpm", "exec", "tsx", "apps/desktop/scripts/sign-fork-macos.ts", str(self.output.resolve()))])
        self.assertTrue(all(not root.exists() for root in roots))

    def test_missing_macos_credentials_do_not_build_or_promote_a_dmg(self):
        self.prepare_artifact("mac-arm64", "unsigned-artifacts")
        with patch.dict(os.environ, {}, clear=True), patch.object(package, "run") as builder:
            with self.assertRaisesRegex(ValueError, "FORK_MACOS_SIGNING_ENV"):
                package.sign_macos("pnpm", self.output)
            builder.assert_not_called()
        self.assertEqual(list(self.output.iterdir()), [])

    def test_unsigned_macos_input_contains_only_materialized_package_files(self):
        run = package.run
        for directory in ("dsh", "runtime", "electron"):
            root = package.MAC_BUILD / directory
            root.mkdir(parents=True)
            (root / "fixture").write_text(directory)
        package.MAC_NATIVE.mkdir(parents=True)
        (package.MAC_NATIVE / "fixture").write_text("native")

        def prepare(*args, **kwargs):
            if args[0] == "tar":
                run(*args, **kwargs)
            elif args[0] != "pnpm":
                self.assertEqual(kwargs["env"]["ELECTRON_RUN_AS_NODE"], "1")
                shell = Path(args[-1])
                shell.mkdir()
                (shell / "fixture").write_text("shell")

        calls = []
        alignment = {"commit": "a" * 40, "manifests": ["packages/preset/prompt-presets/package.json"]}
        with patch.object(package, "run", side_effect=prepare) as builder, \
                patch.object(package.subprocess, "check_output",
                             side_effect=lambda *_, **__: calls.append("verify") or json.dumps(alignment)) as verify, \
                patch.object(package.runtime_pack, "electron_version", return_value="44.0.0"), \
                patch.object(package.runtime_pack, "shell_key", return_value="shell-key") as key, \
                patch.object(package.runtime_pack, "build_pack", side_effect=lambda *_: calls.append("pack")) as pack:
            package.desktop("mac-arm64", {"version": "1.2.3"}, self.output, "pnpm")
        resources = package.MAC_BUILD / "unsigned-artifacts/mac-arm64/DeepSeek Harness.app/Contents/Resources"
        self.assertEqual(key.call_args.args, (resources, "44.0.0"))
        self.assertEqual(pack.call_args.args, (resources, "mac-arm64", "1.2.3", "shell-key", self.output))
        # The checkout check rejects untracked files, so the pack must not exist yet when it runs.
        self.assertLess(calls.index("verify"), calls.index("pack"))
        self.assertIn("--dir", builder.call_args_list[0].args)
        self.assertEqual(verify.call_args.args[0][-1], "--verify-checkout")
        archive = (self.output / package.MAC_INPUT).resolve()
        with tempfile.TemporaryDirectory() as signer, chdir(signer):
            package.unpack_macos(archive)
            for directory in ("dsh", "runtime", "electron", "shell"):
                self.assertEqual((package.MAC_BUILD / directory / "fixture").read_text(), directory)
            self.assertEqual((package.MAC_NATIVE / "fixture").read_text(), "native")
            self.assertFalse((package.MAC_BUILD / package.MAC_NATIVE.name).exists())
            self.assertEqual(json.loads((package.MAC_BUILD / "shell/checkout-alignment.json").read_text()), alignment)

    def test_builds_both_helpers_from_the_release_source_without_a_distribution_identity(self):
        web_app = Path("packages/bundle/web-app/package.json")
        web_app.parent.mkdir(parents=True)
        web_app.write_text(json.dumps({"optionalDependencies": {"@deepseek-ai/dsh-cua-macos": "workspace:*"}}))
        self.assert_builds_both_helpers(Path("packages/computer-use/cua-macos/native"))

    def test_builds_both_helpers_from_a_source_with_the_experimental_cua_bundle(self):
        self.cli.write_text(json.dumps({"dependencies": {"@deepseek-ai/dsh-cua-bundle": "workspace:*"}}))
        self.assert_builds_both_helpers(Path("packages/experimental/cua-macos/native"))

    def test_skips_helpers_without_a_macos_provider(self):
        with patch.object(package, "run") as build:
            package.prepare_macos_helpers()
        build.assert_not_called()

    def assert_builds_both_helpers(self, native):
        with patch.object(package, "run") as build:
            package.prepare_macos_helpers()
            self.assertEqual([call.args for call in build.call_args_list], [
                ("/usr/bin/xcrun", "python3", str(native / "build_app.py"), "--arch", arch, "--identity", "-")
                for arch in ("arm64", "x86_64")
            ])
            (native / "bin").mkdir(parents=True)
            with self.assertRaisesRegex(ValueError, "clean"):
                package.prepare_macos_helpers()

    def test_unsigned_macos_input_cannot_escape_the_input_directory(self):
        archive = self.output / package.MAC_INPUT
        with tarfile.open(archive, "w:gz") as output:
            entry = tarfile.TarInfo("shell")
            entry.type = tarfile.SYMTYPE
            entry.linkname = "/tmp"
            output.addfile(entry)
        with self.assertRaises(tarfile.FilterError):
            package.unpack_macos(archive)

    def test_runtime_command_builds_only_the_matching_directory_pack(self):
        version = "1.2.3-nightly.20261001.2"
        release = {"version": version, "channel": "nightly", "commit": "c" * 40}
        electron = Path("apps/desktop/node_modules/electron/package.json")
        electron.parent.mkdir(parents=True)
        electron.write_text(json.dumps({"version": "44.0.0"}))
        for target, platform, arch, directory in (
                ("win-x64", "win32", "x64", "win-unpacked"),
                ("linux-x64", "linux", "x64", "linux-unpacked"),
                ("mac-arm64", "darwin", "arm64", "mac-arm64/DeepSeek Harness.app/Contents")):
            with self.subTest(target=target):
                folder = Path("apps/desktop/.desktop-build/targets") / target / "unsigned-artifacts" / directory
                previous = application(self.output / target, {"a.js": b"old"}, version="1.2.3-nightly.20261001.1",
                                       platform=platform, arch=arch)
                application(folder, {"native.node": b"updated"}, version=version, platform=platform, arch=arch)
                with (
                    patch.object(sys, "argv", [package.__file__, "runtime", target]),
                    patch.object(sys, "platform", platform),
                    patch.object(package.platform, "machine", return_value="x86_64" if arch == "x64" else arch),
                    patch.dict(os.environ, FORK_RELEASE=json.dumps(release)),
                    patch.object(package.shutil, "which", return_value="pnpm"),
                    patch.object(package.subprocess, "run") as builder,
                ):
                    runpy.run_path(package.__file__, run_name="__main__")
                builder.assert_called_once_with(("pnpm", "run", "package:desktop:" + target.replace("-", ":") + ":unsigned",
                                                 "--build-version", version, "--official-branding", "--dir"), check=True)
                output = Path("fork-dist")
                self.assertEqual({p.name for p in output.iterdir()}, {f"dsh-runtime-{target}.{ext}" for ext in ("json", "pack")})
                index = json.loads((output / f"dsh-runtime-{target}.json").read_text())
                self.assertEqual(index["version"], version)
                self.assertEqual(index["shellKey"], package.runtime_pack.shell_key(previous, "44.0.0"))
                self.assertEqual(index["target"], {"platform": platform, "arch": arch})
                output.rename(self.output / target / "published")

    def test_packages_windows_and_linux_with_the_fork_feed(self):
        for target in ("win-x64", "linux-x64"):
            with self.subTest(target=target):
                self.prepare_artifact(target, "unsigned-artifacts")
                with patch.object(package, "run") as builder, \
                        patch.object(package.runtime_pack, "electron_version", return_value="44.0.0"), \
                        patch.object(package.runtime_pack, "shell_key", return_value="shell-key"), \
                        patch.object(package.runtime_pack, "build_pack") as pack:
                    package.desktop(target, {"version": "1.2.3"}, self.output, "pnpm")
                folder = Path("apps/desktop/.desktop-build/targets") / target / "unsigned-artifacts"
                self.assertEqual(pack.call_args.args, (folder / f"{target.split('-')[0]}-unpacked/resources", target,
                                                       "1.2.3", "shell-key", self.output))
                self.assertEqual(builder.call_args.args, ("pnpm", "run",
                    "package:desktop:" + target.replace("-", ":") + ":unsigned",
                    "--build-version", "1.2.3", "--official-branding"))
                self.assertEqual((self.output / f"dsh-desktop-{target}.{DESKTOP[target]}").read_bytes(), b"fixture")
        self.assertEqual(Path("apps/desktop/.env.windows").read_text(),
                         "DSH_DESKTOP_APP_ID=io.github.lianzizhou.dsh-desktop\nDSH_DESKTOP_AUTO_UPDATE_ENV=fork\n")
