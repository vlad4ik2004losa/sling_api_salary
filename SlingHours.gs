/**
 * ============================================================================
 * SLING HOURS & AUDIT — V8.0 HOURS-ONLY EDITION (ОБЛІК ГОДИН ТА АУДИТ)
 * ============================================================================
 * 
 * ЩО РЕАЛІЗОВАНО В V8.0:
 * 1. Повністю прибрано все, що стосується коштів ($ / ставок / бонусів):
 *    таблиця та меню сфокусовані виключно на чесному обліку годин.
 * 2. Загальна кількість годин за місяць + випадаюча деталізація («випадашка»):
 *    - Рядок 8 показує підсумок усіх годин за місяць та інтерактивний випадаючий список (G8).
 *    - Кнопка [+] зліва біля рядка 8 розкриває детальне зведення по всіх типах змін:
 *      Основна зміна, Допка 1.5x, Тікетна допка, Мітинг, Тренінг, Відпустка, Лікарняний.
 * 3. Прибрано з меню «Ручна тригерація бібліотеки» та «Змінити базову ставку / бонус вручну».
 * 4. Звірка «Sling vs Лист» працює виключно по годинах (1.0x та 1.5x).
 * 5. Збережено всі механізми безпеки V7.2 (анти-шпигунство + без HTTP 405 для колег).
 * ============================================================================
 */

const DEFAULT_SLING_ORG_ID = "896606";
const DEFAULT_SLING_TOKEN = "dd3567a72a234de8bd29e12b77f83e6a";
const DEFAULT_SLING_CALENDAR_OWNER_ID = "28203851";

const SHIFT_CATEGORIES = [
  '📅 Основна зміна 1.0x',
  '💰 Допка 1.5x',
  '🎫 Тікетна допка 1.0x',
  '👥 Мітинг 1.0x',
  '🎓 Тренінг 1.0x',
  '🏖 Відпустка 1.0x',
  '🏥 Лікарняний 1.0x'
];

/**
 * Меню при відкритті Google Таблиці
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('⏱ Sling Години')
    .addItem('⚡ Оновити все зараз (Sling + Пошта)', 'syncAllPeriods')
    .addItem('📌 Оновити поточний аркуш', 'syncActiveSheet')
    .addSeparator()
    .addItem('🔍 Авто-пошук годин із листа в Gmail', 'autoFetchAndReconcileGmail')
    .addItem('📝 Готова відповідь для менеджера', 'showManagerReplyDialog')
    .addSeparator()
    .addItem('✏️ Ввести години з листа вручну (якщо немає в пошті)', 'promptEmailReconciliation')
    .addItem('✉️ Вказати робочу пошту вручну', 'promptCustomEmail')
    .addSeparator()
    .addItem('❓ Інструкція та правила підрахунку', 'showHelp')
    .addToUi();
}

/**
 * Витягує години 1.0x та 1.5x зі структурованої HTML-таблиці листа (з урахуванням порожніх клітинок)
 */
function parseHoursFromHtmlTable(html, nameParts) {
  if (!html) return null;
  const rowMatches = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi);
  if (!rowMatches) return null;

  for (let r = 0; r < rowMatches.length; r++) {
    const rowHtml = rowMatches[r];
    const cellMatches = rowHtml.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi);
    if (!cellMatches || cellMatches.length < 10) continue;

    const cells = cellMatches.map(c =>
      c.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim()
    );
    const rowLower = cells.join(' ').toLowerCase();
    const matchesEmployee = nameParts.length === 0 || nameParts.some(np => rowLower.includes(np));
    const idx144 = cells.indexOf('144');

    if (matchesEmployee && idx144 !== -1 && idx144 + 7 < cells.length) {
      const parseNum = (s) => {
        if (!s) return 0;
        const n = parseFloat(String(s).replace(/[$%\s]/g, '').replace(',', '.'));
        return isNaN(n) ? 0 : n;
      };
      const base = parseNum(cells[idx144 + 1]);
      const rate = parseNum(cells[idx144 + 2]);
      if (base > 0 && rate > 0 && Math.abs(rate - base / 144) < 0.2) {
        const hours1x = parseNum(cells[idx144 + 3]);
        const hours15x = parseNum(cells[idx144 + 7]);
        return { hours1x: hours1x, hours15x: hours15x };
      }
    }
  }
  return null;
}

/**
 * Витягує години 1.0x та 1.5x із тексту або OCR-розпізнавання картинки таблиці.
 * Перевіряє числа математично (rate = base / 144, сума = години * rate), щоб
 * коректно розпізнавати стовпчики навіть якщо порожні клітинки зникли або рядки розбились.
 */
function parseHoursFromPayrollText(rawText, nameParts) {
  if (!rawText) return null;

  // Прибираємо дати та мітки заголовків ("x1,5", "1x", "13.11.2026"), щоб не збивали парсер
  const cleaned = String(rawText)
    .replace(/\b\d{1,2}\.\d{1,2}\.\d{2,4}\b/g, ' ')
    .replace(/\bx\s*1[,.]5\b/gi, ' ')
    .replace(/\b1[,.]?5?\s*x\b/gi, ' ')
    .replace(/x1/gi, ' ');

  const lower = cleaned.toLowerCase();
  if (nameParts.length > 0 && !nameParts.some(np => lower.includes(np))) {
    // Якщо в тексті є інші імена, але немає нашого — пропускаємо
    if (!/\b144\b/.test(cleaned)) return null;
  }

  const numMatches = cleaned.match(/-?\d+(?:[.,]\d+)?/g);
  if (!numMatches || numMatches.length < 5) return null;

  const nums = numMatches.map(s => parseFloat(s.replace(',', '.')));

  for (let i = 0; i <= nums.length - 5; i++) {
    if (nums[i] !== 144) continue;
    const base = nums[i + 1];
    const rate = nums[i + 2];
    if (!(base >= 100 && base <= 10000 && rate > 0 && Math.abs(rate - base / 144) < 0.25)) {
      continue;
    }

    const hours1x = nums[i + 3];
    const dollars1x = nums[i + 4];
    if (isNaN(hours1x) || isNaN(dollars1x)) continue;
    if (Math.abs(dollars1x - hours1x * rate) > Math.max(2.0, dollars1x * 0.03)) {
      continue;
    }

    // Пропускаємо стовпчик past period x1 (може бути 1 число [0,0] або пара [год, $])
    let pos = i + 5;
    if (pos < nums.length) {
      if (Math.abs(nums[pos]) < 0.01) {
        pos += 1;
      } else if (pos + 1 < nums.length && Math.abs(nums[pos + 1] - nums[pos] * rate) <= Math.max(2.0, nums[pos + 1] * 0.03)) {
        pos += 2;
      }
    }

    // Визначаємо Additional x1,5
    let hours15x = 0;
    if (pos + 1 < nums.length && nums[pos] > 0) {
      const candH = nums[pos];
      const candD = nums[pos + 1];
      if (Math.abs(candD - candH * rate * 1.5) <= Math.max(2.0, candD * 0.03)) {
        hours15x = candH;
      }
    }

    return { hours1x: hours1x, hours15x: hours15x };
  }

  return null;
}

/**
 * Розпізнає текст із вкладеного скріншота таблиці через вбудований OCR Google Drive
 */
function ocrImageBlobToText(blob) {
  if (!blob) return '';

  // 1. Якщо підключено Advanced Drive Service (v3 або v2)
  try {
    if (typeof Drive !== 'undefined' && Drive.Files) {
      let docId = null;
      if (typeof Drive.Files.create === 'function') {
        const created = Drive.Files.create(
          { name: 'sling_ocr_tmp', mimeType: MimeType.GOOGLE_DOCS },
          blob,
          { ocrLanguage: 'en' }
        );
        docId = created.id;
      } else if (typeof Drive.Files.insert === 'function') {
        const inserted = Drive.Files.insert(
          { title: 'sling_ocr_tmp', mimeType: MimeType.GOOGLE_DOCS },
          blob,
          { ocr: true, ocrLanguage: 'en' }
        );
        docId = inserted.id;
      }
      if (docId) {
        try {
          return DocumentApp.openById(docId).getBody().getText() || '';
        } finally {
          try { DriveApp.getFileById(docId).setTrashed(true); } catch (e) {}
        }
      }
    }
  } catch (e) {
    Logger.log('Advanced Drive OCR skipped: ' + e.message);
  }

  // 2. Універсальний спосіб через DriveApp + REST API v3 /copy (без потреби вмикати Services)
  let imgFileId = null;
  let ocrDocId = null;
  try {
    const imgFile = DriveApp.createFile(blob);
    imgFileId = imgFile.getId();

    const url = `https://www.googleapis.com/drive/v3/files/${imgFileId}/copy?ocrLanguage=en`;
    const resp = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      payload: JSON.stringify({
        name: 'sling_ocr_tmp',
        mimeType: 'application/vnd.google-apps.document'
      }),
      muteHttpExceptions: true
    });

    if (resp.getResponseCode() === 200) {
      const data = JSON.parse(resp.getContentText());
      ocrDocId = data.id;
      if (ocrDocId) {
        return DocumentApp.openById(ocrDocId).getBody().getText() || '';
      }
    }
  } catch (e) {
    Logger.log('Drive REST OCR warning: ' + e.message);
  } finally {
    if (ocrDocId) {
      try { DriveApp.getFileById(ocrDocId).setTrashed(true); } catch (e) {}
    }
    if (imgFileId) {
      try { DriveApp.getFileById(imgFileId).setTrashed(true); } catch (e) {}
    }
  }

  return '';
}

/**
 * Автоматичний пошук офіційного листа розрахунку в Gmail (підтримує HTML-таблицю, текст і скріншот через OCR)
 */
function fetchLatestPayrollFromGmail(userName, userEmail, periodWin) {
  try {
    const query = '("Ваша з/п" OR "чи все Ок" OR "Прошу відповісти на цей лист")';
    const threads = GmailApp.search(query, 0, 10);
    if (!threads || threads.length === 0) return null;

    const nameParts = (userName || '').toLowerCase().split(/\s+/).filter(p => p.length > 2);
    if (userEmail && userEmail.includes('@')) {
      const prefix = userEmail.split('@')[0].toLowerCase();
      nameParts.push(prefix);
      prefix.split(/[._-]/).forEach(part => {
        if (part.length > 2 && !nameParts.includes(part)) nameParts.push(part);
      });
    }

    let emailWinStart = null;
    let emailWinEnd = null;
    if (periodWin && periodWin.end) {
      emailWinStart = new Date(periodWin.end.getTime() - 14 * 24 * 3600 * 1000);
      emailWinEnd = new Date(periodWin.end.getTime() + 15 * 24 * 3600 * 1000);
    }

    const cache = CacheService.getUserCache();

    for (let t = 0; t < threads.length; t++) {
      const messages = threads[t].getMessages();
      for (let m = messages.length - 1; m >= 0; m--) {
        const msg = messages[m];
        const msgDate = msg.getDate();

        if (emailWinStart && emailWinEnd) {
          if (msgDate < emailWinStart || msgDate >= emailWinEnd) {
            continue;
          }
        }

        const msgId = msg.getId();
        const cacheKey = 'GMAIL_HRS_' + msgId;
        try {
          const cached = cache.get(cacheKey);
          if (cached) {
            const parsedCache = JSON.parse(cached);
            if (parsedCache && parsedCache.hours1x !== undefined) {
              return {
                hours1x: parsedCache.hours1x,
                hours15x: parsedCache.hours15x,
                subject: msg.getSubject(),
                date: msgDate
              };
            }
          }
        } catch (e) {}

        const body = msg.getPlainBody() || '';
        const html = msg.getBody() || '';

        // 1. Парсимо структуровану HTML-таблицю
        let parsed = parseHoursFromHtmlTable(html, nameParts);

        // 2. Якщо не знайшли в HTML-таблиці — парсимо текстовий вміст листа
        if (!parsed) {
          const textContent = (body + "\n" + html.replace(/<tr[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '))
            .replace(/&nbsp;/gi, ' ');
          parsed = parseHoursFromPayrollText(textContent, nameParts);
        }

        // 3. Якщо таблиця в листі вставлена скріншотом — запускаємо Google Drive OCR
        if (!parsed) {
          const attachments = msg.getAttachments({ includeInlineImages: true, includeAttachments: true }) || [];
          const imageBlobs = attachments
            .filter(att => {
              const ct = String(att.getContentType() || '').toLowerCase();
              return ct.startsWith('image/') && att.getSize() > 3000;
            })
            .sort((a, b) => b.getSize() - a.getSize());

          for (let k = 0; k < Math.min(imageBlobs.length, 3); k++) {
            const ocrText = ocrImageBlobToText(imageBlobs[k]);
            if (ocrText) {
              parsed = parseHoursFromPayrollText(ocrText, nameParts);
              if (parsed) break;
            }
          }
        }

        if (parsed) {
          try {
            cache.put(cacheKey, JSON.stringify(parsed), 21600);
          } catch (e) {}

          return {
            hours1x: parsed.hours1x,
            hours15x: parsed.hours15x,
            subject: msg.getSubject(),
            date: msgDate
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
 * Ручний виклик авто-пошуку годин з листа в Gmail
 */
function autoFetchAndReconcileGmail() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getActiveSheet();
  ss.toast('🔍 Шукаємо години у листі Gmail...', 'Авто-звірка', 5);

  const userName = String(sheet.getRange('C2').getValue() || '').trim();
  const userEmail = String(sheet.getRange('F2').getValue() || '').trim() || getUserEmail() || '';

  const windows = getPeriodWindows();
  let targetWin = null;
  if (sheet.getName().includes('Попередній')) {
    targetWin = windows.prev;
  } else if (sheet.getName().includes('Поточний')) {
    targetWin = windows.cur;
  }

  const emailData = fetchLatestPayrollFromGmail(userName, userEmail, targetWin);
  if (!emailData || (emailData.hours1x === null && emailData.hours15x === null)) {
    SpreadsheetApp.getUi().alert(
      'ℹ️ Години з листа не знайдено автоматично',
      'Лист за цей період ще не надійшов або не вдалося розпізнати таблицю в листі.\n\nВи можете ввести години вручну через меню «✏️ Ввести години з листа вручну».',
      SpreadsheetApp.getUi().ButtonSet.OK
    );
    return;
  }

  applyEmailDataToSheet(sheet, emailData);

  SpreadsheetApp.getUi().alert(
    '✅ Години з листа підтягнуто!',
    `• Лист: "${emailData.subject || 'Звірка'}"\n• Години 1.0x: ${emailData.hours1x !== null ? emailData.hours1x + ' год' : '—'}\n• Допки 1.5x: ${emailData.hours15x !== null ? emailData.hours15x + ' год' : '—'}\n\nГотову відповідь менеджеру сформовано у рядку 22!`,
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

/**
 * Записує витягнуті з Gmail години у блок звірки (F19, F20)
 */
function applyEmailDataToSheet(sheet, emailData) {
  if (!sheet || !emailData) return;
  if (emailData.hours1x !== null && emailData.hours1x >= 0) {
    sheet.getRange('F19').setValue(emailData.hours1x);
  }
  if (emailData.hours15x !== null && emailData.hours15x >= 0) {
    sheet.getRange('F20').setValue(emailData.hours15x);
  }
}

/**
 * Читає історію зміни Sling та підсумовує зміни, створені після листа.
 * Враховуються разові основні зміни та допки 1.5x; повторювані/шаблонні виключаються.
 */
function getEventLogRecords(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  for (const key of ['logs', 'eventLogs', 'activity', 'items', 'data']) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  return [payload];
}

function parseSlingLogDate(value) {
  if (value instanceof Date && !isNaN(value.getTime())) return value;
  if (typeof value === 'number' && isFinite(value)) {
    const ms = value < 1000000000000 ? value * 1000 : value;
    const date = new Date(ms);
    return isNaN(date.getTime()) ? null : date;
  }
  if (typeof value === 'string' && value.trim()) {
    const date = new Date(value);
    return isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function getEventLogDate(record) {
  if (!record || typeof record !== 'object') return null;
  const findSemanticDate = (value, depth) => {
    if (depth > 4 || !value || typeof value !== 'object') return null;
    for (const key of Object.keys(value)) {
      const item = value[key];
      if (/timestamp|created|posted|logged|activityAt|eventAt|actionAt/i.test(key)) {
        const parsed = parseSlingLogDate(item);
        if (parsed) return parsed;
      }
      if (item && typeof item === 'object') {
        const nested = findSemanticDate(item, depth + 1);
        if (nested) return nested;
      }
    }
    return null;
  };

  const semanticDate = findSemanticDate(record, 0);
  if (semanticDate) return semanticDate;
  for (const key of ['date', 'time', 'datetime', 'dtcreated']) {
    const parsed = parseSlingLogDate(record[key]);
    if (parsed) return parsed;
  }
  return null;
}

function hasRecurrenceRule(item) {
  const rule = item && (item.rrule || item.recurrence || item.repeatRule);
  if (rule === true) return true;
  if (typeof rule === 'string') return rule.trim() !== '';
  if (rule && typeof rule === 'object') return Object.keys(rule).length > 0;
  return false;
}

function isTemplateBasedShift(item, logs) {
  if (!item) return false;
  const markerKeys = ['templateId', 'template_id', 'scheduleTemplateId', 'schedule_template_id', 'createdFromTemplate'];
  for (const key of markerKeys) {
    if (item[key]) return true;
  }
  const source = String(item.source || item.origin || item.createdFrom || '').toLowerCase();
  if (source.includes('template')) return true;
  return (logs || []).some(record => {
    let payload = record.data || record.json;
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch (e) {}
    }
    const detail = JSON.stringify(payload || record).toLowerCase();
    return /template|schedule template|recurring shift/.test(detail);
  });
}

function getEventCreationDate(item) {
  if (!item || !item.id) return null;
  const cache = CacheService.getScriptCache();
  // Versioned key ignores older cached records that did not parse `posted`.
  const cacheKey = 'SLING_EVENT_LOGS_V2_' + String(item.id);
  let cached = null;
  try {
    const rawCached = cache.get(cacheKey);
    if (rawCached) cached = JSON.parse(rawCached);
  } catch (e) {}
  if (cached) {
    return {
      date: cached.date ? parseSlingLogDate(cached.date) : null,
      isTemplate: Boolean(cached.isTemplate)
    };
  }

  const response = slingFetch('/v1/calendar/' + encodeURIComponent(String(item.id)) + '/logs');
  const records = getEventLogRecords(response);

  const dated = records.map(record => ({ record: record, date: getEventLogDate(record) }))
    .filter(entry => entry.date)
    .sort((a, b) => a.date - b.date);
  const created = dated.filter(entry => /creat|add/i.test(String(entry.record.type || entry.record.action || '')));
  const result = {
    date: created.length ? created[0].date : null,
    isTemplate: isTemplateBasedShift(item, records)
  };
  try {
    cache.put(cacheKey, JSON.stringify({
      date: result.date ? result.date.toISOString() : null,
      isTemplate: result.isTemplate
    }), 21600);
  } catch (e) {}
  return result;
}

function calculatePossibleUncountedHours(items, win, emailDate, groupsMap) {
  const result = { hours1x: 0, hours15x: 0, checked: 0, unknown: 0, total: 0 };
  if (!(emailDate instanceof Date) || isNaN(emailDate.getTime())) {
    result.message = 'Дата зарплатного листа не визначена';
    return result;
  }

  for (const item of items || []) {
    if (!item || !item.id || !item.dtstart || !item.dtend) continue;
    const start = new Date(item.dtstart);
    const end = new Date(item.dtend);
    if (isNaN(start.getTime()) || isNaN(end.getTime()) || start < win.start || start >= win.end) continue;

    const shiftClass = classifyShift(item, groupsMap);
    const is15x = shiftClass.multi === 1.5;
    const isRegular = shiftClass.label === '📅 Основна зміна 1.0x';
    if (!is15x && !isRegular) continue;
    if (hasRecurrenceRule(item) || isTemplateBasedShift(item)) continue;

    result.checked++;
    try {
      const history = getEventCreationDate(item);
      if (!history || !history.date) {
        result.unknown++;
        continue;
      }
      if (history.isTemplate) continue;
      if (history.date <= emailDate) continue;

      const grossHours = Math.max(0, (end.getTime() - start.getTime()) / 3600000);
      const breakMinutes = Math.max(0, Number(item.breakDuration) || 0);
      const netHours = Math.max(0, grossHours - breakMinutes / 60);
      if (is15x) result.hours15x += netHours;
      else result.hours1x += netHours;
    } catch (e) {
      result.unknown++;
      Logger.log('Shift history unavailable for event ' + item.id + ': ' + e.message);
    }
  }

  result.hours1x = Math.round(result.hours1x * 100) / 100;
  result.hours15x = Math.round(result.hours15x * 100) / 100;
  result.total = Math.round((result.hours1x + result.hours15x) * 100) / 100;
  return result;
}

function applyPossibleUncountedHours(sheet, items, win, emailData, groupsMap) {
  if (!sheet) return;
  if (!emailData || !emailData.date) {
    sheet.getRange('F23').setValue('Немає дати листа');
    return;
  }
  const result = calculatePossibleUncountedHours(items, win, emailData.date, groupsMap);
  if (result.message) {
    sheet.getRange('F23').setValue(result.message);
    return;
  }
  let label;
  if (result.unknown && result.total === 0) {
    label = `⚠️ Підсумок поки невідомий: не вдалося перевірити дату створення ${result.unknown} змін.`;
  } else if (result.unknown) {
    label = `Підтверджено: звичайні зміни — ${result.hours1x.toFixed(2)} год; допки 1.5x — ${result.hours15x.toFixed(2)} год; разом — ${result.total.toFixed(2)} год.\n⚠️ Ще не перевірено змін: ${result.unknown}.`;
  } else {
    label = `Звичайні зміни: ${result.hours1x.toFixed(2)} год\nДопки 1.5x: ${result.hours15x.toFixed(2)} год\nМожливий підсумок: ${result.total.toFixed(2)} год`;
  }
  sheet.getRange('F23').setValue(label);
  sheet.getRange('F23').setNote('Показуються разові основні зміни та допки 1.5x, створені після дати зарплатного листа. Зміни з шаблону виключаються. Перерва віднімається. Якщо Sling не повертає дату створення, години позначаються як неперевірені й не прирівнюються до нуля.');
}

/** Прапорець у C8 показує або ховає розбивку категорій (рядки 9–15). */
function onEdit(e) {
  handleSlingDetailsToggle(e);
}

function handleSlingDetailsToggle(e) {
  if (!e || !e.range) return;
  const cell = e.range.getA1Notation();
  if (cell !== 'C8' && cell !== 'H24') return;
  const sheet = e.range.getSheet();
  if (!sheet.getName().includes('період') && !sheet.getName().includes('Поточний')) return;

  const showDetails = String(e.value || '').toUpperCase() === 'TRUE';
  try {
    if (cell === 'C8') {
      if (showDetails) sheet.showRows(9, 7);
      else sheet.hideRows(9, 7);
    } else {
      const lastRow = sheet.getLastRow();
      if (lastRow >= 26) {
        if (showDetails) sheet.showRows(26, lastRow - 25);
        else sheet.hideRows(26, lastRow - 25);
      }
    }
    sheet.getParent().toast(
      showDetails ? 'Деталізацію показано' : 'Деталізацію згорнуто',
      'Sling Години',
      2
    );
  } catch (err) {
    Logger.log('Category detail toggle warning: ' + err.message);
  }
}

function ensureSlingDetailsToggleTrigger() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const existing = ScriptApp.getProjectTriggers().some(trigger =>
    trigger.getHandlerFunction() === 'handleSlingDetailsToggle' &&
    trigger.getTriggerSourceId() === spreadsheet.getId()
  );
  if (!existing) {
    ScriptApp.newTrigger('handleSlingDetailsToggle')
      .forSpreadsheet(spreadsheet)
      .onEdit()
      .create();
  }
}

/**
 * Діалог ручного введення годин з отриманого листа для звірки (тільки для поточного активного аркуша)
 */
function promptEmailReconciliation() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getActiveSheet();

  if (!sheet || (!sheet.getName().includes('період') && !sheet.getName().includes('Поточний'))) {
    ui.alert('⚠️ Будь ласка, перейдіть на вкладку потрібного періоду («🔄 Поточний період» або «◀️ Попередній період»).');
    return;
  }

  // Якщо активний аркуш ще не заповнений — спочатку розраховуємо тільки його
  if (!sheet.getRange('D19').getFormula()) {
    syncActiveSheet();
    sheet = ss.getActiveSheet();
  }

  const sheetTitle = sheet.getName();
  const periodLabel = String(sheet.getRange('C3').getValue() || '').trim();
  const periodHint = periodLabel ? `${sheetTitle} (${periodLabel})` : sheetTitle;

  // 1. Години 1.0x з листа
  const cur1x = sheet.getRange('D19').getValue() || 0;
  const res1x = ui.prompt(
    `📩 Звірка [${sheetTitle}]: Години 1.0x`,
    `Аркуш: ${periodHint}\nВведіть кількість годин 1.0x з листа (за даними Sling на цьому аркуші: ${Number(cur1x).toFixed(2)} год):`,
    ui.ButtonSet.OK_CANCEL
  );
  if (res1x.getSelectedButton() !== ui.Button.OK) return;
  const email1x = parseFloat(res1x.getResponseText().replace(',', '.').trim()) || 0;

  // 2. Допки 1.5x з листа
  const cur15x = sheet.getRange('D20').getValue() || 0;
  const res15x = ui.prompt(
    `📩 Звірка [${sheetTitle}]: Допки 1.5x`,
    `Аркуш: ${periodHint}\nВведіть кількість додаткових годин 1.5x з листа (за даними Sling на цьому аркуші: ${Number(cur15x).toFixed(2)} год):`,
    ui.ButtonSet.OK_CANCEL
  );
  if (res15x.getSelectedButton() !== ui.Button.OK) return;
  const email15x = parseFloat(res15x.getResponseText().replace(',', '.').trim()) || 0;

  // Записуємо та розраховуємо ТІЛЬКИ на поточному активному аркуші
  sheet.getRange('F19').setValue(email1x);
  sheet.getRange('F20').setValue(email15x);
  SpreadsheetApp.flush();

  const sling1x = Number(sheet.getRange('D19').getValue()) || 0;
  const sling15x = Number(sheet.getRange('D20').getValue()) || 0;
  const diff1x = Math.round((email1x - sling1x) * 100) / 100;
  const diff15x = Math.round((email15x - sling15x) * 100) / 100;

  if (Math.abs(diff1x) < 0.05 && Math.abs(diff15x) < 0.05) {
    ui.alert(
      `🟢 ГОДИНИ ЗБІГАЮТЬСЯ [${sheetTitle}]`,
      `Період: ${periodHint}\n• 1.0x: ${sling1x.toFixed(2)} год (Sling) = ${email1x.toFixed(2)} год (Лист)\n• 1.5x: ${sling15x.toFixed(2)} год (Sling) = ${email15x.toFixed(2)} год (Лист)\n\nМожете відповідати менеджеру: «Все Ок»!`,
      ui.ButtonSet.OK
    );
  } else {
    ui.alert(
      `⚠️ Є РОЗБІЖНІСТЬ У ГОДИНАХ [${sheetTitle}]`,
      `Період: ${periodHint}\n• Різниця 1.0x: ${diff1x >= 0 ? '+' : ''}${diff1x.toFixed(2)} год\n• Різниця 1.5x: ${diff15x >= 0 ? '+' : ''}${diff15x.toFixed(2)} год\n\nУ рядку 22 цього аркуша сформовано готовий текст відповіді для менеджера.`,
      ui.ButtonSet.OK
    );
  }
}

/**
 * Вікно з готовим текстом відповіді для менеджера (тільки по годинах)
 */
function showManagerReplyDialog() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();

  const msg = sheet.getRange('A22').getValue();
  if (!msg || msg.toString().startsWith('💡')) {
    ui.alert(
      'ℹ️ Звірка ще не проведена',
      'Спочатку натисніть «✏️ Ввести години з листа вручну» або введіть значення у клітинки F19 та F20.',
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
  return DEFAULT_SLING_TOKEN;
}

/**
 * Отримує діючий Org ID
 */
function getSlingOrgId() {
  return DEFAULT_SLING_ORG_ID;
}

/**
 * Допоміжний парсер email із рядка вигляду "Name <email@domain.com>"
 */
function extractEmailAddress(raw) {
  if (!raw) return '';
  const match = String(raw).match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  return match ? match[0].trim().toLowerCase() : '';
}

/**
 * Повертає системний email поточного авторизованого Google-користувача (5 рівнів перевірки)
 */
function getActiveSessionEmail() {
  try {
    const active = Session.getActiveUser().getEmail() || '';
    if (active.trim() !== '') return active.trim().toLowerCase();
  } catch (e) {}

  try {
    const effective = Session.getEffectiveUser().getEmail() || '';
    if (effective.trim() !== '') return effective.trim().toLowerCase();
  } catch (e) {}

  try {
    const sentThreads = GmailApp.search('from:me', 0, 3);
    for (let i = 0; i < sentThreads.length; i++) {
      const msgs = sentThreads[i].getMessages();
      for (let j = 0; j < msgs.length; j++) {
        const extracted = extractEmailAddress(msgs[j].getFrom());
        if (extracted) return extracted;
      }
    }
  } catch (e) {}

  try {
    const aliases = GmailApp.getAliases();
    if (aliases && aliases.length > 0 && aliases[0]) {
      return String(aliases[0]).trim().toLowerCase();
    }
  } catch (e) {}

  try {
    const inboxThreads = GmailApp.search('to:me', 0, 3);
    for (let i = 0; i < inboxThreads.length; i++) {
      const msgs = inboxThreads[i].getMessages();
      if (msgs && msgs.length > 0) {
        const toField = msgs[0].getTo() || '';
        const matches = toField.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g);
        if (matches && matches.length === 1) {
          return matches[0].trim().toLowerCase();
        }
      }
    }
  } catch (e) {}

  return '';
}

/**
 * Забороняє перегляд даних інших співробітників
 */
function validateEmailMatchesLogin(targetEmail) {
  const sessionEmail = getActiveSessionEmail();
  const normalized = String(targetEmail || '').trim().toLowerCase();

  if (sessionEmail && normalized && normalized !== sessionEmail) {
    SpreadsheetApp.getUi().alert(
      '🚫 Доступ заборонено',
      `Не потрібно підглядати за колегами 😉\n\nВи авторизовані під поштою "${sessionEmail}", а намагаєтесь ввести "${normalized}".\n\nМожна переглядати лише власний розклад та години.`,
      SpreadsheetApp.getUi().ButtonSet.OK
    );
    return false;
  }
  return true;
}

/**
 * Отримує робочий email поточного користувача
 */
function getUserEmail() {
  const userProps = PropertiesService.getUserProperties();
  const docProps = PropertiesService.getDocumentProperties();
  const sessionEmail = getActiveSessionEmail();

  if (sessionEmail) {
    const savedUser = (userProps.getProperty('USER_EMAIL') || '').trim().toLowerCase();
    if (savedUser && savedUser !== sessionEmail) {
      userProps.deleteProperty('USER_EMAIL');
    }
    return sessionEmail;
  }

  const savedUser = (userProps.getProperty('USER_EMAIL') || '').trim().toLowerCase();
  if (savedUser) return savedUser;

  const savedDoc = (docProps.getProperty('USER_EMAIL') || '').trim().toLowerCase();
  if (savedDoc) return savedDoc;

  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt(
    '👤 Авторизація Sling',
    'Вкажіть ваш робочий email (@ops-team.tech):',
    ui.ButtonSet.OK_CANCEL
  );

  if (res.getSelectedButton() === ui.Button.OK) {
    const val = res.getResponseText().trim().toLowerCase();
    if (val) {
      if (!validateEmailMatchesLogin(val)) return null;
      userProps.setProperty('USER_EMAIL', val);
      docProps.setProperty('USER_EMAIL', val);
      return val;
    }
  }

  return null;
}

/**
 * Змінити робочу пошту вручну (із перевіркою на збіг із поточним акаунтом)
 */
function promptCustomEmail() {
  const ui = SpreadsheetApp.getUi();
  const userProps = PropertiesService.getUserProperties();
  const docProps = PropertiesService.getDocumentProperties();

  const sessionEmail = getActiveSessionEmail();
  const cur = sessionEmail || userProps.getProperty('USER_EMAIL') || docProps.getProperty('USER_EMAIL') || '';

  const res = ui.prompt(
    '✉️ Робоча пошта',
    'Поточна пошта: ' + (cur || 'не вказано') + '\n\nВведіть ваш робочий email (формат: name.lastname@ops-team.tech):',
    ui.ButtonSet.OK_CANCEL
  );

  if (res.getSelectedButton() === ui.Button.OK) {
    const val = res.getResponseText().trim().toLowerCase();
    if (val) {
      if (!validateEmailMatchesLogin(val)) return;
      userProps.setProperty('USER_EMAIL', val);
      docProps.setProperty('USER_EMAIL', val);
      syncAllPeriods();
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
    throw new Error('Токен доступу до Sling застарів. Зверніться до адміністратора таблиці для оновлення центральної бібліотеки.');
  }

  if (code !== 200) {
    throw new Error('Sling API повернув помилку HTTP ' + code + ': ' + text.substring(0, 200));
  }

  return JSON.parse(text);
}

/**
 * Розрахунок діапазонів 2 періодів: Попередній та Поточний (з 20 по 19 число)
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

  return {
    cur: curWin,
    prev: prevWin,
    overallQuery: `${prevWin.start.toISOString()}/${curWin.end.toISOString()}`
  };
}

/**
 * Класифікація змін зі Sling (з пошуком назви позиції/групи/локації по ID)
 */
function classifyShift(shift, groupsMap) {
  const parts = [];
  if (shift.summary) parts.push(String(shift.summary));
  if (shift.subject) parts.push(String(shift.subject));
  if (shift.notes) parts.push(String(shift.notes));
  if (shift.type) parts.push(String(shift.type));

  if (shift.position) {
    const posId = (typeof shift.position === 'object' && shift.position.id) ? String(shift.position.id) : String(shift.position);
    if (groupsMap && groupsMap[posId]) {
      parts.push(groupsMap[posId]);
    } else if (typeof shift.position === 'string') {
      parts.push(shift.position);
    }
  }

  if (shift.group) {
    const grpId = (typeof shift.group === 'object' && shift.group.id) ? String(shift.group.id) : String(shift.group);
    if (groupsMap && groupsMap[grpId]) {
      parts.push(groupsMap[grpId]);
    } else if (typeof shift.group === 'string') {
      parts.push(shift.group);
    }
  }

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

  // 4. Тренінг
  if (text.includes("training") || text.includes("тренінг") || text.includes("тренинг") || text.includes("навчання")) {
    return {
      label: "🎓 Тренінг 1.0x",
      multi: 1.0,
      bgColor: "#E0E7FF",
      fontColor: "#3730A3"
    };
  }

  // 5. Лікарняний
  if (text.includes("sick") || text.includes("лікарнян") || text.includes("больнич")) {
    return {
      label: "🏥 Лікарняний 1.0x",
      multi: 1.0,
      bgColor: "#FEE2E2",
      fontColor: "#991B1B"
    };
  }

  // 6. Відпустка
  if (text.includes("vacation") || text.includes("відпуст")) {
    return {
      label: "🏖 Відпустка 1.0x",
      multi: 1.0,
      bgColor: "#D1FAE5",
      fontColor: "#065F46"
    };
  }

  // 7. Основна зміна (будь-яка зміна в Sling оплачується на 100%, 1.0x)
  return {
    label: "📅 Основна зміна 1.0x",
    multi: 1.0,
    bgColor: "#FFFFFF",
    fontColor: "#1E293B"
  };
}

/**
 * Пошук користувача Sling за email
 */
function findSlingUserByEmail(orgUsers, email) {
  if (!email) return null;
  const target = email.trim().toLowerCase();

  for (let i = 0; i < orgUsers.length; i++) {
    const u = orgUsers[i];
    const uEmail = String(u.email || '').trim().toLowerCase();
    if (uEmail && uEmail === target) return u;
  }

  if (target.indexOf('@') !== -1) {
    const prefix = target.split('@')[0].replace(/[._-]/g, ' ').toLowerCase();
    for (let i = 0; i < orgUsers.length; i++) {
      const u = orgUsers[i];
      const fullName = `${u.name || ''} ${u.lastname || ''}`.trim().toLowerCase();
      if (fullName && (prefix.includes(fullName) || fullName.includes(prefix))) return u;
    }
  }

  return null;
}

/**
 * Спільна функція оновлення періодів (всіх або лише поточного активного аркуша)
 */
function runSlingSync(onlyActiveSheet) {
  ensureSlingDetailsToggleTrigger();

  let email = getUserEmail();
  if (!email) {
    SpreadsheetApp.getUi().alert('⚠️ Будь ласка, вкажіть ваш робочий email для завантаження змін зі Sling.');
    return;
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const activeSheet = ss.getActiveSheet();
  const activeName = activeSheet ? activeSheet.getName() : '';

  ss.toast('⏳ Отримуємо розклад годин напряму зі Sling API...', 'Синхронізація', 15);

  try {
    const orgId = getSlingOrgId();
    const orgUsers = slingFetch(`/v1/${orgId}/users`);
    let matchedUser = findSlingUserByEmail(orgUsers, email);

    if (!matchedUser) {
      const ui = SpreadsheetApp.getUi();
      const res = ui.prompt(
        '👤 Не знайдено у Sling',
        `Email "${email}" не знайдено в організації Sling.\n\nВкажіть ваш робочий email (формат: name.lastname@ops-team.tech):`,
        ui.ButtonSet.OK_CANCEL
      );
      if (res.getSelectedButton() === ui.Button.OK) {
        const manualEmail = res.getResponseText().trim().toLowerCase();
        if (manualEmail) {
          if (!validateEmailMatchesLogin(manualEmail)) return;
          matchedUser = findSlingUserByEmail(orgUsers, manualEmail);
          if (matchedUser) {
            email = manualEmail;
            PropertiesService.getUserProperties().setProperty('USER_EMAIL', manualEmail);
            PropertiesService.getDocumentProperties().setProperty('USER_EMAIL', manualEmail);
          } else {
            ui.alert('❌ Співробітника не знайдено', `Співробітника з email "${manualEmail}" не знайдено у Sling.`, ui.ButtonSet.OK);
            return;
          }
        } else {
          return;
        }
      } else {
        return;
      }
    }

    const slingUserId = Number(matchedUser.id);
    const slingUserName = `${matchedUser.name || ''} ${matchedUser.lastname || ''}`.trim();
    const slingUserEmail = matchedUser.email || email;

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

    const windows = getPeriodWindows();

    // Визначаємо, які вкладки потрібно оновити
    let targets = [
      { name: '🔄 Поточний період', win: windows.cur },
      { name: '◀️ Попередній період', win: windows.prev }
    ];
    let queryRange = windows.overallQuery;

    if (onlyActiveSheet) {
      if (activeName.includes('Попередній')) {
        targets = [{ name: '◀️ Попередній період', win: windows.prev }];
        queryRange = `${windows.prev.start.toISOString()}/${windows.prev.end.toISOString()}`;
      } else {
        targets = [{ name: '🔄 Поточний період', win: windows.cur }];
        queryRange = `${windows.cur.start.toISOString()}/${windows.cur.end.toISOString()}`;
      }
    }

    let calendarOwnerId = DEFAULT_SLING_CALENDAR_OWNER_ID;
    try {
      const sessionInfo = slingFetch('/v1/account/session');
      if (sessionInfo && sessionInfo.user && sessionInfo.user.id) {
        calendarOwnerId = String(sessionInfo.user.id);
      }
    } catch (e) {}

    const rawItems = slingFetch(`/v1/calendar/${orgId}/users/${calendarOwnerId}?dates=${queryRange}`);

    const userItems = [];
    for (let i = 0; i < rawItems.length; i++) {
      const item = rawItems[i];
      const assignedId = item.user && item.user.id ? Number(item.user.id) : null;
      if (assignedId === slingUserId) {
        userItems.push(item);
      }
    }

    for (let i = 0; i < targets.length; i++) {
      renderPeriodSheet(ss, targets[i].name, targets[i].win, userItems, slingUserName, slingUserEmail, groupsMap);
    }
    SpreadsheetApp.flush();

    const focusSheet = ss.getSheetByName(targets[0].name);
    if (focusSheet) {
      ss.setActiveSheet(focusSheet);
      SpreadsheetApp.flush();
    }

    if (!onlyActiveSheet) {
      try {
        const futureSheet = ss.getSheetByName('⏩ Майбутній період');
        if (futureSheet && ss.getSheets().length > 1 && (!focusSheet || futureSheet.getSheetId() !== focusSheet.getSheetId())) {
          ss.deleteSheet(futureSheet);
          SpreadsheetApp.flush();
        }
      } catch (e) {
        Logger.log('Future sheet cleanup skipped: ' + e.message);
      }
    }

    try {
      for (let i = 0; i < targets.length; i++) {
        const targetSheet = ss.getSheetByName(targets[i].name);
        if (targetSheet) {
          const emailData = fetchLatestPayrollFromGmail(slingUserName, slingUserEmail, targets[i].win);
        if (emailData) applyEmailDataToSheet(targetSheet, emailData);
        applyPossibleUncountedHours(targetSheet, userItems, targets[i].win, emailData, groupsMap);
        }
      }
    } catch (e) {
      Logger.log('Gmail auto-apply skipped: ' + e.message);
    }

    const doneLabel = onlyActiveSheet ? `Оновлено аркуш "${targets[0].name}"` : `Оновлено обидва періоди для: ${slingUserName}`;
    ss.toast('✅ ' + doneLabel, 'Готово', 5);
  } catch (err) {
    SpreadsheetApp.getUi().alert('❌ Помилка завантаження: ' + err.message);
  }
}

/**
 * Оновлення 2 періодів (Поточний та Попередній)
 */
function syncAllPeriods() {
  runSlingSync(false);
}

/**
 * Оновлює ТІЛЬКИ активний аркуш (Поточний АБО Попередній період)
 */
function syncActiveSheet() {
  runSlingSync(true);
}

/**
 * Скидає попереднє групування рядків на аркуші, щоб уникнути дублювання +/- груп
 */
function clearAllRowGroups(sheet) {
  try {
    const maxR = sheet.getMaxRows();
    for (let r = 1; r <= maxR; r++) {
      const depth = sheet.getRowGroupDepth(r);
      if (depth > 0) {
        sheet.getRange(r, 1, 1, 1).shiftRowGroupDepth(-depth);
      }
    }
  } catch (e) {
    Logger.log('Row group cleanup warning: ' + e.message);
  }
}

/**
 * Оформлює та заповнює аркуш одного періоду (V8.0 Hours-Only + Випадаюча деталізація)
 */
function renderPeriodSheet(ss, sheetName, win, allUserItems, userName, userEmail, groupsMap) {
  let sheet = ss.getSheetByName(sheetName);

  // Зберігаємо введені вручну години з листа (F19, F20) та вибрану категорію у випадашці (G8), якщо той самий юзер
  let email1x = '';
  let email15x = '';
  let selectedDropdown = '📊 Усі оплачувані год';
  let detailsExpanded = false;
  let shiftsExpanded = false;

  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  } else {
    try {
      const prevEmail = String(sheet.getRange('F2').getValue() || '').trim().toLowerCase();
      const sameUser = !prevEmail || prevEmail === String(userEmail || '').trim().toLowerCase();

      if (sameUser) {
        const f19Val = sheet.getRange('F19').getValue();
        if (f19Val !== '' && !isNaN(f19Val) && Number(f19Val) >= 0) email1x = Number(f19Val);

        const f20Val = sheet.getRange('F20').getValue();
        if (f20Val !== '' && !isNaN(f20Val) && Number(f20Val) >= 0) email15x = Number(f20Val);

        const g8Val = String(sheet.getRange('G8').getValue() || '').trim();
        if (g8Val && (g8Val === '📊 Усі оплачувані год' || SHIFT_CATEGORIES.includes(g8Val))) {
          selectedDropdown = g8Val;
        }

        const detailToggleValue = sheet.getRange('C8').getValue();
        detailsExpanded = typeof detailToggleValue === 'boolean' && detailToggleValue;

        const shiftsToggleValue = sheet.getRange('H24').getValue();
        shiftsExpanded = typeof shiftsToggleValue === 'boolean' && shiftsToggleValue;
      }
    } catch (e) {}
    clearAllRowGroups(sheet);
    sheet.clear();
  }

  if (sheetName.includes('Поточний')) {
    sheet.setTabColor('#10B981');
  } else {
    sheet.setTabColor('#64748B');
  }

  // 1. Верхній банер (Рядок 1)
  sheet.getRange('A1:H1').merge()
    .setValue('SLING — ОФІЦІЙНИЙ ОБЛІК ГОДИН ТА АУДИТ РОЗКЛАДУ')
    .setBackground('#1E293B')
    .setFontColor('#FFFFFF')
    .setFontWeight('bold')
    .setFontSize(12)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(1, 32);

  // 2. Метадані співробітника та періоду (Рядки 2–3)
  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'GMT+2', 'dd.MM.yyyy, HH:mm');
  sheet.getRange('A2:B2').merge().setValue('👤 Співробітник:').setFontWeight('bold').setFontColor('#475569');
  sheet.getRange('C2:D2').merge().setValue(userName).setFontWeight('bold');
  sheet.getRange('E2').setValue('✉️ Email:').setFontWeight('bold').setFontColor('#475569');
  sheet.getRange('F2:G2').merge().setValue(userEmail);
  sheet.getRange('H2').setValue('⏱ ' + nowStr).setFontColor('#64748B').setFontSize(9).setHorizontalAlignment('right');

  sheet.getRange('A3:B3').merge().setValue('📅 Період:').setFontWeight('bold').setFontColor('#475569');
  sheet.getRange('C3:D3').merge().setValue(win.label).setFontWeight('bold').setFontColor('#1E40AF');
  sheet.getRange('E3').setValue('⏱ Норма:').setFontWeight('bold').setFontColor('#475569');
  sheet.getRange('F3').setValue('144 год').setFontWeight('bold').setHorizontalAlignment('center');
  sheet.getRange('G3:H3').merge().setValue('🟢 Синхронізовано зі Sling (V8.0)').setFontWeight('bold').setFontColor('#16A34A').setHorizontalAlignment('right');
  sheet.setRowHeight(2, 24);
  sheet.setRowHeight(3, 26);

  // 3. ВЕЛИКІ KPI-КАРТКИ ТІЛЬКИ ПО ГОДИНАХ (Рядки 5–6)
  sheet.getRange('A5:C5').merge()
    .setValue('⏱ ВСЬОГО ВІДПРАЦЬОВАНО ЗА МІСЯЦЬ')
    .setBackground('#DCFCE7')
    .setFontColor('#166534')
    .setFontWeight('bold')
    .setFontSize(10)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.getRange('A6:C6').merge()
    .setFormula('=D8')
    .setBackground('#DCFCE7')
    .setFontColor('#14532D')
    .setFontWeight('bold')
    .setFontSize(16)
    .setNumberFormat('0.00 "год"')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  sheet.getRange('D5:E5').merge()
    .setValue('🔥 ОПЛАЧУВАНИХ ГОДИН (З 1.5x)')
    .setBackground('#EFF6FF')
    .setFontColor('#1E40AF')
    .setFontWeight('bold')
    .setFontSize(10)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.getRange('D6:E6').merge()
    .setFormula('=E8')
    .setBackground('#EFF6FF')
    .setFontColor('#1E3A8A')
    .setFontWeight('bold')
    .setFontSize(16)
    .setNumberFormat('0.00 "год"')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  sheet.getRange('F5:H5').merge()
    .setValue('⚖️ СТАТУС ЗВІРКИ ГОДИН ІЗ ЛИСТОМ')
    .setBackground('#FEF3C7')
    .setFontColor('#92400E')
    .setFontWeight('bold')
    .setFontSize(10)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.getRange('F6:H6').merge()
    .setFormula('=IF(AND(F19=""; F20=""); "⚪ Введіть години з листа"; IF(AND(ABS(D19 - N(F19)) < 0.05; ABS(D20 - N(F20)) < 0.05); "🟢 ВСЕ ЗБІГАЄТЬСЯ (OK)"; "🔴 Є РОЗБІЖНІСТЬ У ГОДИНАХ"))')
    .setBackground('#FEF3C7')
    .setFontColor('#78350F')
    .setFontWeight('bold')
    .setFontSize(13)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  sheet.setRowHeight(5, 24);
  sheet.setRowHeight(6, 36);
  sheet.getRange('A5:C6').setBorder(true, true, true, true, false, false, '#86EFAC', SpreadsheetApp.BorderStyle.SOLID);
  sheet.getRange('D5:E6').setBorder(true, true, true, true, false, false, '#93C5FD', SpreadsheetApp.BorderStyle.SOLID);
  sheet.getRange('F5:H6').setBorder(true, true, true, true, false, false, '#FCD34D', SpreadsheetApp.BorderStyle.SOLID);

  // 4. БЛОК ДЕТАЛІЗАЦІЇ ГОДИН (прапорець C8 показує або ховає рядки 9–15)
  const startRow = 26;
  const eRange = `E${startRow}:E`;
  const fRange = `F${startRow}:F`;
  const hRange = `H${startRow}:H`;

  sheet.getRange('C8').insertCheckboxes().setValue(detailsExpanded)
    .setBackground('#1E293B')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setNote('Поставте прапорець, щоб розгорнути розбивку змін за категоріями. Зніміть, щоб згорнути.');

  sheet.getRange('A8:B8').merge()
    .setValue('📊 ГОДИНИ ЗА МІСЯЦЬ')
    .setBackground('#1E293B')
    .setFontColor('#FFFFFF')
    .setFontWeight('bold')
    .setWrap(true)
    .setHorizontalAlignment('left')
    .setVerticalAlignment('middle');

  sheet.getRange('D8')
    .setFormula('=SUM(D9:D15)')
    .setBackground('#DCFCE7')
    .setFontColor('#14532D')
    .setFontWeight('bold')
    .setNumberFormat('0.00 "год"')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setNote('💡 Сума всіх годин за місяць у Sling (без урахування коефіцієнта 1.5x).');

  sheet.getRange('E8')
    .setFormula('=SUM(E9:E15)')
    .setBackground('#EFF6FF')
    .setFontColor('#1E3A8A')
    .setFontWeight('bold')
    .setNumberFormat('0.00 "год"')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setNote('💡 Сума годин з урахуванням коефіцієнта 1.5x.');

  sheet.getRange('F8')
    .setFormula('=SUM(F9:F15)')
    .setBackground('#F8FAFC')
    .setFontColor('#0F172A')
    .setFontWeight('bold')
    .setNumberFormat('0 "змін"')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  // Інтерактивний випадаючий список категорій (G8) + миттєвий показник годин (H8)
  const dropdownOptions = ['📊 Усі оплачувані год'].concat(SHIFT_CATEGORIES);
  const dropdownRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(dropdownOptions, true)
    .setAllowInvalid(false)
    .build();

  sheet.getRange('G8')
    .setDataValidation(dropdownRule)
    .setValue(selectedDropdown)
    .setBackground('#FEF3C7')
    .setFontColor('#92400E')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setNote('▼ Виберіть категорію, щоб побачити її години праворуч. Прапорець у C8 показує або ховає розбивку за категоріями.');

  sheet.getRange('H8')
    .setFormula(`=IF(G8="📊 Усі оплачувані год"; D8; SUMIFS(${eRange}; ${fRange}; G8))`)
    .setBackground('#FEF3C7')
    .setFontColor('#78350F')
    .setFontWeight('bold')
    .setNumberFormat('0.00 "год"')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  sheet.setRowHeight(8, 34);

  // Рядки 9–15: Деталізація за кожним типом зміни (всередині згорнутої групи)
  const catColors = {
    '📅 Основна зміна 1.0x': '#FFFFFF',
    '💰 Допка 1.5x': '#FEF3C7',
    '🎫 Тікетна допка 1.0x': '#E0F2FE',
    '👥 Мітинг 1.0x': '#EDE9FE',
    '🎓 Тренінг 1.0x': '#E0E7FF',
    '🏖 Відпустка 1.0x': '#D1FAE5',
    '🏥 Лікарняний 1.0x': '#FEE2E2'
  };

  for (let idx = 0; idx < SHIFT_CATEGORIES.length; idx++) {
    const rowNum = 9 + idx;
    const catLabel = SHIFT_CATEGORIES[idx];
    const rowBg = catColors[catLabel] || '#FFFFFF';

    sheet.getRange(rowNum, 1, 1, 3).merge()
      .setValue(catLabel)
      .setBackground(rowBg)
      .setFontWeight('bold')
      .setVerticalAlignment('middle');

    sheet.getRange(rowNum, 4)
      .setFormula(`=SUMIFS(${eRange}; ${fRange}; A${rowNum})`)
      .setBackground(rowBg)
      .setNumberFormat('0.00 "год"')
      .setFontWeight('bold')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');

    sheet.getRange(rowNum, 5)
      .setFormula(`=SUMIFS(${hRange}; ${fRange}; A${rowNum})`)
      .setBackground(rowBg)
      .setNumberFormat('0.00 "год"')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');

    sheet.getRange(rowNum, 6)
      .setFormula(`=COUNTIFS(${fRange}; A${rowNum})`)
      .setBackground(rowBg)
      .setNumberFormat('0 "змін"')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');

    sheet.getRange(rowNum, 7, 1, 2).merge()
      .setFormula(`=IF(D8>0; D${rowNum}/D8; 0)`)
      .setBackground(rowBg)
      .setNumberFormat('0.0%')
      .setFontColor('#475569')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');

    sheet.setRowHeight(rowNum, 22);
  }

  sheet.getRange('A8:H15').setBorder(true, true, true, true, true, true, '#CBD5E1', SpreadsheetApp.BorderStyle.SOLID);

  // Групуємо рядки 9–15 і відновлюємо стан, заданий прапорцем у C8.
  try {
    sheet.setRowGroupControlPosition(SpreadsheetApp.GroupControlPosition.BEFORE);
    sheet.getRange('A9:H15').shiftRowGroupDepth(1);
    const rg = sheet.getRowGroup(9, 1);
    if (rg) {
      if (detailsExpanded) rg.expand();
      else rg.collapse();
    }
    if (detailsExpanded) sheet.showRows(9, 7);
    else sheet.hideRows(9, 7);
  } catch (e) {
    Logger.log('Row group setup warning: ' + e.message);
  }

  // 5. БЛОК ЗВІРКИ ГОДИН ІЗ ЛИСТОМ (Рядки 18–21, БЕЗ ГРОШЕЙ)
  sheet.getRange('A18:C18').merge().setValue('⚖️ ЗВІРКА ГОДИН (SLING vs ЛИСТ)').setBackground('#1E293B').setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('left').setVerticalAlignment('middle');
  sheet.getRange('D18:E18').merge().setValue('📊 За даними Sling').setBackground('#1E293B').setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center').setVerticalAlignment('middle');
  sheet.getRange('F18:G18').merge().setValue('📩 За даними листа').setBackground('#1E293B').setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center').setVerticalAlignment('middle');
  sheet.getRange('H18').setValue('⚖️ Різниця (Δ)').setBackground('#1E293B').setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center').setVerticalAlignment('middle');
  sheet.setRowHeight(18, 24);

  // Рядок 19: Години 1.0x
  sheet.getRange('A19:C19').merge().setValue('Години 1.0x (основні/тікети/міти/відп/лікарн):').setFontWeight('bold');
  sheet.getRange('D19:E19').merge()
    .setFormula(`=SUMIFS(${eRange}; G${startRow}:G; 1)`)
    .setNumberFormat('0.000 "год"')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');
  sheet.getRange('F19:G19').merge()
    .setValue(email1x !== '' ? email1x : '')
    .setBackground('#FEF3C7')
    .setNumberFormat('0.000 "год"')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setNote('💡 Введіть години 1.0x (Total work, trainee, tickets) з листа.');
  sheet.getRange('H19')
    .setFormula('=IF(F19=""; "—"; F19 - D19)')
    .setNumberFormat('+0.000 "год";-0.000 "год";"0.000 год (OK)"')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');

  // Рядок 20: Допки 1.5x
  sheet.getRange('A20:C20').merge().setValue('Допки 1.5x (понаднормові години):').setFontWeight('bold');
  sheet.getRange('D20:E20').merge()
    .setFormula(`=SUMIFS(${eRange}; G${startRow}:G; 1.5)`)
    .setBackground('#FEF3C7')
    .setNumberFormat('0.00 "год"')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');
  sheet.getRange('F20:G20').merge()
    .setValue(email15x !== '' ? email15x : '')
    .setBackground('#FEF3C7')
    .setNumberFormat('0.00 "год"')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setNote('💡 Введіть додаткові години 1.5x (Additional x1,5) з листа.');
  sheet.getRange('H20')
    .setFormula('=IF(F20=""; "—"; F20 - D20)')
    .setNumberFormat('+0.00 "год";-0.00 "год";"0.00 год (OK)"')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');

  // Рядок 21: Разом оплачуваних годин (1.0x + 1.5x*1.5)
  sheet.getRange('A21:C21').merge().setValue('ВСЬОГО ОПЛАЧУВАНИХ ГОДИН (з 1.5x):').setFontWeight('bold');
  sheet.getRange('D21:E21').merge()
    .setFormula('=D19 + D20 * 1.5')
    .setBackground('#EFF6FF')
    .setFontWeight('bold')
    .setFontColor('#1E3A8A')
    .setNumberFormat('0.00 "год"')
    .setHorizontalAlignment('center');
  sheet.getRange('F21:G21').merge()
    .setFormula('=IF(AND(F19=""; F20=""); ""; N(F19) + N(F20) * 1.5)')
    .setBackground('#F8FAFC')
    .setFontWeight('bold')
    .setNumberFormat('0.00 "год"')
    .setHorizontalAlignment('center');
  sheet.getRange('H21')
    .setFormula('=IF(F21=""; "—"; F21 - D21)')
    .setBackground('#EFF6FF')
    .setFontWeight('bold')
    .setNumberFormat('+0.00 "год";-0.00 "год";"0.00 год (OK)"')
    .setHorizontalAlignment('center');

  for (let r = 19; r <= 21; r++) {
    sheet.setRowHeight(r, 24);
  }
  sheet.getRange('A18:H21').setBorder(true, true, true, true, true, true, '#CBD5E1', SpreadsheetApp.BorderStyle.SOLID);

  // Рядок 22: Автоматичний генератор відповіді менеджеру по годинах
  sheet.getRange('A22:H22').merge()
    .setFormula('=IF(AND(F19=""; F20=""); "💡 Лист за цей період ще не надійшов або години з листа не введені (можна ввести в F19 та F20)."; IF(AND(ABS(D19 - N(F19)) < 0.05; ABS(D20 - N(F20)) < 0.05); "✅ ВІДПОВІДЬ МЕНЕДЖЕРУ: «Доброго дня! Перевірив(ла) години за Sling: 1.0x — " & TEXT(D19; "0.00") & " год, 1.5x — " & TEXT(D20; "0.00") & " год. Все повністю зійшлося, все Ок. Дякую!»"; "⚠️ ВІДПОВІДЬ МЕНЕДЖЕРУ: «Доброго дня! При звірці годин зі Sling виявлено розбіжність: у Sling " & TEXT(D19; "0.00") & "г (1.0x) / " & TEXT(D20; "0.00") & "г (1.5x), а в листі " & TEXT(N(F19); "0.00") & "г (1.0x) / " & TEXT(N(F20); "0.00") & "г (1.5x). Перевірте, будь ласка.»"))')
    .setBackground('#F1F5F9')
    .setFontColor('#0F172A')
    .setFontWeight('bold')
    .setFontSize(10)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(22, 32);
  sheet.getRange('A22:H22').setBorder(true, true, true, true, false, false, '#94A3B8', SpreadsheetApp.BorderStyle.SOLID);

  // Рядок 23: зміни, які могли не потрапити до зарплатного листа
  sheet.getRange('A23:E23').merge()
    .setValue('🕒 ЗМІНИ, ДОДАНІ ПІСЛЯ ЗАРПЛАТНОГО ЛИСТА')
    .setBackground('#FEF3C7')
    .setFontColor('#92400E')
    .setFontWeight('bold')
    .setVerticalAlignment('middle');
  sheet.getRange('F23:H23').merge()
    .setValue('Синхронізація перевірить історію Sling')
    .setBackground('#FFFBEB')
    .setFontColor('#78350F')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setWrap(true);
  sheet.setRowHeight(23, 48);
  sheet.getRange('A23:H23').setBorder(true, true, true, true, false, false, '#FCD34D', SpreadsheetApp.BorderStyle.SOLID);

  // 6. Легенда стилів змін (Рядок 24)
  sheet.getRange('A24:H24').breakApart();
  sheet.getRange('A24:F24').merge()
    .setValue('🎨 СТИЛІ:  💰 Допка 1.5x  |  🎫 Тікети  |  👥 Мітинг  |  🎓 Тренінг  |  🏥 Лікарняний  |  🏖 Відпустка  |  📅 Основна зміна')
    .setBackground('#F8FAFC')
    .setFontColor('#475569')
    .setFontSize(9)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.getRange('G24').setValue('📋 Зміни')
    .setBackground('#F8FAFC')
    .setFontColor('#475569')
    .setFontSize(9)
    .setHorizontalAlignment('right')
    .setVerticalAlignment('middle');
  sheet.getRange('H24').insertCheckboxes().setValue(shiftsExpanded)
    .setBackground('#F8FAFC')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setNote('Поставте прапорець, щоб розгорнути список змін із рядка 26. Зніміть, щоб згорнути.');
  sheet.setRowHeight(24, 24);

  // 7. Заголовки таблиці змін (Рядок 25) — тільки 8 колонок без колонки грошей
  const headers = [
    'Дата', 'День', 'Початок', 'Кінець', 'Тривалість (год)', 'Тип зміни', 'Коефіцієнт', 'Оплачувані год'
  ];
  sheet.getRange('A25:H25')
    .setValues([headers])
    .setBackground('#1E293B')
    .setFontColor('#FFFFFF')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(25, 26);

  // 8. Відбір та запис змін періоду (Рядок 26+)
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

  if (shiftsInWindow.length === 0) {
    sheet.getRange(startRow, 1, 1, 8).merge()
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
        '=E' + rowIdx + '*G' + rowIdx
      ]);
    }

    const range = sheet.getRange(startRow, 1, rows.length, 8);
    sheet.getRange(startRow, 3, rows.length, 2).setNumberFormat('@');
    range.setValues(rows);

    sheet.getRange(startRow, 1, rows.length, 1).setHorizontalAlignment('center');
    sheet.getRange(startRow, 2, rows.length, 1).setHorizontalAlignment('center');
    sheet.getRange(startRow, 3, rows.length, 2).setNumberFormat('@').setHorizontalAlignment('center');
    sheet.getRange(startRow, 5, rows.length, 1).setNumberFormat('0.00').setHorizontalAlignment('center');
    sheet.getRange(startRow, 6, rows.length, 1).setHorizontalAlignment('left');
    sheet.getRange(startRow, 7, rows.length, 1).setNumberFormat('0.0').setHorizontalAlignment('center');
    sheet.getRange(startRow, 8, rows.length, 1).setNumberFormat('0.00').setFontWeight('bold').setHorizontalAlignment('center');

    for (let i = 0; i < shiftsInWindow.length; i++) {
      const s = shiftsInWindow[i];
      const rowIdx = startRow + i;
      sheet.setRowHeight(rowIdx, 22);
      if (s.bgColor !== '#FFFFFF') {
        sheet.getRange(rowIdx, 1, 1, 8).setBackground(s.bgColor);
        sheet.getRange(rowIdx, 6).setFontColor(s.fontColor).setFontWeight('bold');
      }
    }

    range.setBorder(true, true, true, true, true, true, '#E2E8F0', SpreadsheetApp.BorderStyle.SOLID);
  }

  // 9. ЗАХИСТ ВІД ОБРІЗАННЯ ТА ІДЕАЛЬНЕ ВИРІВНЮВАННЯ (920px, без скролу)
  sheet.getRange('A1:H25').setWrap(true);

  sheet.setColumnWidth(1, 110); // A: Дата
  sheet.setColumnWidth(2, 60);  // B: День
  sheet.setColumnWidth(3, 85);  // C: Початок
  sheet.setColumnWidth(4, 85);  // D: Кінець
  sheet.setColumnWidth(5, 125); // E: Тривалість (год)
  sheet.setColumnWidth(6, 220); // F: Тип зміни
  sheet.setColumnWidth(7, 100); // G: Коефіцієнт / Випадашка
  sheet.setColumnWidth(8, 135); // H: Оплачувані год / Значення

  const maxCols = sheet.getMaxColumns();
  if (maxCols > 8) {
    sheet.deleteColumns(9, maxCols - 8);
  }

  const lastRow = Math.max(startRow, (startRow - 1) + (shiftsInWindow.length || 1));
  if (shiftsExpanded) sheet.showRows(startRow, lastRow - startRow + 1);
  else sheet.hideRows(startRow, lastRow - startRow + 1);
  const maxRows = sheet.getMaxRows();
  if (maxRows > lastRow + 3) {
    sheet.deleteRows(lastRow + 4, maxRows - (lastRow + 3));
  }
}

/**
 * Вікно довідки та правил підрахунку годин
 */
function showHelp() {
  const msg =
    "📌 SLING ГОДИНИ ТА АУДИТ (V8.0):\n\n" +
    "1. Загальні години та випадашка:\n" +
    "   - Таблиця працює з двома періодами (20–19 число): «🔄 Поточний період» та «◀️ Попередній період».\n" +
    "   - Рядок 8 показує загальну кількість годин за місяць.\n" +
    "   - Поставте прапорець у C8, щоб показати деталізацію по категоріях; зніміть його, щоб згорнути. Категорію також можна обрати у меню G8.\n\n" +
    "2. Оновлення та автоматична звірка з листом:\n" +
    "   - «⚡ Оновити все зараз (Sling + Пошта)» — оновлює обидва періоди й автоматично зчитує години 1.0x / 1.5x із листа в Gmail (навіть якщо таблиця в листі вставлена скріншотом).\n" +
    "   - «📌 Оновити поточний аркуш» та «✏️ Ввести години з листа вручну» — працюють виключно для тієї вкладки періоду, на якій ви зараз перебуваєте.\n\n" +
    "3. Що робити при розбіжності:\n" +
    "   ⚠️ ОБОВ'ЯЗКОВО: якщо години зі Sling та в отриманому листі розходяться — спершу зверніться до вашого менеджера! Готовий текст із точними цифрами вже сформовано в рядку 22 (або через «📝 Готова відповідь для менеджера»).\n\n" +
    "4. Правила коефіцієнтів:\n" +
    "   - Усі зміни в Sling оплачуються на 100%: основні зміни, тікети, мітинги, тренінги, відпустка, лікарняні = 1.0x; понаднормові допки = 1.5x.";

  SpreadsheetApp.getUi().alert('ℹ️ Інструкція та правила підрахунку', msg, SpreadsheetApp.getUi().ButtonSet.OK);
}
