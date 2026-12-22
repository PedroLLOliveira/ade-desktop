"""Download the pinned wasm-bindgen executable only for the manual UI comparison."""

import hashlib
import io
import os
import platform
import tarfile
import urllib.request
from pathlib import Path

VERSION = "0.2.130"
ARCHIVES = {
    ("Linux", "x86_64"): ("x86_64-unknown-linux-musl", "9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f"),
    ("Windows", "AMD64"): ("x86_64-pc-windows-msvc", "844d23f1b56097549b936dd2e0d561fadebc1e8c9e985d5068b6b919654104ad"),
    ("Darwin", "arm64"): ("aarch64-apple-darwin", "b90ddb9357f584b1af897d58ad77e4cce2b48fc17e2a967bc249a87f72809444"),
}


def install():
    target, digest = ARCHIVES[(platform.system(), platform.machine())]
    name = f"wasm-bindgen-{VERSION}-{target}"
    url = f"https://github.com/wasm-bindgen/wasm-bindgen/releases/download/{VERSION}/{name}.tar.gz"
    executable = "wasm-bindgen.exe" if os.name == "nt" else "wasm-bindgen"
    directory = Path(".local/ui-tools")
    directory.mkdir(parents=True, exist_ok=True)
    output = directory / executable
    with urllib.request.urlopen(url, timeout=90) as response:
        data = response.read(32 * 1024 * 1024)
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("SHA-256 inválido para wasm-bindgen")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        member = archive.getmember(f"{name}/{executable}")
        if not member.isfile():
            raise ValueError("O pacote não contém o executável esperado")
        output.write_bytes(archive.extractfile(member).read())
    output.chmod(0o755)


if __name__ == "__main__":
    install()
