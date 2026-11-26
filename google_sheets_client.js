/**
 * ============================================================================
 * SLING SALARY & AUDIT — CLIENT SCRIPT (БІБЛІОТЕЧНИЙ КЛІЄНТ ДЛЯ АГЕНТІВ)
 * ============================================================================
 * 
 * Цей скрипт вставляється в таблицю співробітника.
 * Він не містить важкої логіки — весь розрахунок та оновлення тягнуться
 * автоматично з центральної бібліотеки `SlingPayroll`.
 * 
 * Як підключити бібліотеку:
 * 1. В Apps Script зліва біля напису «Бібліотеки» (Libraries) натисніть «+».
 * 2. Вставте Script ID центрального проекту (SlingPayroll).
 * 3. Натисніть «Пошук», оберіть останню версію та збережіть назву `SlingPayroll`.
 * ============================================================================
 */

function onOpen() {
  SlingPayroll.onOpen();
}

/**
 * Ручна тригерація центральної бібліотеки
 */
function manualTriggerLibrary() {
  SlingPayroll.manualTriggerLibrary();
}

function syncAllPeriods() {
  SlingPayroll.syncAllPeriods();
}

function syncActiveSheet() {
  SlingPayroll.syncActiveSheet();
}

function autoFetchAndReconcileGmail() {
  SlingPayroll.autoFetchAndReconcileGmail();
}

function showManagerReplyDialog() {
  SlingPayroll.showManagerReplyDialog();
}

function setupAutoSyncTrigger() {
  SlingPayroll.setupAutoSyncTrigger();
}

function promptEmailReconciliation() {
  SlingPayroll.promptEmailReconciliation();
}

function promptSalaryConfig() {
  SlingPayroll.promptSalaryConfig();
}

function promptCustomEmail() {
  SlingPayroll.promptCustomEmail();
}

function promptSlingToken() {
  SlingPayroll.promptSlingToken();
}

function showHelp() {
  SlingPayroll.showHelp();
}
