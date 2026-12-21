"""Verify a standalone SDK provider from the settings screen without a model service."""

import os

from desktop import Path, cli, json, tempfile, testing
from sdk import SDK


def exercise(d):
    ws = cli("sample")["id"]
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["adapters"] = []
    cli("saveConfig", workspace=ws, config=cfg)
    d.start()
    d.click('nav [title="Configurações"]')
    d.button("Adaptadores")
    d.button("Criar adaptador")
    d.button("JSON")
    secret = "DADO_SENSIVEL_DE_TESTE"
    provider = SDK / "provider.mjs"
    if external := os.environ.get("ADE_EXTERNAL_PROVIDER"):
        provider = Path(external)

    def save(command):
        d.text(
            ".raw-area textarea",
            json.dumps(
                {
                    "id": "independente",
                    "name": "Provedor independente",
                    "kind": "provider",
                    "command": command,
                }
            ),
        )
        d.button("Salvar")
        d.wait("!document.querySelector('.edit-head .warning')")

    def probe(message):
        d.button("Verificar adaptador")
        d.button("Consultar manifesto")
        d.wait(
            f"document.querySelector('.adapter-probe')?.innerText.includes({json.dumps(message)})",
            16,
        )
        assert secret not in d.js(
            "return document.querySelector('.adapter-probe').innerText"
        )
        d.key("\ue00c")
        d.wait("!document.querySelector('.adapter-probe')")

    save(["ade-executavel-ausente", secret])
    probe("Executável ausente")
    save(
        ["node", "-e", "console.error(process.argv[1]); process.exit(4)", "--", secret]
    )
    probe("Falha ao consultar o adaptador")
    save(
        [
            "node",
            "-e",
            'console.log(JSON.stringify({version:2,kind:"provider",name:"v2"}))',
            "--",
        ]
    )
    probe("Manifesto incompatível")
    save(
        [
            "node",
            "-e",
            'console.log(JSON.stringify({version:1,kind:"provider",name:"v1",capabilities:[],access:[]}))',
            "--",
        ]
    )
    probe("Nenhuma capacidade anunciada")
    save(["node", "-e", "setTimeout(()=>{},60000)", "--", secret])
    probe("não respondeu em 10 segundos")
    save(["node", str(provider)])
    probe("SDK v1")
    result = cli(
        "start",
        workspace=ws,
        runtime="independente",
        model="contador",
        mode="read",
        prompt="Conta duas palavras.",
    )
    assert result["run"]["status"] == "completed", result
    d.button("Desativar adaptador")
    d.wait(
        "[...document.querySelectorAll('.edit-head button')].some(b=>b.textContent==='Ativar adaptador')"
    )
    blocked = d.call(
        "start",
        workspace=ws,
        runtime="independente",
        mode="read",
        prompt="Use o adaptador.",
    )
    assert blocked["status"] == "blocked", blocked
    d.button("Ativar adaptador")
    d.wait(
        "[...document.querySelectorAll('.edit-head button')].some(b=>b.textContent==='Desativar adaptador')"
    )
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["adapters"] = []
    cli("saveConfig", workspace=ws, config=cfg)
    assert cli("details", id=result["run"]["id"])["result"] == result["result"]
    print(
        "OK cadastro, diagnóstico, correção, ativação, desativação, remoção e preservação do histórico"
    )


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-adapters-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        exercise(driver)
