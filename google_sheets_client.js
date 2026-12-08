/**
 * ============================================================================
 * SLING HOURS & AUDIT — CLIENT SCRIPT (БІБЛІОТЕЧНИЙ КЛІЄНТ ДЛЯ АГЕНТІВ)
 * ============================================================================
 * 
 * Цей скрипт вставляється в таблицю співробітника.
 * Він не містить важкої логіки — весь підрахунок годин та аудит тягнуться
 * автоматично з центральної бібліотеки `SlingPayroll`.
 * 
 * Як підключити бібліотеку:
 * 1. В Apps Script зліва біля напису «Бібліотеки» (Libraries) натисніть «+».
 * 2. Вставте Script ID центрального проекту (SlingPayroll).
 * 3. Натисніть «Пошук», оберіть останню версію (або HEAD) та збережіть назву `SlingPayroll`.
 * ============================================================================
 */

function onOpen() {
  SlingPayroll.onOpen();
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

function promptEmailReconciliation() {
  SlingPayroll.promptEmailReconciliation();
}

function promptCustomEmail() {
  SlingPayroll.promptCustomEmail();
}

function showHelp() {
  SlingPayroll.showHelp();
}
