"""Drive the installed Windows executable with the runner's Microsoft Edge WebDriver."""

import json
import os
import shutil
import socket
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def run_windows(env, data, reopen):
    exe = shutil.which("msedgedriver") or Path(r"C:\SeleniumWebDrivers\EdgeDriver\msedgedriver.exe")
    assert Path(exe).is_file(), "Edge WebDriver indisponível"
    print(subprocess.check_output([exe, "--version"], text=True).strip(), flush=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    args = [exe, "--port=" + str(port)]
    script = Path(__file__).with_name("native-journey.js").read_text(encoding="utf-8")
    driver = subprocess.Popen(args, env=env)
    url = f"http://127.0.0.1:{port}"
    def request(route, body=None, method=None):
        payload = None if body is None else json.dumps(body).encode()
        req = Request(url + route, payload, headers={"Content-Type": "application/json"}, method=method)
        try:
            with urlopen(req, timeout=150) as res:
                return json.load(res)["value"]
        except HTTPError as error:
            message = json.loads(error.read())["value"]["message"]
            raise RuntimeError(message[:560]) from None

    session = None
    try:
        for _ in range(60):
            try:
                request("/status")
                break
            except OSError:
                time.sleep(.15)
        result = request("/session", {"capabilities": {"alwaysMatch": {
            "browserName": "webview2", "ms:edgeOptions": {"binary": env["ADE_APP"]},
        }}})
        session = "/session/" + result["sessionId"]
        url += session
        version = result["capabilities"]["browserVersion"]
        request("/timeouts", {"script": 135000})
        scale, width, height = (1.5, 1024, 680) if reopen else (1, 1280, 800)
        request("/ms/cdp/execute", {"cmd": "Emulation.setDeviceMetricsOverride",
                                    "params": {"width": width, "height": height,
                                               "deviceScaleFactor": scale, "mobile": False}})
        report = request("/execute/async", {
            "script": script + """
              const finish = arguments[arguments.length - 1]
              nativeJourney(arguments[0], false)
                .then(value => finish({value}), error => finish({error:String(error)}))
            """, "args": [reopen],
        })
        if "value" in report:
            assert report["value"]["scale"] == scale and report["value"]["width"] == width
            report["value"]["product"] = version
        return report
    finally:
        if session:
            request("", method="DELETE")
        driver.terminate()
        driver.wait(timeout=10)
