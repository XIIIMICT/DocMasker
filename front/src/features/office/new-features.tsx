import { Archive, Key, Page, Table2Columns } from "@/shared/ui/icons";

import type { OfficeFeatures } from "./api";

import styles from "./new-features.module.css";

export function NewOfficeFeatures({
    features,
    masking,
    busy,
    onChoose,
}: {
    features: OfficeFeatures;
    masking: boolean;
    busy: boolean;
    onChoose: (kind: "batch" | "rtf" | "xlsm" | "recovery") => void;
}) {
    if (!features.confirmation || !features.original_recovery) return null;
    const cards = masking
        ? [
              ...(features.batch
                  ? [
                        {
                            id: "batch" as const,
                            title: "Пакет документов",
                            tag: "ZIP",
                            text: "Несколько Word / RTF. Проверка каждого файла, один ZIP с результатами.",
                            action: "Открыть пакет",
                            Icon: Archive,
                        },
                    ]
                  : []),
              ...(features.xlsm
                  ? [
                        {
                            id: "xlsm" as const,
                            title: "Excel с макросами",
                            tag: "XLSM → XLSX",
                            text: "Маскировка с сохранением таблицы. Результат — без макросов.",
                            action: "Выбрать XLSM",
                            Icon: Table2Columns,
                        },
                    ]
                  : []),
              ...(features.rtf
                  ? [
                        {
                            id: "rtf" as const,
                            title: "RTF в Word",
                            tag: "Ограниченный пилот",
                            text: "На выходе DOCX. Стандартный RTF из Word пока может быть отклонён.",
                            action: "Выбрать RTF",
                            Icon: Page,
                        },
                    ]
                  : []),
              {
                  id: "recovery" as const,
                  title: "Точный оригинал",
                  tag: "Документ + ключ",
                  text: "Новый ключ возвращает исходный файл байт в байт, включая макросы XLSM.",
                  action: "Перейти к восстановлению",
                  Icon: Key,
              },
          ]
        : [
              {
                  id: "recovery" as const,
                  title: "Восстановить оригинал",
                  tag: "Новый ключ",
                  text: "Выберите документ и YAML вместе или один ZIP. Старый YAML восстанавливает только значения.",
                  action: "Выбрать комплект",
                  Icon: Key,
              },
          ];
    return (
        <section className={styles.panel} aria-labelledby="office-new-title">
            <div className={styles.heading}>
                <h2 id="office-new-title">
                    <span className={styles.badge}>Новое</span> Новые возможности
                </h2>
                <p>
                    {masking
                        ? "Выберите задачу ниже. Обычные Word и Excel загружаются в прежнее поле."
                        : "Документ и ключ загружаются через одно общее поле."}
                </p>
            </div>
            <div className={styles.cards}>
                {cards.map(({ id, title, tag, text, action, Icon }) => (
                    <button
                        key={id}
                        type="button"
                        disabled={busy}
                        className={styles.card}
                        onClick={() => onChoose(id)}
                        aria-label={action}
                    >
                        <span className={styles.top}>
                            <span className={styles.icon}>
                                <Icon aria-hidden="true" />
                            </span>
                            <span className={styles.tag}>{tag}</span>
                        </span>
                        <strong>{title}</strong>
                        <span className={styles.description}>{text}</span>
                        <span className={styles.action}>
                            {action} <span aria-hidden="true">→</span>
                        </span>
                    </button>
                ))}
            </div>
            {masking && (
                <p className={styles.hint}>
                    В новом режиме Word / Excel после проверки нажмите «Подтвердить документ». Затем
                    появятся документ и отдельный ключ восстановления.
                </p>
            )}
        </section>
    );
}
