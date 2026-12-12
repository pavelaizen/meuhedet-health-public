import type { PreparedBooking, PreparedCancellation, PreparedReplacement, PreparedReschedule } from "@meuhedet/core";

export type CalendarReview = (PreparedBooking | PreparedCancellation | PreparedReplacement | PreparedReschedule)["review"];

function utc(iso: string) {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function calendarText(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n")
    .replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[;,]/g, match => "\\" + match);
}

// RFC 5545 limits each physical line to 75 octets, including continuation whitespace.
function fold(line: string) {
  let result = "", octets = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (octets + size > 75) { result += "\r\n "; octets = 1; }
    result += char;
    octets += size;
  }
  return result;
}

export function calendarOffer(review: CalendarReview, proposalId: string, createdAt: number, language: "en" | "ru" | "he" = "ru", patientName?: string) {
  const booking = "fromTime" in review;
  const moving = "newTime" in review;
  const patientCheck = patientName ? {
    en: "Match the patient named in the event before moving or removing it. If the patient is unclear, ask me to identify the event.",
    ru: "Перед переносом или удалением сверь пациента с событием. Если нужное событие нельзя однозначно определить по пациенту, уточни у меня.",
    he: "לפני העברה או הסרה, בדוק למי שייך האירוע. אם לא ברור למי הוא שייך, בקש ממני לזהות אותו.",
  }[language] : "";
  const details = {
    ...(patientName ? { patient: patientName } : {}),
    title: { en: "Meuhedet appointment", ru: "Приём в Meuhedet", he: "תור במאוחדת" }[language],
    location: review.clinic, timeZone: "Asia/Jerusalem",
    previousStart: "currentTime" in review ? review.currentTime : undefined,
    start: booking ? review.fromTime : moving ? review.newTime : undefined,
    end: booking ? review.toTime : moving ? review.endTime : undefined,
  };
  if ("oldDoctor" in review) {
    const replacement = {
      ...details, previousDoctor: review.oldDoctor, previousLocation: review.oldClinic, doctor: review.doctor,
    };
    const request = {
      en: "Update the existing event for the replaced Meuhedet visit in my chosen calendar. Match the old time and location. " +
        "Set the new time and location, and update the doctor's name if it appears in the event. " +
        "If the calendar or event is unclear, ask me before making changes. If the old event is missing or cannot be updated, show the details for a manual update.",
      ru: "Обнови существующее событие о заменённом приёме Meuhedet в моём выбранном календаре. Сверь прежнее время и место. " +
        "Укажи новое время и место и замени имя врача, если оно есть в событии. " +
        "Если календарь или событие неясны, сначала уточни у меня. Если старое событие отсутствует или его нельзя изменить, покажи данные для ручного обновления.",
      he: "עדכן את האירוע הקיים של התור שהוחלף במאוחדת ביומן שבחרתי. בדוק את השעה והמיקום הקודמים. " +
        "עדכן את השעה והמיקום ואת שם הרופא אם הוא מופיע באירוע. " +
        "אם היומן או האירוע אינם ברורים, שאל אותי לפני ביצוע שינוי. אם האירוע חסר או לא ניתן לעדכון, הצג את הפרטים לעדכון ידני.",
    }[language];
    return { prompt: [request, patientCheck, JSON.stringify(replacement)].filter(Boolean).join(" ") };
  }
  const action = booking ? "Добавь приём в мой календарь. Сначала проверь, есть ли уже такое событие." :
    moving ? "Перенеси существующее событие в моём календаре с прежнего времени на новое." :
      "Удали из моего календаря событие об отменённом приёме.";
  const russian = [action, "Данные события: " + JSON.stringify(details),
    "Используй выбранный мной календарь. Если выбор неизвестен, уточни его. Сверь название, место и время. Если совпадение неточное или их несколько, сначала уточни событие у меня.",
    booking ? "Если доступа нет, предложи файл .ics для импорта." :
      "Если подходящее событие не найдено или изменения недоступны, покажи прежнюю запись и предложи изменить календарь вручную.",
  ].join(" ");
  const english = [booking ? "Add this visit to my calendar after checking for duplicates." :
    moving ? "Move the existing calendar event to the new time." : "Remove the cancelled visit from my calendar.",
    "Event data: " + JSON.stringify(details),
    "Use my chosen calendar. Check the title, location and time. If the calendar or the event is unclear, ask me.",
    booking ? "If you cannot open my calendar, offer the .ics file." :
      "If the event is missing or cannot be changed, show me the details so I can update it manually.",
  ].join(" ");
  const hebrew = [booking ? "הוסף את התור ליומן שלי לאחר בדיקה שאין אירוע כפול." :
    moving ? "העבר את האירוע הקיים ביומן למועד החדש." : "הסר מהיומן שלי את האירוע של התור שבוטל.",
    "פרטי האירוע: " + JSON.stringify(details),
    "השתמש ביומן שבחרתי ובדוק את הכותרת, המיקום והשעה. אם היומן או האירוע אינם ברורים, שאל אותי.",
    booking ? "אם אין לך גישה ליומן, הצע את קובץ ה-ICS." :
      "אם האירוע אינו קיים או שאין אפשרות לשנות אותו, הצג את הפרטים לעדכון ידני.",
  ].join(" ");
  const prompt = [{ ru: russian, en: english, he: hebrew }[language], patientCheck].filter(Boolean).join(" ");
  if (!booking) return { prompt };

  const patientLabel = { en: "Patient", ru: "Пациент", he: "מטופל/ת" }[language];
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Meuhedet MCP//Appointments//EN", "BEGIN:VEVENT",
    "UID:" + proposalId + "@meuhedet-mcp.invalid", "DTSTAMP:" + utc(new Date(createdAt).toISOString()),
    "DTSTART:" + utc(review.fromTime), "DTEND:" + utc(review.toTime), "SUMMARY:" + details.title,
    "LOCATION:" + calendarText(review.clinic),
    ...(patientName ? ["DESCRIPTION:" + calendarText(patientLabel + ": " + patientName)] : []),
    "CLASS:PRIVATE", "END:VEVENT", "END:VCALENDAR"];
  return { prompt, file: lines.map(fold).join("\r\n") + "\r\n" };
}
