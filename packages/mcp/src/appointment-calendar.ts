import type { PreparedBooking, PreparedCancellation, PreparedReschedule } from "@meuhedet/core";

export type CalendarReview = (PreparedBooking | PreparedCancellation | PreparedReschedule)["review"];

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

export function calendarOffer(review: CalendarReview, proposalId: string, createdAt: number) {
  const booking = "fromTime" in review;
  const moving = "newTime" in review;
  const details = {
    title: "Приём в Meuhedet", location: review.clinic, timeZone: "Asia/Jerusalem",
    previousStart: "currentTime" in review ? review.currentTime : undefined,
    start: booking ? review.fromTime : moving ? review.newTime : undefined,
    end: booking ? review.toTime : moving ? review.endTime : undefined,
  };
  const action = booking ? "Добавь приём в мой календарь. Сначала проверь, есть ли уже такое событие." :
    moving ? "Перенеси существующее событие в моём календаре с прежнего времени на новое." :
      "Удали из моего календаря событие об отменённом приёме.";
  const prompt = [action, "Данные события: " + JSON.stringify(details),
    "Используй выбранный мной календарь. Если выбор неизвестен, уточни его. Сверь название, место и время. Если совпадение неточное или их несколько, сначала уточни событие у меня.",
    booking ? "Если доступа нет, предложи файл .ics для импорта." :
      "Если подходящее событие не найдено или изменения недоступны, покажи прежнюю запись и предложи изменить календарь вручную.",
  ].join(" ");
  if (!booking) return { prompt };

  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Meuhedet MCP//Appointments//EN", "BEGIN:VEVENT",
    "UID:" + proposalId + "@meuhedet-mcp.invalid", "DTSTAMP:" + utc(new Date(createdAt).toISOString()),
    "DTSTART:" + utc(review.fromTime), "DTEND:" + utc(review.toTime), "SUMMARY:" + details.title,
    "LOCATION:" + calendarText(review.clinic), "CLASS:PRIVATE", "END:VEVENT", "END:VCALENDAR"];
  return { prompt, file: lines.map(fold).join("\r\n") + "\r\n" };
}
