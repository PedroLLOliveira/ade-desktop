"""Check two TypeScript roots and a GDB session using the actual desktop."""

import os
import subprocess
import tempfile
from pathlib import Path

from desktop import ROOT, cli, testing

LSP = os.environ.get("LSP_BIN", str(ROOT / ".local/tools/node_modules/.bin/typescript-language-server"))


def exercise(driver, data):
    roots = [data / "alfa", data / "beta"]
    for root, name in zip(roots, ("missingAlpha", "missingBeta")):
        root.mkdir()
        (root / "main.ts").write_text(f"export const value = {name}\n")
        (root / "tsconfig.json").write_text('{"compilerOptions":{"strict":true}}')
    (roots[0] / "program.c").write_text(
        "int main(void) {\n  int answer = 21;\n  answer *= 2;\n  return answer == 42 ? 0 : 1;\n}\n"
    )
    subprocess.run(["gcc", "-O0", "-g", "-o", "example", "program.c"], cwd=roots[0], check=True)
    workspace = cli("open", roots=list(map(str, roots)))["id"]
    cli("trust", workspace=workspace, trusted=True)
    cli("saveConfig", workspace=workspace, config={"adapters": [
        {"id": "ts", "name": "TypeScript", "kind": "lsp", "extensions": ["ts"],
         "command": [LSP, "--stdio"]},
        {"id": "gdb", "name": "GDB", "kind": "dap",
         "command": ["gdb", "-nx", "--quiet", "-i=dap"],
         "options": {"stopAtBeginningOfMainSubprogram": False}},
    ]})
    cli("saveState", workspace=workspace, key="layout", data={
        "tabs": [{"root": 0, "path": "main.ts"}, {"root": 1, "path": "main.ts"},
                 {"root": 0, "path": "program.c"}],
        "active": "0:main.ts", "bottom": "problems", "showBottom": True,
    })
    driver.start()
    driver.screen(1480, 925)
    rows = "Array.from(document.querySelectorAll('.log-line'),r=>r.innerText)"
    buffer = "document.querySelector('.cm-content')?.textContent"
    alpha = "s=>s.includes('[1 · alfa]') && s.includes('missingAlpha')"
    beta = "s=>s.includes('[2 · beta]') && s.includes('missingBeta')"
    driver.wait(f"{rows}.some({alpha})", 25)
    driver.js("""document.querySelectorAll('.file-tab[title="main.ts"]')[1].click()""")
    driver.wait(f"{buffer}?.includes('missingBeta')")
    driver.wait(f"{rows}.some({beta})", 25)
    assert not driver.js(f"return {rows}.some(s=>s.includes('[1 · alfa]') && s.includes('missingBeta'))")
    driver.js("Array.from(document.querySelectorAll('.log-line')).find(r=>r.innerText.includes('missingAlpha')).click()")
    driver.wait(f"{buffer}?.includes('missingAlpha')")
    driver.focus(".cm-content")
    driver.key("\ue009", "a")
    driver.type_keys("export const value = 17")
    driver.wait(f"!{rows}.some({alpha})")
    assert driver.js(f"return {rows}.some({beta})")
    assert "missingAlpha" in (roots[0] / "main.ts").read_text()
    driver.key("\ue009", "s")
    driver.wait("!document.querySelector('.file-tab.selected .dirty')")
    assert "17" in (roots[0] / "main.ts").read_text()
    (roots[0] / "main.ts").write_text("export const value = missingAlpha\n")
    driver.wait(f"{rows}.some({alpha})", 15)
    driver.key("\ue009", "k")
    driver.wait("!!document.querySelector('.palette input')")
    driver.text(".palette input", "Reiniciar servidor de linguagem")
    driver.click(".palette-list .current")
    driver.wait("document.body.innerText.includes('Servidor de linguagem reiniciado')", 20)
    driver.wait(f"{rows}.some({alpha}) && {rows}.some({beta})", 20)
    print("OK editor, arquivo em disco, dois diagnósticos independentes e reinício do LSP")
    driver.click('.file-tab[title="program.c"]')
    driver.click('nav [title="Depurar"]')
    program = '.debug input[placeholder="Arquivo aberto"]'
    lines = '.debug input[placeholder="8, 16"]'
    driver.wait(f"!!document.querySelector('{program}')")
    driver.text(program, "example")
    for line in (3, 4):
        driver.text(lines, str(line))
        driver.button("Depurar arquivo")
        driver.wait(f"document.querySelector('.stack-frame')?.innerText.includes('main · {line}')", 20)
        driver.click('.debug [title="Parar"]')
        driver.wait(f"document.querySelector('{lines}').value === '' && !document.querySelector('.stack-frame')")
    assert driver.js(f"return {rows}.some({alpha}) && {rows}.some({beta})")
    print("OK dois reinícios de depuração, limpeza de pontos de parada e LSP ativo na janela")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-tools-") as tmp, testing(Path(tmp)) as driver:
        exercise(driver, Path(tmp))
