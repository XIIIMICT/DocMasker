import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const clientModule = readFileSync(fileURLToPath(new URL("../mask.ts", import.meta.url)), "utf8");

test("client-safe mask helpers do not import server auth or proxy modules", () => {
    expect(clientModule).not.toMatch(
        /from\s+["'](?:@\/shared\/api\/proxy|@\/shared\/auth\/|next\/headers)/,
    );
});
