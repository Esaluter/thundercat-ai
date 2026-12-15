# Громокошка AI · ThunderCat AI

**RACCOONCORP Research & Development · v1.0.0**

[English](#english) · [BotHost](DEPLOYMENT_BOTHOST.md) · [GitHub Pages](DEPLOYMENT_GITHUB_PAGES.md) · [Release notes](RELEASE_NOTES.md)

![Громокошка наблюдает за верандой](screenshots/desktop.png)

## Русский

На горной веранде живёт кошка. Она гуляет, дремлет и охотится на бабочку. Попробуйте предложить еду или игру, посмотрите, как меняются её настроение и погода. Доступны семь действий, интерактивные предметы, звук, уменьшение интенсивности эффектов, русский и английский интерфейс.

**Как устроено поведение.** TypeScript управляет состоянием мира, Phaser 3 рисует сцену, React отвечает за интерфейс. Клиент продолжает симуляцию, пока Python запрашивает предложение у GigaChat-3-Ultra. Сервер формирует игровой контекст без ID сессии и проверяет действие, цель, длительность и подписи. Мир повторно проверяет предложение перед исполнением. При изменении ситуации, таймауте или исчерпании квоты кошка действует самостоятельно.

**Данные.** Через HTTPS API и Google Apps Script в приватную Google Sheets поступают случайный ID сеанса, время, язык, размер окна, тип устройства, игровые события, решения, расход токенов и коды ошибок. Config задаёт параметры в пределах серверных ограничений. Dashboard помогает сопоставить предложение и результат по request_id. Приложение не записывает IP и User-Agent в таблицу. У хостингов могут быть свои журналы. Настройки языка, звука и эффектов остаются в браузере. F2 открывает диагностику и экспорт локального журнала. При автономном запуске телеметрия не отправляется.

**Локально.** Нужны Node.js 22.12+ и Python 3.11+. В Windows откройте `start.cmd --frontend-only` для автономной сцены либо задайте в PowerShell `$env:THUNDERCAT_MOCK='1'` и запустите `.\start.cmd` для имитации ИИ без внешних запросов приложения. В чистом проекте без ключей обычный `start.cmd` запускает локальные серверы с резервным поведением. Другие ОС — `npm ci`, затем `THUNDERCAT_MOCK=1 python -m backend.launch`. Подробнее в [инструкции](backend/README.md).

**Ограничения.** Один сервер и общая квота. При нагрузке часть сеансов работает локально. Очередь конечна, закрытие вкладки может прервать доставку последних событий. [Открыть Громокошку](https://esaluter.github.io/thundercat-ai/)

![Storm on the veranda](screenshots/storm.png)

## English

ThunderCat lives on a mountain veranda. Watch her chase a butterfly, take a nap or react to the weather. Try seven visitor actions, interact with objects and switch between Russian and English. Sound and reduced effects are optional.

**Architecture.** Vite builds a React interface and Phaser 3 scene around a TypeScript simulation. Python sends a constrained game snapshot without a session ID to GigaChat-3-Ultra. The server validates each proposal. The running simulation checks it again before acting. Stale decisions, exhausted quotas and network failures leave scripted behavior in control.

**Data.** The HTTPS backend sends a random session ID, timestamps, language, viewport, device class, events, decisions, usage and error codes through Apps Script to private Google Sheets. Config tunes behavior within hard server limits. The dashboard links proposals and outcomes by request ID. The app excludes IP addresses and user agents from Sheets. Hosting providers may keep access logs. Preferences stay in the browser. F2 opens diagnostics and local JSON export. Standalone mode sends no telemetry.

**Run locally.** Use Node.js 22.12+ and Python 3.11+. Run `npm ci`, then `npm run dev` for standalone mode. For simulated AI use `THUNDERCAT_MOCK=1 python -m backend.launch` on Unix or set `$env:THUNDERCAT_MOCK='1'` and run `.\start.cmd` in PowerShell. No external AI credentials are needed. Python uses only its standard library.

**Limits.** One backend instance shares its quota across visitors. Local behavior can take over under load. Queue capacity and tab closure can limit delivery. [Play ThunderCat](https://esaluter.github.io/thundercat-ai/)

## Checks

```sh
npm run typecheck
npm test
npm run test:backend
npm run test:gateway
npm run build
npm run smoke
npm run smoke:brain
```

Browser checks use Chrome, Edge or Playwright Chromium. Run the standalone build without VITE_API_ORIGIN before the offline smoke test.
