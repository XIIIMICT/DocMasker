import { Label, ProgressBar } from "@heroui/react";

/** Use an indeterminate bar when a synchronous preparation has no measured progress. */
export function ReviewPreparationProgress({ label }: { label: string }) {
    return (
        <div role="status" aria-live="polite" className="w-full">
            <ProgressBar isIndeterminate size="sm" className="w-full">
                <Label>{label}</Label>
                <ProgressBar.Track>
                    <ProgressBar.Fill />
                </ProgressBar.Track>
            </ProgressBar>
        </div>
    );
}
