"""Set consistent source paths for the Rust and native release compilers."""

import os
import shlex
from pathlib import Path

root = Path.cwd()
cargo = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo"))
rustup = Path(os.environ.get("RUSTUP_HOME", Path.home() / ".rustup"))
paths = [(root, "/ade"), (cargo, "/cargo"), (rustup, "/rustup")]
if os.name == "nt":
    paths += [(path.as_posix(), dest) for path, dest in paths]
rust_flags = [f"--remap-path-prefix={path}={dest}" for path, dest in paths]
native = [f"-ffile-prefix-map={path}={dest}" for path, dest in paths]
exports = {"CARGO_ENCODED_RUSTFLAGS": "\x1f".join(rust_flags)}
if os.name == "nt":
    native = ["/clang:" + flag for flag in native]
    exports.update(CC="clang-cl", CXX="clang-cl")
exports.update(CFLAGS=shlex.join(native), CXXFLAGS=shlex.join(native), CC_SHELL_ESCAPED_FLAGS="1")
output = Path(os.environ["RUNNER_TEMP"]) / "ade-build-env.sh"
output.write_text(
    "".join(f"export {name}={shlex.quote(value)}\n" for name, value in exports.items()), encoding="utf-8",
)
