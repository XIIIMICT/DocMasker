const FORMAT = "docmasker-protected-yaml";
const MAX_PLAIN = 40 * 1024 ** 2;
export const MAX_ENVELOPE = 56 * 1024 ** 2;
const encoder = new TextEncoder();
const header = {
    format: FORMAT,
    version: 1,
    cipher: "AES-256-GCM",
    kdf: "Argon2id",
    memoryKiB: 65536,
    iterations: 3,
    parallelism: 1,
} as const;

const invalid = () => new Error("Неверный пароль или файл ключей повреждён.");

function encode(bytes: Uint8Array) {
    const parts: string[] = [];
    for (let index = 0; index < bytes.length; index += 24576)
        parts.push(btoa(String.fromCharCode(...bytes.subarray(index, index + 24576))));
    return parts.join("");
}

function decode(value: unknown, maximum: number) {
    if (typeof value !== "string" || value.length > 4 * Math.ceil(maximum / 3)) throw invalid();
    const raw = atob(value);
    if (raw.length > maximum || btoa(raw) !== value) throw invalid();
    const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
    return bytes;
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
    if (!password || password.length > 256) throw invalid();
    const { argon2id } = await import("hash-wasm");
    const bytes = await argon2id({
        password: encoder.encode(password),
        salt,
        memorySize: header.memoryKiB,
        iterations: header.iterations,
        parallelism: header.parallelism,
        hashLength: 32,
        outputType: "binary",
    });
    try {
        return await crypto.subtle.importKey("raw", new Uint8Array(bytes), "AES-GCM", false, [
            "encrypt",
            "decrypt",
        ]);
    } finally {
        bytes.fill(0);
    }
}

export function generatePassword(length: 16 | 24 | 32 = 24, symbols = false) {
    const alphabet =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789" +
        (symbols ? "!@#$%&*+-_=?" : "");
    const limit = 256 - (256 % alphabet.length);
    let result = "";
    while (result.length < length) {
        for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
            if (byte < limit) result += alphabet[byte % alphabet.length];
            if (result.length === length) break;
        }
    }
    return result;
}

export async function protectKeys(file: Blob, password: string, minimum = 8) {
    if (
        !file.size ||
        file.size > MAX_PLAIN ||
        Array.from(password).length < minimum ||
        password.length > 256
    )
        throw invalid();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await derive(password, salt);
    const plain = new Uint8Array(await file.arrayBuffer());
    try {
        const ciphertext = await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify(header)) },
            key,
            plain,
        );
        return new Blob(
            [
                JSON.stringify({
                    ...header,
                    salt: encode(salt),
                    iv: encode(iv),
                    ciphertext: encode(new Uint8Array(ciphertext)),
                }),
            ],
            {
                type: "application/yaml",
            },
        );
    } finally {
        plain.fill(0);
    }
}

export async function openKeys(file: File, ask: () => Promise<string>) {
    if (file.size > MAX_ENVELOPE) throw invalid();
    const prefix = await file.slice(0, 128).text();
    if (!prefix.includes(FORMAT)) {
        if (file.size > MAX_PLAIN) throw invalid();
        return file;
    }
    try {
        const value: unknown = JSON.parse(await file.text());
        if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
        const data = value as Record<string, unknown>;
        if (
            Object.keys(data).length !== Object.keys(header).length + 3 ||
            Object.entries(header).some(([key, expected]) => data[key] !== expected)
        )
            throw invalid();
        const salt = decode(data.salt, 16);
        const iv = decode(data.iv, 12);
        const ciphertext = decode(data.ciphertext, MAX_PLAIN + 16);
        if (salt.length !== 16 || iv.length !== 12 || ciphertext.length <= 16) throw invalid();
        const key = await derive(await ask(), salt);
        const plain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify(header)) },
            key,
            ciphertext,
        );
        return new File([plain], file.name, { type: "application/yaml" });
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") throw error;
        throw invalid();
    }
}
