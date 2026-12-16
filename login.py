from __future__ import annotations

from config import load_settings
from sling_client import SlingAuthError, SlingClient


def main() -> None:
    settings = load_settings()
    client = SlingClient(settings)
    print("Відкриваю браузер для входу в Sling.")
    print("Увійдіть у свій акаунт і дочекайтесь календаря змін.")
    print("Не закривайте вікно, поки скрипт сам не напише, що сесію збережено.")
    try:
        token, cookie = client.login(headed=True, force=True)
    except SlingAuthError as exc:
        raise SystemExit(str(exc)) from exc
    print("Сесію збережено.")
    print(f"Профіль: {settings.user_data_dir}")
    print(f"org-id: {cookie}")
    print(f"token length: {len(token)}")


if __name__ == "__main__":
    main()
