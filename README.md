# Sling Telegram Bot

Бот читає зміни з [Sling](https://app.getsling.com) і показує їх у Telegram.

Команди:

- `/start` — інструкція
- `/schedule` — зміни на найближчі тижні
- `/today` — зміна на сьогодні

## Налаштування

1. Створіть бота в [@BotFather](https://t.me/BotFather) і скопіюйте токен.
2. Скопіюйте `.env.example` у `.env` і заповніть:

```
TELEGRAM_BOT_TOKEN=...
SLING_ORG_ID=896606
SLING_USER_ID=28203851
SLING_USER_EMAIL=...
SLING_USER_PASSWORD=...
```

Пароль потрібен лише якщо збережена браузерна сесія закінчилась і бот має увійти сам.

3. Встановіть залежності:

```
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
playwright install chromium
```

4. Один раз увійдіть у Sling у вікні браузера:

```
python login.py
```

Сесія зберігається в `user_data/<SLING_AGENT_ID>/`.

5. Запустіть бота:

```
python bot.py
```

## Як це працює

1. Playwright піднімає збережений профіль Chromium і витягує Bearer-токен.
2. Бот робить GET до `https://api.getsling.com/v1/{orgId}/calendar/{orgId}/users/{userId}`.
3. Відповідь фільтрується за `user.id`, повторювані зміни розгортаються з `rrule`.
4. Якщо API повертає 401/403, сесія оновлюється повторним логіном.

Не комітьте `.env` і каталог `user_data`.
