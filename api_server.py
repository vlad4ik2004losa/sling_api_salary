"""
api_server.py — Lightweight aiohttp API server for the Telegram Mini App.

Serves:
  GET  /                   → webapp/index.html
  GET  /api/me             → current user profile (name, salary, etc.)
  GET  /api/schedule       → shifts for the requested period
  GET  /api/salary         → salary calculation for current/prev pay period
  POST /api/save_salary    → update user's salary config

Authentication: Telegram initData HMAC validation (Bot API standard).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import urllib.parse
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from aiohttp import web

from config import load_settings
from shifts import (
    calculate_pay_period_stats,
    calculate_target_plan,
    get_pay_period_window,
)
from sling_client import SlingClient
from user_storage import UserStorage

logger = logging.getLogger("api-server")

# ---------------------------------------------------------------------------
# Globals (initialised externally before start)
# ---------------------------------------------------------------------------
_settings = load_settings()
_tz = ZoneInfo(_settings.timezone)
_storage: UserStorage | None = None
_client: SlingClient | None = None


def init(storage: UserStorage, sling_client: SlingClient) -> None:
    """Call this once from bot.py before starting the server."""
    global _storage, _client
    _storage = storage
    _client = sling_client


# ---------------------------------------------------------------------------
# Telegram initData validation
# ---------------------------------------------------------------------------

def _validate_init_data(init_data_raw: str, bot_token: str) -> dict | None:
    """
    Validates Telegram WebApp initData.
    Returns parsed user dict on success, None on failure.
    Reference: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
    """
    try:
        parsed = dict(urllib.parse.parse_qsl(init_data_raw, keep_blank_values=True))
        received_hash = parsed.pop("hash", None)
        if not received_hash:
            return None

        # Sort keys alphabetically, build check_string
        data_check_string = "\n".join(
            f"{k}={v}" for k, v in sorted(parsed.items())
        )

        secret_key = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
        expected_hash = hmac.new(secret_key, data_check_string.encode(), hashlib.sha256).hexdigest()


        if not hmac.compare_digest(received_hash, expected_hash):
            return None

        user_json = parsed.get("user")
        if not user_json:
            return None

        return json.loads(user_json)
    except Exception as exc:
        logger.warning("initData validation error: %s", exc)
        return None


def _get_telegram_id(request: web.Request) -> int | None:
    """Extract & validate Telegram user from initData, fallback to ?uid or default profile."""
    init_data_raw = (
        request.headers.get("X-Telegram-Init-Data")
        or request.rel_url.query.get("initData")
        or ""
    )

    if init_data_raw:
        user = _validate_init_data(init_data_raw, _settings.telegram_bot_token)
        if user and user.get("id"):
            return int(user["id"])

    # Fallback: URL param or custom header (for browser testing / Telegram Desktop)
    uid_str = (
        request.rel_url.query.get("uid")
        or request.headers.get("X-Telegram-User-Id")
        or ""
    ).strip()
    if uid_str.isdigit():
        uid = int(uid_str)
        if _storage:
            profile = _storage.get_user(uid)
            if profile.is_linked:
                return uid

    return None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _cors_headers() -> dict:
    return {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type,X-Telegram-Init-Data",
    }


def _json_response(data, status: int = 200) -> web.Response:
    return web.Response(
        text=json.dumps(data, ensure_ascii=False, default=str),
        content_type="application/json",
        status=status,
        headers=_cors_headers(),
    )


def _error(msg: str, status: int = 400) -> web.Response:
    return _json_response({"error": msg}, status=status)


def _fmt_h(h: float) -> str:
    if h == 0:
        return "0 год"
    return f"{int(h)} год" if h == int(h) else f"{h:.1f} год"


# ---------------------------------------------------------------------------
# Route handlers
# ---------------------------------------------------------------------------

async def handle_static(request: web.Request) -> web.Response:
    """Serve the Mini App HTML file."""
    webapp_path = Path(__file__).parent / "webapp" / "index.html"
    if not webapp_path.exists():
        return web.Response(text="Mini App not found", status=404)
    html = webapp_path.read_text(encoding="utf-8")
    return web.Response(
        text=html,
        content_type="text/html",
        charset="utf-8",
        headers=_cors_headers(),
    )


async def handle_options(request: web.Request) -> web.Response:
    return web.Response(status=204, headers=_cors_headers())


async def handle_me(request: web.Request) -> web.Response:
    """Return current user profile."""
    telegram_id = _get_telegram_id(request)
    if not telegram_id:
        return _error("Unauthorized", 401)

    user = _storage.get_user(telegram_id)
    if not user.is_linked:
        return _error("User not linked to Sling", 403)

    return _json_response({
        "telegram_id": user.telegram_id,
        "sling_name": user.sling_name,
        "sling_email": user.sling_email,
        "base_salary": user.base_salary,
        "currency": user.currency,
        "contract_hours": user.contract_hours,
        "hourly_rate": user.hourly_rate,
        "target_salary": user.target_salary,
        "bonus_pct": user.bonus_pct,
    })


async def handle_schedule(request: web.Request) -> web.Response:
    """
    Return schedule for requested period.
    Query params:
      period = "today" | "week" | "month" | "pay_cur" | "pay_prev"
    """
    telegram_id = _get_telegram_id(request)
    if not telegram_id:
        return _error("Unauthorized", 401)

    user = _storage.get_user(telegram_id)
    if not user.is_linked:
        return _error("User not linked to Sling", 403)

    period = request.rel_url.query.get("period", "week")
    now = datetime.now(_tz)
    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)

    if period == "today":
        start = today_start
        end = start + timedelta(days=1)
    elif period == "week":
        monday = today_start - timedelta(days=today_start.weekday())
        start = monday
        end = monday + timedelta(days=7)
    elif period == "month":
        start = today_start.replace(day=1)
        if start.month == 12:
            end = start.replace(year=start.year + 1, month=1)
        else:
            end = start.replace(month=start.month + 1)
    elif period == "pay_cur":
        start, end = get_pay_period_window(True, _tz)
    elif period == "pay_prev":
        start, end = get_pay_period_window(False, _tz)
    else:
        return _error(f"Unknown period: {period}")

    try:
        from asyncio import get_event_loop
        loop = get_event_loop()
        rows = await loop.run_in_executor(
            None,
            lambda: _client.get_shifts(start, end, user_id=user.sling_user_id),
        )
    except Exception as exc:
        logger.exception("Schedule fetch failed")
        return _error(f"Sling error: {exc}", 500)

    WEEKDAYS_UK = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"]
    MONTH_UK = ["Січ", "Лют", "Бер", "Кві", "Тра", "Чер",
                "Лип", "Сер", "Вер", "Жов", "Лис", "Гру"]

    CAT_ICONS = {
        "regular": "📅",
        "overtime": "💰",
        "tickets": "🎫",
        "meeting": "👥",
        "vacation": "🏖",
        "sick": "🏥",
        "unpaid": "⏳",
    }
    CAT_LABELS = {
        "regular": "Основна зміна",
        "overtime": "Допка 1.5×",
        "tickets": "Тікетна допка 1.0×",
        "meeting": "Мітинг",
        "vacation": "Відпустка",
        "sick": "Лікарняний",
        "unpaid": "Без оплати",
    }

    shifts_out = []
    for r in rows:
        s: datetime = r["start"]
        e: datetime = r["end"]
        cat = r.get("category", "regular")
        dur_min = int((e - s).total_seconds() // 60)
        dur_h = dur_min // 60
        dur_m = dur_min % 60
        shifts_out.append({
            "date": s.strftime("%Y-%m-%d"),
            "date_label": f"{WEEKDAYS_UK[s.weekday()]}, {s.day} {MONTH_UK[s.month - 1]}",
            "start_time": s.strftime("%H:%M"),
            "end_time": e.strftime("%H:%M"),
            "duration_min": dur_min,
            "duration_label": f"{dur_h} год" if dur_m == 0 else f"{dur_h} год {dur_m:02d} хв",
            "category": cat,
            "icon": CAT_ICONS.get(cat, "📅"),
            "label": CAT_LABELS.get(cat, cat),
            "is_today": s.date() == now.date(),
        })

    period_start_label = start.strftime("%d.%m")
    period_end_label = (end - timedelta(seconds=1)).strftime("%d.%m")

    return _json_response({
        "period": period,
        "period_label": f"{period_start_label}–{period_end_label}",
        "shifts": shifts_out,
        "total_shifts": len(shifts_out),
    })


async def handle_salary(request: web.Request) -> web.Response:
    """
    Return salary calculation for pay period.
    Query params:
      period = "pay_cur" | "pay_prev"
      bonus  = 0 | 10 | 20
    """
    telegram_id = _get_telegram_id(request)
    if not telegram_id:
        return _error("Unauthorized", 401)

    user = _storage.get_user(telegram_id)
    if not user.is_linked:
        return _error("User not linked to Sling", 403)

    period = request.rel_url.query.get("period", "pay_cur")
    bonus_pct = int(request.rel_url.query.get("bonus", user.bonus_pct))

    is_current = period != "pay_prev"
    start, end = get_pay_period_window(is_current, _tz)

    try:
        from asyncio import get_event_loop
        loop = get_event_loop()
        rows = await loop.run_in_executor(
            None,
            lambda: _client.get_shifts(start, end, user_id=user.sling_user_id),
        )
    except Exception as exc:
        logger.exception("Salary fetch failed")
        return _error(f"Sling error: {exc}", 500)

    stats = calculate_pay_period_stats(rows)
    base_sal = user.base_salary
    contract_h = user.contract_hours
    curr = user.currency
    hourly = user.hourly_rate

    work_pay = stats["paid_hours"] * hourly if hourly > 0 else 0.0
    bonus_amount = base_sal * (bonus_pct / 100.0)
    total_pay = work_pay + bonus_amount

    # Target plan
    target_plan = None
    if user.target_salary > 0 and hourly > 0:
        target_plan = calculate_target_plan(
            target_amount=user.target_salary,
            current_earned=total_pay,
            current_ot_hours=stats["ot_h"],
            current_tickets_hours=stats["tick_h"],
            hourly_rate=hourly,
            currency=curr,
        )

    last = end - timedelta(seconds=1)
    return _json_response({
        "period": period,
        "period_start": start.strftime("%d.%m.%Y"),
        "period_end": last.strftime("%d.%m.%Y"),
        "period_label": f"{start.strftime('%d.%m')}–{last.strftime('%d.%m')}",
        "currency": curr,
        "base_salary": base_sal,
        "contract_hours": contract_h,
        "hourly_rate": hourly,
        "bonus_pct": bonus_pct,
        "bonus_amount": bonus_amount,
        "stats": {
            "reg_h": stats["reg_h"],
            "ot_h": stats["ot_h"],
            "tick_h": stats["tick_h"],
            "meet_h": stats["meet_h"],
            "vac_h": stats["vac_h"],
            "sick_h": stats["sick_h"],
            "unpaid_h": stats["unpaid_h"],
            "actual_worked": stats["actual_worked"],
            "paid_hours": stats["paid_hours"],
        },
        "work_pay": work_pay,
        "total_pay": total_pay,
        "target_salary": user.target_salary,
        "target_plan": target_plan,
    })


async def handle_save_salary(request: web.Request) -> web.Response:
    """Save salary config from Mini App form."""
    telegram_id = _get_telegram_id(request)
    if not telegram_id:
        return _error("Unauthorized", 401)

    try:
        data = await request.json()
    except Exception:
        return _error("Invalid JSON body")

    base = float(data.get("base_salary") or 0)
    curr = str(data.get("currency") or "$")
    target = float(data.get("target_salary") or 0)
    bonus_pct = int(data.get("bonus_pct") or 0)

    if base <= 0:
        return _error("base_salary must be positive")

    user = _storage.update_salary(
        telegram_id,
        base_salary=base,
        currency=curr,
        target_salary=target,
        bonus_pct=bonus_pct,
    )

    return _json_response({
        "ok": True,
        "base_salary": user.base_salary,
        "currency": user.currency,
        "hourly_rate": user.hourly_rate,
        "target_salary": user.target_salary,
        "bonus_pct": user.bonus_pct,
    })


# ---------------------------------------------------------------------------
# App factory
# ---------------------------------------------------------------------------

async def handle_health(request: web.Request) -> web.Response:
    """Lightweight health-check endpoint for keep-alive pings."""
    return _json_response({"status": "ok", "service": "sling-bot-api"})


def create_app() -> web.Application:
    app = web.Application()
    app.router.add_route("OPTIONS", "/{tail:.*}", handle_options)
    app.router.add_get("/", handle_static)
    app.router.add_get("/health", handle_health)
    app.router.add_get("/ping", handle_health)
    app.router.add_get("/api/me", handle_me)
    app.router.add_get("/api/schedule", handle_schedule)
    app.router.add_get("/api/salary", handle_salary)
    app.router.add_post("/api/save_salary", handle_save_salary)
    return app
