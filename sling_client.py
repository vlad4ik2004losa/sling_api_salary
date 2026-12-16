from __future__ import annotations

import json
import logging
import threading
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
from playwright.sync_api import sync_playwright

from config import Settings
from shifts import filter_user_shifts, occurrences_for_range

logger = logging.getLogger(__name__)

APP_SHIFTS_URL = "https://app.getsling.com/shifts"
LOGIN_URL = "https://api.getsling.com/account/login"
LOGIN_HINTS = ("login", "signin", "sign-in", "auth")
TOKEN_KEYS = {
    "token",
    "authToken",
    "accessToken",
    "access_token",
    "authorization",
    "Authorization",
}


class SlingAuthError(RuntimeError):
    pass


class SlingClient:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._lock = threading.Lock()
        self._auth_token: str | None = None
        self._org_cookie: str | None = settings.org_id
        self._token_path = settings.user_data_dir / "token.json"
        self._groups_cache: dict[int, str] | None = None
        self._groups_path = settings.user_data_dir / "groups_cache.json"
        self._org_users_cache: list[dict[str, Any]] | None = None
        self._org_users_path = settings.user_data_dir.parent / "org_users_cache.json"
        self._calendar_cache: dict[str, tuple[float, Any]] = {}

    def dates_range(self, start: datetime, end: datetime) -> str:
        return f"{start.isoformat()}/{end.isoformat()}"

    def login(self, *, headed: bool = False, force: bool = False) -> tuple[str, str | None]:
        return self._ensure_session(headed=headed, force_login=force)

    def get_shifts(
        self,
        window_start: datetime,
        window_end: datetime,
        *,
        user_id: int | None = None,
        headed: bool | None = None,
    ) -> list[dict[str, Any]]:
        raw = self._fetch_calendar(window_start, window_end, headed=headed, retry_login=True)
        target_uid = user_id if user_id is not None else self.settings.user_id
        mine = filter_user_shifts(raw, target_uid)
        groups_map = self.get_groups_map()
        tz = ZoneInfo(self.settings.timezone)
        return occurrences_for_range(mine, tz, window_start, window_end, groups_map=groups_map)

    def _fetch_calendar(
        self,
        window_start: datetime,
        window_end: datetime,
        *,
        headed: bool | None,
        retry_login: bool,
    ) -> Any:
        import time
        cache_key = self.dates_range(window_start, window_end)
        with self._lock:
            cached = self._calendar_cache.get(cache_key)
            if cached and (time.time() - cached[0]) < 120.0:
                return cached[1]

        token, org_cookie = self._ensure_session(headed=headed)
        if token:
            status, payload = self._http_calendar(token, org_cookie, window_start, window_end)
            if status == 200:
                with self._lock:
                    self._calendar_cache[cache_key] = (time.time(), payload)
                return payload
            if status in {401, 403} and retry_login:
                logger.info("Sling returned %s, refreshing session", status)
                self._ensure_session(headed=headed, force_login=True)
                return self._fetch_calendar(
                    window_start, window_end, headed=headed, retry_login=False
                )
            if status not in {401, 403}:
                raise SlingAuthError(f"Sling API {status}: {str(payload)[:300]}")
        if retry_login:
            return self._fetch_calendar_via_browser(window_start, window_end, headed=headed)
        raise SlingAuthError("Sling API відхилив сесію. Запустіть python login.py")

    def _http_calendar(
        self,
        token: str,
        org_cookie: str | None,
        window_start: datetime,
        window_end: datetime,
    ) -> tuple[int, Any]:
        headers = {
            "Authorization": self._authorization_value(token),
            "Accept": "application/json",
            "Content-Type": "application/json",
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36"
            ),
        }
        params = {
            "dates": self.dates_range(window_start, window_end),
            "user-fields": "id",
        }
        cookies = {"org-id": org_cookie or self.settings.org_id}
        with httpx.Client(timeout=30.0) as client:
            response = client.get(
                self.settings.calendar_url,
                headers=headers,
                cookies=cookies,
                params=params,
            )
        try:
            payload: Any = response.json()
        except ValueError:
            payload = response.text
        return response.status_code, payload

    def _authorization_value(self, token: str) -> str:
        cleaned = token.strip()
        if cleaned.lower().startswith("bearer "):
            return cleaned[7:].strip()
        return cleaned

    def _ensure_session(
        self,
        *,
        headed: bool | None = None,
        force_login: bool = False,
    ) -> tuple[str, str | None]:
        with self._lock:
            if not force_login:
                if self._auth_token:
                    return self._auth_token, self._org_cookie
                cached = self._load_cached_token()
                if cached:
                    self._auth_token, self._org_cookie = cached
                    return self._auth_token, self._org_cookie

            token, cookie = self._login_via_api()
            if not token:
                token, cookie = self._authenticate(headed=headed, force_login=force_login)
            self._auth_token = token
            self._org_cookie = cookie or self.settings.org_id
            self._save_cached_token(self._auth_token, self._org_cookie)
            return self._auth_token, self._org_cookie

    def _login_via_api(self) -> tuple[str | None, str | None]:
        email = self.settings.sling_email
        password = self.settings.sling_password
        if not email or not password:
            return None, None
        logger.info("Logging into Sling API as %s", email)
        with httpx.Client(timeout=30.0) as client:
            response = client.post(
                LOGIN_URL,
                json={"email": email, "password": password},
                headers={"Content-Type": "application/json", "Accept": "*/*"},
            )
        if response.status_code >= 400:
            logger.warning("Sling /account/login returned %s", response.status_code)
            return None, None
        token = response.headers.get("authorization") or response.headers.get("Authorization")
        if not token and isinstance(response.json() if response.content else None, dict):
            body = response.json()
            token = self._find_token_in_obj(body)
        org_cookie = response.cookies.get("org-id") or self.settings.org_id
        if not token:
            return None, org_cookie
        return token, org_cookie

    def _authenticate(self, *, headed: bool | None, force_login: bool) -> tuple[str, str | None]:
        settings = self.settings
        settings.user_data_dir.mkdir(parents=True, exist_ok=True)
        headless = settings.headless if headed is None else not headed
        captured: dict[str, str] = {}

        with sync_playwright() as playwright:
            context = playwright.chromium.launch_persistent_context(
                user_data_dir=str(settings.user_data_dir),
                headless=headless,
                viewport={"width": 1280, "height": 800},
                locale="uk-UA",
                args=["--disable-blink-features=AutomationControlled"],
            )
            page = context.pages[0] if context.pages else context.new_page()

            def on_request(request) -> None:
                if "getsling.com" not in request.url:
                    return
                auth = request.headers.get("authorization")
                if auth and "authorization" not in captured:
                    captured["authorization"] = auth

            page.on("request", on_request)
            try:
                page.goto(APP_SHIFTS_URL, wait_until="domcontentloaded", timeout=60_000)
                self._wait_for_api_auth(page, captured)

                if force_login or self._needs_login(page.url):
                    self._fill_login(page)
                    self._wait_for_api_auth(page, captured)

                if self._needs_login(page.url):
                    if headless:
                        context.close()
                        raise SlingAuthError(
                            "Потрібен вхід у Sling. Зупиніть бота і запустіть: python login.py"
                        )
                    logger.info("Waiting for manual Sling login in the browser window")
                    page.wait_for_function(
                        """() => !/login|signin|sign-in|auth/i.test(location.href)""",
                        timeout=180_000,
                    )
                    self._wait_for_api_auth(page, captured)
                cookies = context.cookies()
                org_cookie = next(
                    (c["value"] for c in cookies if c["name"] == "org-id"),
                    settings.org_id,
                )
                token = captured.get("authorization") or self._extract_token(page)
            except PlaywrightTimeoutError as exc:
                context.close()
                raise SlingAuthError("Таймаут під час авторизації в Sling") from exc

            context.close()

        if not token:
            raise SlingAuthError(
                "Не вдалося витягти токен Sling. Запустіть python login.py і увійдіть у акаунт."
            )
        return token, org_cookie

    def _fetch_calendar_via_browser(
        self,
        window_start: datetime,
        window_end: datetime,
        *,
        headed: bool | None,
    ) -> Any:
        settings = self.settings
        settings.user_data_dir.mkdir(parents=True, exist_ok=True)
        headless = settings.headless if headed is None else not headed
        captured: dict[str, str] = {}

        with sync_playwright() as playwright:
            context = playwright.chromium.launch_persistent_context(
                user_data_dir=str(settings.user_data_dir),
                headless=headless,
                viewport={"width": 1280, "height": 800},
                locale="uk-UA",
                args=["--disable-blink-features=AutomationControlled"],
            )
            page = context.pages[0] if context.pages else context.new_page()

            def on_request(request) -> None:
                if "api.getsling.com" not in request.url:
                    return
                auth = request.headers.get("authorization")
                if auth and "authorization" not in captured:
                    captured["authorization"] = auth

            page.on("request", on_request)
            try:
                page.goto(APP_SHIFTS_URL, wait_until="domcontentloaded", timeout=60_000)
                self._wait_for_api_auth(page, captured)
                if self._needs_login(page.url):
                    context.close()
                    raise SlingAuthError(
                        "Потрібен вхід у Sling. Зупиніть бота і запустіть: python login.py"
                    )
                headers = {"Accept": "application/json"}
                if captured.get("authorization"):
                    headers["Authorization"] = captured["authorization"]
                    self._auth_token = captured["authorization"]
                    self._save_cached_token(captured["authorization"], settings.org_id)
                response = context.request.get(
                    settings.calendar_url,
                    params={
                        "dates": self.dates_range(window_start, window_end),
                        "user-fields": "id",
                    },
                    headers=headers,
                )
                status = response.status
                try:
                    payload: Any = response.json()
                except Exception:
                    payload = response.text()
            except PlaywrightTimeoutError as exc:
                context.close()
                raise SlingAuthError("Таймаут під час запиту календаря Sling") from exc
            context.close()

        if status != 200:
            raise SlingAuthError(f"Sling API {status}: {str(payload)[:300]}")
        return payload

    def _wait_for_api_auth(self, page, captured: dict[str, str]) -> None:
        try:
            page.wait_for_event(
                "request",
                predicate=lambda request: (
                    "api.getsling.com" in request.url
                    and bool(request.headers.get("authorization"))
                ),
                timeout=15_000,
            )
        except PlaywrightTimeoutError:
            page.wait_for_timeout(2000)
        if captured.get("authorization"):
            logger.info("Captured Sling Authorization header from browser traffic")

    def _needs_login(self, url: str) -> bool:
        lowered = url.lower()
        return any(hint in lowered for hint in LOGIN_HINTS)

    def _fill_login(self, page) -> None:
        email = self.settings.sling_email
        password = self.settings.sling_password
        if not email or not password:
            return
        email_selector = "input[type='email'], input[name='email'], input[autocomplete='username']"
        password_selector = (
            "input[type='password'], input[name='password'], input[autocomplete='current-password']"
        )
        try:
            page.wait_for_selector(email_selector, timeout=8_000)
            page.fill(email_selector, email)
            page.fill(password_selector, password)
            page.click("button[type='submit']")
            page.wait_for_timeout(2500)
        except PlaywrightTimeoutError:
            logger.warning("Login form not found; relying on saved browser session")

    def _extract_token(self, page) -> str | None:
        storage = page.evaluate(self._storage_dump_script())
        logger.info("Sling storage keys: %s", list((storage or {}).get("keys") or []))
        token = self._find_token_in_obj(storage)
        if token:
            return token
        cookies = page.context.cookies()
        for cookie in cookies:
            if cookie.get("name") in TOKEN_KEYS and cookie.get("value"):
                return cookie["value"]
        return None

    def _storage_dump_script(self) -> str:
        return """
        () => {
          const dump = (store) => {
            const out = {};
            for (let i = 0; i < store.length; i++) {
              const key = store.key(i);
              if (!key) continue;
              const value = store.getItem(key);
              try { out[key] = JSON.parse(value); }
              catch { out[key] = value; }
            }
            return out;
          };
          const local = dump(window.localStorage);
          const session = dump(window.sessionStorage);
          return {
            keys: Object.keys(local).concat(Object.keys(session)),
            localStorage: local,
            sessionStorage: session
          };
        }
        """

    def _find_token_in_obj(self, value: Any, depth: int = 0) -> str | None:
        if value is None or depth > 8:
            return None
        if isinstance(value, str):
            text = value.strip()
            if len(text) > 20 and not text.startswith("{") and not text.startswith("["):
                lowered = text.lower()
                if lowered.startswith("bearer ") or text.startswith("eyJ"):
                    return text
            try:
                parsed = json.loads(text)
            except (TypeError, ValueError, json.JSONDecodeError):
                return None
            return self._find_token_in_obj(parsed, depth + 1)
        if isinstance(value, dict):
            for key, item in value.items():
                if str(key) in TOKEN_KEYS and isinstance(item, str) and len(item) > 8:
                    return item
            for item in value.values():
                found = self._find_token_in_obj(item, depth + 1)
                if found:
                    return found
        if isinstance(value, list):
            for item in value:
                found = self._find_token_in_obj(item, depth + 1)
                if found:
                    return found
        return None

    def _load_cached_token(self) -> tuple[str, str] | None:
        import os
        env_token = os.getenv("SLING_TOKEN", "").strip()
        if env_token:
            return env_token, self.settings.org_id

        path = self._token_path
        if not path.exists():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            token = data.get("token")
            cookie = data.get("org_cookie") or self.settings.org_id
            if token:
                return token, cookie
        except (OSError, json.JSONDecodeError, TypeError):
            return None
        return None

    def _save_cached_token(self, token: str, org_cookie: str | None) -> None:
        path: Path = self._token_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps({"token": token, "org_cookie": org_cookie}, indent=2),
            encoding="utf-8",
        )

    def get_groups_map(self) -> dict[int, str]:
        with self._lock:
            if self._groups_cache is not None:
                return self._groups_cache
            cached = self._load_cached_groups()
            if cached is not None:
                self._groups_cache = cached
                return cached

        try:
            token, org_cookie = self._ensure_session()
            headers = {
                "Authorization": self._authorization_value(token),
                "Accept": "application/json",
            }
            cookies = {"org-id": org_cookie or self.settings.org_id}
            with httpx.Client(timeout=15.0) as client:
                res = client.get("https://api.getsling.com/v1/groups", headers=headers, cookies=cookies)
            if res.status_code == 200:
                groups_list = res.json()
                gmap = {
                    int(g["id"]): str(g["name"])
                    for g in groups_list
                    if isinstance(g, dict) and "id" in g and "name" in g
                }
                self._save_cached_groups(gmap)
                with self._lock:
                    self._groups_cache = gmap
                return gmap
        except Exception as exc:
            logger.warning("Failed to fetch Sling groups: %s", exc)

        return {}

    def _load_cached_groups(self) -> dict[int, str] | None:
        path = self._groups_path
        if not path.exists():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return {int(k): str(v) for k, v in data.items()}
        except (OSError, json.JSONDecodeError, TypeError, ValueError):
            return None
        return None

    def _save_cached_groups(self, groups: dict[int, str]) -> None:
        path = self._groups_path
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            path.write_text(
                json.dumps(groups, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except OSError:
            pass

    def get_org_users(self, force_refresh: bool = False) -> list[dict[str, Any]]:
        with self._lock:
            if not force_refresh and self._org_users_cache is not None:
                return self._org_users_cache
            if not force_refresh:
                cached = self._load_cached_org_users()
                if cached is not None:
                    self._org_users_cache = cached
                    return cached

        try:
            token, org_cookie = self._ensure_session()
            headers = {
                "Authorization": self._authorization_value(token),
                "Accept": "application/json",
            }
            cookies = {"org-id": org_cookie or self.settings.org_id}
            with httpx.Client(timeout=20.0) as client:
                res = client.get(
                    f"https://api.getsling.com/v1/{self.settings.org_id}/users",
                    headers=headers,
                    cookies=cookies,
                )
            if res.status_code == 200:
                users_list = res.json()
                if isinstance(users_list, list):
                    self._save_cached_org_users(users_list)
                    with self._lock:
                        self._org_users_cache = users_list
                    return users_list
        except Exception as exc:
            logger.warning("Failed to fetch Sling org users: %s", exc)

        return self._load_cached_org_users() or []

    def _load_cached_org_users(self) -> list[dict[str, Any]] | None:
        path = self._org_users_path
        if not path.exists():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return data
        except Exception:
            return None
        return None

    def _save_cached_org_users(self, users: list[dict[str, Any]]) -> None:
        path = self._org_users_path
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            path.write_text(
                json.dumps(users, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except OSError:
            pass

    def get_current_user(self) -> dict[str, Any] | None:
        try:
            token, org_cookie = self._ensure_session()
            headers = {
                "Authorization": self._authorization_value(token),
                "Accept": "application/json",
            }
            cookies = {"org-id": org_cookie or self.settings.org_id}
            with httpx.Client(timeout=15.0) as client:
                res = client.get(
                    f"https://api.getsling.com/v1/{self.settings.org_id}/account/session",
                    headers=headers,
                    cookies=cookies,
                )
            if res.status_code == 200:
                data = res.json()
                if isinstance(data, dict):
                    return data.get("user")
        except Exception as exc:
            logger.warning("Failed to get current Sling user from session: %s", exc)
        return None


