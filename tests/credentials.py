"""Exercise the native credential store with synthetic keys and local providers."""

import argparse
import json
import tempfile
from pathlib import Path
from uuid import uuid4

from driver import Client
from models import AGENTS, Handler, endpoint, provider


MISSING = "Salve a chave para esta URL"
UNAVAILABLE = "Desbloqueie-o ou verifique o serviço de credenciais"


class AuthHandler(Handler):
    def do_POST(self):
        self.server.contacts += 1
        expected = self.server.expected
        if expected is None or self.headers.get("Authorization") != "Bearer " + expected:
            self.send_response(401)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        super().do_POST()


def configure(client, server, reference):
    config = client.call("workspace", workspace=client.ws)["config"]
    config["providers"] = [{**provider(server), "credential": reference}]
    config["agents"] = [AGENTS[-1]]
    client.call("saveConfig", workspace=client.ws, config=config)


def credential(client, **params):
    return client.call("credential", workspace=client.ws, id="test", **params)


def run(client, server, error=None):
    contacts = server.contacts
    row = client.call(
        "start", workspace=client.ws, agent="luna", mode="read", prompt="Caso sintético"
    )
    finished = client.terminal(row["id"])
    details = client.call("details", id=row["id"])
    if error:
        assert finished["status"] == "failed" and error in (finished["error"] or ""), (
            "A execução não informou como recuperar acesso à credencial"
        )
        assert server.contacts == contacts, "A ADE contatou o provedor sem a chave deste destino"
    else:
        assert finished["status"] == "completed", "A chave esperada não autenticou no simulador"
        assert server.contacts == contacts + 1, "O simulador não recebeu a requisição esperada"
    return details


def exercise(data, first, second, reference, keys):
    reports = []
    with Client(data) as client:
        configure(client, first, reference)
        credential(client, value=keys[0])
        first.expected = keys[0]

    with Client(data) as client:
        try:
            reports.append(run(client, first))
            credential(client, value=keys[1])
            first.expected = keys[1]
            reports.append(run(client, first))
            configure(client, second, reference)
            reports.append(run(client, second, MISSING))
        finally:
            configure(client, first, reference)
            credential(client, delete=True)
        reports.append(run(client, first, MISSING))
        config = client.call("workspace", workspace=client.ws)["config"]
    assert_clean(data, keys, config, reports)


def exercise_unavailable(data, server, reference, keys):
    with Client(data) as client:
        configure(client, server, reference)
        try:
            credential(client, value=keys[0])
        except RuntimeError as error:
            assert UNAVAILABLE in str(error), "A gravação não orientou como recuperar acesso"
        else:
            credential(client, delete=True)
            raise AssertionError("O cofre estava disponível durante a simulação de indisponibilidade")
        report = run(client, server, UNAVAILABLE)
        config = client.call("workspace", workspace=client.ws)["config"]
    assert_clean(data, keys, config, [report])


def assert_clean(data, keys, config, reports):
    markers = [key.encode("ascii") for key in keys]
    report = json.dumps({"config": config, "runs": reports}).encode("utf-8")
    assert all(marker not in report for marker in markers), "Chave presente no relatório"
    for path in data.rglob("*"):
        if path.is_file():
            contents = path.read_bytes()
            assert all(marker not in contents for marker in markers), (
                "Chave presente no banco, na configuração ou em um artefato"
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--unavailable", action="store_true", help="Execute com o cofre bloqueado ou inacessível"
    )
    args = parser.parse_args()
    reference = "homologacao-" + uuid4().hex
    keys = ["ade-sintetica-" + uuid4().hex for _ in range(2)]
    with (
        tempfile.TemporaryDirectory(prefix="ade-credentials-") as tmp,
        endpoint(AuthHandler) as first,
        endpoint(AuthHandler) as second,
    ):
        for server in (first, second):
            server.contacts = 0
            server.expected = None
        if args.unavailable:
            exercise_unavailable(Path(tmp), first, reference, keys)
            print("OK cofre indisponível, orientação de recuperação e ausência de requisição")
        else:
            exercise(Path(tmp), first, second, reference, keys)
            print("OK cofre nativo, reabertura, troca, remoção, escopo por URL e dados sem chave")


if __name__ == "__main__":
    main()
