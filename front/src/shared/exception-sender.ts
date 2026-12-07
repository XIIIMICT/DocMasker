export type ExceptionSender = { sender_name: string; sender_email: string };

/** Self-reported contact details, never an authenticated employee identity. */
export function validExceptionSender(name: string, email: string): boolean {
    return (
        name.trim().length >= 5 &&
        name.trim().length <= 160 &&
        name.trim().split(/\s+/).length >= 2 &&
        email.length <= 254 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    );
}

export function exceptionSenderLines(sender: ExceptionSender): string[] {
    return [
        "Отправитель (указано в форме):",
        `ФИО сотрудника: ${sender.sender_name}`,
        `Email: ${sender.sender_email}`,
    ];
}
