from __future__ import annotations

import json
import logging
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
logger = logging.getLogger(__name__)


@dataclass
class UserProfile:
    telegram_id: int
    telegram_username: str | None = None
    telegram_name: str | None = None
    sling_user_id: int | None = None
    sling_name: str | None = None
    sling_email: str | None = None
    base_salary: float = 0.0
    currency: str = "$"
    contract_hours: float = 144.0
    target_salary: float = 0.0
    bonus_pct: int = 0

    @property
    def is_linked(self) -> bool:
        return self.sling_user_id is not None and self.sling_user_id > 0

    @property
    def hourly_rate(self) -> float:
        if self.contract_hours > 0 and self.base_salary > 0:
            return round(self.base_salary / self.contract_hours, 3)
        return 0.0

    def to_salary_config(self) -> dict[str, Any]:
        return {
            "base_salary": self.base_salary,
            "currency": self.currency,
            "contract_hours": self.contract_hours,
            "target_salary": self.target_salary,
            "bonus_pct": self.bonus_pct,
        }

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> UserProfile:
        return cls(
            telegram_id=int(data["telegram_id"]),
            telegram_username=data.get("telegram_username"),
            telegram_name=data.get("telegram_name"),
            sling_user_id=int(data["sling_user_id"]) if data.get("sling_user_id") else None,
            sling_name=data.get("sling_name"),
            sling_email=data.get("sling_email"),
            base_salary=float(data.get("base_salary", 0.0) or 0.0),
            currency=str(data.get("currency", "$") or "$"),
            contract_hours=float(data.get("contract_hours", 144.0) or 144.0),
            target_salary=float(data.get("target_salary", 0.0) or 0.0),
            bonus_pct=int(data.get("bonus_pct", 0) or 0),
        )


class UserStorage:
    def __init__(self, storage_dir: Path | None = None) -> None:
        self.storage_dir = storage_dir or (ROOT / "user_data" / "users")
        self.storage_dir.mkdir(parents=True, exist_ok=True)
        self.org_cache_file = ROOT / "user_data" / "org_users_cache.json"

    def _user_file(self, telegram_id: int) -> Path:
        return self.storage_dir / f"{telegram_id}.json"

    def get_user(
        self,
        telegram_id: int,
        username: str | None = None,
        full_name: str | None = None,
    ) -> UserProfile:
        path = self._user_file(telegram_id)
        if path.exists():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                profile = UserProfile.from_dict(data)
                changed = False
                if username and profile.telegram_username != username:
                    profile.telegram_username = username
                    changed = True
                if full_name and profile.telegram_name != full_name:
                    profile.telegram_name = full_name
                    changed = True
                if changed:
                    self.save_user(profile)
                return profile
            except Exception as exc:
                logger.warning("Failed to read user profile %s: %s", telegram_id, exc)

        # Create new profile with zero salary by default (user inputs their own)
        profile = UserProfile(
            telegram_id=telegram_id,
            telegram_username=username,
            telegram_name=full_name,
        )

        self.save_user(profile)
        return profile

    def save_user(self, profile: UserProfile) -> None:
        path = self._user_file(profile.telegram_id)
        try:
            path.write_text(
                json.dumps(profile.to_dict(), ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except Exception as exc:
            logger.error("Failed to save user profile %s: %s", profile.telegram_id, exc)

    def bind_sling(
        self,
        telegram_id: int,
        sling_user_id: int,
        sling_name: str,
        sling_email: str | None = None,
    ) -> UserProfile:
        profile = self.get_user(telegram_id)
        profile.sling_user_id = sling_user_id
        profile.sling_name = sling_name
        profile.sling_email = sling_email
        self.save_user(profile)
        return profile

    def unbind_sling(self, telegram_id: int) -> UserProfile:
        profile = self.get_user(telegram_id)
        profile.sling_user_id = None
        profile.sling_name = None
        profile.sling_email = None
        self.save_user(profile)
        return profile

    def update_salary(
        self,
        telegram_id: int,
        *,
        base_salary: float | None = None,
        currency: str | None = None,
        contract_hours: float | None = None,
        target_salary: float | None = None,
        bonus_pct: int | None = None,
    ) -> UserProfile:
        profile = self.get_user(telegram_id)
        if base_salary is not None:
            profile.base_salary = base_salary
        if currency is not None:
            profile.currency = currency
        if contract_hours is not None:
            profile.contract_hours = contract_hours
        if target_salary is not None:
            profile.target_salary = target_salary
        if bonus_pct is not None:
            profile.bonus_pct = bonus_pct
        self.save_user(profile)
        return profile

    def save_org_users_cache(self, users: list[dict[str, Any]]) -> None:
        try:
            self.org_cache_file.parent.mkdir(parents=True, exist_ok=True)
            self.org_cache_file.write_text(
                json.dumps(users, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except Exception as exc:
            logger.warning("Failed to save org users cache: %s", exc)

    def load_org_users_cache(self) -> list[dict[str, Any]]:
        if not self.org_cache_file.exists():
            return []
        try:
            data = json.loads(self.org_cache_file.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return data
        except Exception:
            pass
        return []

    def search_org_users(
        self,
        query: str,
        org_users: list[dict[str, Any]] | None = None,
    ) -> list[dict[str, Any]]:
        users = org_users or self.load_org_users_cache()
        q = query.strip().lower()
        if not q:
            active = [u for u in users if u.get("active", True)]
            active.sort(key=lambda u: f"{u.get('name', '')} {u.get('lastname', '')}".strip().lower())
            return active[:15]

        def normalize(text: str) -> str:
            t = text.lower()
            replacements = {
                "і": "i", "ї": "i", "и": "y", "е": "e", "є": "e", "а": "a", "о": "o",
                "у": "u", "в": "v", "к": "k", "м": "m", "н": "n", "т": "t", "р": "r",
                "с": "s", "д": "d", "л": "l", "п": "p", "б": "b", "г": "h", "ґ": "g",
                "з": "z", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch", "я": "ya",
                "ю": "yu", "ж": "zh", "х": "kh", "ф": "f", "ь": "", "ъ": "",
                "'": "", "’": "", "`": "",
            }
            res = []
            for char in t:
                res.append(replacements.get(char, char))
            clean = "".join(res)
            # also normalize common alternate spellings: ts <-> c, y <-> i
            return clean

        norm_q = normalize(q)
        norm_q_c = norm_q.replace("ts", "c")
        matches = []
        for u in users:
            first = str(u.get("name") or "")
            last = str(u.get("lastname") or "")
            email = str(u.get("email") or "")
            full = f"{first} {last}".strip()

            full_lower = full.lower()
            email_lower = email.lower()
            norm_full = normalize(full)
            norm_full_c = norm_full.replace("ts", "c")

            if (
                q in full_lower
                or q in email_lower
                or norm_q in norm_full
                or norm_q_c in norm_full_c
                or any(w.startswith(norm_q) or w.startswith(norm_q_c) for w in norm_full.split())
                or any(w.startswith(norm_q) or w.startswith(norm_q_c) for w in norm_full_c.split())
            ):
                matches.append(u)

        matches.sort(
            key=lambda u: (
                not u.get("active", True),
                f"{u.get('name', '')} {u.get('lastname', '')}".strip().lower(),
            )
        )
        return matches[:10]
