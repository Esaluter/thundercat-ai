"""Single BotHost HTTP process. Never read the local developer .env."""
import hashlib
import logging
import os
import signal
from uuid import uuid4
import threading
from pathlib import Path

from backend.config import atomic_json
from backend.launch import launcher_lock
from backend.server import create_server
from backend.service import Service


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    env = dict(os.environ)
    runtime = Path(env.get("THUNDERCAT_RUNTIME_DIR", "/app/data/thundercat"))
    if not runtime.is_absolute() or env.get("THUNDERCAT_MOCK") == "1":
        raise SystemExit("Invalid production settings")
    live = env.get("GIGACHAT_ENABLE_FREE_REQUESTS", "").lower() == "true"
    with launcher_lock(runtime / "server.lock"):
        path = runtime / "budget.json"
        if not path.exists():
            if live:
                raise SystemExit("Missing persistent budget. Check volume before enabling AI.")
            atomic_json(path, {"day": "", "daily": 0, "sessions": {}})
        marker = runtime / "volume-id"
        if not marker.exists():
            marker.write_text(uuid4().hex[:12], encoding="ascii")
        logging.info("Storage fingerprint=%s", hashlib.sha256(marker.read_bytes()).hexdigest()[:12])
        env["THUNDERCAT_PUBLIC"] = "1"
        service = Service(env, runtime)
        if service.budget.broken:
            raise SystemExit("Invalid persistent budget")
        with create_server(int(env["PORT"]), service, {"https://esaluter.github.io"}, public=True) as server:
            signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=server.shutdown, daemon=True).start())
            logging.info("HTTP ready port=%s daily=%s test=%s provider=%s sheets=%s",
                         server.server_port, service.budget.metrics("", service.config.view())["daily"],
                         service.outbox.test, service.provider.error or "configured", service.gateway.enabled)
            service.start()
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
            finally:
                server.server_close()
                service.close()


if __name__ == "__main__":
    main()
