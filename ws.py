"""Minimal Home Assistant WebSocket helper (URL und Token-Datei aus config.json)."""
import asyncio, json, pathlib, aiohttp

_CFG = json.loads(pathlib.Path(__file__).with_name("config.json").read_text())
URL = _CFG.get("ha_url", "http://localhost:8123").rstrip("/").replace("http", "ws", 1) + "/api/websocket"
TOKEN = pathlib.Path(_CFG.get("token_file", "~/.ha_token")).expanduser().read_text().strip()


async def _run(commands):
    out = []
    async with aiohttp.ClientSession() as s, s.ws_connect(URL, max_msg_size=0) as ws:
        await ws.receive_json()
        await ws.send_json({"type": "auth", "access_token": TOKEN})
        assert (await ws.receive_json())["type"] == "auth_ok"
        for i, cmd in enumerate(commands, 1):
            await ws.send_json({"id": i, **cmd})
            while True:
                m = await ws.receive_json()
                if m.get("id") == i:
                    out.append(m)
                    break
    return out


def call(*commands):
    return asyncio.run(_run(list(commands)))
