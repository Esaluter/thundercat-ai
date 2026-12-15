import type { VisitorAction, Weather, WorldObject } from './catalog';
import type { State } from './world';
export type Language = 'ru' | 'en';

export const copy = {
  ru: {
    title: 'Громокошка', location: 'На краю мира', description: 'Горная веранда, переменчивая погода и кошка со своими планами.',
    about: 'О проекте', aboutText: 'Громокошка AI — интерактивная песочница. Кошка сама выбирает, когда гулять, спать или вызывать грозу. Можно позвать её, предложить игру или просто побыть рядом.',
    sound: 'Звук', effects: 'Молнии и сильный дождь', full: 'На весь экран', exit: 'Выйти из полноэкранного режима', actions: 'В гостях у Громокошки',
    tip: 'Предметы на веранде тоже реагируют на нажатия.', wait: 'Минутку…', loading: 'Открываем веранду…', error: 'Не удалось открыть веранду. Попробуйте обновить страницу.',
    settings: 'Настройки', weather: 'Погода', scene: 'Горная веранда Громокошки', close: 'Закрыть', direction: 'Направление',
    developer: 'Диагностика', auto: 'Авто', resume: 'Вернуть автономию', paths: 'Границы и препятствия', reset: 'Сбросить состояние', export: 'Скачать журнал JSON',
    log: 'Журнал событий', anim: 'Анимация', elapsed: 'Сессия', moods: ['Энергия', 'Настроение', 'Голод', 'Любопытство', 'Раздражение', 'Желание играть'],
  },
  en: {
    title: 'ThunderCat', location: 'The Edge of the World', description: 'A mountain veranda, shifting weather, and a cat with plans of her own.',
    about: 'About', aboutText: 'ThunderCat AI is an interactive sandbox. The cat decides when to roam, sleep, or summon a storm. Call her over, offer a game, or just keep her company.',
    sound: 'Sound', effects: 'Lightning and heavy rain', full: 'Enter fullscreen', exit: 'Exit fullscreen', actions: 'Visiting ThunderCat',
    tip: 'You can also tap the objects on the veranda.', wait: 'One moment…', loading: 'Opening the veranda…', error: 'The veranda could not load. Try refreshing the page.',
    settings: 'Settings', weather: 'Weather', scene: 'ThunderCat’s mountain veranda', close: 'Close', direction: 'Direction',
    developer: 'Diagnostics', auto: 'Auto', resume: 'Resume autonomy', paths: 'Bounds and obstacles', reset: 'Reset world', export: 'Download JSON log',
    log: 'Event log', anim: 'Animation', elapsed: 'Session', moods: ['Energy', 'Mood', 'Hunger', 'Curiosity', 'Irritation', 'Play drive'],
  },
} as const;

export const actionNames: Record<VisitorAction, [string, string]> = {
  call: ['Позвать', 'Call'], pet: ['Погладить', 'Pet'], feed: ['Покормить', 'Feed'], play: ['Поиграть', 'Play'],
  show: ['Показать игрушку', 'Show toy'], tease: ['Подразнить', 'Tease'], leave: ['Оставить в покое', 'Give space'],
};
export const weatherNames: Record<Weather, [string, string]> = {
  calm: ['Спокойно', 'Clear skies'], low: ['Меланхолия', 'Overcast'], storm: ['Гроза', 'Thunderstorm'],
};
export const objectNames: Record<WorldObject, [string, string]> = {
  bed: ['Лежанка', 'Cat bed'], bowl: ['Миска', 'Bowl'], box: ['Коробка', 'Cardboard box'],
  toy: ['Клубок', 'Yarn ball'], plant: ['Цветочный горшок', 'Flower pot'], butterfly: ['Бабочка', 'Butterfly'],
  view: ['Вид на горы', 'Mountain lookout'],
};
export const stateNames: Record<State, [string, string]> = {
  idle: ['Занимается важными кошачьими делами', 'Attending to important feline business'],
  wander: ['Патрулирует доски веранды', 'Patrolling the floorboards'],
  watch: ['Считает горы. Пока сбилась дважды', 'Counting mountains. Already lost count twice'],
  rest: ['Взяла законный перерыв', 'Taking a well-earned break'],
  nap: ['Спит. Прогноз погоды отложен', 'Asleep. Forecast postponed'],
  groom: ['Приводит мех в порядок', 'Putting every whisker in its place'],
  roll: ['Проверяет гравитацию спиной', 'Testing gravity with her back'],
  inspect: ['Ведёт очень серьёзное расследование', 'Conducting a very serious investigation'],
  eat: ['Принимает подношения', 'Accepting offerings'],
  hunt: ['Вышла на охоту', 'On the hunt'],
  zoom: ['Срочное дело на другом конце веранды', 'Urgent business across the veranda'],
  ignore: ['Игнорирует человечество', 'Ignoring humanity'],
  hiss: ['Атмосферное давление падает', 'Atmospheric pressure is dropping'],
  settle: ['Остывает и наблюдает', 'Cooling off and looking around'],
  wake: ['Включает лапы по очереди', 'Switching on her paws one at a time'],
  purr: ['Одобрительно мурчит', 'Purring her approval'],
  call: ['Решила проверить, кто пришёл', 'Decided to see who’s here'],
  surprise: ['Что это было?', 'What was that?'],
  scared: ['Кажется, ветер сказал что-то лишнее', 'Apparently the wind said too much'],
  rage: ['Веранда объявляет грозовое предупреждение', 'The veranda issues a thunderstorm warning'],
  manual: ['Демонстрирует анимацию', 'Previewing an animation'],
};
export const guardLines = [
  ['ЗАСТАВА, В РУЖЬЁ!!!', 'GUARD, TO ARMS!!!'],
  ['Нарушений не обнаружено. Подозрительно.', 'No violations found. Highly suspicious.'],
  ['Караул несёт службу!', 'The guard is on duty!'],
  ['Кошка, предъявите документы!', 'Cat, show me your papers!'],
  ['Обстановка напряжённая, но контролируемая.', 'The situation is tense and officially under control.'],
  ['Когда уже смена?..', 'When does my relief get here…?'],
  ['Приказа покидать веранду не поступало!', 'No orders to abandon the veranda!'],
  ['Проверка боеготовности завершена.', 'Readiness inspection complete.'],
  ['Пост номер один. Замечаний нет.', 'Post number one. Nothing to report.'],
] as const;

const alternatives: Record<State, [string, string][]> = {
  idle: [['Временно недоступна по техническим причинам', 'Temporarily unavailable due to cat reasons'], ['Оценивает обстановку с видом эксперта', 'Surveying the premises with professional detachment']],
  wander: [['Проверяет, все ли доски на месте', 'Making sure nobody moved the floorboards'], ['Идёт туда, где её не ждали', 'Heading somewhere she was not expected']],
  watch: [['Подозревает горы в неподвижности', 'Suspects the mountains of standing still'], ['Следит, чтобы горизонт не ушёл', 'Keeping the horizon under supervision']],
  rest: [['Отдыхает после напряжённого отдыха', 'Recovering from a strenuous rest'], ['Размышляет о бессмысленности суеты', 'Considering the futility of rushing around']],
  nap: [['Переведена в режим энергосбережения', 'Switched to power-saving mode'], ['Оставьте сообщение после мурчания', 'Please leave a message after the purr']],
  groom: [['Проводит техобслуживание усов', 'Performing routine whisker maintenance'], ['Восстанавливает товарный вид', 'Restoring showroom condition']],
  roll: [['Выставляет живот под охрану', 'Putting the belly under guard'], ['Инспектирует веранду вверх ногами', 'Inspecting the veranda upside down']],
  inspect: [['Проверяет подозрительно безобидный предмет', 'Inspecting a suspiciously harmless object'], ['Собирает улики для дела, которого нет', 'Collecting evidence for a case nobody opened']],
  eat: [['Восполняет стратегические запасы', 'Replenishing strategic reserves'], ['Проверяет качество поставок', 'Running a supply quality inspection']],
  hunt: [['Проводит специальную операцию против бабочки', 'Launching a covert butterfly operation'], ['Сделала вид, что всё идёт по плану', 'Pretending it was all part of the plan']],
  zoom: [['Опаздывает по неизвестной причине', 'Running late for an undisclosed reason'], ['Запустила внеплановый забег', 'Initiated an unscheduled sprint']],
  ignore: [['Ваше обращение зарегистрировано и проигнорировано', 'Your request has been logged and ignored'], ['Не видит причин участвовать в происходящем', 'Sees no reason to participate in any of this']],
  hiss: [['Атмосферное давление — наименьшая из ваших проблем', 'Atmospheric pressure is the least of your problems'], ['Выписала замечание без права обжалования', 'Issued a warning with no right of appeal']],
  settle: [['Постепенно снимает грозовое предупреждение', 'Gradually lifting the weather warning'], ['Собирает остатки самообладания', 'Gathering what remains of her composure']],
  wake: [['Калибрует конечности', 'Calibrating all four limbs'], ['Проверяет, загрузились ли лапы', 'Checking whether the paws have booted']],
  purr: [['Одобрение предоставлено в звуковой форме', 'Approval has been issued in audio form'], ['Включила переносной двигатель', 'Started the portable engine']],
  call: [['Соизволила изучить обращение', 'Has deigned to review your request'], ['Явилась по собственной инициативе', 'Arrived entirely on her own initiative']],
  surprise: [['Этого в прогнозе не было', 'This was not in the forecast'], ['Подозрительно. Внести в протокол', 'Suspicious. Put it in the minutes.']],
  scared: [['Сработал аварийный режим усов', 'Emergency whisker protocol activated'], ['Временно наэлектризована', 'Temporarily carrying a static charge']],
  rage: [['Метеорологическая служба ЕНОТКОРП потеряла контроль', 'RACCOONCORP Weather Service has lost control'], ['Объявила о мокрых последствиях', 'Announced an impending downpour of consequences']],
  manual: [['Послушно показывает кадры', 'Obligingly showing her frames'], ['Проходит проверку перед выходом', 'Undergoing a pre-show inspection']],
};

export function statusLine(state: State, version: number, index: 0 | 1) {
  const variants = [stateNames[state], ...alternatives[state]];
  return variants[version % variants.length][index];
}

export const reactionNames: Record<string, [string, string]> = {
  asleep: ['Она спит', 'She’s asleep'], offering: ['Угощение оставлено в миске', 'A treat is waiting in the bowl'],
  space: ['Стало немного тише', 'A little peace and quiet'], storm: ['Лучше дать ей время', 'Best give her a moment'],
};
