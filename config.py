from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")


def _bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    telegram_bot_token: str | None
    org_id: str
    user_id: int
    sling_email: str | None
    sling_password: str | None
    agent_id: str
    timezone: str
    schedule_days_ahead: int
    headless: bool
    user_data_dir: Path
    webapp_url: str | None = None

    @property
    def calendar_url(self) -> str:
        return (
            f"https://api.getsling.com/v1/{self.org_id}/calendar/"
            f"{self.org_id}/users/{self.user_id}"
        )


def load_settings() -> Settings:
    agent_id = os.getenv("SLING_AGENT_ID", "default").strip() or "default"
    user_data_dir = ROOT / "user_data" / agent_id
    webapp_url = os.getenv("WEBAPP_URL", "").strip() or None
    return Settings(
        telegram_bot_token=os.getenv("TELEGRAM_BOT_TOKEN", "").strip() or None,
        org_id=os.getenv("SLING_ORG_ID", "896606").strip() or "896606",
        user_id=int(os.getenv("SLING_USER_ID", "28203851")),
        sling_email=os.getenv("SLING_USER_EMAIL", "").strip() or None,
        sling_password=os.getenv("SLING_USER_PASSWORD", "").strip() or None,
        agent_id=agent_id,
        timezone=os.getenv("TIMEZONE", "Europe/Kyiv").strip() or "Europe/Kyiv",
        schedule_days_ahead=int(os.getenv("SCHEDULE_DAYS_AHEAD", "42")),
        headless=_bool("HEADLESS", True),
        user_data_dir=user_data_dir,
        webapp_url=webapp_url,
    )


SALARY_CONFIG_FILE = ROOT / "user_data" / "salary_config.json"


def load_salary_config(telegram_id: int | None = None) -> dict[str, Any]:
    if telegram_id is not None:
        from user_storage import UserStorage
        profile = UserStorage().get_user(telegram_id)
        return profile.to_salary_config()

    import json
    data: dict[str, Any] = {}
    if SALARY_CONFIG_FILE.exists():
        try:
            raw = json.loads(SALARY_CONFIG_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                data = raw
        except Exception:
            data = {}
    try:
        env_base = float(os.getenv("BASE_SALARY", "0").strip() or 0)
    except ValueError:
        env_base = 0.0
    env_curr = os.getenv("SALARY_CURRENCY", "$").strip() or "$"
    return {
        "base_salary": float(data.get("base_salary", env_base) or 0.0),
        "currency": str(data.get("currency", env_curr) or "$"),
        "contract_hours": float(data.get("contract_hours", 144) or 144.0),
        "target_salary": float(data.get("target_salary", 0.0) or 0.0),
    }


def save_salary_config(
    base_salary: float | None = None,
    currency: str | None = None,
    contract_hours: float | None = None,
    target_salary: float | None = None,
    telegram_id: int | None = None,
) -> None:
    if telegram_id is not None:
        from user_storage import UserStorage
        UserStorage().update_salary(
            telegram_id,
            base_salary=base_salary,
            currency=currency,
            contract_hours=contract_hours,
            target_salary=target_salary,
        )
        return

    import json
    cfg = load_salary_config()
    if base_salary is not None:
        cfg["base_salary"] = base_salary
    if currency is not None:
        cfg["currency"] = currency
    if contract_hours is not None:
        cfg["contract_hours"] = contract_hours
    if target_salary is not None:
        cfg["target_salary"] = target_salary

    SALARY_CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    SALARY_CONFIG_FILE.write_text(
        json.dumps(cfg, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

