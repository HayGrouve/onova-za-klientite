// The numbers people write next to a car that are not money: its model ("БМВ
// 320"), its year ("Опел Астра 2008") and what it has run ("156000"). Used by
// the one-line parser (D149), which would otherwise take them for the price.
import { transliterate } from './search'

const list = (words: string) => words.trim().split(/\s+/)

/**
 * The makes that name their cars by number, spelled as `transliterate` gives
 * them from Cyrillic and Latin, with those numbers. Round hundreds are left
 * out: "Мерцедес 300" is as likely 300 €.
 */
const NUMBERED: Array<[makes: string[], numbers: RegExp]> = [
  [list('bmv bmw'), /^[1-8](?:1[468]|2[03458]|3[05]|4[05]|50)$/],
  [list('audi'), /^[89]0$/],
  [list('mertsedes mercedes'), /^(?:12[346]|1[4-9]0|2[1-8]0|320|350|4[25]0)$/],
  [
    list('pezho peugeot'),
    /^(?:10[4678]|20[4-8]|30[1-9]|40[1-8]|50[4-8]|60[4-7]|80[67]|1007|[2-5]008)$/,
  ],
  [list('reno renault'), /^(?:19|21|25)$/],
  [list('mazda'), /^(?:121|323|626|929)$/],
  [list('fiat'), /^12[4-8]$/],
  [list('volvo'), /^(?:2[46]0|24[45]|3[46]0|4[468]0|7[46]0|850|9[46]0)$/],
  [list('shkoda skoda'), /^1(?:05|20|25|30|35)$/],
  [list('romeo'), /^(?:33|75|14[567]|15[569]|16[46])$/],
  [list('rovar rover'), /^(?:[2467]5|21[468]|220|41[468]|420|6[12][08]|820)$/],
  [list('porshe porsche'), /^(?:911|9[246]4|928|968)$/],
  [list('lada'), /^(?:21[0-3]\d|1[2356]00)$/],
  [list('moskvich'), /^(?:408|412|214[01])$/],
  [list('trabant'), /^601$/],
  [list('vartburg wartburg'), /^353$/],
]

const CARS = new Set([
  ...NUMBERED.flatMap(([makes]) => makes),
  // Other makes
  ...list(`
    opel folksvagen folsvagen volkswagen vw seat sitroen citroen ford toyota
    tojota honda nisan nissan mitsubishi suzuki subaru hyundai hyunday hyundaj
    kia daewoo deu dachia dacia alfa mini smart dzhip jeep landrover yaguar
    jaguar leksus lexus infiniti shevrolet chevrolet kraysler chrysler dodzh
    dodge tesla iveko iveco ssangyong saab isuzu
  `),
  // Models with a name
  ...list(`
    astra korsa corsa vektra vectra zafira insigniya insignia meriva omega
    golf pasat passat polo tuareg touareg tiguan turan touran sharan dzheta
    jetta bora transportar transporter kadi caddy
    fokus focus fiesta mondeo galaksi galaxy tranzit transit kuga
    megan megane klio clio laguna stsenik scenic espas espace kangu kangoo
    trafik trafic mastar master
    oktaviya octavia fabiya fabia suparb superb
    ibitsa ibiza leon toledo altea alhambra
    punto bravo brava stilo dukato ducato doblo panda
    korola corolla avensis yaris karina carina hayluks hilux
    sivik civic akord accord dzhaz jazz
    primera mikra micra kashkay qashqai almera navara patrol
    lansar lancer padzhero pajero kolt colt karizma carisma
    vitara suift swift
    berlingo ksara xsara pikaso picasso dzhampar jumper
    boksar boxer partnar partner
    logan duster dastar sandero vito sprintar sprinter
  `),
])

/** What a car is brought in for. */
const CAR_WORK = new Set(
  list(`
    кола колата автомобил автомобила бус буса джип джипа камион камиона
    мотор мотора скутер двигател двигателя
    масло маслото масла филтър филтъра филтри филтрите антифриз
    накладки накладките дискове спирачки спирачките ремък ремъка ремъци
    ангренаж ангренажа съединител съединителя амортисьор амортисьори
    гуми гумите джанти реглаж турбо турбото ауспух дюзи скоростна
    скоростната гтп пробег пробега
  `).map(transliterate),
)

/** СВ 1234 АВ, СВ1234АВ: a Bulgarian plate, in either script. */
const PLATE = /(?<![\p{L}\p{N}])\p{L}{1,2}\s?\d{4}\s?\p{L}{2}(?![\p{L}\p{N}])/u

/** Cars that share a person's name or an everyday word: no sign on their own. */
const ALSO_OTHER = new Set(
  list(`
    lada romeo leon vito karina carina bora mini smart polo fokus focus panda
    omega boksar boxer partnar partner mastar master dzhampar jumper dzhaz jazz
    toledo stilo galaksi galaxy tranzit transit deu
  `),
)

const YEAR = /^(?:19[6-9]\d|20[0-4]\d)$/

const wordsOf = (text: string) =>
  text
    .split(/[^\p{L}\p{N}]+/u)
    .map(transliterate)
    .filter(Boolean)

/** Whether the line is about a car: names one, its plate or work done on it. */
export function mentionsCar(line: string): boolean {
  return (
    PLATE.test(line) ||
    wordsOf(line).some(
      (word) => (CARS.has(word) && !ALSO_OTHER.has(word)) || CAR_WORK.has(word),
    )
  )
}

/**
 * Whether a number right after these words is the car's model or year: "БМВ" +
 * 320, "Мерцедес C" + 220, "Опел Астра" + 2008. Only one the make really has:
 * in "преглед БМВ 40" the 40 is the price.
 */
export function isCarNumber(before: string, digits: string): boolean {
  const words = wordsOf(before)
  // The class between them: "Мерцедес C 220".
  if (words.at(-1)?.length === 1) words.pop()
  const last = words.at(-1)
  if (last === undefined || !CARS.has(last)) return false
  return (
    YEAR.test(digits) ||
    NUMBERED.some(
      ([makes, numbers]) => makes.includes(last) && numbers.test(digits),
    )
  )
}
