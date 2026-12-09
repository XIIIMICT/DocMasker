import { afterEach, expect, mock, test } from "bun:test";

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

import { ReviewResultActions } from "./review-result-actions";

const originalFetch = globalThis.fetch;
afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
});

test("keys cannot download after server-side session revocation; no second sign-in for an active session", async () => {
    let active = false;
    const fetchMock = mock(async (path: string) => {
        expect(path).toBe("/api/session");
        return new Response("{}", { status: active ? 200 : 401 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const download = mock(() => {});
    const view = render(
        <ReviewResultActions
            format="XLSX"
            ready
            hasKeys
            showingResult
            onDownloadDocument={download}
            onDownloadKeys={download}
            onDownloadArchive={download}
            onPrint={() => {}}
            onEmail={() => {}}
        />,
    );
    fireEvent.click(view.getByRole("button", { name: /Только ключи/ }));
    await waitFor(() => expect(view.getByRole("alert").textContent).toContain("доступ отозван"));
    expect(download).not.toHaveBeenCalled();
    active = true;
    fireEvent.click(view.getByRole("button", { name: /Только ключи/ }));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(2);
});
