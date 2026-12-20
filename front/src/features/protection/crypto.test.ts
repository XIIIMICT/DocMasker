import { describe, expect, it, mock } from "bun:test";

import { generatePassword, openKeys, protectKeys } from "./crypto";
import { strongerProfile } from "./profile";

describe("protected recovery keys", () => {
    const text = "Профиль: russian-default\nФизлица:\n  - synthetic\n";

    it("encrypts locally and opens only with the correct password", async () => {
        const protectedFile = await protectKeys(new Blob([text]), "synthetic-password");
        expect(await protectedFile.text()).not.toContain("synthetic\n");
        const file = new File([protectedFile], "keys.yaml");
        expect(await (await openKeys(file, async () => "synthetic-password")).text()).toBe(text);
        await expect(openKeys(file, async () => "wrong-password")).rejects.toThrow(
            "Неверный пароль или файл ключей повреждён.",
        );
    });

    it("rejects a changed envelope and never asks for a password for plain keys", async () => {
        const plain = new File([text], "plain.yaml");
        const prompt = mock(async () => "unexpected");
        expect(await openKeys(plain, prompt)).toBe(plain);
        expect(prompt).not.toHaveBeenCalled();
        const protectedFile = await protectKeys(new Blob([text]), "synthetic-password");
        const envelope = JSON.parse(await protectedFile.text());
        envelope.cipher = "other";
        await expect(
            openKeys(new File([JSON.stringify(envelope)], "keys.yaml"), prompt),
        ).rejects.toThrow();
        expect(prompt).not.toHaveBeenCalled();
    });

    it("enforces the requested password length and does not downgrade profiles", async () => {
        await expect(protectKeys(new Blob([text]), "12345678", 12)).rejects.toThrow();
        expect(generatePassword(24)).toHaveLength(24);
        expect(strongerProfile("strict", "basic")).toBe("strict");
        expect(strongerProfile("enhanced", "strict")).toBe("strict");
        expect(strongerProfile("basic", "enhanced")).toBe("enhanced");
    });
});
