"""Run the real OpenSSH transport against a loopback-only ephemeral SSH fixture."""

import asyncio
import os
import shlex
import shutil
import tempfile
from pathlib import Path

import asyncssh
from driver import CLI, Client
from remote_recovery import INTERRUPT, recover
from sdk import VERIFY_FILE, configure, files, revoke


async def main(tmp):
    destination = tmp / "raiz remota 'órbita'"
    destination.mkdir()
    host = asyncssh.generate_private_key("ssh-ed25519")
    key = asyncssh.generate_private_key("ssh-ed25519")
    private = tmp / "key"
    private.write_bytes(key.export_private_key())
    private.chmod(0o600)

    offline = False

    class Server(asyncssh.SSHServer):
        def connection_made(self, connection):
            if offline:
                connection.abort()

        def public_key_auth_supported(self):
            return True

        def validate_public_key(self, username, public):
            return username == "fixture" and public == key.convert_to_public()

    allowed = [[str(CLI), "helper"], VERIFY_FILE, INTERRUPT]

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
        if parts[6:] == INTERRUPT:
            nonlocal offline
            marker = destination / "attempts.txt"
            for _ in range(100):
                if marker.exists() and marker.read_text() == "started\n":
                    break
                await asyncio.sleep(0.05)
            p.terminate()
            await p.wait()
            offline = True
            session.channel.get_connection().abort()
            return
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
                target, run = files(c, destination)

                async def restore():
                    nonlocal offline
                    offline = False

                recover(
                    c,
                    destination,
                    target,
                    run,
                    lambda verify: verify(),
                    lambda: asyncio.run_coroutine_threadsafe(restore(), loop).result(),
                )
                revoke(c, destination, target)
                print(
                    "OK cliente OpenSSH, sessão efêmera com chave exclusiva, diretório com espaços e apóstrofos"
                )

        loop = asyncio.get_running_loop()
        try:
            await asyncio.to_thread(test)
        finally:
            os.environ["PATH"] = old


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-ssh-") as data:
        asyncio.run(main(Path(data)))
