"""
run_all.py — One-click launcher:
Automatically starts the SSH HTTPS tunnel, extracts the tunnel URL,
updates .env, and starts the bot with the Mini App server.
"""

from __future__ import annotations

import asyncio
import os
import re
import subprocess
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def start_ssh_tunnel(url_event: threading.Event, container: dict) -> subprocess.Popen:
    """Runs ssh tunnel in background and captures the generated https URL."""
    cmd = [
        "ssh",
        "-o", "StrictHostKeyChecking=no",
        "-o", "ServerAliveInterval=30",
        "-R", "80:127.0.0.1:8765",
        "nokey@localhost.run",
    ]
    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            encoding="utf-8",
            errors="replace",
        )
    except Exception as exc:
        print(f"[TUNNEL ERROR] Could not start SSH: {exc}")
        url_event.set()
        return None

    def _reader():
        for line in proc.stdout:
            clean = line.strip()
            if clean:
                print(f"[Tunnel] {clean}")
            m = re.search(r"(https://[a-zA-Z0-9\.\-]+\.lhr\.life)", clean)
            if m and not url_event.is_set():
                container["url"] = m.group(1)
                url_event.set()

    t = threading.Thread(target=_reader, daemon=True)
    t.start()
    return proc


def update_env_file(url: str) -> None:
    """Updates WEBAPP_URL in .env file."""
    env_path = ROOT / ".env"
    if not env_path.exists():
        return
    text = env_path.read_text(encoding="utf-8")
    if "WEBAPP_URL=" in text:
        text = re.sub(r"WEBAPP_URL=.*", f"WEBAPP_URL={url}", text)
    else:
        text += f"\nWEBAPP_URL={url}\n"
    env_path.write_text(text, encoding="utf-8")
    print(f"[Launcher] Updated .env with WEBAPP_URL={url}")


def main():
    print("=" * 60)
    print("  SLING BOT + MINI APP — AUTO LAUNCHER")
    print("=" * 60)
    print("[1/3] Запускаю автоматичний HTTPS тунель...")

    url_event = threading.Event()
    container = {"url": None}
    proc = start_ssh_tunnel(url_event, container)

    print("[2/3] Очікую генерацію HTTPS посилання від localhost.run (до 10 сек)...")
    url_event.wait(timeout=10)

    url = container.get("url")
    if url:
        print(f"\n" + "=" * 60)
        print(f"  ✅ ТУНЕЛЬ ГОТОВИЙ:")
        print(f"  {url}")
        print("=" * 60 + "\n")
        update_env_file(url)
        os.environ["WEBAPP_URL"] = url
    else:
        print("[!] Не вдалося отримати URL тунелю автоматично, запускаю з наявним у .env")

    print("[3/3] Запускаю Telegram бота та API сервер...\n")

    # Now import and run bot
    try:
        import bot
        if url:
            bot.WEBAPP_URL = url
            bot.IS_HTTPS_WEBAPP = True
        asyncio.run(bot.main())
    except KeyboardInterrupt:
        print("\nЗупинка бота...")
    finally:
        if proc and proc.poll() is None:
            proc.terminate()
            print("Тунель зупинено.")


if __name__ == "__main__":
    main()
