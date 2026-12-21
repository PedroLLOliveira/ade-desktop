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

    def chat(self, body):
        if body["stream"]:
            return super().chat(body)
        assert body["max_tokens"] == 1 and body["messages"] == [{"role": "user", "content": "ping"}]
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()


def configure(client, server, reference):
    config = client.call("workspace", workspace=client.ws)["config"]
    config["providers"] = [{**provider(server), "credential": reference}]
    config["agents"] = [AGENTS[-1]]
    client.call("saveConfig", workspace=client.ws, config=config)


def credential(client, **params):
    return client.call("credential", workspace=client.ws, id="test", **params)


def test_connection(client, server, error=None):
    contacts = server.contacts
    outcome = client.call(
        "testProvider", workspace=client.ws, id="test", model="luna",
        expectedUrl=provider(server)["url"],
    )
    if error:
        assert not outcome["ok"] and outcome["kind"] == "key" and error in outcome["message"]
        assert server.contacts == contacts, "A verificação contatou o provedor sem a chave"
    else:
        assert outcome["ok"] and server.contacts == contacts + 1
    return outcome


def reject_stale(client, old, current, reference, key):
    contacts = (old.contacts, current.contacts)
    for expected in (
        {"expectedUrl": provider(old)["url"], "expectedCredential": reference},
        {"expectedUrl": provider(current)["url"], "expectedCredential": reference + "-outro"},
    ):
        for method, extra in [
            ("credential", {"check": True}), ("credential", {"delete": True}),
            ("credential", {"value": key}), ("testProvider", {"value": key, "model": "luna"}),
        ]:
            try:
                client.call(method, workspace=client.ws, id="test", **expected, **extra)
            except RuntimeError as error:
                assert "Reabra o provedor" in str(error) and key not in str(error)
            else:
                raise AssertionError("Uma tela desatualizada conseguiu usar outro destino")
    assert contacts == (old.contacts, current.contacts), "Um endereço recebeu uma chave de outro destino"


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
        assert credential(client, check=True) is False
        credential(client, value=keys[0], expectedUrl=provider(first)["url"], expectedCredential=reference)
        first.expected = keys[0]

    with Client(data) as client:
        try:
            assert credential(client, check=True) is True
            reports.append(test_connection(client, first))
            reports.append(run(client, first))
            credential(client, value=keys[1])
            first.expected = keys[1]
            reports.append(run(client, first))
            config = client.call("workspace", workspace=client.ws)["config"]
            client.call("write", workspace=client.ws, root=0, path=".ade/config.json",
                        content=json.dumps(config, ensure_ascii=False) + "\n")
            saved = json.loads((client.project / ".ade/config.json").read_text(encoding="utf-8"))
            assert saved["providers"][0]["credential"] == reference
            with Client(data) as other:
                configure(other, second, reference)
            reject_stale(client, first, second, reference, keys[1])
            assert credential(client, check=True) is False
            reports.append(test_connection(client, second, MISSING))
            reports.append(run(client, second, MISSING))
        finally:
            configure(client, first, reference)
            credential(client, delete=True)
        assert credential(client, check=True) is False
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
        try:
            credential(client, check=True)
        except RuntimeError as error:
            assert UNAVAILABLE in str(error), "A consulta ao cofre não orientou como recuperar acesso"
        else:
            raise AssertionError("A consulta confundiu cofre indisponível com chave ausente")
        outcome = test_connection(client, server, UNAVAILABLE)
        report = run(client, server, UNAVAILABLE)
        config = client.call("workspace", workspace=client.ws)["config"]
    assert_clean(data, keys, config, [report, outcome])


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
