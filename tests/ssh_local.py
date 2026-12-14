"""Run the real OpenSSH transport against a loopback-only ephemeral SSH fixture."""

import asyncio
import os
import shlex
import shutil
import tempfile
from pathlib import Path

import asyncssh
from driver import CLI, Client
from sdk import VERIFY_FILE, configure, files


async def main(tmp):
    destination = tmp / "raiz remota 'órbita'"
    destination.mkdir()
    host = asyncssh.generate_private_key("ssh-ed25519")
    key = asyncssh.generate_private_key("ssh-ed25519")
    private = tmp / "key"
    private.write_bytes(key.export_private_key())
    private.chmod(0o600)

    class Server(asyncssh.SSHServer):
        def public_key_auth_supported(self):
            return True

        def validate_public_key(self, username, public):
            return username == "fixture" and public == key.convert_to_public()

    allowed = [[str(CLI), "helper"], VERIFY_FILE]

    async def serve(session):
        parts = shlex.split(session.command)
        if (
            parts[:6] != ["cd", "--", str(destination), "&&", "exec", "env"]
            or parts[6:] not in allowed
        ):
            session.stderr.write(b"Unknown fixture command")
            session.exit(1)
            return
        p = await asyncio.create_subprocess_exec(
            *parts[6:], cwd=destination, stdin=-1, stdout=-1, stderr=-1
        )
        stdout, stderr = await p.communicate(await session.stdin.read())
        session.stdout.write(stdout)
        session.stderr.write(stderr)
        session.exit(p.returncode)

    async with await asyncssh.create_server(
        Server,
        "127.0.0.1",
        0,
        server_host_keys=[host],
        process_factory=serve,
        encoding=None,
    ) as listener:
        port = listener.get_port()
        (tmp / "known_hosts").write_text(
            f"[127.0.0.1]:{port} " + host.export_public_key().decode()
        )
        config = tmp / "client.conf"
        config.write_text(f"""Host ade-fixture
 HostName 127.0.0.1
 Port {port}
 User fixture
 IdentitiesOnly yes
 IdentityAgent none
 IdentityFile {private}
 UserKnownHostsFile {tmp}/known_hosts
 GlobalKnownHostsFile /dev/null
 StrictHostKeyChecking yes
 ConnectTimeout 5
""")
        ssh = shutil.which("ssh")
        assert ssh
        (tmp / "ssh").write_text(
            "#!/bin/sh\nexec " + shlex.join([ssh, "-F", str(config)]) + ' "$@"\n'
        )
        (tmp / "ssh").chmod(0o700)
        old = os.environ["PATH"]
        os.environ["PATH"] = str(tmp) + os.pathsep + old

        def test():
            with Client(tmp) as c:
                env = {
                    "id": "other",
                    "name": "SSH local",
                    "kind": "ssh",
                    "target": "ade-fixture",
                    "path": str(destination),
                    "helper": [str(CLI)],
                }
                cfg = configure(c, env)
                allowed.append(cfg["adapters"][1]["command"])
                files(c, destination)
                print(
                    "OK cliente OpenSSH, sessão efêmera com chave exclusiva, diretório com espaços e apóstrofos"
                )

        try:
            await asyncio.to_thread(test)
        finally:
            os.environ["PATH"] = old


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-ssh-") as data:
        asyncio.run(main(Path(data)))
