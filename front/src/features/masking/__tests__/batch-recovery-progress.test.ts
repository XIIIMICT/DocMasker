import { expect, test } from "bun:test";

import { readBatchRecovery, type BatchRecoveryState } from "../batch-recovery-progress";

function stream(...chunks: string[]) {
    return new ReadableStream<Uint8Array>({
        start(controller) {
            for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
            controller.close();
        },
    });
}

test("reads split progress events and preserves final archive bytes", async () => {
    const update: BatchRecoveryState[] = [];
    const result = await readBatchRecovery(
        stream(
            '{"type":"started"}\n{"type":"progress","nu',
            'mber":"001","step":4}\n{"type":"result"}\nPK\n',
            "content",
        ),
        (state) => update.push(state),
    );
    expect(update).toEqual([{ steps: { "001": 4 } }]);
    expect(await result.text()).toBe("PK\ncontent");
});

test("a failed pair keeps preceding steps and yields no archive", async () => {
    const update: BatchRecoveryState[] = [];
    await expect(
        readBatchRecovery(
            stream(
                '{"type":"progress","number":"001","step":4}\n',
                '{"type":"error","number":"002","reason":"mismatched_pair","detail":"Ключ не подходит"}\n',
            ),
            (state) => update.push(state),
        ),
    ).rejects.toThrow("Ключ не подходит");
    expect(update.at(-1)).toEqual({
        steps: { "001": 4 },
        failure: { number: "002", reason: "mismatched_pair", detail: "Ключ не подходит" },
    });
});
