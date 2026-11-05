'use strict';

/**
 * Локальный тест поиска и нажатия кнопки «Да».
 * Запуск: npm run test:clicker
 *
 * Проверяет, что логика не зависит от хешированных CSS-классов
 * и умеет находить кнопку по data-val="correct" и по паре «Да/Нет».
 */

const { chromium } = require('playwright');
const { findYesButton } = require('../src/clicker');

const CASES = [
  {
    name: 'data-val="correct" с произвольными классами',
    html: `
      <div class="card_x1">
        <span>Пасмурно</span>
        <button data-val="correct" data-wet="0" data-condition="overcast" class="button_inner__5lVdT" type="button">Да</button>
        <button data-val="wrong" class="button_inner__5lVdT" type="button">Нет</button>
      </div>`,
    expect: 'Да',
  },
  {
    name: 'без data-val, пара «Да/Нет» в обёртках',
    html: `
      <div class="tooltip_9fa">
        <div class="row_1"><span>Слабый снег</span></div>
        <div class="row_2">
          <div class="wrap_a"><button class="b_h7">Да</button></div>
          <div class="wrap_b"><button class="b_h7">Нет</button></div>
        </div>
      </div>`,
    expect: 'Да',
  },
  {
    name: '«Нет» стоит перед «Да»',
    html: `<div><button>Нет</button><button>Да</button></div>`,
    expect: 'Да',
  },
  {
    name: 'ложная кнопка «Да» без пары — не нажимаем',
    html: `<div><button>Да</button></div>
           <div class="subscribe"><button>Нет</button></div>`,
    expect: null,
  },
];

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  let failed = 0;

  for (const testCase of CASES) {
    const page = await browser.newPage();
    await page.setContent(testCase.html);
    await page.evaluate(() => {
      window.__clicked = null;
      document.addEventListener(
        'click',
        (event) => {
          window.__clicked = event.target.textContent.trim();
        },
        true,
      );
    });

    const element = await findYesButton(page);
    const found = Boolean(element);

    if (!testCase.expect) {
      const ok = !found;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${testCase.name}${found ? ' (кнопка найдена)' : ''}`);
      if (!ok) failed += 1;
      if (element) await element.dispose();
      await page.close();
      continue;
    }

    if (!found) {
      console.log(`FAIL  ${testCase.name} (кнопка не найдена)`);
      failed += 1;
      await page.close();
      continue;
    }

    await element.click();
    const clicked = await page.evaluate(() => window.__clicked);
    const ok = clicked === testCase.expect;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${testCase.name} (нажато: ${JSON.stringify(clicked)})`);
    if (!ok) failed += 1;

    await element.dispose();
    await page.close();
  }

  await browser.close();

  if (failed) {
    console.error(`\nПровалено тестов: ${failed}`);
    process.exit(1);
  }
  console.log('\nВсе тесты прошли.');
})();
