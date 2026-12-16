from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from aiohttp import web
from aiogram import Bot, Dispatcher, F, types
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from aiogram.filters import Command
from aiogram.filters.callback_data import CallbackData
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.fsm.storage.memory import MemoryStorage
from aiogram.types import (
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    KeyboardButton,
    ReplyKeyboardMarkup,
    ReplyKeyboardRemove,
    WebAppInfo,
)

from config import load_settings
from shifts import (
    calculate_pay_period_stats,
    calculate_target_plan,
    day_window,
    format_pay_period_report,
    format_schedule,
    format_target_report,
    get_pay_period_window,
    period_title,
)
from sling_client import SlingAuthError, SlingClient
from user_storage import UserProfile, UserStorage

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("sling-bot")

settings = load_settings()
if not settings.telegram_bot_token:
    raise RuntimeError("Missing required environment variable: TELEGRAM_BOT_TOKEN")

client = SlingClient(settings)
storage = UserStorage()
tz = ZoneInfo(settings.timezone)

# ── API server port ─────────────────────────────────────────
API_PORT = int(os.getenv("PORT") or os.getenv("API_PORT") or "8765")
# The public URL the Mini App should call.
# In local mode → http://localhost:PORT
# In prod → set WEBAPP_URL env var to your public tunnel/domain.
WEBAPP_URL = (settings.webapp_url or "").strip().rstrip("/")
IS_HTTPS_WEBAPP = WEBAPP_URL.startswith("https://")

bot = Bot(
    token=settings.telegram_bot_token,
    default=DefaultBotProperties(parse_mode=ParseMode.HTML),
)
dp = Dispatcher(storage=MemoryStorage())

PERIODS = {
    "1": "1 день",
    "7": "Тиждень",
    "30": "Місяць",
}


# ── Main keyboard ───────────────────────────────────────────
def main_keyboard(user: UserProfile) -> ReplyKeyboardMarkup:
    """Keyboard that opens the Mini App (or shows hint if HTTPS not configured)."""
    name_label = f"👤 {user.sling_name}" if user.sling_name else "👤 Прив'язати акаунт"
    
    rows: list[list[KeyboardButton]] = []
    if IS_HTTPS_WEBAPP:
        target_url = f"{WEBAPP_URL}?uid={user.telegram_id}"
        rows.append([
            KeyboardButton(
                text="📱 Відкрити застосунок",
                web_app=WebAppInfo(url=target_url),
            )
        ])
    else:
        rows.append([
            KeyboardButton(text="⚠️ Налаштувати HTTPS тунель")
        ])
    rows.append([KeyboardButton(text=name_label)])
    return ReplyKeyboardMarkup(keyboard=rows, resize_keyboard=True)


class SalaryForm(StatesGroup):
    waiting_for_base_salary = State()
    waiting_for_target_salary = State()


class UserBindForm(StatesGroup):
    waiting_for_name_search = State()


class PeriodCallback(CallbackData, prefix="period"):
    mode: str
    bonus: int = 0


class BindCallback(CallbackData, prefix="bind"):
    action: str  # "select", "confirm", "cancel", "search", "unbind"
    sling_id: int = 0


def open_app_button(user: UserProfile) -> InlineKeyboardMarkup:
    """Inline button to open the Mini App (used in messages when reply keyboard is not set yet)."""
    return InlineKeyboardMarkup(inline_keyboard=[[
        InlineKeyboardButton(
            text="📱 Відкрити застосунок",
            web_app=WebAppInfo(url=WEBAPP_URL),
        )
    ]])


def period_window(days: int) -> tuple[datetime, datetime]:
    now = datetime.now(tz)
    start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    if days <= 1:
        return day_window(start.date(), tz)
    if days <= 7:
        monday = start - timedelta(days=start.weekday())
        sunday_end = monday + timedelta(days=7)
        return monday, sunday_end
    first_of_month = start.replace(day=1)
    if start.month == 12:
        first_of_next = first_of_month.replace(year=start.year + 1, month=1)
    else:
        first_of_next = first_of_month.replace(month=start.month + 1)
    return first_of_month, first_of_next


async def load_shifts(
    window_start: datetime,
    window_end: datetime,
    user_id: int | None = None,
):
    return await asyncio.to_thread(client.get_shifts, window_start, window_end, user_id=user_id)


def menu_text(user: UserProfile) -> str:
    name_str = f"<b>{user.sling_name}</b>" if user.sling_name else "співробітник"
    if not IS_HTTPS_WEBAPP:
        return (
            f"👤 Вітаю, {name_str}!\n"
            "Це твій персональний розклад у Sling.\n\n"
            "⚠️ <b>Увага: для відкриття Mini App у Telegram потрібен HTTPS тунель!</b>\n\n"
            "1. Запусти файл <code>start_tunnel.bat</code>\n"
            "2. Скопіюй звідти посилання <code>https://...</code>\n"
            "3. Встав його у файл <code>.env</code> в рядок <code>WEBAPP_URL=...</code>\n"
            "4. Перезапусти бота!"
        )
    return (
        f"👤 Вітаю, {name_str}!\n"
        "Це твій персональний розклад у Sling.\n\n"
        "Натисни кнопку нижче, щоб відкрити застосунок 👇"
    )


async def render_period(user: UserProfile, mode: str, bonus: int = 0) -> str:
    sling_uid = user.sling_user_id

    if mode in {"1", "7", "30"}:
        days = int(mode)
        start, end = period_window(days)
        rows = await load_shifts(start, end, user_id=sling_uid)
        title = period_title(days, start, end)
        if user.sling_name:
            title = f"👤 <b>{user.sling_name}</b> · {title}"
        return format_schedule(rows, title)

    salary_cfg = user.to_salary_config()

    if mode == "pay_cur":
        start, end = get_pay_period_window(True, tz)
        rows = await load_shifts(start, end, user_id=sling_uid)
        last = end - timedelta(seconds=1)
        sub = f"\n👤 <i>{user.sling_name}</i>" if user.sling_name else ""
        title = f"💵 <b>Зарплатний період · Поточний ({start:%d.%m} — {last:%d.%m})</b>{sub}"
        return format_pay_period_report(rows, title, bonus_pct=bonus, salary_config=salary_cfg)

    if mode == "pay_prev":
        start, end = get_pay_period_window(False, tz)
        rows = await load_shifts(start, end, user_id=sling_uid)
        last = end - timedelta(seconds=1)
        sub = f"\n👤 <i>{user.sling_name}</i>" if user.sling_name else ""
        title = f"📁 <b>Зарплатний період · Минулий ({start:%d.%m} — {last:%d.%m})</b>{sub}"
        return format_pay_period_report(rows, title, bonus_pct=bonus, salary_config=salary_cfg)

    if mode == "target":
        target_sal = float(user.target_salary or 0.0)
        base_sal = float(user.base_salary or 0.0)
        if target_sal <= 0:
            return (
                "🎯 <b>Цільова зарплата ще не вказана.</b>\n\n"
                "Натисніть «Змінити мету» нижче, щоб розрахувати потрібну кількість допок."
            )
        start, end = get_pay_period_window(True, tz)
        rows = await load_shifts(start, end, user_id=sling_uid)
        stats = calculate_pay_period_stats(rows)
        curr = user.currency
        contract_h = float(user.contract_hours or 144)
        hourly_rate = base_sal / contract_h if contract_h > 0 else 0.0
        work_payment = stats["paid_hours"] * hourly_rate
        bonus_amount = base_sal * (bonus / 100.0)
        current_earned = work_payment + bonus_amount

        plan = calculate_target_plan(
            target_amount=target_sal,
            current_earned=current_earned,
            current_ot_hours=stats["ot_h"],
            current_tickets_hours=stats["tick_h"],
            hourly_rate=hourly_rate,
            currency=curr,
        )
        return format_target_report(plan, bonus_pct=bonus)

    start, end = period_window(7)
    rows = await load_shifts(start, end, user_id=sling_uid)
    return format_schedule(rows, period_title(7, start, end))


# ---------------------------------------------------------------------------
# Onboarding & Profile Binding
# ---------------------------------------------------------------------------

async def prompt_bind_flow(message: types.Message, state: FSMContext, note: str = "") -> None:
    await state.set_state(UserBindForm.waiting_for_name_search)
    org_users = await asyncio.to_thread(client.get_org_users)

    prompt = (
        f"{note}"
        "👋 <b>Оберіть свій акаунт у Sling</b>\n\n"
        "Щоб бот показував саме <b>твій розклад</b> та зберігав <b>твою ставку</b>, "
        "знайдіть себе у списку співробітників.\n\n"
        "Напишіть у відповідь своє <b>прізвище</b>, <b>ім'я</b> або <b>email</b>:\n"
        "<i>(наприклад: <code>Кобець</code>, <code>Маслова</code>, <code>Vlad</code>)</i>"
    )

    # Показуємо кнопки з першими 6 активними співробітниками для швидкого вибору
    quick_users = storage.search_org_users("", org_users=org_users)[:6]
    buttons = []
    for u in quick_users:
        uid = int(u.get("id") or 0)
        first = str(u.get("name") or "")
        last = str(u.get("lastname") or "")
        lbl = f"{first} {last}".strip()
        buttons.append([
            InlineKeyboardButton(
                text=f"👤 {lbl}",
                callback_data=BindCallback(action="select", sling_id=uid).pack(),
            )
        ])

    buttons.append([
        InlineKeyboardButton(
            text="🔍 Ввести прізвище вручну",
            callback_data=BindCallback(action="search_prompt", sling_id=0).pack(),
        )
    ])

    await message.answer(prompt, reply_markup=InlineKeyboardMarkup(inline_keyboard=buttons))


@dp.callback_query(BindCallback.filter())
async def bind_callback_handler(
    query: types.CallbackQuery,
    callback_data: BindCallback,
    state: FSMContext,
) -> None:
    await query.answer()
    action = callback_data.action
    user = storage.get_user(
        query.from_user.id,
        username=query.from_user.username,
        full_name=query.from_user.full_name,
    )

    if action == "profile":
        text = (
            "👤 <b>Твій профіль користувача:</b>\n\n"
            f"• Співробітник: <b>{user.sling_name or 'Не привʼязано'}</b>\n"
            f"• Sling ID: <code>{user.sling_user_id or '—'}</code>\n"
            f"• Email: <code>{user.sling_email or '—'}</code>"
        )
        buttons = [
            [
                InlineKeyboardButton(
                    text="🔄 Змінити співробітника Sling",
                    callback_data=BindCallback(action="rebind", sling_id=0).pack(),
                )
            ],
            [
                InlineKeyboardButton(
                    text="⬅️ До розкладу",
                    callback_data=PeriodCallback(mode="pay_cur", bonus=0).pack(),
                )
            ],
        ]
        await query.message.answer(text, reply_markup=InlineKeyboardMarkup(inline_keyboard=buttons))
        return

    if action == "rebind" or action == "search_prompt":
        await prompt_bind_flow(query.message, state)
        return

    if action == "select":
        uid = callback_data.sling_id
        org_users = await asyncio.to_thread(client.get_org_users)
        target = next((u for u in org_users if int(u.get("id") or 0) == uid), None)
        if not target:
            await query.message.answer("❌ Співробітника не знайдено.")
            return

        name = f"{target.get('name', '')} {target.get('lastname', '')}".strip()
        email = target.get("email") or "немає email"
        confirm_markup = InlineKeyboardMarkup(
            inline_keyboard=[
                [
                    InlineKeyboardButton(
                        text="✅ Так, це я",
                        callback_data=BindCallback(action="confirm", sling_id=uid).pack(),
                    ),
                    InlineKeyboardButton(
                        text="❌ Інший",
                        callback_data=BindCallback(action="rebind", sling_id=0).pack(),
                    ),
                ]
            ]
        )
        await query.message.answer(
            f"Підтверджуєте прив'язку до співробітника:\n\n"
            f"👤 <b>{name}</b>\n"
            f"✉️ {email}\n"
            f"🆔 Sling ID: <code>{uid}</code>\n\n"
            "Після цього бот показуватиме виключно твої зміни та рахуватиме твою ЗП.",
            reply_markup=confirm_markup,
        )
        return

    if action == "confirm":
        uid = callback_data.sling_id
        org_users = await asyncio.to_thread(client.get_org_users)
        target = next((u for u in org_users if int(u.get("id") or 0) == uid), None)
        if not target:
            await query.message.answer("❌ Помилка підтвердження. Спробуйте ще раз.")
            return

        name = f"{target.get('name', '')} {target.get('lastname', '')}".strip()
        email = target.get("email") or ""
        user = storage.bind_sling(
            query.from_user.id,
            sling_user_id=uid,
            sling_name=name,
            sling_email=email,
        )
        await state.clear()
        await query.message.answer(
            f"🎉 <b>Успішно прив'язано!</b>\n\n"
            f"Привіт, <b>{name}</b>! Твій акаунт закріплено.\n"
            "Натисни кнопку нижче, щоб відкрити свій розклад та розрахунок ЗП 👇",
            reply_markup=main_keyboard(user),
        )
        return


@dp.message(UserBindForm.waiting_for_name_search)
async def process_name_search(message: types.Message, state: FSMContext) -> None:
    text = (message.text or "").strip()
    if text.startswith("/"):
        await state.clear()
        return

    org_users = await asyncio.to_thread(client.get_org_users)
    matches = storage.search_org_users(text, org_users=org_users)

    if not matches:
        await message.answer(
            f"🔍 За запитом «{text}» нікого не знайдено.\n\n"
            "Спробуйте ввести частину прізвища або email (англійською чи українською):"
        )
        return

    buttons = []
    for u in matches[:8]:
        uid = int(u.get("id") or 0)
        first = str(u.get("name") or "")
        last = str(u.get("lastname") or "")
        email = str(u.get("email") or "")
        label = f"{first} {last}".strip()
        if email:
            label += f" ({email.split('@')[0]})"
        buttons.append([
            InlineKeyboardButton(
                text=f"👤 {label}",
                callback_data=BindCallback(action="select", sling_id=uid).pack(),
            )
        ])

    buttons.append([
        InlineKeyboardButton(
            text="🔍 Шукати інше",
            callback_data=BindCallback(action="rebind", sling_id=0).pack(),
        )
    ])

    await message.answer(
        f"Ось кого знайдено за запитом «<b>{text}</b>»:\n"
        "Оберіть свій акаунт:",
        reply_markup=InlineKeyboardMarkup(inline_keyboard=buttons),
    )


# ---------------------------------------------------------------------------
# Telegram Web App Data Handler
# (Legacy: for sendData() from old webapp. New webapp uses /api/save_salary.)
# ---------------------------------------------------------------------------

@dp.message(F.web_app_data)
async def web_app_data_handler(message: types.Message, state: FSMContext) -> None:
    await state.clear()
    raw = message.web_app_data.data
    logger.info("Received web_app_data: %s", raw)
    try:
        data = json.loads(raw)
    except Exception as exc:
        logger.error("Failed to parse web_app_data: %s", exc)
        await message.answer("❌ Помилка обробки даних із застосунку.")
        return

    user = storage.get_user(
        message.from_user.id,
        username=message.from_user.username,
        full_name=message.from_user.full_name,
    )

    base = float(data.get("base_salary", user.base_salary) or 0.0)
    curr = str(data.get("currency", user.currency) or "$")
    target = float(data.get("target_salary", user.target_salary) or 0.0)
    bonus = int(data.get("bonus_pct", user.bonus_pct) or 0)

    user = storage.update_salary(
        message.from_user.id,
        base_salary=base,
        currency=curr,
        target_salary=target,
        bonus_pct=bonus,
    )

    hourly = user.hourly_rate
    await message.answer(
        f"✅ <b>Ставку збережено!</b>\n\n"
        f"• Базова ставка: <b>{base:,.2f} {curr}</b> (за 144 год)\n"
        f"• Погодинно: <b>{hourly:.3f} {curr}/год</b>\n"
        f"• Цільова сума: <b>{target:,.2f} {curr}</b>\n"
        f"• Бонус: <b>{bonus}%</b>",
        reply_markup=main_keyboard(user),
    )


# ---------------------------------------------------------------------------
# Commands & Menu Handlers
# ---------------------------------------------------------------------------

@dp.message(Command("start"))
async def start_handler(message: types.Message, state: FSMContext) -> None:
    await state.clear()
    user = storage.get_user(
        message.from_user.id,
        username=message.from_user.username,
        full_name=message.from_user.full_name,
    )

    # Якщо користувач ще не прив'язаний до Sling — пропонуємо обрати свій акаунт
    if not user.is_linked:
        await prompt_bind_flow(message, state)
        return

    await message.answer(
        menu_text(user),
        reply_markup=main_keyboard(user),
    )


@dp.message(F.text.startswith("👤"))
async def profile_btn_handler(message: types.Message, state: FSMContext) -> None:
    await profile_handler(message, state)


@dp.message(F.text == "⚠️ Налаштувати HTTPS тунель")
async def tunnel_hint_handler(message: types.Message) -> None:
    await message.answer(
        "🛠 <b>Як налаштувати HTTPS тунель:</b>\n\n"
        "1. У папці з ботом запусти файл <code>start_tunnel.bat</code>\n"
        "2. У консолі з'явиться посилання, наприклад:\n"
        "   <code>https://xxxx.loca.lt</code>\n"
        "3. Відкрий файл <code>.env</code> і заміни рядок:\n"
        "   <code>WEBAPP_URL=https://xxxx.loca.lt</code>\n"
        "4. Перезапусти бота через <code>run.bat</code> і надішли /start!\n\n"
        "Після цього з'явиться кнопка <b>📱 Відкрити застосунок</b>."
    )


@dp.message(Command("profile"))
@dp.message(Command("bind"))
async def profile_handler(message: types.Message, state: FSMContext) -> None:
    await state.clear()
    user = storage.get_user(
        message.from_user.id,
        username=message.from_user.username,
        full_name=message.from_user.full_name,
    )
    if not user.is_linked:
        await prompt_bind_flow(message, state)
        return

    text = (
        "👤 <b>Твій профіль користувача:</b>\n\n"
        f"• Співробітник: <b>{user.sling_name or 'Не привʼязано'}</b>\n"
        f"• Sling ID: <code>{user.sling_user_id or '—'}</code>\n"
        f"• Email: <code>{user.sling_email or '—'}</code>"
    )
    buttons = [
        [
            InlineKeyboardButton(
                text="🔄 Змінити співробітника Sling",
                callback_data=BindCallback(action="rebind", sling_id=0).pack(),
            )
        ],
        [
            InlineKeyboardButton(
                text="⬅️ До розкладу",
                callback_data=PeriodCallback(mode="pay_cur", bonus=0).pack(),
            )
        ],
    ]
    await message.answer(text, reply_markup=InlineKeyboardMarkup(inline_keyboard=buttons))


@dp.message(Command("schedule"))
async def schedule_handler(message: types.Message, state: FSMContext) -> None:
    await state.clear()
    user = storage.get_user(message.from_user.id)
    if not user.is_linked:
        await prompt_bind_flow(message, state)
        return
    await message.answer(menu_text(user), reply_markup=period_keyboard(user=user, active="7"))


@dp.message(Command("today"))
async def today_handler(message: types.Message, state: FSMContext) -> None:
    await state.clear()
    user = storage.get_user(message.from_user.id)
    if not user.is_linked:
        await prompt_bind_flow(message, state)
        return
    await send_period(message, user=user, mode="1")


@dp.message(Command("salary"))
@dp.message(Command("pay"))
async def salary_handler(message: types.Message, state: FSMContext) -> None:
    await state.clear()
    user = storage.get_user(message.from_user.id)
    if not user.is_linked:
        await prompt_bind_flow(message, state)
        return
    await send_period(message, user=user, mode="pay_cur", bonus=user.bonus_pct)


@dp.message(Command("target"))
@dp.message(Command("goal"))
async def target_cmd_handler(message: types.Message, state: FSMContext) -> None:
    user = storage.get_user(message.from_user.id)
    if not user.is_linked:
        await prompt_bind_flow(message, state)
        return

    if user.base_salary <= 0:
        await state.set_state(SalaryForm.waiting_for_base_salary)
        await message.answer(
            "👋 <b>Спочатку вкажіть вашу базову ставку</b> (за 144 год):\n\n"
            "Наприклад: <code>1500</code> або <code>1500 $</code> або <code>50000 грн</code>\n\n"
            "<i>(Або відправте /cancel щоб скасувати)</i>"
        )
        return

    text = (message.text or "").strip()
    parts = text.split()
    if len(parts) >= 2:
        m = re.search(r"(\d+(?:[.,]\d+)?)", parts[1])
        if m:
            target = float(m.group(1).replace(",", "."))
            user = storage.update_salary(message.from_user.id, target_salary=target)
            await state.clear()
            await send_period(message, user=user, mode="target", bonus=user.bonus_pct)
            return

    await state.set_state(SalaryForm.waiting_for_target_salary)
    await message.answer(
        "🎯 <b>Введіть бажану суму заробітку за цей період:</b>\n\n"
        f"<i>Поточна мета: {user.target_salary:,.2f} {user.currency}</i>\n\n"
        "Наприклад: <code>2000</code> або <code>2500 $</code> або <code>70000 грн</code>\n\n"
        "<i>(Або відправте /cancel щоб скасувати)</i>"
    )


@dp.message(Command("cancel"))
async def cancel_handler(message: types.Message, state: FSMContext) -> None:
    await state.clear()
    user = storage.get_user(message.from_user.id)
    await message.answer("Дію скасовано.", reply_markup=period_keyboard(user=user, active="pay_cur"))


@dp.message(Command("set_salary"))
async def set_salary_handler(message: types.Message, state: FSMContext) -> None:
    user = storage.get_user(message.from_user.id)
    if not user.is_linked:
        await prompt_bind_flow(message, state)
        return

    text = (message.text or "").strip()
    parts = text.split()
    if len(parts) < 2:
        await state.set_state(SalaryForm.waiting_for_base_salary)
        curr_sal = user.base_salary
        curr_curr = user.currency
        await message.answer(
            f"ℹ️ Ваша поточна ставка: <b>{curr_sal} {curr_curr}</b> за 144 год.\n\n"
            "Введіть нову ставку (наприклад: <code>1500</code> або <code>50000 грн</code>):"
        )
        return

    m = re.search(r"(\d+(?:[.,]\d+)?)", parts[1])
    if not m:
        await message.answer("❌ Будь ласка, вкажіть числове значення ставки, наприклад:\n<code>/set_salary 1200</code>")
        return
    amount = float(m.group(1).replace(",", "."))
    currency = parts[2] if len(parts) >= 3 else user.currency
    user = storage.update_salary(message.from_user.id, base_salary=amount, currency=currency)
    hourly = user.hourly_rate
    await state.clear()
    await message.answer(
        f"✅ Ставку успішно збережено у вашому профілі!\n\n"
        f"• Базова ставка: <b>{amount:,.2f} {currency}</b>\n"
        f"• Норма контракту: <b>144 год</b>\n"
        f"• Погодинна ставка: <b>{hourly:.3f} {currency}/год</b>\n\n"
        "Ось оновлений розрахунок зарплати:",
        reply_markup=period_keyboard(user=user, active="pay_cur", bonus=user.bonus_pct),
    )
    await send_period(message, user=user, mode="pay_cur", bonus=user.bonus_pct)


@dp.message(SalaryForm.waiting_for_base_salary)
async def process_base_salary_input(message: types.Message, state: FSMContext) -> None:
    text = (message.text or "").strip()
    m = re.search(r"(\d+(?:[.,]\d+)?)", text)
    if not m:
        await message.answer(
            "❌ Не вдалося розпізнати число. Введіть, будь ласка, суму (наприклад: <code>1500</code> або <code>50000 грн</code>):\n"
            "<i>(Або відправте /cancel для скасування)</i>"
        )
        return

    amount = float(m.group(1).replace(",", "."))
    currency = "$"
    lowered = text.lower()
    if "грн" in lowered or "uah" in lowered:
        currency = "грн"
    elif "€" in lowered or "eur" in lowered:
        currency = "€"
    elif "$" in lowered or "usd" in lowered:
        currency = "$"

    user = storage.update_salary(message.from_user.id, base_salary=amount, currency=currency)
    hourly = user.hourly_rate
    await state.clear()
    await message.answer(
        f"✅ Ставку успішно збережено у вашому профілі!\n\n"
        f"• Базова ставка: <b>{amount:,.2f} {currency}</b>\n"
        f"• Норма контракту: <b>144 год</b>\n"
        f"• Погодинна ставка: <b>{hourly:.3f} {currency}/год</b> (ставка ÷ 144)",
    )
    await send_period(message, user=user, mode="pay_cur", bonus=user.bonus_pct)


@dp.message(SalaryForm.waiting_for_target_salary)
async def process_target_salary_input(message: types.Message, state: FSMContext) -> None:
    text = (message.text or "").strip()
    m = re.search(r"(\d+(?:[.,]\d+)?)", text)
    if not m:
        await message.answer(
            "❌ Не вдалося розпізнати число. Введіть бажану суму (наприклад: <code>2000</code>):\n"
            "<i>(Або відправте /cancel для скасування)</i>"
        )
        return

    target = float(m.group(1).replace(",", "."))
    user = storage.update_salary(message.from_user.id, target_salary=target)
    await state.clear()
    await send_period(message, user=user, mode="target", bonus=user.bonus_pct)


@dp.callback_query(PeriodCallback.filter())
async def period_callback(
    query: types.CallbackQuery,
    callback_data: PeriodCallback,
    state: FSMContext,
) -> None:
    await query.answer()
    user = storage.get_user(
        query.from_user.id,
        username=query.from_user.username,
        full_name=query.from_user.full_name,
    )
    if not user.is_linked:
        await prompt_bind_flow(query.message, state)
        return

    # Інтерактивне введення ставки
    if callback_data.mode == "input_base":
        await state.set_state(SalaryForm.waiting_for_base_salary)
        curr_sal = user.base_salary
        curr_curr = user.currency
        prompt = (
            f"✏️ <b>Введіть вашу базову місячну ставку</b> (за 144 год):\n\n"
            f"<i>Поточна ставка у вашому профілі: {curr_sal} {curr_curr}</i>\n\n"
            "Наприклад: <code>1500</code> або <code>1500 $</code> або <code>50000 грн</code>\n\n"
            "<i>(Або надішліть /cancel щоб скасувати)</i>"
        )
        await query.message.answer(prompt)
        return

    # Інтерактивне введення мети
    if callback_data.mode == "input_target":
        if user.base_salary <= 0:
            await state.set_state(SalaryForm.waiting_for_base_salary)
            await query.message.answer(
                "👋 <b>Спочатку вкажіть вашу базову ставку</b> (за 144 год):\n\n"
                "Наприклад: <code>1500</code> або <code>50000 грн</code>\n\n"
                "<i>(Або надішліть /cancel щоб скасувати)</i>"
            )
            return

        await state.set_state(SalaryForm.waiting_for_target_salary)
        curr_t = user.target_salary
        curr_curr = user.currency
        prompt = "🎯 <b>Введіть бажану суму заробітку за цей період:</b>\n\n"
        if curr_t > 0:
            prompt += f"<i>Поточна мета: {curr_t:,.2f} {curr_curr}</i>\n\n"
        prompt += (
            "Наприклад: <code>2000</code> або <code>2500 $</code> або <code>70000 грн</code>\n\n"
            "<i>(Або надішліть /cancel щоб скасувати)</i>"
        )
        await query.message.answer(prompt)
        return

    # Збереження обраного бонусу в профіль
    if callback_data.bonus != user.bonus_pct:
        user = storage.update_salary(query.from_user.id, bonus_pct=callback_data.bonus)

    await send_period(
        query.message,
        user=user,
        mode=callback_data.mode,
        bonus=callback_data.bonus,
        edit=True,
    )


async def send_period(
    message: types.Message,
    *,
    user: UserProfile,
    mode: str,
    bonus: int = 0,
    edit: bool = False,
) -> None:
    loading = (
        "Розраховую цільову зарплату..."
        if mode == "target"
        else (
            "Розраховую зарплатний період..."
            if "pay" in mode
            else "Оновлюю твій розклад..."
        )
    )
    markup = period_keyboard(user=user, active=mode, bonus=bonus)
    if edit:
        await message.edit_text(loading, reply_markup=markup)
    else:
        status = await message.answer(loading, reply_markup=markup)
        message = status

    try:
        text = await render_period(user, mode, bonus=bonus)
    except SlingAuthError as exc:
        logger.exception("Schedule fetch failed")
        text = f"Не вдалося отримати розклад: {exc}"
    except Exception:
        logger.exception("Unexpected schedule error")
        text = "Сталася помилка під час запиту до Sling."

    await message.edit_text(text, reply_markup=markup)


async def main() -> None:
    logger.info("Starting Sling Telegram bot with multi-user isolation")
    logger.info("Mini App URL: %s", WEBAPP_URL)

    # ── 1. Start API server immediately so Mini App is available ──
    import api_server
    api_server.init(storage, client)
    app = api_server.create_app()
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, host="0.0.0.0", port=API_PORT)
    await site.start()
    logger.info("API server listening on http://0.0.0.0:%d", API_PORT)

    # ── 2. Preload org users in the background (non-blocking) ─────
    async def _preload():
        try:
            await asyncio.to_thread(client.get_org_users)
            logger.info("Sling org users preloaded successfully")
        except Exception as exc:
            logger.warning("Could not preload org users: %s", exc)

    asyncio.create_task(_preload())

    # ── 3. 24/7 Keep-Alive: Ping self URL + Keep Sling session alive ──
    async def _keep_alive():
        import httpx
        # Чекаємо 30 сек після старту
        await asyncio.sleep(30)
        logger.info("Keep-alive task started (prevents Render sleep + keeps Sling session active)")
        counter = 0
        while True:
            # Пінг Render веб-сервісу кожні 8 хвилин (480 сек), щоб не засинав
            try:
                ping_url = WEBAPP_URL if (WEBAPP_URL and WEBAPP_URL.startswith("http")) else f"http://127.0.0.1:{API_PORT}"
                async with httpx.AsyncClient(timeout=15.0) as http_c:
                    r = await http_c.get(f"{ping_url}/health")
                    logger.info("Keep-alive ping to %s/health: %s", ping_url, r.status_code)
            except Exception as e:
                logger.warning("Keep-alive ping warning: %s", e)

            # Кожні ~32 хв (4 цикли) тримаємо сесію Sling теплою і перевіряємо валідність
            counter += 1
            if counter >= 4:
                counter = 0
                try:
                    user_info = await asyncio.to_thread(client.get_current_user)
                    if user_info and user_info.get("id"):
                        logger.info("Sling session keep-alive OK (user: %s)", user_info.get("name"))
                    else:
                        logger.warning("Sling session returned empty user, attempting auto-relogin")
                        await asyncio.to_thread(client.login, force=True)
                except Exception as e:
                    logger.warning("Sling keep-alive error, attempting auto-relogin: %s", e)
                    try:
                        await asyncio.to_thread(client.login, force=True)
                    except Exception as login_err:
                        logger.error("Sling auto-relogin failed: %s", login_err)

            await asyncio.sleep(480)  # 8 хвилин

    asyncio.create_task(_keep_alive())

    try:
        await dp.start_polling(bot)
    finally:
        await runner.cleanup()


if __name__ == "__main__":
    asyncio.run(main())
