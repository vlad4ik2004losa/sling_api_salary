/**
 * ============================================================================
 * SLING SALARY & SCHEDULE — V6 FULL AUTO EDITION (100% АВТОМАТИЗАЦІЯ ДЛЯ АГЕНТІВ)
 * ============================================================================
 * 
 * ПОВНА АВТОМАТИЗАЦІЯ — АГЕНТУ ВЗАГАЛІ НІЧОГО НЕ ПОТРІБНО РОБИТИ ВРУЧНУ:
 * 1. Авто-авторизація: пошта агента (@ops-team.tech) визначається автоматично з Google акаунта.
 * 2. Авто-завантаження Sling: розклад на 3 періоди тягнеться напряму зі Sling API.
 * 3. Авто-пошук листа в Gmail: скрипт сам знаходить офіційний лист від фінансистів
 *    («Ваша з/п за поточний період...») і витягує суму, години 1.0x, допки 1.5x та ставку!
 * 4. Авто-звірка (Аудит): таблиця сама порівнює години Sling із листом та рахує різницю до цента.
 * 5. Авто-генератор відповіді: у рядку 14 одразу з'являється готовий текст для менеджера:
 *    «Доброго дня! Все перевірив(ла), розрахунок повністю зійшовся, все Ок. Дякую!».
 * 6. Авто-тригер: скрипт автоматично оновлюється при кожному відкритті таблиці та щоранку о 9:00.
 * ============================================================================
 */

const DEFAULT_SLING_ORG_ID = "896606";
const DEFAULT_SLING_TOKEN = "dd3567a72a234de8bd29e12b77f83e6a";

/**
 * Меню при відкритті Google Таблиці
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('📊 Sling Зарплата')
    .addItem('🔄 Ручна тригерація бібліотеки (Оновити все)', 'manualTriggerLibrary')
    .addItem('⚡ Оновити все зараз (Sling + Пошта)', 'syncAllPeriods')
    .addItem('📌 Оновити поточний аркуш', 'syncActiveSheet')
    .addSeparator()
    .addItem('🔍 Авто-пошук листа ЗП в Gmail', 'autoFetchAndReconcileGmail')
    .addItem('📝 Готова відповідь для менеджера', 'showManagerReplyDialog')
    .addSeparator()
    .addItem('⚙️ Налаштувати авто-оновлення (Тригери)', 'setupAutoSyncTrigger')
    .addItem('✏️ Ввести дані з листа вручну (якщо немає в пошті)', 'promptEmailReconciliation')
    .addItem('⚙️ Змінити базову ставку / бонус вручну', 'promptSalaryConfig')
    .addItem('✉️ Вказати робочу пошту вручну', 'promptCustomEmail')
    .addItem('🔑 Оновити токен Sling', 'promptSlingToken')
    .addSeparator()
    .addItem('❓ Інструкція та правила аудиту', 'showHelp')
    .addToUi();
}

/**
 * Ручна тригерація центральної бібліотеки та оновлення всіх даних
 */
function manualTriggerLibrary() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.toast('⏳ Ручна тригерація бібліотеки: завантажуємо розклад зі Sling та перевіряємо пошту...', 'Бібліотека SlingPayroll', 10);
  try {
    // Очищаємо кеш, щоб отримати найсвіжіші дані
    try {
      CacheService.getScriptCache().removeAll(['SLING_ENGINE_CODE', 'SLING_CACHE']);
    } catch (e) {}

    // Виконуємо повну синхронізацію
    syncAllPeriods();

    ss.toast('✅ Бібліотеку успішно тригернуто! Усі 3 періоди та звірку оновлено.', 'Готово', 5);
  } catch (err) {
    SpreadsheetApp.getUi().alert('❌ Помилка тригерації бібліотеки: ' + err.message);
  }
}

/**
 * Автоматичний пошук офіційного листа розрахунку заробітної плати у Gmail
 */
function fetchLatestPayrollFromGmail(userName, userEmail) {
  try {
    const query = '("Ваша з/п за поточний період" OR "Ваша з/п" OR "Прошу відповісти на цей лист")';
    const threads = GmailApp.search(query, 0, 5);
    if (!threads || threads.length === 0) return null;

    // Ключові слова для пошуку рядка конкретного співробітника
    const nameParts = (userName || '').toLowerCase().split(/\s+/).filter(p => p.length > 2);
    if (userEmail && userEmail.includes('@')) {
      nameParts.push(userEmail.split('@')[0].toLowerCase());
    }

    for (let t = 0; t < threads.length; t++) {
      const messages = threads[t].getMessages();
      for (let m = messages.length - 1; m >= 0; m--) {
        const msg = messages[m];
        const body = msg.getPlainBody() || '';
        const html = msg.getBody() || '';
        const rawContent = (body + "\n" + html.replace(/<tr[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '))
          .replace(/&nbsp;/g, ' ');

        const lines = rawContent.split('\n');
        for (let l = 0; l < lines.length; l++) {
          const line = lines[l].trim();
          const lineLower = line.toLowerCase();

          // Перевіряємо, чи рядок стосується саме нашого співробітника
          const matchesEmployee = nameParts.length === 0 || nameParts.some(np => lineLower.includes(np));
          if (matchesEmployee && line.includes('144')) {
            const tokens = line.split(/\s+/).filter(t => t.length > 0);
            const idx144 = tokens.indexOf('144');
            if (idx144 !== -1 && idx144 + 6 < tokens.length) {
              const baseSalary = parseFloat(tokens[idx144 + 1].replace(',', '.'));
              const hours1x = parseFloat(tokens[idx144 + 3].replace(',', '.'));
              const hours15x = parseFloat(tokens[idx144 + 6].replace(',', '.'));
              let bonusPct = 20;
              if (idx144 + 9 < tokens.length) {
                const bVal = parseFloat(tokens[idx144 + 9].replace(',', '.'));
                if (!isNaN(bVal) && bVal > 0) bonusPct = bVal;
              }
              const total = parseFloat(tokens[tokens.length - 1].replace('$', '').replace(',', '.'));

              if (!isNaN(total) && total > 0) {
                return {
                  total: total,
                  baseSalary: !isNaN(baseSalary) ? baseSalary : 950,
                  hours1x: !isNaN(hours1x) ? hours1x : null,
                  hours15x: !isNaN(hours15x) ? hours15x : 0,
                  bonusPct: bonusPct,
                  subject: msg.getSubject(),
                  date: msg.getDate()
                };
              }
            }
          }
        }

        // Fallback: шукаємо суму "склала $1519.34"
        const totalMatch = rawContent.match(/склала\s*\$?([0-9\s]+[.,][0-9]{2})/i);
        if (totalMatch) {
          const total = parseFloat(totalMatch[1].replace(/\s/g, '').replace(',', '.'));
          return {
            total: total,
            baseSalary: 950,
            hours1x: null,
            hours15x: null,
            bonusPct: 20,
            subject: msg.getSubject(),
            date: msg.getDate()
          };
        }
      }
    }
  } catch (err) {
    Logger.log('Gmail auto-search warning: ' + err.message);
  }
  return null;
}

/**
 * Ручний виклик авто-пошуку листа з Gmail
 */
function autoFetchAndReconcileGmail() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getActiveSheet();
  ss.toast('🔍 Шукаємо офіційний лист у Gmail...', 'Авто-звірка', 5);

  const emailData = fetchLatestPayrollFromGmail();
  if (!emailData) {
    SpreadsheetApp.getUi().alert(
      'ℹ️ Лист ще не знайдено',
      'Офіційного листа про заробітну плату за цей період у пошті поки немає.\n\nКоли лист прийде, таблиця підтягне його автоматично, або ви можете ввести цифри через меню вручну.',
      SpreadsheetApp.getUi().ButtonSet.OK
    );
    return;
  }

  applyEmailDataToSheet(sheet, emailData);

  SpreadsheetApp.getUi().alert(
    '✅ Лист знайдено та підтягнуто автоматично!',
    `• Знайдено лист: "${emailData.subject || 'З/п'}"\n• Сума в листі: $${(emailData.total || 0).toFixed(2)}\n• Години 1.0x: ${emailData.hours1x || 0} год\n• Допки 1.5x: ${emailData.hours15x || 0} год\n\nТаблицю звірено, готову відповідь сформовано у рядку 14!`,
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

/**
 * Записує витягнуті з Gmail дані у таблицю
 */
function applyEmailDataToSheet(sheet, emailData) {
  if (!sheet || !emailData) return;
  if (emailData.hours1x !== null && emailData.hours1x > 0) {
    sheet.getRange('H9').setValue(emailData.hours1x);
  }
  if (emailData.hours15x !== null && emailData.hours15x >= 0) {
    sheet.getRange('H10').setValue(emailData.hours15x);
  }
  if (emailData.bonusPct !== null && emailData.bonusPct > 0) {
    sheet.getRange('H11').setValue(emailData.bonusPct / 100);
  }
  if (emailData.total !== null && emailData.total > 0) {
    sheet.getRange('H12').setValue(emailData.total);
  }
  if (emailData.baseSalary !== null && emailData.baseSalary > 0) {
    sheet.getRange('D8').setValue(emailData.baseSalary);
    sheet.getRange('H8').setValue(emailData.baseSalary);
  }
}

/**
 * Налаштовує автоматичні фонові тригери
 */
function setupAutoSyncTrigger() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const triggers = ScriptApp.getUserTriggers(ss);

  // Видаляємо старі тригери
  for (let i = 0; i < triggers.length; i++) {
    ScriptApp.deleteTrigger(triggers[i]);
  }

  // Створюємо тригер на відкриття таблиці
  ScriptApp.newTrigger('syncAllPeriods')
    .forSpreadsheet(ss)
    .onOpen()
    .create();

  // Створюємо щоденний ранковий тригер о 9:00
  ScriptApp.newTrigger('syncAllPeriods')
    .timeBased()
    .everyDays(1)
    .atHour(9)
    .create();

  SpreadsheetApp.getUi().alert(
    '⚡ Авто-оновлення активовано!',
    'Тепер таблиця автоматично оновлюється:\n1. Щоразу при відкритті документа агентом.\n2. Щоранку о 9:00 у фоновому режимі.\n\nАгентам більше не потрібно натискати жодних кнопок!',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

/**
 * Отримує налаштування ставки та бонусу
 */
function getSalaryConfig() {
  const props = PropertiesService.getDocumentProperties();
  return {
    baseSalary: Number(props.getProperty('BASE_SALARY')) || 950,
    bonusPct: Number(props.getProperty('BONUS_PCT')) || 20
  };
}

/**
 * Діалог налаштування ставки та бонусу
 */
function promptSalaryConfig() {
  const ui = SpreadsheetApp.getUi();
  const cfg = getSalaryConfig();

  // 1. Базова ставка
  const res1 = ui.prompt(
    '⚙️ Базова ставка',
    'Введіть вашу базову місячну ставку за 144 год (поточна: ' + cfg.baseSalary + ' $):',
    ui.ButtonSet.OK_CANCEL
  );
  if (res1.getSelectedButton() !== ui.Button.OK) return;
  const newBase = parseFloat(res1.getResponseText().replace(',', '.').trim()) || cfg.baseSalary;

  // 2. Бонус у %
  const res2 = ui.prompt(
    '🎁 Бонус (%)',
    'Введіть відсоток щомісячного бонусу (поточний: ' + cfg.bonusPct + '%):',
    ui.ButtonSet.OK_CANCEL
  );
  if (res2.getSelectedButton() !== ui.Button.OK) return;
  const newBonus = parseFloat(res2.getResponseText().replace(',', '.').trim()) || 0;

  // Зберігаємо
  const props = PropertiesService.getDocumentProperties();
  props.setProperty('BASE_SALARY', String(newBase));
  props.setProperty('BONUS_PCT', String(newBonus));

  // Оновлюємо значення на всіх аркушах
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheetNames = ['🔄 Поточний період', '◀️ Попередній період', '⏩ Майбутній період'];
  for (let i = 0; i < sheetNames.length; i++) {
    const s = ss.getSheetByName(sheetNames[i]);
    if (s) {
      s.getRange('D8').setValue(newBase);
      s.getRange('D12').setValue(newBonus / 100);
      s.getRange('H8').setValue(newBase);
      s.getRange('H11').setValue(newBonus / 100);
    }
  }

  ui.alert(
    '✅ Налаштування збережено!',
    `• Базова ставка: ${newBase} $\n• Бонус: ${newBonus}%\n\nТаблицю оновлено!`,
    ui.ButtonSet.OK
  );
}

/**
 * Діалог введення даних з отриманого офіційного листа для звірки
 */
function promptEmailReconciliation() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  
  if (!sheet || (!sheet.getName().includes('період') && !sheet.getName().includes('Поточний'))) {
    ui.alert('⚠️ Будь ласка, перейдіть на вкладку потрібного розрахункового періоду (наприклад, "🔄 Поточний період").');
    return;
  }

  // 1. Загальна сума з листа
  const resTotal = ui.prompt(
    '📩 Звірка: Сума з листа ($)',
    'Введіть підсумкову суму з листа (наприклад 1519.34):',
    ui.ButtonSet.OK_CANCEL
  );
  if (resTotal.getSelectedButton() !== ui.Button.OK) return;
  const emailTotal = parseFloat(resTotal.getResponseText().replace(',', '.').trim()) || 0;

  // 2. Години 1.0x з листа
  const cur1x = sheet.getRange('D10').getValue() || 0;
  const res1x = ui.prompt(
    '📩 Звірка: Години 1.0x (Total work/trainee/tickets)',
    'Введіть години 1.0x з таблиці листа (за даними Sling: ' + cur1x + ' год):',
    ui.ButtonSet.OK_CANCEL
  );
  if (res1x.getSelectedButton() !== ui.Button.OK) return;
  const email1x = parseFloat(res1x.getResponseText().replace(',', '.').trim()) || 0;

  // 3. Допки 1.5x з листа
  const cur15x = sheet.getRange('D11').getValue() || 0;
  const res15x = ui.prompt(
    '📩 Звірка: Допки 1.5x (Additional x1,5)',
    'Введіть години 1.5x з таблиці листа (за даними Sling: ' + cur15x + ' год):',
    ui.ButtonSet.OK_CANCEL
  );
  if (res15x.getSelectedButton() !== ui.Button.OK) return;
  const email15x = parseFloat(res15x.getResponseText().replace(',', '.').trim()) || 0;

  // Записуємо в таблицю
  sheet.getRange('H9').setValue(email1x);
  sheet.getRange('H10').setValue(email15x);
  sheet.getRange('H12').setValue(emailTotal);

  // Показуємо результат звірки
  const slingTotal = Number(sheet.getRange('D13').getValue()) || 0;
  const delta = Math.round((emailTotal - slingTotal) * 100) / 100;

  if (Math.abs(delta) < 0.05) {
    ui.alert(
      '🟢 ВСЕ ЗБІГАЄТЬСЯ ІДЕАЛЬНО!',
      `• Сума за Sling: $${slingTotal.toFixed(2)}\n• Сума в листі: $${emailTotal.toFixed(2)}\n• Різниця: $0.00\n\nМожете спокійно відповідати на лист менеджеру: «Все Ок»!`,
      ui.ButtonSet.OK
    );
  } else {
    ui.alert(
      '⚠️ ВИЯВЛЕНО РОЗБІЖНІСТЬ!',
      `• Сума за Sling: $${slingTotal.toFixed(2)}\n• Сума в листі: $${emailTotal.toFixed(2)}\n• Розбіжність: ${delta > 0 ? '+' : ''}${delta.toFixed(2)} $\n\nПеревірте рядок 14 у таблиці — там сформовано готовий текст для відповіді менеджеру.`,
      ui.ButtonSet.OK
    );
  }
}

/**
 * Вікно з готовим текстом для відповіді менеджеру
 */
function showManagerReplyDialog() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();

  const msg = sheet.getRange('A14').getValue();
  if (!msg || msg.toString().startsWith('💡')) {
    ui.alert(
      'ℹ️ Звірка ще не проведена',
      'Спочатку натисніть «📩 Ввести дані з офіційного листа для звірки» або введіть значення у колонку H (Рядки 9, 10, 12).',
      ui.ButtonSet.OK
    );
    return;
  }

  ui.alert('📝 Готовий текст відповіді для менеджера', msg.toString(), ui.ButtonSet.OK);
}

/**
 * Отримує діючий токен Sling
 */
function getSlingToken() {
  const props = PropertiesService.getDocumentProperties();
  return props.getProperty('SLING_TOKEN') || DEFAULT_SLING_TOKEN;
}

/**
 * Отримує діючий Org ID
 */
function getSlingOrgId() {
  const props = PropertiesService.getDocumentProperties();
  return props.getProperty('SLING_ORG_ID') || DEFAULT_SLING_ORG_ID;
}

/**
 * Оновити токен Sling
 */
function promptSlingToken() {
  const ui = SpreadsheetApp.getUi();
  const currentToken = getSlingToken();
  const res = ui.prompt(
    '🔑 Налаштування токена Sling',
    'Поточний токен: ' + currentToken.substring(0, 10) + '...\n\nВведіть новий токен Sling:',
    ui.ButtonSet.OK_CANCEL
  );

  if (res.getSelectedButton() === ui.Button.OK) {
    const val = res.getResponseText().trim();
    if (val) {
      PropertiesService.getDocumentProperties().setProperty('SLING_TOKEN', val);
      ui.alert('✅ Токен Sling збережено!');
    }
  }
}

/**
 * Отримує робочий email поточного користувача
 */
function getUserEmail() {
  let email = Session.getActiveUser().getEmail();
  if (email && email.trim() !== '') {
    return email.trim().toLowerCase();
  }

  const props = PropertiesService.getDocumentProperties();
  const saved = props.getProperty('USER_EMAIL');
  if (saved && saved.trim() !== '') {
    return saved.trim().toLowerCase();
  }

  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt(
    '👤 Авторизація Sling',
    'Вкажіть ваш робочий email (@ops-team.tech):',
    ui.ButtonSet.OK_CANCEL
  );

  if (res.getSelectedButton() === ui.Button.OK) {
    const val = res.getResponseText().trim().toLowerCase();
    if (val) {
      props.setProperty('USER_EMAIL', val);
      return val;
    }
  }

  return null;
}

/**
 * Змінити робочу пошту
 */
function promptCustomEmail() {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getDocumentProperties();
  const cur = props.getProperty('USER_EMAIL') || Session.getActiveUser().getEmail() || '';

  const res = ui.prompt(
    '✉️ Робоча пошта',
    'Поточна пошта: ' + (cur || 'не вказано') + '\n\nВведіть новий email (@ops-team.tech):',
    ui.ButtonSet.OK_CANCEL
  );

  if (res.getSelectedButton() === ui.Button.OK) {
    const val = res.getResponseText().trim().toLowerCase();
    if (val) {
      props.setProperty('USER_EMAIL', val);
      ui.alert('✅ Робочу пошту збережено: ' + val + '\nТепер натисніть "Оновити всі 3 періоди".');
    }
  }
}

/**
 * Прямий HTTP GET запит до Sling API
 */
function slingFetch(endpoint) {
  const token = getSlingToken();
  const orgId = getSlingOrgId();
  const url = 'https://api.getsling.com' + endpoint;

  const options = {
    method: 'GET',
    muteHttpExceptions: true,
    headers: {
      'Authorization': token,
      'Accept': 'application/json',
      'org-id': String(orgId)
    }
  };

  const response = UrlFetchApp.fetch(url, options);
  const code = response.getResponseCode();
  const text = response.getContentText();

  if (code === 401 || code === 403) {
    throw new Error('Токен доступу до Sling застарів. Оновіть токен через меню "📊 Sling Зарплата ➔ 🔑 Оновити токен Sling".');
  }

  if (code !== 200) {
    throw new Error('Sling API повернув помилку HTTP ' + code + ': ' + text.substring(0, 200));
  }

  return JSON.parse(text);
}

/**
 * Розрахунок діапазонів 3 періодів (з 20 по 19 число)
 */
function getPeriodWindows() {
  const now = new Date();
  const curYear = now.getFullYear();
  const curMonth = now.getMonth();
  const day = now.getDate();

  let baseYear = curYear;
  let baseMonth = curMonth;
  if (day < 20) {
    baseMonth = curMonth - 1;
    if (baseMonth < 0) {
      baseMonth = 11;
      baseYear = curYear - 1;
    }
  }

  const makeWindow = (y, m) => {
    const s = new Date(Date.UTC(y, m, 20, 0, 0, 0));
    let nextY = y;
    let nextM = m + 1;
    if (nextM > 11) {
      nextM = 0;
      nextY = y + 1;
    }
    const e = new Date(Date.UTC(nextY, nextM, 20, 0, 0, 0));

    const pad = (n) => String(n).padStart(2, '0');
    const label = `20.${pad(m + 1)}.${y} — 19.${pad(nextM + 1)}.${nextY}`;
    return { start: s, end: e, label: label };
  };

  const curWin = makeWindow(baseYear, baseMonth);

  let prevM = baseMonth - 1;
  let prevY = baseYear;
  if (prevM < 0) {
    prevM = 11;
    prevY = baseYear - 1;
  }
  const prevWin = makeWindow(prevY, prevM);

  let nextM = baseMonth + 1;
  let nextY = baseYear;
  if (nextM > 11) {
    nextM = 0;
    nextY = baseYear + 1;
  }
  const nextWin = makeWindow(nextY, nextM);

  return {
    cur: curWin,
    prev: prevWin,
    next: nextWin,
    overallQuery: `${prevWin.start.toISOString()}/${nextWin.end.toISOString()}`
  };
}

/**
 * Класифікація змін
 */
function classifyShift(shift, groupsMap) {
  const parts = [];
  if (shift.summary) parts.push(String(shift.summary));
  if (shift.subject) parts.push(String(shift.subject));
  if (shift.notes) parts.push(String(shift.notes));
  if (shift.type) parts.push(String(shift.type));

  // 1. Пошук назви позиції за ID у groupsMap (Sling зберігає назву зміни в position.id!)
  if (shift.position) {
    const posId = (typeof shift.position === 'object' && shift.position.id) ? String(shift.position.id) : String(shift.position);
    if (groupsMap && groupsMap[posId]) {
      parts.push(groupsMap[posId]);
    } else if (typeof shift.position === 'string') {
      parts.push(shift.position);
    }
  }

  // 2. Пошук назви групи за ID
  if (shift.group) {
    const grpId = (typeof shift.group === 'object' && shift.group.id) ? String(shift.group.id) : String(shift.group);
    if (groupsMap && groupsMap[grpId]) {
      parts.push(groupsMap[grpId]);
    } else if (typeof shift.group === 'string') {
      parts.push(shift.group);
    }
  }

  // 3. Пошук локації за ID
  if (shift.location) {
    const locId = (typeof shift.location === 'object' && shift.location.id) ? String(shift.location.id) : String(shift.location);
    if (groupsMap && groupsMap[locId]) {
      parts.push(groupsMap[locId]);
    }
  }

  const text = parts.join(' ').toLowerCase();

  // 1. Понаднормова допка 1.5x
  if (text.includes("1.5x") || text.includes("1,5x") || text.includes("допка 1.5") || text.includes("допка 1,5") || text.includes("overtime")) {
    return {
      label: "💰 Допка 1.5x",
      multi: 1.5,
      bgColor: "#FEF3C7",
      fontColor: "#92400E"
    };
  }

  // 2. Тікетна допка 1.0x
  if (text.includes("ticket") || text.includes("тікет") || text.includes("тикет") || text.includes("допка 1.0") || text.includes("допка 1,0")) {
    return {
      label: "🎫 Тікетна допка 1.0x",
      multi: 1.0,
      bgColor: "#E0F2FE",
      fontColor: "#0369A1"
    };
  }

  // 3. Мітинг / Зустріч
  if (text.includes("meeting") || text.includes("мітинг") || text.includes("митинг") || text.includes("1-1") || text.includes("1:1") || text.includes("sync")) {
    return {
      label: "👥 Мітинг 1.0x",
      multi: 1.0,
      bgColor: "#EDE9FE",
      fontColor: "#5B21B6"
    };
  }

  // 4. Лікарняний
  if (text.includes("sick") || text.includes("лікарнян") || text.includes("больнич")) {
    return {
      label: "🏥 Лікарняний 1.0x",
      multi: 1.0,
      bgColor: "#FEE2E2",
      fontColor: "#991B1B"
    };
  }

  // 5. Відпустка
  if (text.includes("vacation") || text.includes("відпуст")) {
    return {
      label: "🏖 Відпустка 1.0x",
      multi: 1.0,
      bgColor: "#D1FAE5",
      fontColor: "#065F46"
    };
  }

  // 6. Без оплати
  if (text.includes("unpaid") || text.includes("без оплат")) {
    return {
      label: "⏳ Без оплати",
      multi: 0.0,
      bgColor: "#F3F4F6",
      fontColor: "#6B7280"
    };
  }

  // 7. Основна зміна
  return {
    label: "📅 Основна зміна 1.0x",
    multi: 1.0,
    bgColor: "#FFFFFF",
    fontColor: "#1E293B"
  };
}

/**
 * Оновлення всіх 3 періодів
 */
function syncAllPeriods() {
  const email = getUserEmail();
  if (!email) {
    SpreadsheetApp.getUi().alert('⚠️ Будь ласка, вкажіть ваш робочий email для завантаження змін зі Sling.');
    return;
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.toast('⏳ Отримуємо розклад напряму зі Sling API...', 'Синхронізація', 15);

  try {
    const orgId = getSlingOrgId();

    // 1. Користувачі організації
    const orgUsers = slingFetch(`/v1/${orgId}/users`);
    let matchedUser = null;

    for (let i = 0; i < orgUsers.length; i++) {
      const u = orgUsers[i];
      const uEmail = String(u.email || '').trim().toLowerCase();
      if (uEmail && uEmail === email) {
        matchedUser = u;
        break;
      }
    }

    if (!matchedUser && email.indexOf('@') !== -1) {
      const prefix = email.split('@')[0].replace(/[._-]/g, ' ').toLowerCase();
      for (let i = 0; i < orgUsers.length; i++) {
        const u = orgUsers[i];
        const fullName = `${u.name || ''} ${u.lastname || ''}`.trim().toLowerCase();
        if (fullName && (prefix.includes(fullName) || fullName.includes(prefix))) {
          matchedUser = u;
          break;
        }
      }
    }

    if (!matchedUser) {
      SpreadsheetApp.getUi().alert(
        '❌ Співробітника не знайдено',
        `Співробітника з email "${email}" не знайдено у Sling організації.\n\nПеревірте правильність написання пошти.`,
        SpreadsheetApp.getUi().ButtonSet.OK
      );
      return;
    }

    const slingUserId = Number(matchedUser.id);
    const slingUserName = `${matchedUser.name || ''} ${matchedUser.lastname || ''}`.trim();
    const slingUserEmail = matchedUser.email || email;

    // 2. Групи / позиції
    let groupsMap = {};
    try {
      const groupsList = slingFetch('/v1/groups');
      if (Array.isArray(groupsList)) {
        for (let i = 0; i < groupsList.length; i++) {
          const g = groupsList[i];
          if (g.id && g.name) {
            groupsMap[String(g.id)] = g.name;
          }
        }
      }
    } catch (e) {}

    // 3. Вікна 3 періодів
    const windows = getPeriodWindows();

    // 4. Отримуємо зміни календаря напряму зі Sling
    const rawItems = slingFetch(`/v1/calendar/${orgId}/users/${slingUserId}?dates=${windows.overallQuery}`);

    const userItems = [];
    for (let i = 0; i < rawItems.length; i++) {
      const item = rawItems[i];
      const assignedId = item.user && item.user.id ? Number(item.user.id) : null;
      if (assignedId === slingUserId) {
        userItems.push(item);
      }
    }

    // 5. Рендеримо 3 окремі вкладки
    renderPeriodSheet(ss, '🔄 Поточний період', windows.cur, userItems, slingUserName, slingUserEmail, groupsMap);
    renderPeriodSheet(ss, '◀️ Попередній період', windows.prev, userItems, slingUserName, slingUserEmail, groupsMap);
    renderPeriodSheet(ss, '⏩ Майбутній період', windows.next, userItems, slingUserName, slingUserEmail, groupsMap);

    const curSheet = ss.getSheetByName('🔄 Поточний період');
    if (curSheet) {
      ss.setActiveSheet(curSheet);
    }

    // 6. Автоматичний пошук та підтягування листа з Gmail (без жодних дій агента!)
    try {
      const emailData = fetchLatestPayrollFromGmail(slingUserName, slingUserEmail);
      if (emailData && curSheet) {
        applyEmailDataToSheet(curSheet, emailData);
      }
    } catch (e) {
      Logger.log('Gmail auto-apply skipped: ' + e.message);
    }

    // 7. Автоматична ініціалізація тригера фонового оновлення (якщо ще не налаштовано)
    try {
      const triggers = ScriptApp.getUserTriggers(ss);
      if (triggers.length === 0) {
        ScriptApp.newTrigger('syncAllPeriods').forSpreadsheet(ss).onOpen().create();
        ScriptApp.newTrigger('syncAllPeriods').timeBased().everyDays(1).atHour(9).create();
      }
    } catch (e) {}

    ss.toast('✅ Всі дані успішно підтягнуто (Sling + Gmail)!', 'Готово', 5);
  } catch (err) {
    SpreadsheetApp.getUi().alert('❌ Помилка завантаження: ' + err.message);
  }
}

/**
 * Оновлює активний аркуш
 */
function syncActiveSheet() {
  syncAllPeriods();
}

/**
 * Оформлює та заповнює аркуш одного періоду (V6 Reconciliation Edition)
 */
function renderPeriodSheet(ss, sheetName, win, allUserItems, userName, userEmail, groupsMap) {
  let sheet = ss.getSheetByName(sheetName);
  const cfg = getSalaryConfig();

  let curBase = cfg.baseSalary;
  let curBonus = cfg.bonusPct;

  // Зберігаємо внесені дані з листа (якщо вже були введені)
  let email1x = 0;
  let email15x = 0;
  let emailBonusPct = curBonus;
  let emailTotal = 0;

  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  } else {
    try {
      const d8Val = sheet.getRange('D8').getValue();
      if (d8Val && !isNaN(d8Val) && Number(d8Val) > 0) curBase = Number(d8Val);

      const d12Val = sheet.getRange('D12').getValue();
      if (d12Val !== '' && !isNaN(d12Val)) curBonus = Number(d12Val) > 1 ? Number(d12Val) : Number(d12Val) * 100;

      const h9Val = sheet.getRange('H9').getValue();
      if (h9Val && !isNaN(h9Val) && Number(h9Val) > 0) email1x = Number(h9Val);

      const h10Val = sheet.getRange('H10').getValue();
      if (h10Val && !isNaN(h10Val) && Number(h10Val) > 0) email15x = Number(h10Val);

      const h11Val = sheet.getRange('H11').getValue();
      if (h11Val !== '' && !isNaN(h11Val)) emailBonusPct = Number(h11Val) > 1 ? Number(h11Val) : Number(h11Val) * 100;

      const h12Val = sheet.getRange('H12').getValue();
      if (h12Val && !isNaN(h12Val) && Number(h12Val) > 0) emailTotal = Number(h12Val);
    } catch (e) {}
    sheet.clear();
  }

  // Колір ярлика вкладки
  if (sheetName.includes('Поточний')) {
    sheet.setTabColor('#10B981'); // Emerald
  } else if (sheetName.includes('Попередній')) {
    sheet.setTabColor('#64748B'); // Gray
  } else {
    sheet.setTabColor('#3B82F6'); // Blue
  }

  // 1. Верхній банер
  sheet.getRange('A1:I1').merge()
    .setValue('SLING — ОФІЦІЙНИЙ РОЗРАХУНОК ТА АУДИТ ЗАРПЛАТИ')
    .setBackground('#1E293B')
    .setFontColor('#FFFFFF')
    .setFontWeight('bold')
    .setFontSize(12)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(1, 32);

  // 2. Метадані співробітника та періоду (Рядки 2 та 3)
  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'GMT+2', 'dd.MM.yyyy, HH:mm');
  sheet.getRange('A2:B2').merge().setValue('👤 Співробітник:').setFontWeight('bold').setFontColor('#475569');
  sheet.getRange('C2:D2').merge().setValue(userName).setFontWeight('bold');
  sheet.getRange('E2').setValue('✉️ Email:').setFontWeight('bold').setFontColor('#475569');
  sheet.getRange('F2:G2').merge().setValue(userEmail);
  sheet.getRange('H2:I2').merge().setValue('⏱ Оновлено: ' + nowStr).setFontColor('#64748B').setFontSize(9).setHorizontalAlignment('right');

  sheet.getRange('A3:B3').merge().setValue('📅 Період виплати:').setFontWeight('bold').setFontColor('#475569');
  sheet.getRange('C3:D3').merge().setValue(win.label).setFontWeight('bold').setFontColor('#1E40AF');
  sheet.getRange('E3').setValue('⏱ Норма годин:').setFontWeight('bold').setFontColor('#475569');
  sheet.getRange('F3:G3').merge().setValue('144 год').setFontWeight('bold').setHorizontalAlignment('center');
  sheet.getRange('H3:I3').merge().setValue('🟢 Синхронізовано зі Sling').setFontWeight('bold').setFontColor('#16A34A').setHorizontalAlignment('right');
  sheet.setRowHeight(2, 24);
  sheet.setRowHeight(3, 24);

  // 3. ВЕЛИКІ KPI-КАРТКИ (Рядки 5 та 6)
  // Card 1: РАЗОМ ЗА SLING (Cols A..C)
  sheet.getRange('A5:C5').merge()
    .setValue('💎 РАЗОМ ЗА SLING')
    .setBackground('#DCFCE7')
    .setFontColor('#166534')
    .setFontWeight('bold')
    .setFontSize(10)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  sheet.getRange('A6:C6').merge()
    .setFormula('=D13')
    .setBackground('#DCFCE7')
    .setFontColor('#14532D')
    .setFontWeight('bold')
    .setFontSize(16)
    .setNumberFormat('$#,##0.00')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  // Card 2: ВСЬОГО ГОДИН SLING (Cols D..F)
  sheet.getRange('D5:F5').merge()
    .setValue('⏱ ВСЬОГО ОПЛАЧУВАНИХ ГОДИН')
    .setBackground('#EFF6FF')
    .setFontColor('#1E40AF')
    .setFontWeight('bold')
    .setFontSize(10)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  sheet.getRange('D6:F6').merge()
    .setFormula('=(D10) + (D11 * 1.5)')
    .setBackground('#EFF6FF')
    .setFontColor('#1E3A8A')
    .setFontWeight('bold')
    .setFontSize(16)
    .setNumberFormat('0.00 "год"')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  // Card 3: СТАТУС ЗВІРКИ З ЛИСТОМ (Cols G..I)
  sheet.getRange('G5:I5').merge()
    .setValue('⚖️ СТАТУС ЗВІРКИ З ЛИСТОМ')
    .setBackground('#FEF3C7')
    .setFontColor('#92400E')
    .setFontWeight('bold')
    .setFontSize(10)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  sheet.getRange('G6:I6').merge()
    .setFormula('=IF(H12=0; "⚪ Введіть суму з листа"; IF(ABS(D13 - H12) < 0.05; "🟢 ВСЕ ЗБІГАЄТЬСЯ (OK)"; "🔴 Є РОЗБІЖНІСТЬ"))')
    .setBackground('#FEF3C7')
    .setFontColor('#78350F')
    .setFontWeight('bold')
    .setFontSize(13)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  sheet.setRowHeight(5, 24);
  sheet.setRowHeight(6, 36);

  sheet.getRange('A5:C6').setBorder(true, true, true, true, false, false, '#86EFAC', SpreadsheetApp.BorderStyle.SOLID);
  sheet.getRange('D5:F6').setBorder(true, true, true, true, false, false, '#93C5FD', SpreadsheetApp.BorderStyle.SOLID);
  sheet.getRange('G5:I6').setBorder(true, true, true, true, false, false, '#FCD34D', SpreadsheetApp.BorderStyle.SOLID);

  // 4. ДВА БЛОКИ: ФАКТ SLING ТА АУДИТ ЛИСТА (Рядки 8-13)
  // Лівий блок (Cols A..E): Розрахунок за даними Sling
  // Правий блок (Cols F..I): Дані з офіційного листа та дельта розбіжностей

  // Рядок 8: Базова ставка
  sheet.getRange('A8:C8').merge().setValue('Базова ставка (за 144 год):').setFontWeight('bold');
  sheet.getRange('D8:E8').merge()
    .setValue(curBase)
    .setBackground('#ECFDF5')
    .setFontWeight('bold')
    .setFontColor('#065F46')
    .setNumberFormat('$#,##0.00')
    .setHorizontalAlignment('center');

  sheet.getRange('F8:G8').merge().setValue('📩 Базова ставка в листі:').setFontWeight('bold');
  sheet.getRange('H8:I8').merge()
    .setValue(curBase)
    .setBackground('#F8FAFC')
    .setFontWeight('bold')
    .setNumberFormat('$#,##0.00')
    .setHorizontalAlignment('center');

  // Рядок 9: Погодинна ставка / Години 1.0x
  sheet.getRange('A9:C9').merge().setValue('Погодинна ставка ($/год):').setFontWeight('bold');
  sheet.getRange('D9:E9').merge()
    .setFormula('=IF(D8>0; ROUND(D8 / 144; 3); 0)')
    .setFontWeight('bold')
    .setNumberFormat('$#,##0.000')
    .setHorizontalAlignment('center');

  sheet.getRange('F9:G9').merge().setValue('📩 Години 1.0x за листом:').setFontWeight('bold');
  sheet.getRange('H9')
    .setValue(email1x > 0 ? email1x : '')
    .setBackground('#FEF3C7')
    .setNumberFormat('0.000 "год"')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setNote('💡 Введіть години 1.0x (Total work, trainee, tickets) з листа.');
  sheet.getRange('I9')
    .setFormula('=IF(H9>0; H9 - D10; 0)')
    .setNumberFormat('+0.000 "год";-0.000 "год";"0.000 год"')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');

  // Рядок 10: Години 1.0x / Допки 1.5x
  sheet.getRange('A10:C10').merge().setValue('Години 1.0x (норм/відпуст/міт):').setFontWeight('bold');
  sheet.getRange('D10')
    .setFormula('=SUMIFS(E18:E; G18:G; 1)')
    .setNumberFormat('0.000 "год"')
    .setHorizontalAlignment('center')
    .setFontWeight('bold');
  sheet.getRange('E10')
    .setFormula('=ROUND(D10 * D9; 1)')
    .setNumberFormat('$#,##0.00')
    .setFontWeight('bold')
    .setHorizontalAlignment('right');

  sheet.getRange('F10:G10').merge().setValue('📩 Допки 1.5x за листом:').setFontWeight('bold');
  sheet.getRange('H10')
    .setValue(email15x > 0 ? email15x : '')
    .setBackground('#FEF3C7')
    .setNumberFormat('0.00 "год"')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setNote('💡 Введіть додаткові години 1.5x (Additional x1,5) з листа.');
  sheet.getRange('I10')
    .setFormula('=IF(H10>0; H10 - D11; 0)')
    .setNumberFormat('+0.00 "год";-0.00 "год";"0.00 год"')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');

  // Рядок 11: Допки 1.5x / Бонус %
  sheet.getRange('A11:C11').merge().setValue('Допки 1.5x (понаднормові):').setFontWeight('bold');
  sheet.getRange('D11')
    .setFormula('=SUMIFS(E18:E; G18:G; 1.5)')
    .setNumberFormat('0.00 "год"')
    .setHorizontalAlignment('center')
    .setFontWeight('bold')
    .setBackground('#FEF3C7');
  sheet.getRange('E11')
    .setFormula('=ROUND(D11 * D9 * 1.5; 1)')
    .setNumberFormat('$#,##0.00')
    .setFontWeight('bold')
    .setHorizontalAlignment('right');

  sheet.getRange('F11:G11').merge().setValue('📩 Бонус за листом (%):').setFontWeight('bold');
  sheet.getRange('H11:I11').merge()
    .setValue(emailBonusPct / 100)
    .setBackground('#F8FAFC')
    .setNumberFormat('0.0%')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');

  // Рядок 12: Бонус / Разом у листі
  sheet.getRange('A12:C12').merge().setValue('Бонус від ставки:').setFontWeight('bold');
  sheet.getRange('D12')
    .setValue(curBonus / 100)
    .setNumberFormat('0.0%')
    .setHorizontalAlignment('center')
    .setFontWeight('bold')
    .setBackground('#FEF3C7');
  sheet.getRange('E12')
    .setFormula('=D8 * D12')
    .setNumberFormat('$#,##0.00')
    .setFontWeight('bold')
    .setHorizontalAlignment('right');

  sheet.getRange('F12:G12').merge().setValue('📩 РАЗОМ У ЛИСТІ ($):').setFontWeight('bold').setFontColor('#1E3A8A');
  sheet.getRange('H12:I12').merge()
    .setValue(emailTotal > 0 ? emailTotal : '')
    .setBackground('#FEF3C7')
    .setFontWeight('bold')
    .setFontSize(11)
    .setNumberFormat('$#,##0.00')
    .setHorizontalAlignment('center')
    .setNote('💡 Введіть підсумкову суму Total ($) з листа фінансистів.');

  // Рядок 13: РАЗОМ ЗА SLING / РІЗНИЦЯ (ДЕЛЬТА)
  sheet.getRange('A13:C13').merge().setValue('РАЗОМ ЗА SLING:').setFontWeight('bold').setFontSize(11);
  sheet.getRange('D13:E13').merge()
    .setFormula('=ROUND(((D10 + D11 * 1.5) * (D8 / 144)) + E12; 2)')
    .setBackground('#DCFCE7')
    .setFontWeight('bold')
    .setFontSize(12)
    .setFontColor('#14532D')
    .setNumberFormat('$#,##0.00')
    .setHorizontalAlignment('center');

  sheet.getRange('F13:G13').merge().setValue('⚖️ РІЗНИЦЯ (ДЕЛЬТА З/П):').setFontWeight('bold').setFontSize(11);
  sheet.getRange('H13:I13').merge()
    .setFormula('=IF(H12=0; "—"; ROUND(H12 - D13; 2))')
    .setBackground('#EFF6FF')
    .setFontWeight('bold')
    .setFontSize(12)
    .setNumberFormat('+$#,##0.00;-$#,##0.00;"$0.00 (Збігається)"')
    .setHorizontalAlignment('center');

  for (let r = 8; r <= 13; r++) {
    sheet.setRowHeight(r, 24);
  }

  sheet.getRange('A8:E13').setBorder(true, true, true, true, true, true, '#CBD5E1', SpreadsheetApp.BorderStyle.SOLID);
  sheet.getRange('F8:I13').setBorder(true, true, true, true, true, true, '#CBD5E1', SpreadsheetApp.BorderStyle.SOLID);

  // Рядок 14: АВТОМАТИЧНИЙ ГЕНЕРАТОР ВІДПОВІДІ ДЛЯ МЕНЕДЖЕРА
  sheet.getRange('A14:I14').merge()
    .setFormula('=IF(H12=0; "💡 Введіть суму з листа в комірку H12 справа, щоб провести автоматичну звірку та отримати готову відповідь."; IF(ABS(D13 - H12) < 0.05; "✅ ВІДПОВІДЬ МЕНЕДЖЕРУ: «Доброго дня! Все перевірив(ла), розрахунок повністю зійшовся ($" & TEXT(D13; "0.00") & "), все Ок. Дякую!»"; "⚠️ ВІДПОВІДЬ МЕНЕДЖЕРУ: «Доброго дня! При звірці зі Sling виявлено розбіжність на " & TEXT(H12 - D13; "+$#,##0.00;-$#,##0.00") & " (у Sling " & TEXT(D10; "0.0") & "г 1.0x / " & TEXT(D11; "0.0") & "г 1.5x, а в листі " & TEXT(H9; "0.0") & "г / " & TEXT(H10; "0.0") & "г). Перевірте, будь ласка.»"))')
    .setBackground('#F1F5F9')
    .setFontColor('#0F172A')
    .setFontWeight('bold')
    .setFontSize(10)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(14, 28);
  sheet.getRange('A14:I14').setBorder(true, true, true, true, false, false, '#94A3B8', SpreadsheetApp.BorderStyle.SOLID);

  // 5. Легенда стилів змін (Рядок 16)
  sheet.getRange('A16:I16').merge()
    .setValue('🎨 СТИЛІ ЗМІН:   💰 Допка 1.5x (золотий)   |   🎫 Тікети (блакитний)   |   👥 Мітинг (фіолетовий)   |   🏥 Лікарняний (червоний)   |   🏖 Відпустка (зелений)   |   📅 Основна зміна')
    .setBackground('#F8FAFC')
    .setFontColor('#475569')
    .setFontSize(9)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(16, 22);

  // 6. Заголовки таблиці змін (Рядок 18)
  const headers = [
    'Дата', 'День', 'Початок', 'Кінець', 'Тривалість (год)', 'Тип зміни', 'Коефіцієнт', 'Оплачувані год', 'Нараховано ($)'
  ];
  sheet.getRange('A18:I18')
    .setValues([headers])
    .setBackground('#1E293B')
    .setFontColor('#FFFFFF')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(18, 26);

  // 7. Відбір та розрахунок змін конкретного періоду
  const shiftsInWindow = [];
  const ukWeekdays = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

  for (let i = 0; i < allUserItems.length; i++) {
    const item = allUserItems[i];
    if (!item.dtstart || !item.dtend) continue;

    const sDt = new Date(item.dtstart);
    const eDt = new Date(item.dtend);

    if (sDt >= win.start && sDt < win.end) {
      const durHours = Math.round(((eDt - sDt) / (1000 * 3600)) * 100) / 100;
      const cls = classifyShift(item, groupsMap);

      const pad = (n) => String(n).padStart(2, '0');
      const dateDisplay = `${pad(sDt.getDate())}.${pad(sDt.getMonth() + 1)}.${sDt.getFullYear()}`;
      const weekday = ukWeekdays[sDt.getDay()];
      const startTime = `'${pad(sDt.getHours())}:${pad(sDt.getMinutes())}`;
      const endTime = `'${pad(eDt.getHours())}:${pad(eDt.getMinutes())}`;

      shiftsInWindow.push({
        sDt: sDt,
        dateDisplay: dateDisplay,
        weekday: weekday,
        startTime: startTime,
        endTime: endTime,
        durHours: durHours,
        label: cls.label,
        multi: cls.multi,
        bgColor: cls.bgColor,
        fontColor: cls.fontColor
      });
    }
  }

  shiftsInWindow.sort((a, b) => a.sDt - b.sDt);

  const startRow = 19;
  if (shiftsInWindow.length === 0) {
    sheet.getRange(startRow, 1, 1, 9).merge()
      .setValue('У цей розрахунковий період змін ще немає в Sling.')
      .setFontStyle('italic')
      .setFontColor('#64748B')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');
    sheet.setRowHeight(startRow, 32);
  } else {
    const rows = [];
    for (let i = 0; i < shiftsInWindow.length; i++) {
      const s = shiftsInWindow[i];
      const rowIdx = startRow + i;
      rows.push([
        s.dateDisplay,
        s.weekday,
        s.startTime,
        s.endTime,
        s.durHours,
        s.label,
        s.multi,
        '=E' + rowIdx + '*G' + rowIdx,
        '=H' + rowIdx + '*$D$9'
      ]);
    }

    const range = sheet.getRange(startRow, 1, rows.length, 9);
    sheet.getRange(startRow, 3, rows.length, 2).setNumberFormat('@');
    range.setValues(rows);

    sheet.getRange(startRow, 1, rows.length, 1).setHorizontalAlignment('center');
    sheet.getRange(startRow, 2, rows.length, 1).setHorizontalAlignment('center');
    sheet.getRange(startRow, 3, rows.length, 2).setNumberFormat('@').setHorizontalAlignment('center');
    sheet.getRange(startRow, 5, rows.length, 1).setNumberFormat('0.00').setHorizontalAlignment('center');
    sheet.getRange(startRow, 6, rows.length, 1).setHorizontalAlignment('left');
    sheet.getRange(startRow, 7, rows.length, 1).setNumberFormat('0.0').setHorizontalAlignment('center');
    sheet.getRange(startRow, 8, rows.length, 1).setNumberFormat('0.00').setFontWeight('bold').setHorizontalAlignment('center');
    sheet.getRange(startRow, 9, rows.length, 1).setNumberFormat('$#,##0.00').setFontWeight('bold').setHorizontalAlignment('right');

    for (let i = 0; i < shiftsInWindow.length; i++) {
      const s = shiftsInWindow[i];
      const rowIdx = startRow + i;
      sheet.setRowHeight(rowIdx, 22);
      if (s.bgColor !== '#FFFFFF') {
        sheet.getRange(rowIdx, 1, 1, 9).setBackground(s.bgColor);
        sheet.getRange(rowIdx, 6).setFontColor(s.fontColor).setFontWeight('bold');
      }
    }

    range.setBorder(true, true, true, true, true, true, '#E2E8F0', SpreadsheetApp.BorderStyle.SOLID);
  }

  // 8. ЗАХИСТ ВІД ОБРІЗАННЯ ТА ІДЕАЛЬНЕ РОЗТЯГУВАННЯ
  sheet.getRange('A1:I30').setWrap(true);

  // Оптимальні збалансовані ширини стовпчиків (960px — без горизонтального скролу)
  sheet.setColumnWidth(1, 110); // A: Дата (110px)
  sheet.setColumnWidth(2, 60);  // B: День (60px)
  sheet.setColumnWidth(3, 80);  // C: Початок (80px)  --> A+B+C = 250px (для назв нарахувань!)
  sheet.setColumnWidth(4, 80);  // D: Кінець (80px)   --> D = 80px (для годин)
  sheet.setColumnWidth(5, 110); // E: Тривалість (110px) --> E = 110px (для сум $)
  sheet.setColumnWidth(6, 190); // F: Тип зміни (190px)
  sheet.setColumnWidth(7, 85);  // G: Коефіцієнт (85px) --> F+G = 275px (для назв мети/аудиту!)
  sheet.setColumnWidth(8, 120); // H: Оплачувані год (120px)
  sheet.setColumnWidth(9, 125); // I: Нараховано ($) (125px) --> H+I = 245px (для значень аудиту!)

  // Видаляємо зайві порожні стовпчики J:Z
  const maxCols = sheet.getMaxColumns();
  if (maxCols > 9) {
    sheet.deleteColumns(10, maxCols - 9);
  }

  // Обрізаємо зайві порожні рядки внизу
  const lastRow = Math.max(startRow, (startRow - 1) + (shiftsInWindow.length || 1));
  const maxRows = sheet.getMaxRows();
  if (maxRows > lastRow + 3) {
    sheet.deleteRows(lastRow + 4, maxRows - (lastRow + 3));
  }
}

/**
 * Вікно довідки та правил аудиту
 */
function showHelp() {
  const msg = 
    "📌 МОДУЛЬ ЗВІРКИ ЗАРПЛАТИ (SLING vs ОФІЦІЙНИЙ ЛИСТ):\n\n" +
    "1. Коли приходить щомісячний лист із розрахунком («Прошу відповісти на цей лист, чи все Ок...»):\n" +
    "   - Натисніть «📊 Sling Зарплата ➔ 🔄 Оновити всі 3 періоди».\n" +
    "   - Натисніть «📩 Ввести дані з офіційного листа для звірки» і введіть години та суму з листа.\n\n" +
    "2. Результат звірки:\n" +
    "   - Якщо все зійшлося (Різниця $0.00): у рядку 14 з'явиться готовий текст відповіді: «Все Ок. Дякую!». Можна сміливо відправляти.\n" +
    "   - Якщо є розбіжність: рядок 14 сформує детальний аргументований текст для менеджера із зазначенням конкретної дельти годин та сум.\n\n" +
    "3. Погодинна ставка = Базова ставка ÷ 144 год.\n" +
    "4. Допки 1.5x = Години допок × ставка × 1.5.";

  SpreadsheetApp.getUi().alert('ℹ️ Довідка та Інструкція', msg, SpreadsheetApp.getUi().ButtonSet.OK);
}
