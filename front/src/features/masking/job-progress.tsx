import type { JobStatus } from "@/shared/api/jobs";

const phaseNames = {
    queued: "В очереди",
    validation: "Проверка данных",
    detection: "Поиск совпадений",
    rewrite: "Замена фрагментов",
    archive: "Подготовка файлов",
    completed: "Загрузка результата",
    cancelled: "Задание отменено",
} satisfies Record<JobStatus["phase"], string>;

/** Show the server's reported phase and completion only. */
export function JobProgress({ status }: { status: Pick<JobStatus, "phase" | "progress"> }) {
    const title = phaseNames[status.phase];
    return (
        <div className="job-progress">
            <span role="status">{title}</span>
            <progress aria-label="Обработка задания" max={100} value={status.progress} />
            <span>{status.progress}%</span>
        </div>
    );
}
