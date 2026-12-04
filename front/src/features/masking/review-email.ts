export function openReviewEmail(format: "DOCX" | "XLSX", sourceName: string, resultName: string) {
    const subject = encodeURIComponent(
        `Итоговый ${format} — ${sourceName.replace(/[\r\n]/g, " ")}`,
    );
    const body = encodeURIComponent(
        `Здравствуйте,\n\nПожалуйста, приложите к письму скачанный файл «${resultName}».\n\nС уважением,`,
    );
    window.open(`mailto:?subject=${subject}&body=${body}`, "_blank", "noopener");
}
