#!/usr/bin/env node
/**
 * Постусловие сборки фронта: собранный бандл обязан запускаться на телефонах,
 * которые у команды реально есть.
 *
 * Зачем это вообще: Vite с 6-й версии собирает под `baseline-widely-available`,
 * а это Chrome 111 / Safari 16.4 — то есть iOS 16.4, март 2023 года. iPhone 7,
 * 6s и SE первого поколения дальше iOS 15.8 не обновляются НИКОГДА. На таком
 * телефоне модуль не парсится целиком — ни одна строка кода не выполняется, ни
 * один обработчик ошибок не срабатывает, человек видит белый экран. И так у него
 * будет всегда: это свойство устройства, а не сбой. Симптом «не работает у
 * одних и тех же людей» — ровно это.
 *
 * Проверка живёт скриптом, а не тестом, потому что смотреть надо на артефакт
 * сборки (`dist/` в gitignore, в тестовом прогоне его может не быть), и потому
 * что польза от неё именно в момент сборки: не дать выкатить бандл, который у
 * части команды не откроется.
 *
 * Синтаксис esbuild понижает сам, если задан `build.target`. Рантайм-вызовы —
 * не понижает: `Object.hasOwn` из valibot (его тянет @telegram-apps/sdk) на
 * iOS 15.3 бросит TypeError уже при старте SDK. Такие вызовы ловятся отдельным
 * списком и лечатся полифилом в `index.html`, а не таргетом.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Планка: самая старая система, на которой мини-апп обязан открываться. */
export const BASELINE = "iOS 14 / Chrome 87";

/**
 * Что искать. `pattern` — по собранному коду; `since` — с какой версии Safari
 * это появилось, то есть кому именно оно ломает запуск.
 */
const SYNTAX = [
  { name: "логическое присваивание (??= ||= &&=)", pattern: /(\?\?=|\|\|=|&&=)/g, since: "Safari 14" },
  { name: "статический блок класса (static {})", pattern: /\bstatic\s*\{/g, since: "Safari 16.4" },
  { name: "приватное поле в проверке (#x in obj)", pattern: /#[A-Za-z_$][\w$]*\s+in\s/g, since: "Safari 16.4" },
  /*
   * Lookbehind в регулярке: esbuild под safari14 его не понижает, а заворачивает
   * в `new RegExp("…")` — бандл парсится, но ВЫБРАСЫВАЕТ SyntaxError в момент
   * вызова (экран «QR-код» падал на iOS 15 при монтировании). Ищем и литерал,
   * и строку для конструктора: достаточно подстроки `(?<=` / `(?<!`. Именованные
   * группы `(?<name>` не трогаем — они работают с Safari 11.1. Ложное срабатывание
   * на тексте дешевле пропуска.
   */
  { name: "lookbehind в регулярке ((?<= / (?<!)", pattern: /\(\?<[=!]/g, since: "Safari 16.4" },
];

/**
 * `polyfill` — как выглядит подмена этого вызова в `index.html`. Если она там
 * есть, вызов в бандле безопасен: разметка выполняется раньше модуля. Без этой
 * поблажки проверка требовала бы убрать вызов, который живёт в чужой библиотеке
 * (`Object.hasOwn` зовёт valibot внутри Telegram SDK) и убран быть не может.
 */
const RUNTIME = [
  { name: "Object.hasOwn", pattern: /\bObject\.hasOwn\b/g, since: "Safari 15.4", polyfill: /Object\.hasOwn\s*=/ },
  { name: "Array.prototype.at", pattern: /\.at\(\s*-?\d/g, since: "Safari 15.4" },
  { name: "structuredClone", pattern: /\bstructuredClone\b/g, since: "Safari 15.4" },
  { name: "Array.prototype.findLast", pattern: /\.findLast(Index)?\(/g, since: "Safari 15.4" },
  { name: "Object.groupBy", pattern: /\bObject\.groupBy\b/g, since: "Safari 17.4" },
  { name: "Array.prototype.toSorted", pattern: /\.to(Sorted|Reversed|Spliced)\(/g, since: "Safari 16" },
  { name: "crypto.randomUUID", pattern: /\bcrypto\.randomUUID\b/g, since: "Safari 15.4" },
];

/**
 * Строки, которые бывают только в DEV-моках (`client/src/mock/*`, `src/api/mock.ts`
 * обеих морд). Их присутствие в собранном JS значит, что сборщик не выбросил мок:
 * +17–23 КБ мёртвого кода и сид команды в боевом бандле (замер 2026-10-06, мок
 * еды: «Шаурма…» лежала в client-*.js). Новый мок с новой строкой — добавить сюда.
 */
export const MOCK_MARKERS = [
  "Шаурм",
  "Работник не найден",
  "Заказ не найден",
  "Опрос не найден",
  "Аня Смирнова",
  "ivan_ivanov",
  "mocked-signature-not-for-verification",
];

export function mockLeaks(code) {
  return MOCK_MARKERS.filter((marker) => code.includes(marker));
}

/** Считает попадания каждого правила в тексте. Пустой массив — чисто. */
export function scan(code, rules) {
  return rules
    .map((rule) => ({ ...rule, hits: (code.match(rule.pattern) ?? []).length }))
    .filter((rule) => rule.hits > 0);
}

/**
 * `color-mix()` без запасного значения в том же правиле. Safari до 16.2 не знает
 * `color-mix` и выбрасывает декларацию целиком — текст берёт унаследованный цвет.
 * Запасная строка в исходнике не спасает: сборщик консоли склеивает две декларации
 * `color` подряд и оставляет последнюю (замер dist 2026-10-06). Безопасно, если
 * то же свойство объявлено раньше в этом же правиле ИЛИ правило лежит внутри
 * `@supports (... color-mix ...)`. Возвращает перечень нарушений для отчёта.
 */
export function colorMixWithoutFallback(css) {
  const guarded = [];
  const at = /@supports[^{]*color-mix[^{]*\{/g;
  for (let m; (m = at.exec(css)); ) {
    let depth = 1;
    let i = at.lastIndex;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") depth -= 1;
      i += 1;
    }
    guarded.push([m.index, i]);
  }
  const inGuard = (pos) => guarded.some(([a, b]) => pos >= a && pos < b);
  const found = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (let m; (m = rule.exec(css)); ) {
    if (inGuard(m.index)) continue;
    const decls = m[2].split(";").map((d) => d.trim()).filter(Boolean);
    decls.forEach((decl, index) => {
      if (!decl.includes("color-mix(")) return;
      const prop = decl.slice(0, decl.indexOf(":")).trim();
      const earlier = decls.slice(0, index).some((d) => d.slice(0, d.indexOf(":")).trim() === prop);
      if (!earlier) found.push(`${m[1].trim().slice(0, 60)} { ${prop} }`);
    });
  }
  return found;
}

function cssFiles(dir) {
  return readdirSync(dir, { recursive: true })
    .filter((name) => typeof name === "string" && name.endsWith(".css"))
    .map((name) => join(dir, name));
}

function jsFiles(dir) {
  return readdirSync(dir, { recursive: true })
    .filter((name) => typeof name === "string" && name.endsWith(".js"))
    .map((name) => join(dir, name));
}

/** Что из рантайма уже подменено в разметке этой сборки. */
function polyfilled(dir) {
  const indexPath = join(dir, "index.html");
  if (!existsSync(indexPath)) return [];
  const html = readFileSync(indexPath, "utf8");
  return RUNTIME.filter((rule) => rule.polyfill && rule.polyfill.test(html)).map((rule) => rule.name);
}

function main() {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error("usage: check-bundle-baseline.mjs <dist-dir> [<dist-dir>...]");
    process.exit(2);
  }

  let bad = 0;
  for (const dir of dirs) {
    const covered = polyfilled(dir);
    if (covered.length > 0) console.log(`  ${dir}: подменено в index.html — ${covered.join(", ")}`);
    for (const file of jsFiles(dir)) {
      const code = readFileSync(file, "utf8");
      for (const marker of mockLeaks(code)) {
        bad += 1;
        console.error(`МОК       ${file}: «${marker}» — DEV-мок попал в боевой бандл (см. moduleSideEffects в vite.config.ts)`);
      }
      for (const found of scan(code, SYNTAX)) {
        bad += 1;
        console.error(`СИНТАКСИС ${file}: ${found.name} ×${found.hits} — не работает ниже ${found.since}`);
      }
      for (const found of scan(code, RUNTIME).filter((rule) => !covered.includes(rule.name))) {
        bad += 1;
        console.error(`РАНТАЙМ   ${file}: ${found.name} ×${found.hits} — падает ниже ${found.since}`);
      }
    }
    for (const file of cssFiles(dir)) {
      for (const where of colorMixWithoutFallback(readFileSync(file, "utf8"))) {
        bad += 1;
        console.error(`CSS       ${file}: color-mix без запасного цвета — ${where} (пустой цвет ниже Safari 16.2)`);
      }
    }
  }

  if (bad > 0) {
    console.error(`\n✗ бандл не прошёл проверку (планка ${BASELINE}, мок вне боевой сборки): нарушений ${bad}.`);
    console.error("  Синтаксис лечится build.target в vite.config.ts, рантайм — полифилом в index.html, мок — moduleSideEffects там же.");
    process.exit(1);
  }
  console.log(`✓ бандл открывается на ${BASELINE}`);
}

// Запуск только как скрипта: импорт в тесте не должен ронять процесс.
if (process.argv[1]?.endsWith("check-bundle-baseline.mjs")) main();
