from __future__ import annotations

import json
import logging
from datetime import date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from dateutil.rrule import rrulestr

logger = logging.getLogger(__name__)

FREQ_MAP = {
    "YEARLY": "YEARLY",
    "MONTHLY": "MONTHLY",
    "WEEKLY": "WEEKLY",
    "DAILY": "DAILY",
    "HOURLY": "HOURLY",
    "MINUTELY": "MINUTELY",
    "SECONDLY": "SECONDLY",
}

# Типи подій, які вважаються відсутністю
TIMEOFF_TYPES = {"timeoff", "time-off", "time_off", "leave", "unavailable", "availability"}

# Категорії змін
SHIFT_REGULAR = "regular"
SHIFT_OVERTIME = "overtime"
SHIFT_TICKETS = "tickets"
SHIFT_MEETING = "meeting"
SHIFT_VACATION = "vacation"
SHIFT_SICK = "sick"
SHIFT_UNPAID = "unpaid"

# Іконки для кожної категорії
SHIFT_ICONS = {
    SHIFT_REGULAR: "📅",
    SHIFT_OVERTIME: "💰",
    SHIFT_TICKETS: "🎫",
    SHIFT_MEETING: "👥",
    SHIFT_VACATION: "🏖",
    SHIFT_SICK: "🏥",
    SHIFT_UNPAID: "⏳",
}

# Підписи для кожної категорії
SHIFT_LABELS = {
    SHIFT_OVERTIME: "Допка 1.5x",
    SHIFT_TICKETS: "Тікети 1.0x",
    SHIFT_MEETING: "Мітинг",
    SHIFT_VACATION: "Відпустка",
    SHIFT_SICK: "Лікарняний",
    SHIFT_UNPAID: "Без оплати",
}

WEEKDAYS_UK = {
    0: "Пн",
    1: "Вт",
    2: "Ср",
    3: "Чт",
    4: "Пт",
    5: "Сб",
    6: "Нд",
}

WEEKDAYS_FULL_UK = {
    0: "понеділок",
    1: "вівторок",
    2: "середа",
    3: "четвер",
    4: "п'ятниця",
    5: "субота",
    6: "неділя",
}


def _collect_all_strings(obj: Any, depth: int = 0) -> list[str]:
    """Рекурсивно збирає всі рядкові значення з об'єкта."""
    if depth > 5:
        return []
    results: list[str] = []
    if isinstance(obj, str):
        if obj.strip():
            results.append(obj.strip())
    elif isinstance(obj, dict):
        for val in obj.values():
            results.extend(_collect_all_strings(val, depth + 1))
    elif isinstance(obj, list):
        for val in obj:
            results.extend(_collect_all_strings(val, depth + 1))
    return results


def classify_shift(shift: dict[str, Any]) -> str:
    """Класифікує зміну: regular, overtime, tickets, meeting, vacation, sick, unpaid.

    Шукає ключові слова у ВСІХ рядкових полях зміни (position, summary, title тощо).
    """
    # Збираємо всі рядкові значення з об'єкта зміни
    all_strings = _collect_all_strings(shift)
    all_text = " ".join(all_strings).lower()

    # 1. Перевірка за ключовими словами в усіх полях
    if "ticket" in all_text or "тікет" in all_text:
        return SHIFT_TICKETS
    if "meet" in all_text or "міт" in all_text:
        return SHIFT_MEETING
    if "unpaid" in all_text or "без оплат" in all_text:
        return SHIFT_UNPAID
    if "vacation" in all_text or "відпуст" in all_text:
        return SHIFT_VACATION
    if "sick" in all_text or "лікарн" in all_text:
        return SHIFT_SICK
    if "1.5x" in all_text or "1,5x" in all_text or "2x" in all_text or "overtime" in all_text:
        return SHIFT_OVERTIME

    # 2. Перевірка за полем type
    raw_type = shift.get("type")
    if raw_type is not None:
        t = str(raw_type).strip().lower()
        if t in TIMEOFF_TYPES:
            return SHIFT_SICK  # загальна відсутність → лікарняний за замовчуванням
        if t != "shift":
            # Числовий ID — скоріш за все leave type
            try:
                int(t)
                return SHIFT_SICK
            except ValueError:
                logger.info("Unknown event type '%s', treating as regular shift", raw_type)

    return SHIFT_REGULAR


def parse_dt(value: str | None, tz: ZoneInfo) -> datetime | None:
    if not value:
        return None
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=tz)
    return dt.astimezone(tz)


def _rrule_from_object(rule: dict[str, Any], dtstart: datetime) -> str:
    freq = str(rule.get("freq") or rule.get("frequency") or "WEEKLY").upper()
    freq = FREQ_MAP.get(freq, "WEEKLY")
    interval = int(rule.get("interval") or 1)
    parts = [f"FREQ={freq}", f"INTERVAL={interval}"]

    byday = rule.get("byday") or rule.get("byDay")
    if byday:
        if isinstance(byday, list):
            parts.append("BYDAY=" + ",".join(str(d).upper() for d in byday))
        else:
            parts.append(f"BYDAY={str(byday).upper()}")

    until = rule.get("until")
    if until:
        until_dt = parse_dt(str(until), dtstart.tzinfo) if isinstance(until, str) else until
        if isinstance(until_dt, datetime):
            parts.append("UNTIL=" + until_dt.astimezone(dtstart.tzinfo).strftime("%Y%m%dT%H%M%S"))

    count = rule.get("count")
    if count:
        parts.append(f"COUNT={int(count)}")

    return "RRULE:" + ";".join(parts)


def expand_occurrences(
    shift: dict[str, Any],
    tz: ZoneInfo,
    window_start: datetime,
    window_end: datetime,
) -> list[tuple[datetime, datetime]]:
    start = parse_dt(shift.get("dtstart"), tz)
    end = parse_dt(shift.get("dtend"), tz)
    if start is None or end is None:
        return []

    duration = end - start
    rule = shift.get("rrule")
    if not rule:
        if window_start <= start < window_end:
            return [(start, end)]
        return []

    rule_text = rule if isinstance(rule, str) else _rrule_from_object(rule, start)
    if not rule_text.upper().startswith("RRULE"):
        rule_text = "RRULE:" + rule_text

    try:
        series = rrulestr(rule_text, dtstart=start)
    except (ValueError, TypeError):
        if window_start <= start < window_end:
            return [(start, end)]
        return []

    occurrences: list[tuple[datetime, datetime]] = []
    for occ in series.between(window_start, window_end, inc=True):
        if occ.tzinfo is None:
            occ = occ.replace(tzinfo=tz)
        else:
            occ = occ.astimezone(tz)
        occurrences.append((occ, occ + duration))
    return occurrences


def filter_user_shifts(raw: Any, user_id: int) -> list[dict[str, Any]]:
    if isinstance(raw, dict):
        items = raw.get("shifts") or raw.get("data") or raw.get("events") or []
    elif isinstance(raw, list):
        items = raw
    else:
        items = []

    result: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        user = item.get("user") or {}
        assigned = user.get("id") if isinstance(user, dict) else None
        if assigned is None:
            assigned = item.get("userId") or item.get("user_id")
        try:
            assigned_id = int(assigned) if assigned is not None else None
        except (TypeError, ValueError):
            assigned_id = None
        if assigned_id == user_id:
            # Логування для діагностики типів подій
            raw_type = item.get("type")
            if raw_type and str(raw_type).strip().lower() not in ("shift", *TIMEOFF_TYPES):
                logger.info(
                    "Unknown event type '%s' for user shift | Item: %s",
                    raw_type, json.dumps(item, default=str)[:500],
                )
            result.append(item)
    return result


def occurrences_for_range(
    shifts: list[dict[str, Any]],
    tz: ZoneInfo,
    window_start: datetime,
    window_end: datetime,
    groups_map: dict[int, str] | None = None,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for shift in shifts:
        # Збагачуємо інформацією про назву позиції зі словника груп
        if groups_map:
            pos = shift.get("position")
            if isinstance(pos, dict):
                pid = pos.get("id")
                if pid in groups_map:
                    pos["name"] = groups_map[pid]
            elif isinstance(pos, int) and pos in groups_map:
                shift["position"] = {"id": pos, "name": groups_map[pos]}

        category = classify_shift(shift)
        for start, end in expand_occurrences(shift, tz, window_start, window_end):
            rows.append(
                {
                    "id": shift.get("id"),
                    "start": start,
                    "end": end,
                    "status": shift.get("status"),
                    "type": shift.get("type"),
                    "category": category,
                    "position_name": (shift.get("position") or {}).get("name") if isinstance(shift.get("position"), dict) else None,
                    "breakDuration": shift.get("breakDuration"),
                }
            )
    rows.sort(key=lambda row: row["start"])
    return rows


def shift_kind(start: datetime) -> str:
    hour = start.hour
    if hour == 7:
        return "Денна"
    if hour == 15:
        return "Вечірня"
    if hour == 23:
        return "Нічна"
    if 5 <= hour < 13:
        return "Денна"
    if 13 <= hour < 21:
        return "Вечірня"
    return "Нічна"


def format_shift_line(row: dict[str, Any]) -> str:
    start: datetime = row["start"]
    end: datetime = row["end"]
    category = row.get("category", SHIFT_REGULAR)
    icon = SHIFT_ICONS.get(category, "📅")
    kind = SHIFT_LABELS.get(category) or shift_kind(start)
    weekday = WEEKDAYS_UK.get(start.weekday(), "")
    # Підрахунок годин
    duration = end - start
    total_minutes = int(duration.total_seconds() // 60)
    hours = total_minutes // 60
    minutes = total_minutes % 60
    dur_str = f"{hours} год" if minutes == 0 else f"{hours} год {minutes:02d} хв"
    return f"{icon} | {weekday}, {start:%d.%m} | {kind} {start:%H:%M}–{end:%H:%M} • {dur_str}"


def format_hours_summary(rows: list[dict[str, Any]]) -> str:
    if not rows:
        return ""
    total_worked = 0.0
    regular_hours = 0.0
    overtime_hours = 0.0
    vacation_hours = 0.0
    sick_hours = 0.0

    for r in rows:
        dur = (r["end"] - r["start"]).total_seconds() / 3600.0
        cat = r.get("category", SHIFT_REGULAR)
        if cat == SHIFT_REGULAR:
            regular_hours += dur
            total_worked += dur
        elif cat == SHIFT_OVERTIME:
            overtime_hours += dur
            total_worked += dur
        elif cat == SHIFT_VACATION:
            vacation_hours += dur
        elif cat == SHIFT_SICK:
            sick_hours += dur

    def _fmt(h: float) -> str:
        return f"{int(h)} год" if h.is_integer() else f"{h:.1f} год"

    parts = []
    if regular_hours > 0:
        parts.append(f"основні: {_fmt(regular_hours)}")
    if overtime_hours > 0:
        parts.append(f"допки: {_fmt(overtime_hours)}")
    if vacation_hours > 0:
        parts.append(f"відпустка: {_fmt(vacation_hours)}")
    if sick_hours > 0:
        parts.append(f"лікарняні: {_fmt(sick_hours)}")

    lines = ["", f"⏱ <b>Всього відпрацьовано:</b> {_fmt(total_worked)}"]
    if parts:
        lines.append(f"<i>({', '.join(parts)})</i>")
    return "\n".join(lines)


def format_schedule(rows: list[dict[str, Any]], title: str) -> str:
    if not rows:
        return f"{title}\n\nУ цей період твоїх змін немає."
    lines = [title, ""]
    prev_date: date | None = None
    for row in rows:
        current_date = row["start"].date()
        # Порожній рядок між різними днями (після змін дня, включаючи допки)
        if prev_date is not None and current_date != prev_date:
            lines.append("")
        lines.append(format_shift_line(row))
        prev_date = current_date
    summary = format_hours_summary(rows)
    if summary:
        lines.append(summary)
    return "\n".join(lines)


def period_title(days: int, start: datetime, end: datetime) -> str:
    if days <= 1:
        weekday = WEEKDAYS_FULL_UK.get(start.weekday(), "")
        period = f"Сьогодні, {weekday} ({start:%d.%m.%Y})"
    elif days <= 7:
        last = end - timedelta(seconds=1)
        w_start = WEEKDAYS_UK.get(start.weekday(), "")
        w_end = WEEKDAYS_UK.get(last.weekday(), "")
        period = f"Тиждень · {w_start} {start:%d.%m} — {w_end} {last:%d.%m}"
    else:
        last = end - timedelta(seconds=1)
        period = f"Місяць · {start:%d.%m} — {last:%d.%m.%Y}"
    return f"👤 <b>Твій розклад</b>\n{period}"


def day_window(day: date, tz: ZoneInfo) -> tuple[datetime, datetime]:
    start = datetime.combine(day, time.min, tzinfo=tz)
    end = start + timedelta(days=1)
    return start, end


def get_pay_period_window(is_current: bool, tz: ZoneInfo) -> tuple[datetime, datetime]:
    now = datetime.now(tz).replace(hour=0, minute=0, second=0, microsecond=0)
    if now.day >= 20:
        cur_start = now.replace(day=20)
        if now.month == 12:
            cur_end = cur_start.replace(year=now.year + 1, month=1, day=20)
        else:
            cur_end = cur_start.replace(month=now.month + 1, day=20)
        prev_end = cur_start
        if now.month == 1:
            prev_start = cur_start.replace(year=now.year - 1, month=12, day=20)
        else:
            prev_start = cur_start.replace(month=now.month - 1, day=20)
    else:
        cur_end = now.replace(day=20)
        if now.month == 1:
            cur_start = cur_end.replace(year=now.year - 1, month=12, day=20)
        else:
            cur_start = cur_end.replace(month=now.month - 1, day=20)
        prev_end = cur_start
        if cur_start.month == 1:
            prev_start = cur_start.replace(year=cur_start.year - 1, month=12, day=20)
        else:
            prev_start = cur_start.replace(month=cur_start.month - 1, day=20)

    return (cur_start, cur_end) if is_current else (prev_start, prev_end)


def calculate_pay_period_stats(rows: list[dict[str, Any]]) -> dict[str, float]:
    reg_h = 0.0
    ot_h = 0.0
    tick_h = 0.0
    meet_h = 0.0
    vac_h = 0.0
    sick_h = 0.0
    unpaid_h = 0.0

    for row in rows:
        dur_float = (row["end"] - row["start"]).total_seconds() / 3600.0
        cat = row.get("category", SHIFT_REGULAR)
        if cat == SHIFT_REGULAR:
            reg_h += dur_float
        elif cat == SHIFT_OVERTIME:
            ot_h += dur_float
        elif cat == SHIFT_TICKETS:
            tick_h += dur_float
        elif cat == SHIFT_MEETING:
            meet_h += dur_float
        elif cat == SHIFT_VACATION:
            vac_h += dur_float
        elif cat == SHIFT_SICK:
            sick_h += dur_float
        elif cat == SHIFT_UNPAID:
            unpaid_h += dur_float

    actual_worked = reg_h + ot_h + tick_h + meet_h
    # 1.5x для допок, 1.0x для основних, тікетів, мітингів, відпусток та лікарняних; unpaid = 0
    paid_hours = (reg_h * 1.0) + (ot_h * 1.5) + (tick_h * 1.0) + (meet_h * 1.0) + (vac_h * 1.0) + (sick_h * 1.0)

    return {
        "reg_h": reg_h,
        "ot_h": ot_h,
        "tick_h": tick_h,
        "meet_h": meet_h,
        "vac_h": vac_h,
        "sick_h": sick_h,
        "unpaid_h": unpaid_h,
        "actual_worked": actual_worked,
        "paid_hours": paid_hours,
    }


def format_pay_period_report(
    rows: list[dict[str, Any]],
    title: str,
    bonus_pct: int = 0,
    salary_config: dict[str, Any] | None = None,
) -> str:
    if not rows:
        return f"{title}\n\nУ цей зарплатний період змін немає."

    lines = [title, ""]
    prev_date = None

    for row in rows:
        current_date = row["start"].date()
        if prev_date is not None and current_date != prev_date:
            lines.append("")
        lines.append(format_shift_line(row))
        prev_date = current_date

    stats = calculate_pay_period_stats(rows)

    def _fmt(val: float) -> str:
        return f"{int(val)} год" if val.is_integer() else f"{val:.1f} год"

    lines.append("")
    lines.append("─────────────────────")
    lines.append("📊 <b>Підсумок годин:</b>")
    lines.append(f"• Основні зміни (1.0x): <b>{_fmt(stats['reg_h'])}</b>")
    if stats["ot_h"] > 0:
        lines.append(f"• Допки 1.5x: <b>{_fmt(stats['ot_h'])}</b> <i>(→ {_fmt(stats['ot_h'] * 1.5)} до оплати)</i>")
    if stats["tick_h"] > 0:
        lines.append(f"• Тікетні допки (1.0x): <b>{_fmt(stats['tick_h'])}</b>")
    if stats["meet_h"] > 0:
        lines.append(f"• Мітинги (1.0x): <b>{_fmt(stats['meet_h'])}</b>")
    if stats["vac_h"] > 0:
        lines.append(f"• Відпустка: <b>{_fmt(stats['vac_h'])}</b>")
    if stats["sick_h"] > 0:
        lines.append(f"• Лікарняні: <b>{_fmt(stats['sick_h'])}</b>")
    if stats["unpaid_h"] > 0:
        lines.append(f"• Без оплати: <b>{_fmt(stats['unpaid_h'])}</b>")

    lines.append("")
    lines.append(f"⏱ <b>Фактично відпрацьовано:</b> {_fmt(stats['actual_worked'])}")
    lines.append(f"💰 <b>РАЗОМ ОПЛАЧУВАНИХ ГОДИН:</b> <b>{_fmt(stats['paid_hours'])}</b>")

    # Фінансовий блок розрахунку зарплати
    base_sal = float((salary_config or {}).get("base_salary", 0) or 0)
    if base_sal > 0:
        curr = str((salary_config or {}).get("currency", "$"))
        contract_h = float((salary_config or {}).get("contract_hours", 144) or 144)
        hourly_rate = round(base_sal / contract_h, 3)
        work_payment = stats["paid_hours"] * hourly_rate
        bonus_amount = base_sal * (bonus_pct / 100.0)
        total_payment = work_payment + bonus_amount

        lines.append("")
        lines.append("─────────────────────")
        lines.append("💳 <b>Фінансовий розрахунок:</b>")
        lines.append(f"• Базова ставка: <b>{base_sal:,.2f} {curr}</b> (за {int(contract_h)} год)")
        lines.append(f"• Погодинна ставка: <b>{hourly_rate:.3f} {curr}/год</b> (ставка ÷ {int(contract_h)})")
        lines.append(f"• Оплата за години ({_fmt(stats['paid_hours'])} × {hourly_rate:.3f} {curr}): <b>{work_payment:,.2f} {curr}</b>")
        if bonus_pct > 0:
            lines.append(f"• Бонус ({bonus_pct}% від ставки): <b>+{bonus_amount:,.2f} {curr}</b>")
        else:
            lines.append(f"• Бонус: <b>0% (без бонусу)</b>")
        lines.append("")
        lines.append(f"💵 <b>РАЗОМ ДО ВИПЛАТИ:</b> <b>{total_payment:,.2f} {curr}</b>")
    else:
        lines.append("")
        lines.append("💡 <i>Вкажіть вашу ставку кнопкою нижче для розрахунку суми у грошах</i>")

    return "\n".join(lines)


def calculate_target_plan(
    target_amount: float,
    current_earned: float,
    current_ot_hours: float,
    current_tickets_hours: float,
    hourly_rate: float,
    currency: str = "$",
) -> dict[str, Any]:
    remaining = target_amount - current_earned
    if remaining <= 0:
        return {
            "reached": True,
            "target": target_amount,
            "current_earned": current_earned,
            "surplus": abs(remaining),
            "currency": currency,
        }

    import math
    ot_rate_per_hour = hourly_rate * 1.5
    ot_hours_needed = remaining / ot_rate_per_hour if ot_rate_per_hour > 0 else 0
    ot_shifts_4h = math.ceil(ot_hours_needed / 4.0)
    ot_shifts_8h = math.ceil(ot_hours_needed / 8.0)

    ticket_rate_per_hour = hourly_rate * 1.0
    ticket_hours_needed = remaining / ticket_rate_per_hour if ticket_rate_per_hour > 0 else 0
    ticket_shifts_4h = math.ceil(ticket_hours_needed / 4.0)
    ticket_shifts_8h = math.ceil(ticket_hours_needed / 8.0)

    return {
        "reached": False,
        "target": target_amount,
        "current_earned": current_earned,
        "remaining": remaining,
        "currency": currency,
        "hourly_rate": hourly_rate,
        "current_ot_hours": current_ot_hours,
        "current_tickets_hours": current_tickets_hours,
        "ot_hours_needed": ot_hours_needed,
        "ot_shifts_4h": ot_shifts_4h,
        "ot_shifts_8h": ot_shifts_8h,
        "ticket_hours_needed": ticket_hours_needed,
        "ticket_shifts_4h": ticket_shifts_4h,
        "ticket_shifts_8h": ticket_shifts_8h,
    }


def format_target_report(plan: dict[str, Any], bonus_pct: int = 0) -> str:
    curr = plan["currency"]
    lines = [
        "🎯 <b>Калькулятор цільової зарплати</b>\n",
        f"• Бажана сума: <b>{plan['target']:,.2f} {curr}</b>",
        f"• Вже за розкладом: <b>{plan['current_earned']:,.2f} {curr}</b> <i>(з бонусом {bonus_pct}%)</i>",
    ]
    if plan.get("current_ot_hours", 0) > 0:
        lines.append(f"  ↳ Вже заплановано допок 1.5x: <b>{plan['current_ot_hours']:.1f} год</b>")
    if plan.get("current_tickets_hours", 0) > 0:
        lines.append(f"  ↳ Вже заплановано тікетів 1.0x: <b>{plan['current_tickets_hours']:.1f} год</b>")

    lines.append("")

    if plan["reached"]:
        lines.append("🎉 <b>Вітаємо!</b> Ви вже досягаєте або перевищуєте бажану суму за поточним розкладом!")
        if plan.get("surplus", 0) > 0:
            lines.append(f"Перевищення мети: <b>+{plan['surplus']:,.2f} {curr}</b>")
        return "\n".join(lines)

    lines.append(f"📉 <b>Залишилось заробити:</b> <b>{plan['remaining']:,.2f} {curr}</b>")
    lines.append(f"• Погодинна ставка: <b>{plan['hourly_rate']:.3f} {curr}/год</b>")
    lines.append("")
    lines.append("─────────────────────")
    lines.append("📋 <b>Скільки потрібно взяти додатково:</b>\n")

    ot_h = plan["ot_hours_needed"]
    lines.append("💰 <b>Варіант 1: Нічні допки (1.5x)</b>")
    lines.append(f"• Оплата за годину: <b>{plan['hourly_rate']*1.5:.3f} {curr}/год</b>")
    lines.append(f"• Потрібно відпрацювати: <b>{ot_h:.1f} год</b>")
    lines.append(f"  ↳ Це близько <b>{plan['ot_shifts_4h']}</b> змін по 4 год")
    lines.append(f"  ↳ або <b>{plan['ot_shifts_8h']}</b> змін по 8 год\n")

    t_h = plan["ticket_hours_needed"]
    lines.append("🎫 <b>Варіант 2: Тікетні допки (1.0x)</b>")
    lines.append(f"• Оплата за годину: <b>{plan['hourly_rate']*1.0:.3f} {curr}/год</b>")
    lines.append(f"• Потрібно відпрацювати: <b>{t_h:.1f} год</b>")
    lines.append(f"  ↳ Це близько <b>{plan['ticket_shifts_4h']}</b> змін по 4 год")
    lines.append(f"  ↳ або <b>{plan['ticket_shifts_8h']}</b> змін по 8 год")

    return "\n".join(lines)
